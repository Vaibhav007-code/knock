import * as cheerio from 'cheerio';
import { one, many, run, nowIso, parseJson } from '../db.js';
import { addEvent } from './events.js';
import { scoreJob, updateJobScores } from './matching.js';
import { safeFetch, FetchError, siteDomain, normalizeDomain } from './http.js';

const JOB_BOARD_DOMAINS = new Set([
  'remotive.com', 'remotive.io', 'arbeitnow.com', 'remoteok.com', 'remoteok.io', 'jobicy.com', 'himalayas.app',
  'linkedin.com', 'indeed.com', 'glassdoor.com', 'naukri.com', 'foundit.in', 'monster.com', 'ziprecruiter.com',
  'greenhouse.io', 'lever.co', 'ashbyhq.com', 'workable.com', 'smartrecruiters.com', 'myworkdayjobs.com', 'workday.com',
  'bamboohr.com', 'recruitee.com', 'teamtailor.com', 'wellfound.com', 'angel.co', 'ycombinator.com', 'weworkremotely.com',
  'twitter.com', 'x.com', 'facebook.com', 'instagram.com', 'youtube.com', 'github.com', 'medium.com', 'bit.ly', 't.co',
]);

const SOCIAL_OR_CDN = new Set([
  'linkedin.com', 'twitter.com', 'x.com', 'facebook.com', 'instagram.com', 'youtube.com', 'github.com', 'medium.com',
  'google.com', 'googletagmanager.com', 'gstatic.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'cloudflare.com',
  'amazonaws.com', 'cloudfront.net', 'cdninstagram.com', 'fbcdn.net', 'doubleclick.net', 'w3.org', 'schema.org',
]);

export function cleanHtml(html, maxLength = 12000) {
  const $ = cheerio.load(`<div id="__root">${String(html || '')}</div>`);
  $('#__root script, #__root style, #__root noscript, #__root svg').remove();
  const text = $('#__root').text().replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  return text.slice(0, maxLength);
}

export function decodeHtmlText(html, maxLength = 12000) {
  const $ = cheerio.load(String(html || ''));
  $('script, style, noscript, svg').remove();
  const text = $.root().text().replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  return text.slice(0, maxLength);
}

// Greenhouse returns job content HTML-escaped ("&lt;div class=&quot;...&gt;").
// Decode the entities first, then strip the markup into readable text.
export function cleanEscapedHtml(html, maxLength = 12000) {
  return cleanHtml(decodeHtmlText(html, 40000), maxLength);
}

function isKnownBoardDomain(host) {
  const domain = siteDomain(host);
  return JOB_BOARD_DOMAINS.has(domain);
}

export function extractCompanyDomainFromHtml(html, baseUrl = '') {
  const $ = cheerio.load(`<div id="__root">${String(html || '')}</div>`);
  const hrefs = [];
  $('#__root a[href]').each((_, el) => hrefs.push($(el).attr('href')));
  const textUrls = String(html || '').match(/https?:\/\/[^\s"'<>)]+/gi) || [];
  const candidates = [...hrefs, ...textUrls].map((href) => {
    try {
      return new URL(href, baseUrl || undefined);
    } catch {
      return null;
    }
  }).filter(Boolean);
  for (const url of candidates) {
    if (!['http:', 'https:'].includes(url.protocol)) continue;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const domain = siteDomain(host);
    if (!domain || isKnownBoardDomain(host) || SOCIAL_OR_CDN.has(domain)) continue;
    if (baseUrl) {
      try {
        if (siteDomain(new URL(baseUrl).hostname) === domain) continue;
      } catch {
        /* ignore */
      }
    }
    return host;
  }
  return '';
}

function stripTitleBrand(title, company) {
  let t = String(title || '').replace(/\s+/g, ' ').trim();
  if (company) {
    const esc = company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp(`\\s*[|–—·-]\\s*${esc}.*$`, 'i'), '').trim();
  }
  return t.slice(0, 180);
}

function fmtTags(tags, limit = 12) {
  const out = [];
  for (const t of tags || []) {
    const clean = String(t || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (clean && !out.some((x) => x.toLowerCase() === clean.toLowerCase())) out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

function salaryRange(min, max, currency = '') {
  const fmt = (n) => {
    if (n == null || n === '' || Number.isNaN(Number(n))) return '';
    const value = Number(n);
    if (value >= 1000) return `${Math.round(value / 1000)}k`;
    return String(value);
  };
  const a = fmt(min);
  const b = fmt(max);
  if (!a && !b) return '';
  const cur = currency ? `${currency} ` : '$';
  if (a && b && a !== b) return `${cur}${a} – ${cur}${b}`;
  return `${cur}${a || b}`;
}

async function fetchJson(url, { fetchImpl = globalThis.fetch, timeoutMs = 15000, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        'user-agent': 'Knock/1.0 (local zero-cost career agent)',
        accept: 'application/json',
        ...headers,
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('The job source timed out.');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeJob(raw) {
  return {
    source: raw.source,
    external_id: String(raw.external_id),
    title: String(raw.title || 'Untitled role').trim().slice(0, 200),
    company: String(raw.company || 'Unknown company').trim().slice(0, 140),
    company_domain: raw.company_domain || '',
    location: String(raw.location || '').trim().slice(0, 140),
    remote: Boolean(raw.remote),
    employment_type: String(raw.employment_type || '').trim().slice(0, 60),
    salary: String(raw.salary || '').trim().slice(0, 100),
    url: String(raw.url || '').trim(),
    description: String(raw.description || '').trim().slice(0, 12000),
    tags: fmtTags(raw.tags),
    posted_at: raw.posted_at ? String(raw.posted_at) : '',
  };
}

// ---------------------------------------------------------------------------
// Keyless public job sources
// ---------------------------------------------------------------------------

export async function fetchRemotive({ query = '', fetchImpl = globalThis.fetch, limit = 80 } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (query) params.set('search', query);
  const data = await fetchJson(`https://remotive.com/api/remote-jobs?${params}`, { fetchImpl });
  return (data.jobs || []).map((j) => normalizeJob({
    source: 'remotive',
    external_id: `remotive-${j.id}`,
    title: j.title,
    company: j.company_name,
    company_domain: extractCompanyDomainFromHtml(j.description || ''),
    location: j.candidate_required_location || 'Remote',
    remote: true,
    employment_type: j.job_type,
    salary: j.salary,
    url: j.url,
    description: cleanHtml(j.description),
    tags: [...(j.tags || []), j.category],
    posted_at: j.publication_date,
  }));
}

export async function fetchArbeitnow({ fetchImpl = globalThis.fetch } = {}) {
  const data = await fetchJson('https://www.arbeitnow.com/api/job-board-api', { fetchImpl, timeoutMs: 18000 });
  return (data.data || []).slice(0, 100).map((j) => normalizeJob({
    source: 'arbeitnow',
    external_id: `arbeitnow-${j.slug}`,
    title: j.title,
    company: j.company_name,
    company_domain: /\.(com|io|ai|org|net|de|in|co|energy)$/i.test(String(j.company_name || '').trim()) ? String(j.company_name).trim().split(/\s+/).pop() : '',
    location: j.location || (j.remote ? 'Remote' : ''),
    remote: j.remote,
    employment_type: (j.job_types || [])[0] || '',
    url: j.url,
    description: cleanHtml(j.description),
    tags: j.tags,
    posted_at: j.created_at ? new Date(Number(j.created_at) * 1000).toISOString() : '',
  }));
}

export async function fetchRemoteOK({ fetchImpl = globalThis.fetch } = {}) {
  const data = await fetchJson('https://remoteok.com/api', { fetchImpl });
  return (Array.isArray(data) ? data : []).filter((j) => j && j.id && (j.position || j.title)).slice(0, 100).map((j) => normalizeJob({
    source: 'remoteok',
    external_id: `remoteok-${j.id}`,
    title: j.position || j.title,
    company: j.company,
    location: j.location || 'Remote',
    remote: true,
    salary: salaryRange(j.salary_min, j.salary_max),
    url: j.url || j.apply_url || `https://remoteok.com/remote-jobs/${j.slug}`,
    description: cleanHtml(j.description),
    tags: j.tags,
    posted_at: j.date || (j.epoch ? new Date(Number(j.epoch) * 1000).toISOString() : ''),
  }));
}

export async function fetchJobicy({ fetchImpl = globalThis.fetch, count = 50 } = {}) {
  const data = await fetchJson(`https://jobicy.com/api/v2/remote-jobs?count=${count}`, { fetchImpl });
  return (data.jobs || []).map((j) => normalizeJob({
    source: 'jobicy',
    external_id: `jobicy-${j.id}`,
    title: j.jobTitle,
    company: j.companyName,
    company_domain: '',
    location: j.jobGeo || 'Remote',
    remote: true,
    employment_type: (j.jobType || [])[0] || '',
    salary: salaryRange(j.salaryMin, j.salaryMax, j.salaryCurrency || ''),
    url: j.url,
    description: cleanHtml(j.jobDescription || j.jobExcerpt),
    tags: [...(j.jobIndustry || []), ...(j.jobType || [])],
    posted_at: j.pubDate,
  }));
}

export const FREE_SOURCES = [
  { id: 'remotive', label: 'Remotive' },
  { id: 'arbeitnow', label: 'Arbeitnow' },
  { id: 'remoteok', label: 'Remote OK' },
  { id: 'jobicy', label: 'Jobicy' },
];

// ---------------------------------------------------------------------------
// Watchlist ATS boards (public, keyless)
// ---------------------------------------------------------------------------

export function detectAtsFromHtml(html) {
  const s = String(html || '');
  const patterns = [
    ['greenhouse', /(?:job-boards|boards)\.greenhouse\.io\/([a-z0-9_-]+)/i],
    ['greenhouse', /greenhouse\.io\/embed\/job_board[^"'<>]*[?&]for=([a-z0-9_-]+)/i],
    ['lever', /jobs\.lever\.co\/([a-z0-9_-]+)/i],
    ['ashby', /jobs\.ashbyhq\.com\/([a-z0-9_-]+)/i],
  ];
  for (const [provider, re] of patterns) {
    const m = s.match(re);
    if (m && m[1]) return { provider, token: m[1].toLowerCase() };
  }
  return null;
}

export async function detectAts(domain, ctx) {
  const cleanDomain = normalizeDomain(domain);
  if (!cleanDomain) return null;
  const urls = [`https://${cleanDomain}/careers`, `https://${cleanDomain}/jobs`, `https://${cleanDomain}/`];
  for (const url of urls) {
    try {
      const res = await safeFetch(url, { fetchImpl: ctx.config.fetchImpl, allowPrivate: ctx.config.allowPrivateFetch, timeoutMs: 8000, maxBytes: 600_000, userAgent: ctx.config.userAgent });
      if (!res.ok) continue;
      const found = detectAtsFromHtml(res.text());
      if (found) return found;
    } catch {
      /* try the next URL */
    }
  }
  return null;
}

export async function fetchGreenhouse({ token, company, company_domain, fetchImpl = globalThis.fetch }) {
  const data = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=true`, { fetchImpl, timeoutMs: 15000 });
  return (data.jobs || []).slice(0, 80).map((j) => normalizeJob({
    source: 'greenhouse',
    external_id: `greenhouse-${token}-${j.id}`,
    title: j.title,
    company,
    company_domain,
    location: j.location?.name || '',
    remote: /remote|anywhere/i.test(j.location?.name || '') || /\bremote\b/i.test(j.title || ''),
    url: j.absolute_url,
    description: cleanEscapedHtml(j.content),
    tags: (j.departments || []).map((d) => d.name).concat((j.offices || []).map((o) => o.name)),
    posted_at: j.updated_at || j.first_published || '',
  }));
}

export async function fetchLever({ token, company, company_domain, fetchImpl = globalThis.fetch }) {
  const data = await fetchJson(`https://api.lever.co/v0/postings/${encodeURIComponent(token)}?mode=json`, { fetchImpl, timeoutMs: 15000 });
  return (Array.isArray(data) ? data : []).slice(0, 80).map((j) => {
    const lists = (j.lists || []).map((l) => `${l.text || ''} ${cleanHtml(l.content || '')}`).join(' ');
    const cats = j.categories || {};
    const location = cats.location || '';
    const remote = j.workplaceType === 'remote' || /remote|anywhere/i.test(location);
    return normalizeJob({
      source: 'lever',
      external_id: `lever-${token}-${j.id}`,
      title: j.text,
      company,
      company_domain,
      location,
      remote,
      employment_type: cats.commitment || '',
      salary: j.salaryRange ? salaryRange(j.salaryRange.min, j.salaryRange.max, j.salaryRange.currency || '') : '',
      url: j.hostedUrl,
      description: `${j.descriptionPlain || ''} ${lists}`.trim(),
      tags: [cats.team, cats.department, cats.commitment].filter(Boolean),
      posted_at: j.createdAt ? new Date(Number(j.createdAt)).toISOString() : '',
    });
  });
}

export async function fetchAshby({ token, company, company_domain, fetchImpl = globalThis.fetch }) {
  const data = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}?includeCompensation=true`, { fetchImpl, timeoutMs: 15000 });
  return (data.jobs || []).slice(0, 80).map((j) => normalizeJob({
    source: 'ashby',
    external_id: `ashby-${token}-${j.id}`,
    title: j.title,
    company,
    company_domain,
    location: j.location || '',
    remote: Boolean(j.isRemote) || /remote/i.test(j.location || ''),
    employment_type: j.employmentType || '',
    salary: j.compensation?.compensationTierSummary || j.compensation?.summary || '',
    url: j.jobUrl || j.applyUrl || '',
    description: j.descriptionPlain || cleanHtml(j.descriptionHtml),
    tags: [j.department, j.team, j.employmentType].filter(Boolean),
    posted_at: j.publishedAt || j.publishedDate || '',
  }));
}

async function fetchWatchlistJobs(watchlist, { fetchImpl }) {
  const jobs = [];
  const errors = [];
  const updated = [];
  for (const entry of watchlist || []) {
    let provider = entry.provider;
    let token = entry.token;
    try {
      if (!provider || provider === 'auto' || !token) {
        const detected = await detectAts(entry.domain, { config: { fetchImpl, allowPrivateFetch: false, userAgent: 'Knock/1.0' } });
        if (!detected) {
          updated.push(entry);
          errors.push({ source: `watchlist:${entry.name || entry.domain}`, message: 'Could not auto-detect an ATS board. Add the provider and board token manually.' });
          continue;
        }
        provider = detected.provider;
        token = detected.token;
      }
      const common = { token, company: entry.name || entry.domain, company_domain: normalizeDomain(entry.domain), fetchImpl };
      let fetched = [];
      if (provider === 'greenhouse') fetched = await fetchGreenhouse(common);
      else if (provider === 'lever') fetched = await fetchLever(common);
      else if (provider === 'ashby') fetched = await fetchAshby(common);
      else throw new Error(`Unsupported ATS provider: ${provider}`);
      jobs.push(...fetched);
      updated.push({ ...entry, provider, token });
    } catch (error) {
      updated.push(entry);
      errors.push({ source: `watchlist:${entry.name || token || entry.domain}`, message: error.message });
    }
  }
  return { jobs, errors, updated };
}

// ---------------------------------------------------------------------------
// Single job URL → ATS public API (Greenhouse, Lever, Ashby)
// ---------------------------------------------------------------------------

export function parseAtsJobUrl(pageUrl) {
  let u;
  try {
    u = new URL(pageUrl);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const parts = u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  if (host === 'job-boards.greenhouse.io' || host === 'boards.greenhouse.io') {
    if (parts[0] && parts[1] === 'jobs' && parts[2]) return { provider: 'greenhouse', token: parts[0].toLowerCase(), jobId: parts[2] };
    return null;
  }
  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
    if (parts[0] && parts[1] && parts[1] !== 'apply') return { provider: 'lever', token: parts[0].toLowerCase(), jobId: parts[1], eu: host === 'jobs.eu.lever.co' };
    return null;
  }
  if (host === 'jobs.ashbyhq.com') {
    if (parts[0] && parts[1]) return { provider: 'ashby', token: parts[0].toLowerCase(), jobId: parts[1] };
    return null;
  }
  return null;
}

function titleCaseToken(token) {
  const s = String(token || '').replace(/[-_]+/g, ' ').trim();
  if (!s) return 'Unknown company';
  return s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function pageCompanyHint(html) {
  const $ = cheerio.load(String(html || ''));
  const site = String($('meta[property="og:site_name"]').attr('content') || '').trim();
  if (site && !/^(greenhouse|lever|ashby|workable|jobs?|careers?)$/i.test(site)) return site.slice(0, 120);
  const title = String($('title').text() || '').replace(/\s+/g, ' ').trim();
  const awkward = /^(job application for .+ at (.+))$/i.exec(title);
  if (awkward) return awkward[2].trim().slice(0, 120);
  const at = /^.+?\s+@\s+(.+)$/.exec(title);
  if (at) return at[1].trim().slice(0, 120);
  const jobs = /^(.+?)\s+(?:jobs|careers)$/i.exec(title);
  if (jobs) return jobs[1].trim().slice(0, 120);
  return '';
}

// Fetch a single posting from the ATS's public keyless API when the URL points
// at a Greenhouse / Lever / Ashby job page. Returns null when the URL is not a
// recognised ATS page or the posting is not found.
export async function fetchAtsJobDetail(pageUrl, { fetchImpl = globalThis.fetch, html = '' } = {}) {
  const ref = parseAtsJobUrl(pageUrl);
  if (!ref) return null;
  const hint = pageCompanyHint(html);
  try {
    if (ref.provider === 'greenhouse') {
      const base = 'https://boards-api.greenhouse.io/v1/boards';
      const [job, board] = await Promise.allSettled([
        fetchJson(`${base}/${encodeURIComponent(ref.token)}/jobs/${encodeURIComponent(ref.jobId)}`, { fetchImpl, timeoutMs: 12000 }),
        fetchJson(`${base}/${encodeURIComponent(ref.token)}`, { fetchImpl, timeoutMs: 12000 }),
      ]);
      if (job.status !== 'fulfilled' || !job.value?.title) return null;
      const j = job.value;
      const company = String(j.company_name || board.value?.name || hint || titleCaseToken(ref.token)).trim();
      const location = String(j.location?.name || '').trim();
      return {
        source: 'import',
        external_id: `import-greenhouse-${ref.token}-${ref.jobId}`,
        title: j.title,
        company,
        company_domain: '',
        location,
        remote: /remote|anywhere/i.test(location) || /\bremote\b/i.test(j.title || ''),
        employment_type: '',
        salary: '',
        url: j.absolute_url || pageUrl,
        description: cleanEscapedHtml(j.content || ''),
        tags: [...(j.departments || []).map((d) => d.name), ...(j.offices || []).map((o) => o.name)].filter(Boolean),
        posted_at: j.first_published || j.updated_at || '',
        partial: false,
      };
    }
    if (ref.provider === 'lever') {
      const base = ref.eu ? 'https://api.eu.lever.co' : 'https://api.lever.co';
      const j = await fetchJson(`${base}/v0/postings/${encodeURIComponent(ref.token)}/${encodeURIComponent(ref.jobId)}`, { fetchImpl, timeoutMs: 12000 });
      if (!j || !j.text) return null;
      const lists = (j.lists || []).map((l) => `${l.text || ''} ${cleanHtml(l.content || '')}`).join(' ');
      const cats = j.categories || {};
      return {
        source: 'import',
        external_id: `import-lever-${ref.token}-${ref.jobId}`,
        title: j.text,
        company: hint || titleCaseToken(ref.token),
        company_domain: '',
        location: cats.location || '',
        remote: j.workplaceType === 'remote' || /remote|anywhere/i.test(cats.location || ''),
        employment_type: cats.commitment || '',
        salary: j.salaryRange ? salaryRange(j.salaryRange.min, j.salaryRange.max, j.salaryRange.currency || '') : '',
        url: j.hostedUrl || pageUrl,
        description: `${j.descriptionPlain || ''} ${lists}`.trim(),
        tags: [cats.team, cats.department, cats.commitment].filter(Boolean),
        posted_at: j.createdAt ? new Date(Number(j.createdAt)).toISOString() : '',
        partial: false,
      };
    }
    if (ref.provider === 'ashby') {
      const data = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(ref.token)}?includeCompensation=true`, { fetchImpl, timeoutMs: 15000 });
      const j = (data.jobs || []).find((x) => String(x.id) === ref.jobId || String(x.jobUrl || '').toLowerCase() === String(pageUrl).toLowerCase());
      if (!j) return null;
      return {
        source: 'import',
        external_id: `import-ashby-${ref.token}-${ref.jobId}`,
        title: j.title,
        company: hint || titleCaseToken(ref.token),
        company_domain: '',
        location: j.location || '',
        remote: Boolean(j.isRemote) || /remote/i.test(j.location || ''),
        employment_type: j.employmentType || '',
        salary: j.compensation?.compensationTierSummary || j.compensation?.summary || '',
        url: j.jobUrl || j.applyUrl || pageUrl,
        description: j.descriptionPlain || cleanHtml(j.descriptionHtml),
        tags: [j.department, j.team, j.employmentType].filter(Boolean),
        posted_at: j.publishedAt || j.publishedDate || '',
        partial: false,
      };
    }
  } catch {
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Import a single job from a URL or manual fields
// ---------------------------------------------------------------------------

function walkJsonLd(node, out) {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const item of node) walkJsonLd(item, out);
    return;
  }
  if (typeof node !== 'object') return;
  const type = node['@type'];
  if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) out.push(node);
  if (node['@graph']) walkJsonLd(node['@graph'], out);
}

function jsonLdLocation(loc) {
  if (!loc) return '';
  const arr = Array.isArray(loc) ? loc : [loc];
  const parts = [];
  for (const item of arr) {
    if (typeof item === 'string') parts.push(item);
    else if (item) {
      const addr = item.address || item;
      const bits = [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter((x) => typeof x === 'string' && x);
      if (bits.length) parts.push(bits.join(', '));
      else if (item.name) parts.push(item.name);
    }
  }
  return [...new Set(parts)].join(' / ').slice(0, 140);
}

export function extractJobPostingFromHtml(html, pageUrl = '') {
  const $ = cheerio.load(String(html || ''));
  const postings = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).contents().text());
      walkJsonLd(data, postings);
    } catch {
      /* ignore malformed JSON-LD */
    }
  });
  const host = pageUrl ? (() => { try { return new URL(pageUrl).hostname.replace(/^www\./, ''); } catch { return ''; } })() : '';
  const domainFromHost = host && !isKnownBoardDomain(host) ? host : '';

  if (postings.length) {
    const p = postings[0];
    const company = typeof p.hiringOrganization === 'string' ? p.hiringOrganization : (p.hiringOrganization?.name || '');
    let domain = domainFromHost;
    if (!domain && p.hiringOrganization) {
      const orgUrl = p.hiringOrganization.sameAs || p.hiringOrganization.url;
      if (typeof orgUrl === 'string') {
        try {
          const h = new URL(orgUrl).hostname.replace(/^www\./, '');
          if (!isKnownBoardDomain(h)) domain = h;
        } catch {
          /* ignore */
        }
      }
    }
    if (!domain && p.url) {
      try {
        const h = new URL(p.url, pageUrl).hostname.replace(/^www\./, '');
        if (!isKnownBoardDomain(h)) domain = h;
      } catch {
        /* ignore */
      }
    }
    const salary = p.baseSalary?.value
      ? salaryRange(p.baseSalary.value.minValue ?? p.baseSalary.value.value, p.baseSalary.value.maxValue ?? p.baseSalary.value.value, p.baseSalary.currency || '')
      : '';
    const location = jsonLdLocation(p.jobLocation) || (p.jobLocationType === 'TELECOMMUTE' ? 'Remote' : '');
    const emp = Array.isArray(p.employmentType) ? p.employmentType.join(', ') : (p.employmentType || '');
    return {
      title: stripTitleBrand(p.title || '', company),
      company: company || (host ? host.split('.')[0] : 'Unknown company'),
      company_domain: domain,
      location,
      remote: p.jobLocationType === 'TELECOMMUTE' || /remote|anywhere/i.test(location),
      employment_type: String(emp).replace(/_/g, ' ').toLowerCase(),
      salary,
      url: p.url ? new URL(p.url, pageUrl).toString() : pageUrl,
      description: cleanHtml(p.description || ''),
      tags: [p.occupationalCategory, p.industry, p.department].filter((x) => typeof x === 'string' && x),
      posted_at: p.datePosted || '',
      partial: false,
    };
  }

  // Fallback for pages without JobPosting JSON-LD.
  const rawTitle = String($('title').text() || '').replace(/\s+/g, ' ').trim();
  const ogTitle = String($('meta[property="og:title"]').attr('content') || '').replace(/\s+/g, ' ').trim();
  let title = stripTitleBrand(ogTitle || rawTitle, '');
  let companyHint = String($('meta[property="og:site_name"]').attr('content') || '').trim();
  // "Job Application for <role> at <company>" (Greenhouse) / "<role> @ <company>" (Ashby)
  const appFor = /^Job Application for (.+?) at (.+)$/i.exec(rawTitle);
  if (appFor) {
    if (!title || /^job application/i.test(title)) title = appFor[1];
    if (!companyHint) companyHint = appFor[2];
  }
  const atCompany = /^(.+?)\s+@\s+(.+)$/.exec(rawTitle);
  if (atCompany) {
    if (title === rawTitle) title = atCompany[1].trim();
    if (!companyHint) companyHint = atCompany[2].trim();
  }
  const jobsTitle = /^(.+?)\s+(?:jobs|careers)$/i.exec(rawTitle);
  if (!companyHint && jobsTitle) companyHint = jobsTitle[1];
  const desc = $('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '';
  const body = cleanHtml($('main').html() || $('body').html() || '', 5000);
  if (!title) throw new FetchError('Could not find a job title on that page.', 'import_failed', 422);
  if (companyHint && isKnownBoardDomain(companyHint)) companyHint = '';
  const site = companyHint || (host && !isKnownBoardDomain(host) ? host.split('.')[0] : 'Unknown company');
  // Prefer a location line near the top of the page when the title/description do not carry it.
  const topText = `${desc} ${body.slice(0, 800)}`;
  const locMatch = topText.match(/\b(?:location|based in|office)\s*[:\-–—]\s*([A-Z][A-Za-z .'-]+(?:,\s*[A-Z][A-Za-z .'-]+){0,2})/);
  const location = locMatch ? locMatch[1].trim().slice(0, 100) : '';
  return {
    title: title.slice(0, 180),
    company: site.slice(0, 140),
    company_domain: domainFromHost,
    location,
    remote: /\bremote\b/i.test(`${title} ${location} ${desc}`),
    employment_type: '',
    salary: '',
    url: pageUrl,
    description: cleanHtml(`${desc} ${body}`),
    tags: [],
    posted_at: '',
    partial: true,
  };
}

function guessCompanyDomainFromName(company) {
  const raw = String(company || '').trim().toLowerCase();
  if (!raw) return '';
  if (/^[a-z0-9-]+(\.[a-z]{2,})+$/.test(raw)) return raw;
  return '';
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

export function rowToJob(row) {
  if (!row) return null;
  return {
    ...row,
    remote: Boolean(row.remote),
    tags: parseJson(row.tags, []),
    reasons: parseJson(row.reasons, []),
    company_info: parseJson(row.company_info, {}),
    fitLabel: row.score >= 80 ? 'Strong fit' : row.score >= 65 ? 'Good fit' : row.score >= 50 ? 'Stretch' : 'Low fit',
  };
}

export function getJob(db, id) {
  return rowToJob(one(db, 'SELECT * FROM jobs WHERE id = ?', id));
}

export function upsertJob(db, raw, profile) {
  const job = normalizeJob(raw);
  if (!job.company_domain) job.company_domain = guessCompanyDomainFromName(job.company);
  const scored = scoreJob(profile || { targets: {}, skills: [] }, job);
  const now = nowIso();
  const existing = one(db, 'SELECT id, status FROM jobs WHERE source = ? AND external_id = ?', job.source, job.external_id);
  run(
    db,
    `INSERT INTO jobs (source, external_id, title, company, company_domain, location, remote, employment_type, salary, url, description, tags, posted_at, score, reasons, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)
     ON CONFLICT(source, external_id) DO UPDATE SET
       title = excluded.title,
       company = excluded.company,
       company_domain = CASE WHEN excluded.company_domain != '' THEN excluded.company_domain ELSE jobs.company_domain END,
       location = excluded.location,
       remote = excluded.remote,
       employment_type = excluded.employment_type,
       salary = excluded.salary,
       url = excluded.url,
       description = excluded.description,
       tags = excluded.tags,
       posted_at = excluded.posted_at,
       score = excluded.score,
       reasons = excluded.reasons,
       updated_at = excluded.updated_at`,
    job.source, job.external_id, job.title, job.company, job.company_domain, job.location, job.remote ? 1 : 0,
    job.employment_type, job.salary, job.url, job.description, JSON.stringify(job.tags), job.posted_at,
    scored.score, JSON.stringify(scored.reasons), now, now,
  );
  const row = one(db, 'SELECT id FROM jobs WHERE source = ? AND external_id = ?', job.source, job.external_id);
  return { id: row.id, added: !existing, score: scored.score };
}

export function saveImportedJob(db, raw, profile) {
  const existingCount = one(db, 'SELECT COUNT(*) AS c FROM jobs WHERE source = ?', raw.source || 'import').c;
  const externalId = raw.external_id || `import-${Date.now()}-${existingCount + 1}`;
  return upsertJob(db, { ...raw, source: raw.source || 'import', external_id: externalId }, profile);
}

export async function refreshAllJobs(ctx) {
  const { db, settings, config } = ctx;
  const profile = ctx.getProfile();
  const query = (profile?.targets?.role || '').trim();
  const errors = [];
  const collected = [];

  const providerTasks = [
    fetchRemotive({ query, fetchImpl: config.fetchImpl, limit: 80 }),
    fetchArbeitnow({ fetchImpl: config.fetchImpl }),
    fetchRemoteOK({ fetchImpl: config.fetchImpl }),
    fetchJobicy({ fetchImpl: config.fetchImpl, count: 50 }),
  ];
  const providerNames = ['remotive', 'arbeitnow', 'remoteok', 'jobicy'];
  const results = await Promise.allSettled(providerTasks);
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') collected.push(...result.value);
    else errors.push({ source: providerNames[index], message: result.reason?.message || 'Job source failed.' });
  });

  // If a targeted Remotive search returns very little, top up with the general feed.
  if (query && results[0].status === 'fulfilled' && results[0].value.length < 8) {
    try {
      const general = await fetchRemotive({ fetchImpl: config.fetchImpl, limit: 60 });
      collected.push(...general);
    } catch {
      /* non-fatal */
    }
  }

  const watchlist = settings.get().watchlist || [];
  if (watchlist.length) {
    const wl = await fetchWatchlistJobs(watchlist, { fetchImpl: config.fetchImpl });
    collected.push(...wl.jobs);
    errors.push(...wl.errors);
    if (JSON.stringify(wl.updated) !== JSON.stringify(watchlist)) settings.patch({ watchlist: wl.updated });
  }

  const seen = new Set();
  let added = 0;
  let updated = 0;
  for (const job of collected) {
    const key = `${job.source}:${job.external_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const result = upsertJob(db, job, profile);
    if (result.added) added += 1;
    else updated += 1;
  }
  if (profile) updateJobScores(db, profile);
  const total = one(db, 'SELECT COUNT(*) AS c FROM jobs').c;
  addEvent(db, 'jobs_refreshed', `Found ${added} new role${added === 1 ? '' : 's'}`, `${collected.length} listings checked from free sources${errors.length ? ` · ${errors.length} source warning${errors.length === 1 ? '' : 's'}` : ''}`);
  return { added, updated, total, checked: collected.length, errors };
}

export async function importJobFromUrl(ctx, url) {
  const { config, db } = ctx;
  let res;
  try {
    res = await safeFetch(url, { fetchImpl: config.fetchImpl, allowPrivate: config.allowPrivateFetch, timeoutMs: 15000, maxBytes: 2_500_000, headers: { accept: 'text/html,application/xhtml+xml' }, userAgent: config.userAgent });
  } catch (error) {
    throw new FetchError(error.message || 'Could not open that job link.', error.code || 'import_failed', 422);
  }
  if (!res.ok) throw new FetchError(`That job page returned HTTP ${res.status}. Paste the job details manually instead.`, 'import_failed', 422);
  if (!/html/i.test(res.contentType) && !/<html/i.test(res.text().slice(0, 500))) throw new FetchError('That link did not return a job page. Paste the job details manually instead.', 'import_failed', 422);
  const html = res.text();
  const atsJob = await fetchAtsJobDetail(res.url, { fetchImpl: config.fetchImpl, html });
  const parsed = atsJob || extractJobPostingFromHtml(html, res.url);
  const profile = ctx.getProfile();
  const saved = saveImportedJob(db, { ...parsed, source: 'import' }, profile);
  addEvent(db, 'job_imported', `Imported ${parsed.title}`, parsed.company ? `${parsed.company}${parsed.partial ? ' · basic parse' : ''}` : '');
  return { ...saved, partial: parsed.partial, job: getJob(db, saved.id) };
}

export function importManualJob(ctx, fields) {
  const title = String(fields.title || '').trim();
  const company = String(fields.company || '').trim();
  if (!title || !company) throw new FetchError('Title and company are required.', 'invalid_request', 400);
  const profile = ctx.getProfile();
  const saved = saveImportedJob(ctx.db, {
    source: 'manual',
    external_id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title,
    company,
    company_domain: fields.company_domain || fields.domain || '',
    location: fields.location || '',
    remote: Boolean(fields.remote),
    employment_type: fields.employment_type || '',
    salary: fields.salary || '',
    url: fields.url || '',
    description: fields.description || '',
    tags: fields.tags || [],
    posted_at: fields.posted_at || new Date().toISOString(),
  }, profile);
  addEvent(ctx.db, 'job_imported', `Added ${title}`, company);
  return { ...saved, partial: false, job: getJob(ctx.db, saved.id) };
}

export function listJobs(db, { filter = 'all', search = '' } = {}) {
  let rows;
  if (filter === 'skipped') rows = many(db, "SELECT * FROM jobs WHERE status = 'skipped' ORDER BY score DESC, id DESC");
  else if (filter === 'shortlisted') rows = many(db, "SELECT * FROM jobs WHERE status = 'shortlisted' ORDER BY score DESC, id DESC");
  else rows = many(db, "SELECT * FROM jobs WHERE status != 'skipped' ORDER BY score DESC, id DESC");
  const jobs = rows.map(rowToJob);
  const q = search.trim().toLowerCase();
  let filtered = jobs;
  if (q) filtered = jobs.filter((j) => `${j.title} ${j.company} ${j.location} ${j.tags.join(' ')}`.toLowerCase().includes(q));
  const contactCounts = new Map();
  for (const row of many(db, 'SELECT job_id, COUNT(*) AS c, SUM(CASE WHEN email IS NOT NULL AND email != \'\' THEN 1 ELSE 0 END) AS with_email FROM contacts GROUP BY job_id')) {
    contactCounts.set(row.job_id, { count: row.c, withEmail: row.with_email || 0 });
  }
  return filtered.map((j) => ({ ...j, contacts_count: contactCounts.get(j.id)?.count || 0, contacts_with_email: contactCounts.get(j.id)?.withEmail || 0 }));
}
