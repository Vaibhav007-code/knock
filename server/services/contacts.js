import * as cheerio from 'cheerio';
import robotsParser from 'robots-parser';
import { one, many, run, nowIso, parseJson } from '../db.js';
import { addEvent } from './events.js';
import { safeFetch, FetchError, siteDomain, normalizeDomain, sameSite, checkMx } from './http.js';

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

const TITLE_WORD_RE = /(?:^|[\s,(|/–—-])(co[\s-]?founder|founder|ceo|cto|coo|cro|cmo|cpo|ciso|cio|chief\s+[a-z]+\s+officer|chief\s+of\s+staff|president|(?:senior|executive)\s+vice[\s-]president|svp|evp|vice[\s-]president|vp|head\s+of|director|manager|lead|principal|partner|talent|recruiter|recruiting|people\s+operations|hiring)(?=$|[\s,)|/–—&-])/i;

const BAD_NAME_WORDS = new Set([
  'our', 'the', 'meet', 'about', 'us', 'team', 'leadership', 'executive', 'management', 'board', 'directors', 'company',
  'contact', 'read', 'more', 'learn', 'join', 'work', 'life', 'careers', 'career', 'privacy', 'terms', 'cookie', 'cookies',
  'policy', 'legal', 'press', 'news', 'blog', 'resources', 'product', 'products', 'solutions', 'pricing', 'customers',
  'partners', 'investors', 'events', 'support', 'help', 'login', 'sign', 'up', 'get', 'started', 'book', 'demo', 'sales',
  'founder', 'founders', 'cofounder', 'co-founder', 'ceo', 'cto', 'coo', 'cro', 'cmo', 'cpo', 'vp', 'head', 'director',
  'manager', 'lead', 'leader', 'leaders', 'people', 'talent', 'recruiting', 'recruiter', 'hiring', 'chief', 'officer',
  'president', 'vice', 'partner', 'partners', 'staff', 'engineer', 'engineering', 'design', 'designer', 'product', 'data',
  'marketing', 'operations', 'success', 'customer', 'experience', 'why', 'what', 'how', 'who', 'we', 'are', 'is', 'and',
  'of', 'for', 'with', 'at', 'to', 'in', 'on', 'by', 'from', 'all', 'hands', 'open', 'roles', 'job', 'jobs', 'apply',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'united', 'states', 'kingdom', 'new', 'york',
  'san', 'francisco', 'london', 'bengaluru', 'bangalore', 'mumbai', 'delhi', 'india', 'europe', 'america', 'global', 'worldwide',
  'linkedin', 'twitter', 'former', 'ex', 'advisor', 'advisors', 'investor', 'investors', 'board', 'alumni', 'alumnus',
  'services', 'service', 'solutions', 'technologies', 'technology', 'capital', 'ventures', 'holdings', 'group', 'labs',
  'partners', 'case', 'study', 'stories', 'story', 'player', 'players', 'customer', 'customers', 'client', 'clients',
  'account', 'accounts', 'gtm', 'rounding', 'cco', 'sales', 'marketing', 'finance', 'operations', 'legal', 'growth',
  'email', 'mail', 'call', 'send', 'message', 'follow', 'view', 'see', 'connect', 'schedule', 'chat', 'download',
  'subscribe', 'explore', 'discover', 'menu', 'search', 'close', 'home', 'site', 'map',
  'sentiment', 'intelligence', 'insights', 'analytics', 'platform', 'cloud', 'software', 'systems', 'digital',
  'media', 'consulting', 'agency', 'studio', 'studios', 'university', 'college', 'institute', 'foundation',
]);

const NAME_PARTICLES = new Set(['de', 'da', 'van', 'von', 'der', 'den', 'la', 'le', 'bin', 'al', 'del', 'di', 'ter', 'ten', 'dos', 'das', 'y', 'e']);

const NAME_TOKEN_RE = /^\p{Lu}[\p{L}\p{M}'’.-]*$/u;
const GENERIC_LOCAL_PARTS = new Set([
  'info', 'hello', 'hi', 'contact', 'contacts', 'support', 'help', 'helpdesk', 'sales', 'careers', 'career', 'jobs', 'job',
  'recruiting', 'recruitment', 'recruit', 'talent', 'people', 'peopleops', 'hr', 'team', 'admin', 'administrator', 'press',
  'media', 'pr', 'privacy', 'legal', 'billing', 'accounts', 'accounting', 'finance', 'office', 'enquiries', 'enquiry',
  'inquiries', 'inquiry', 'marketing', 'hello', 'hey', 'partners', 'partnerships', 'security', 'abuse', 'postmaster',
  'webmaster', 'noreply', 'no-reply', 'donotreply', 'notifications', 'notification', 'events', 'community', 'success',
  'customersuccess', 'customer', 'operations', 'ops', 'founders', 'founder', 'ceo', 'executive', 'general', 'mail', 'email',
  'newsletter', 'feedback', 'bounce', 'bounces', 'compliance', 'dpo', 'dev', 'developers', 'developer', 'api', 'status',
]);

// Allowed suffixes after a comma in a title ("Manager, Data Analytics",
// "Director, Trust & Safety", "Head of Sales, India"). Anything else after a
// comma — "CEO, Vercel", "Player Support Lead, SYBO" — is the author's own
// employer in a testimonial quote, not a department at this company.
const COMMA_SUFFIX_DEPARTMENTS = new Set([
  'data', 'analytics', 'analysis', 'insights', 'intelligence', 'business', 'bi', 'ai', 'ml', 'science',
  'finance', 'financial', 'accounting', 'audit', 'tax', 'treasury', 'controller', 'controllership', 'operations', 'ops', 'bizops', 'revenue',
  'sales', 'marketing', 'growth', 'demand', 'generation', 'gen', 'brand', 'content', 'communications', 'comms',
  'product', 'products', 'design', 'creative', 'ux', 'ui', 'research', 'user', 'engineering', 'technology',
  'technical', 'software', 'platform', 'infrastructure', 'cloud', 'security', 'it', 'systems', 'networks',
  'devops', 'quality', 'qa', 'testing', 'development', 'delivery', 'program', 'project', 'portfolio', 'strategy',
  'corporate', 'partnerships', 'partnership', 'customer', 'customers', 'success', 'support', 'service', 'services',
  'experience', 'cx', 'cs', 'people', 'hr', 'human', 'resources', 'talent', 'recruiting', 'recruitment',
  'acquisition', 'learning', 'culture', 'legal', 'compliance', 'risk', 'privacy', 'policy', 'government',
  'affairs', 'public', 'relations', 'pr', 'supply', 'chain', 'procurement', 'logistics', 'manufacturing',
  'production', 'facilities', 'workplace', 'administration', 'admin', 'enterprise', 'commercial', 'consumer',
  'smb', 'market', 'markets', 'international', 'global', 'regional', 'india', 'emea', 'apac', 'americas',
  'europe', 'us', 'uk', 'north', 'south', 'america', 'asia', 'pacific', 'latin', 'remote', 'hybrid', 'digital',
  'ecommerce', 'payments', 'fintech', 'health', 'healthcare', 'life', 'sciences', 'media', 'entertainment',
  'gaming', 'education', 'nonprofit', 'retail', 'hospitality', 'energy', 'sustainability', 'safety', 'trust',
  'moderation', 'community', 'developer', 'developers', 'enablement', 'transformation', 'innovation', 'ventures',
  'mergers', 'acquisitions', 'client', 'clients', 'account', 'management', 'gtm', 'bdr', 'sdr', 'b2b', 'b2c',
]);

const IGNORED_EMAIL_DOMAINS = new Set([
  'example.com', 'example.org', 'example.net', 'email.com', 'domain.com', 'yourdomain.com', 'company.com', 'sentry.io',
  'wixpress.com', 'squarespace.com', 'shopify.com', 'wordpress.com', 'google.com', 'gmail.com', 'yahoo.com', 'outlook.com',
  'hotmail.com', 'icloud.com', 'github.com', 'cloudflare.com', 'w3.org', 'schema.org', 'godaddy.com', 'namecheap.com',
]);

const ROLE_FUNCTIONS = [
  // Note: bare "analyst" is intentionally not matched here — it would swallow
  // finance/product/business analysts before their own functions are checked.
  { key: 'data', label: 'data & analytics', roleRe: /\b(data|analytics|analysis|business intelligence|bi|machine learning|ml|ai|artificial intelligence|scientist|science|statistic)/i, titleRe: /\b(data|analytics|analyst|analysis|business intelligence|insights|machine learning|ml|ai|artificial intelligence|data science|scientist|bi)\b/i },
  { key: 'engineering', label: 'engineering', roleRe: /\b(engineer|engineering|developer|software|programmer|devops|sre|full[\s-]?stack|front[\s-]?end|back[\s-]?end|mobile|architect|qa|test|platform|infrastructure|security)\b/i, titleRe: /\b(engineer|engineering|technology|technical|software|development|platform|infrastructure|devops|security|architect|cto|cio)\b/i },
  { key: 'design', label: 'design', roleRe: /\b(designer|design|ux|ui|user experience|user interface|creative|brand)\b/i, titleRe: /\b(design|designer|ux|ui|creative|brand|user experience)\b/i },
  { key: 'product', label: 'product', roleRe: /\b(product manager|product management|product owner|product associate|product analyst|product)\b/i, titleRe: /\b(product|product management|cpo)\b/i },
  { key: 'marketing', label: 'marketing & growth', roleRe: /\b(marketing|growth|seo|content|social media|copywriter|communications|brand|demand gen|performance marketing)\b/i, titleRe: /\b(marketing|growth|brand|content|communications|seo|demand|cmo)\b/i },
  { key: 'sales', label: 'sales & revenue', roleRe: /\b(sales|business development|account executive|account manager|revenue|partnerships|bd)\b/i, titleRe: /\b(sales|revenue|business development|partnerships|account executive|cro)\b/i },
  { key: 'customer', label: 'customer success & support', roleRe: /\b(customer success|customer support|support|service|client|account|implementation|onboarding)\b/i, titleRe: /\b(customer success|customer support|support|client|service|implementation|onboarding)\b/i },
  { key: 'finance', label: 'finance & operations', roleRe: /\b(finance|financial|accountant|accounting|audit|tax|operations|ops|strategy|business analyst|payroll|procurement)\b/i, titleRe: /\b(finance|financial|accounting|controller|treasurer|cfo|operations|business operations|revenue operations|strategy)\b/i },
  { key: 'people', label: 'people & recruiting', roleRe: /\b(recruiter|recruiting|recruitment|talent|human resources|hr|people)\b/i, titleRe: /\b(people|talent|human resources|hr|recruiting|recruiter|hiring)\b/i },
];

export function detectFunction(jobTitle = '') {
  const t = String(jobTitle);
  return ROLE_FUNCTIONS.find((f) => f.roleRe.test(t)) || null;
}

// ---------------------------------------------------------------------------
// Names, titles & emails
// ---------------------------------------------------------------------------

export function normalizeAscii(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[øØ]/g, 'o')
    .replace(/[æÆ]/g, 'ae')
    .replace(/[ß]/g, 'ss')
    .toLowerCase();
}

function cleanText(value) {
  return String(value || '').replace(/\u00a0/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

function decodeJsString(value) {
  try {
    return JSON.parse(`"${String(value).replace(/"/g, '\\"')}"`);
  } catch {
    return String(value || '')
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/\\n/g, ' ')
      .replace(/\\"/g, '"');
  }
}

export function looksLikePersonName(value) {
  let name = cleanText(value).replace(/^[•·*–—|,\s]+|[•·*–—|,\s]+$/g, '');
  if (!name || name.length < 3 || name.length > 48) return false;
  if (/[@\d]|https?:|www\.|\/|\\|\(|\)|\[|\]|:/.test(name)) return false;
  // Drop a post-nominal suffix: "Jane Doe, PhD"
  name = name.replace(/,\s*(ph\.?d\.?|mba|md|cpa|pe|pmp|jr\.?|sr\.?|ii|iii|iv)$/i, '').trim();
  name = name.replace(/\s+(jr\.?|sr\.?|ii|iii|iv)$/i, '').trim();
  if (name.includes(',')) return false;
  const words = name.split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  if (words.every((w) => w === w.toUpperCase()) && name.length > 3) {
    // "JANE DOE" heading — allow, will be title-cased later.
  }
  for (const raw of words) {
    const word = raw.replace(/[.'’]$/, '');
    if (!word) return false;
    // Reject abbreviations like "Cco." while allowing single-letter middle initials.
    if (/\.$/.test(raw) && raw.length > 2) return false;
    if (NAME_PARTICLES.has(word.toLowerCase())) continue;
    if (BAD_NAME_WORDS.has(word.toLowerCase().replace(/[.'’]/g, ''))) return false;
    if (!NAME_TOKEN_RE.test(raw)) return false;
  }
  // At least two non-particle name words.
  if (words.filter((w) => !NAME_PARTICLES.has(w.toLowerCase())).length < 2) return false;
  return true;
}

export function tidyPersonName(value) {
  let name = cleanText(value)
    .replace(/^[•·*–—|,\s]+|[•·*–—|,\s]+$/g, '')
    .replace(/,\s*(ph\.?d\.?|mba|md|cpa|pe|pmp)$/i, '')
    .replace(/\s+(jr\.?|sr\.?|ii|iii|iv)$/i, '')
    .trim();
  if (!name) return '';
  const lower = name.toLowerCase();
  if (name === name.toUpperCase() || name === lower) {
    // ALL-CAPS ("JANE DOE") or all-lowercase ("rohan mehta") names get title-cased.
    name = lower.replace(/(^|[\s'’-])([a-zà-öø-ÿ])/g, (m, p, c) => p + c.toUpperCase());
    name = name
      .split(/\s+/)
      .map((w, i) => (i > 0 && NAME_PARTICLES.has(w.toLowerCase()) ? w.toLowerCase() : w))
      .join(' ');
  }
  // Normalize ALL-CAPS words (e.g. "MAYA SHARMA" pasted in a mixed line).
  name = name
    .split(/\s+/)
    .map((w) => (w.length > 1 && w === w.toUpperCase() && /^[A-ZÀ-Þ.'’-]+$/.test(w) ? w[0] + w.slice(1).toLowerCase() : w))
    .join(' ');
  return name.slice(0, 60);
}

function cleanTitle(value) {
  let t = cleanText(value)
    .replace(/^[|•·*–—,:;\s]+|[|•·*–—,:;\s]+$/g, '')
    .replace(/\s+LinkedIn(?:\s+.*)?$/i, '')
    .replace(/\s+(?:on|via)\s+LinkedIn\b.*$/i, '');
  t = t.replace(/^(?:is|as|the)\s+/i, '');
  // Drop trailing call-to-action words that sit next to the title in team cards
  // ("Talent Partner Email Rohan", "Head of Data View profile") and customer-story
  // cards ("Head of Data Read story", "VP of Engineering Watch video").
  t = t.replace(/\s+(?:e-?mail|contact|linkedin|view profile|view|read bio|read more|read (?:the |their |full |customer )?story|read case study|watch (?:the )?video|watch story|view story|read review|g2 review|connect|follow|message|learn more|see profile|schedule a call)\b.*$/i, '');
  // Drop a publication date that sometimes trails a bio line ("CEO January 2026").
  t = t.replace(/\s+(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{4}\s*$/i, '');
  if (t.length > 90) t = t.slice(0, 90).replace(/\s+\S*$/, '');
  return t.trim().replace(/[,/&–—-]+$/, '').trim();
}

export function isRoleTitle(value) {
  const t = cleanTitle(value);
  if (!t || t.length < 2 || t.length > 92) return false;
  if (!TITLE_WORD_RE.test(t)) return false;
  if (/[@]|https?:|www\./i.test(t)) return false;
  // Long prose is likely a sentence, not a title.
  if (t.split(/\s+/).length > 12) return false;
  // A title cannot end on a dangling connector ("Head of", "Founder at").
  if (/\b(?:of|at|and|for|with|to|the|a|an|in|on|by|or|former|ex)$/i.test(t)) return false;
  // Bare one-word roles like "VP" are usually fragments or department names.
  if (/^(vp|svp|evp|director|manager|lead|head|partner|chairman|president)$/i.test(t)) return false;
  // Former staff, advisors and investors are not the people doing the hiring.
  if (/^(former|ex[\s-]|advisor|investor|board\s+(?:member|advisor)|alumni)\b/i.test(t)) return false;
  // "Founder of Ping" / "Partner at Y Combinator" describe someone else's company
  // (investor or testimonial sections), not a staff member here.
  if (/^(co-?founder|founder|partner|advisor|investor|ceo|cto|coo|cro|cmo|cpo)\s+(?:of|at)\b/i.test(t)) return false;
  // Combined C-suite titles that name another company: "Founder & CEO of Raycast",
  // "CTO and Co-Founder of Inngest". (VP of Engineering / President of Sales stay valid.)
  if (/^(?:co-?founder|founder|ceo|cto|coo|cro|cmo|cpo)(?:\s*(?:&|and|,)\s*(?:co-?founder|founder|ceo|cto|coo|cro|cmo|cpo))*\s+(?:of|at)\b/i.test(t)) return false;
  // "CEO, Vercel" / "Player Support Lead, SYBO" — a comma suffix that is not a
  // department or region names the author's own employer in a testimonial.
  const commaIdx = t.lastIndexOf(',');
  if (commaIdx > 0) {
    const tail = t.slice(commaIdx + 1).trim();
    if (tail && /^\p{Lu}/u.test(tail)) {
      const words = normalizeAscii(tail).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
      if (words.length && !words.every((w) => COMMA_SUFFIX_DEPARTMENTS.has(w))) return false;
    }
  }
  // "Director at Alibaba" / "VP of Product at Cursor" are investors, customers or
  // testimonials on the page — not staff at this company.
  if (/\s+at\s+(?:the\s+)?\p{Lu}/u.test(t)) return false;
  // Avoid department labels that happen to contain a title word.
  if (/^(head of|director of|manager of|lead of)$/i.test(t)) return false;
  return true;
}

function stripTitleExtras(title) {
  return cleanTitle(title);
}

// Some team cards render the company name right after the role
// ("Chief Executive Officer Chargebee"). Strip a trailing company/domain name
// when what remains is still a valid role.
function stripCompanySuffix(title, company, domain) {
  let t = cleanTitle(title);
  const base = String(domain || '').split('.')[0].replace(/[-_]+/g, ' ');
  const names = [company, base]
    .map((n) => String(n || '').trim())
    .filter((n) => n.length >= 3 && n.toLowerCase() !== 'company');
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\s+(?:at\\s+|@\\s*)?${escaped}$`, 'i');
    if (!re.test(t)) continue;
    const shorter = cleanTitle(t.replace(re, ''));
    if (isRoleTitle(shorter)) t = shorter;
  }
  return t;
}

function titlePatternInText(text) {
  const match = TITLE_WORD_RE.exec(text);
  return match ? match.index : -1;
}

function normalizeKey(name) {
  return normalizeAscii(tidyPersonName(name)).replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ').trim();
}

function nameParts(name) {
  const clean = normalizeAscii(tidyPersonName(name)).replace(/[^a-z\s'-]/g, '').trim();
  const parts = clean.split(/[\s'-]+/).filter(Boolean);
  if (!parts.length) return null;
  const particles = new Set([...NAME_PARTICLES].map((p) => normalizeAscii(p)));
  const meaningful = parts.filter((p) => !particles.has(p));
  const first = meaningful[0] || parts[0];
  const last = meaningful.length > 1 ? meaningful[meaningful.length - 1] : '';
  return { first, last, parts, meaningful };
}

function emailVariantsForName(name) {
  const np = nameParts(name);
  if (!np || !np.last) return np ? [{ pattern: 'first', local: np.first }] : [];
  const { first, last } = np;
  const f = first[0];
  const l = last[0];
  const map = {
    'first.last': `${first}.${last}`,
    'first_last': `${first}_${last}`,
    'first-last': `${first}-${last}`,
    firstlast: `${first}${last}`,
    'f.last': `${f}.${last}`,
    flast: `${f}${last}`,
    'first.l': `${first}.${l}`,
    firstl: `${first}${l}`,
    'last.first': `${last}.${first}`,
    lastfirst: `${last}${first}`,
    first: first,
    last: last,
  };
  return Object.entries(map).map(([pattern, local]) => ({ pattern, local }));
}

export function isGenericEmail(email) {
  const local = String(email || '').split('@')[0].toLowerCase().replace(/[+].*$/, '');
  if (GENERIC_LOCAL_PARTS.has(local)) return true;
  if (/^(info|hello|contact|support|sales|careers|jobs|team|admin|press|media|hr|people|talent|recruit|billing|legal|privacy|office|enquir|inquir|marketing|partner|security|abuse|postmaster|webmaster|no-?reply|notifications?)/.test(local) && local.length <= 22) return true;
  return false;
}

function isLikelyEmail(email, site) {
  const e = String(email || '').trim().toLowerCase().replace(/^mailto:/, '').split('?')[0];
  if (!/^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(e)) return false;
  if (/\.(png|jpe?g|gif|webp|svg|css|js|woff2?|ico|pdf)$/i.test(e)) return false;
  if (/(?:^|[-_.])(favicon|sprite|logo|icon|image|img|retina|@\d+x)/i.test(e.split('@')[0])) return false;
  const domain = e.split('@')[1];
  if (IGNORED_EMAIL_DOMAINS.has(siteDomain(domain))) return false;
  if (site && !sameSite(domain, site)) return false;
  return e;
}

// ---------------------------------------------------------------------------
// HTML parsing
// ---------------------------------------------------------------------------

// Customer stories, testimonials and review cards name real people — but they
// are customers of the company, not its staff. These markers (from common
// marketing-site markup, e.g. "rc-casestudy", "cs-tabs-content", "stories-card",
// "testimonial") let us skip those blocks before extracting names and titles.
const TESTIMONIAL_ATTR_RE = /(?:case[-_ ]?stud(?:y|ies)|testimonial|success[-_ ]?stor(?:y|ies)|customer[-_ ]?stor(?:y|ies)|customer[-_ ]?logo|customer[-_ ]?info|cs[-_ ]?tabs|stories|story[-_ ]?card|story[-_ ]?block|review[-_ ]?card|reviews?[-_ ]?(?:card|slider|section|list)|trusted[-_ ]?by|wall[-_ ]?of[-_ ]?love|quote[-_ ]?card)/i;
const TESTIMONIAL_ATTRS = ['class', 'id', 'aria-label', 'data-testid', 'data-test', 'data-section', 'data-component', 'data-block'];
const STORY_CTA_RE = /\b(?:read|watch|view|see|play)\s+(?:the\s+|their\s+|his\s+|her\s+|full\s+|customer\s+|video\s+)?(?:story|case\s*stud(?:y|ies)|video|review|testimonial)\b/i;
const STORY_TEXT_RE = /\b(?:case stud(?:y|ies)|customer stor(?:y|ies)|success stor(?:y|ies)|read (?:the |their |full |customer )?story|read case study|watch (?:the )?video)\b/i;
const STORY_HREF_RE = /(?:^|\/)(?:customers?|case[-_]?stud(?:y|ies)|customer[-_]?stor(?:y|ies)|success[-_]?stor(?:y|ies)|stories|testimonials?)(?:\/|$|\?)/i;

function isStoryHref(href) {
  const raw = String(href || '').trim();
  if (!raw || /^(?:mailto|tel|javascript):/i.test(raw)) return false;
  try {
    return STORY_HREF_RE.test(new URL(raw, 'https://example.invalid').pathname);
  } catch {
    return false;
  }
}

function isTestimonialNode($, el) {
  const node = $(el);
  return TESTIMONIAL_ATTRS.some((attr) => TESTIMONIAL_ATTR_RE.test(node.attr(attr) || ''));
}

function hasTestimonialContext($, el, maxDepth = 8) {
  let cur = $(el);
  for (let i = 0; i < maxDepth && cur.length; i += 1) {
    if (isTestimonialNode($, cur)) return true;
    if (String(cur.get(0).tagName || '').toLowerCase() === 'a' && isStoryHref(cur.attr('href'))) return true;
    cur = cur.parent();
  }
  const anchor = $(el).closest('a[href]');
  if (anchor.length && isStoryHref(anchor.attr('href'))) return true;
  return false;
}

function stripTestimonialBlocks($) {
  $('[class], [id], [aria-label], [data-testid], [data-test], [data-section], [data-component], [data-block]').each((_, el) => {
    if (isTestimonialNode($, el)) $(el).remove();
  });
  // Cards wrapped in a link to /customers/… or /case-study/… are customer stories.
  $('a[href]').each((_, el) => {
    if (isStoryHref($(el).attr('href'))) $(el).remove();
  });
}

function cardHasStoryCue($, el) {
  const text = elementText(el);
  if (STORY_TEXT_RE.test(text)) return true;
  let found = false;
  $(el).find('a[href]').each((_, a) => {
    const href = $(a).attr('href') || '';
    const linkText = cleanText($(a).text());
    if (isStoryHref(href) || STORY_CTA_RE.test(linkText)) found = true;
  });
  return found;
}

const BLOCK_TAGS = new Set([
  'p', 'div', 'li', 'ul', 'ol', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figcaption', 'figure',
  'tr', 'td', 'th', 'table', 'dd', 'dt', 'dl', 'address', 'blockquote', 'header', 'footer', 'nav', 'main', 'aside',
  'form', 'fieldset', 'details', 'summary',
]);
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'canvas', 'select']);

// Render a DOM node to text. A space is inserted between sibling nodes so
// adjacent inline tags (<span>Name</span><span>Title</span>) do not fuse into
// "NameTitle", while block tags also produce line breaks for line-pair parsing.
function renderDomText(node, { lineBreaks = true } = {}) {
  if (!node) return '';
  if (node.type === 'text') return String(node.data || '').replace(/\u00a0/g, ' ');
  if (node.type !== 'tag' && node.type !== 'root') return '';
  const tag = String(node.name || '').toLowerCase();
  if (SKIP_TAGS.has(tag)) return '';
  if (tag === 'br') return '\n';
  const parts = [];
  for (const child of node.children || []) {
    if (child.type === 'text') {
      const t = String(child.data || '').replace(/\u00a0/g, ' ');
      if (t.trim()) parts.push(t);
      else if (t) parts.push(' ');
    } else {
      const rendered = renderDomText(child, { lineBreaks });
      if (rendered) parts.push(rendered);
    }
  }
  const joined = parts.join(' ');
  if (lineBreaks && BLOCK_TAGS.has(tag)) return `\n${joined}\n`;
  return joined;
}

function pageTextLines($, html) {
  const $full = cheerio.load(String(html || ''));
  $full('script, style, noscript, svg, template, iframe, header, footer, nav').remove();
  stripTestimonialBlocks($full);
  const body = $full('body').get(0) || $full.root().get(0);
  const raw = renderDomText(body, { lineBreaks: true });
  return raw.split(/\n+/).map(cleanText).filter(Boolean);
}

function elementText(el) {
  return cleanText(renderDomText(el, { lineBreaks: false }));
}

// How many separate role cues a string carries. A real single title has one
// ("Head of Data") or two ("Founder & CEO", "Talent Partner"); a container that
// swallowed two team cards has three or more
// ("Head of Analytics Rohan Mehta Talent Partner").
function titleCueCount(value) {
  const re = new RegExp(TITLE_WORD_RE.source, 'gi');
  return (String(value || '').match(re) || []).length;
}

function addPerson(store, { name, title, sourceUrl, linkedin = '', evidence = '' }) {
  const cleanName = tidyPersonName(name);
  const cleanTitleValue = stripTitleExtras(title);
  if (!looksLikePersonName(cleanName)) return null;
  if (!isRoleTitle(cleanTitleValue) && !/^(founder|co-founder|cofounder)$/i.test(cleanTitleValue)) return null;
  const key = normalizeKey(cleanName);
  if (!key) return null;
  const existing = store.get(key);
  if (existing) {
    // Prefer a more descriptive title and keep evidence — but never let a title
    // scraped from a multi-person container overwrite a clean one.
    const newCues = titleCueCount(cleanTitleValue);
    if (cleanTitleValue.length > existing.title.length && isRoleTitle(cleanTitleValue) && (newCues <= 2 || newCues <= titleCueCount(existing.title))) {
      existing.title = cleanTitleValue;
    }
    if (sourceUrl && !existing.evidence.includes(sourceUrl)) existing.evidence += `; ${sourceUrl}`;
    if (linkedin && !existing.linkedin_url) existing.linkedin_url = linkedin;
    return existing;
  }
  const person = {
    name: cleanName,
    title: cleanTitleValue,
    source_url: sourceUrl || '',
    linkedin_url: linkedin || '',
    evidence: evidence || `Listed on ${sourceUrl || 'company website'}`,
  };
  store.set(key, person);
  return person;
}

function parseTokensInLine(store, line, sourceUrl, linkedin = '', evidence = '') {
  const text = cleanText(line);
  if (!text || text.length > 130) return;
  if (STORY_TEXT_RE.test(text) || STORY_CTA_RE.test(text)) return;
  if (!TITLE_WORD_RE.test(text) && !/^(founder|co-founder|cofounder)$/i.test(text)) return;

  // Pattern: Name (Title)
  const paren = text.match(/^(.{2,55}?)\s*\(([^()]{2,70})\)\s*$/);
  if (paren && looksLikePersonName(paren[1]) && isRoleTitle(paren[2])) {
    addPerson(store, { name: paren[1], title: paren[2], sourceUrl, linkedin, evidence: evidence || 'team page' });
    return;
  }

  // Pattern: Name — Title / Name | Title / Name – Title / Name, Title
  const delimiters = [/\s+[—–|]\s+/, /\s+-\s+/, /,\s+/];
  for (const re of delimiters) {
    const idx = text.search(re);
    if (idx < 0) continue;
    const left = text.slice(0, idx).trim();
    const right = text.slice(idx).replace(re, ' ').trim();
    if (looksLikePersonName(left) && isRoleTitle(right)) {
      addPerson(store, { name: left, title: right, sourceUrl, linkedin, evidence: evidence || 'team page' });
      return;
    }
    if (looksLikePersonName(right) && isRoleTitle(left)) {
      addPerson(store, { name: right, title: left, sourceUrl, linkedin, evidence: evidence || 'team page' });
      return;
    }
  }

  // Pattern: "Name Title" (no delimiter — common on visual cards).
  const idx = titlePatternInText(text);
  if (idx > 0) {
    const prefix = text.slice(0, idx).trim();
    const title = text.slice(idx).trim();
    if (looksLikePersonName(prefix) && isRoleTitle(title)) {
      addPerson(store, { name: prefix, title, sourceUrl, linkedin, evidence: evidence || 'team page' });
      return;
    }
  }

  // Pattern: "Title Name" e.g. "Co-founder and CEO | Jane Doe" (already covered) or "Founder Jane Doe".
  if (idx === 0) {
    const words = text.split(/\s+/);
    // Try the last 2–4 words as a name.
    for (let start = 1; start <= Math.min(4, words.length - 2); start += 1) {
      const title = words.slice(0, start).join(' ');
      const name = words.slice(start).join(' ');
      // Never split in the middle of the title: "SVP, BizOps & Strategy
      // Niranjan Chavan" must not become title "SVP, BizOps" / name "Strategy
      // Niranjan Chavan". A split right after "&", "of", "and", … is wrong.
      if (/(?:^|\s)(?:&|and|of|at|for|with|to|the|a|an|in|on|by|or|former|ex)$/i.test(title)) continue;
      if (looksLikePersonName(name) && isRoleTitle(title)) {
        addPerson(store, { name, title, sourceUrl, linkedin, evidence: evidence || 'team page' });
        return;
      }
    }
  }
}

function extractFromJsonLd($, store, sourceUrl) {
  $('script[type="application/ld+json"]').each((_, el) => {
    let data;
    try {
      data = JSON.parse($(el).contents().text());
    } catch {
      return;
    }
    const visit = (node, parentKey = '') => {
      if (!node) return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item, parentKey);
        return;
      }
      if (typeof node !== 'object') return;
      const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
      const isPerson = types.includes('Person');
      if (isPerson && typeof node.name === 'string') {
        let title = node.jobTitle || '';
        if (!title && (parentKey === 'founder' || parentKey === 'founders')) title = 'Founder';
        if (!title && (parentKey === 'employee' || parentKey === 'employees')) title = '';
        if (isRoleTitle(title)) {
          const linkedin = Array.isArray(node.sameAs)
            ? node.sameAs.find((u) => /linkedin\.com\/in\//i.test(String(u))) || ''
            : /linkedin\.com\/in\//i.test(String(node.sameAs || '')) ? node.sameAs : (node.url && /linkedin\.com\/in\//.test(node.url) ? node.url : '');
          addPerson(store, { name: node.name, title, sourceUrl, linkedin, evidence: 'Structured data on company site' });
        }
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'name' || key === 'jobTitle' || key === 'sameAs' || key === 'url') continue;
        if (value && typeof value === 'object') visit(value, key);
      }
    };
    visit(data);
  });
}

// Keys whose values are lists of non-staff people (webinar speakers, customer
// testimonials, guest authors) and must not be mined as team members.
const EMBEDDED_SKIP_KEYS = new Set([
  'speakers', 'speaker', 'presenters', 'presenter', 'hosts', 'host', 'panelists', 'guests', 'judges', 'jury',
  'testimonials', 'testimonial', 'reviews', 'review', 'customers', 'customerstories', 'stories', 'successstories',
  'casestudies', 'casestudy', 'webinars', 'webinar', 'events', 'event', 'panel', 'sessions', 'posts', 'authors',
]);

function findMatchingBracket(text, openIdx) {
  const open = text[openIdx];
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  let inString = false;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// Is position `idx` inside an array such as "speakers": [...] in raw JS/JSON?
function insideKeyedArray(text, idx, keys) {
  const before = text.slice(Math.max(0, idx - 6000), idx);
  let latest = -1;
  let latestKey = '';
  for (const key of keys) {
    const re = new RegExp(`"${key}"\\s*:\\s*\\[`, 'gi');
    let m;
    while ((m = re.exec(before))) {
      const keyEnd = m.index + m[0].length - 1;
      if (keyEnd > latest) { latest = keyEnd; latestKey = key; }
    }
  }
  if (latest < 0) return false;
  const absoluteOpen = Math.max(0, idx - 6000) + latest;
  const close = findMatchingBracket(text, absoluteOpen);
  return close < 0 || close >= idx;
}

function extractFromEmbeddedData(html, $, store, sourceUrl) {
  const raw = String(html || '');
  // 1) Properly parse JSON script blocks (Next.js data, site configs) and walk
  //    them, skipping event/testimonial/speaker sections. These are the most
  //    common source of "people" who are actually guests or customers.
  const handledRanges = [];
  $('script').each((_, el) => {
    const type = String($(el).attr('type') || '').toLowerCase();
    if (!/json/i.test(type)) return;
    const content = $(el).contents().text() || '';
    const trimmed = content.trim();
    if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return;
    let data;
    try {
      data = JSON.parse(trimmed);
    } catch {
      return;
    }
    handledRanges.push(trimmed);
    const visit = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      const title = node.title || node.jobTitle || node.role || node.position;
      if (!node['@type'] && typeof node.name === 'string' && typeof title === 'string') {
        if (looksLikePersonName(node.name) && isRoleTitle(title)) {
          addPerson(store, { name: node.name, title, sourceUrl, evidence: 'Team data embedded on company site' });
        }
      }
      for (const [key, value] of Object.entries(node)) {
        if (EMBEDDED_SKIP_KEYS.has(key.toLowerCase())) continue;
        if (value && typeof value === 'object') visit(value);
      }
    };
    visit(data);
  });

  // 2) Regex fallback for name/title pairs embedded in non-JSON scripts or
  //    attributes. Skip parsed JSON blocks and speaker/testimonial arrays.
  let text = raw;
  for (const content of handledRanges) text = text.replace(content, '');
  const decoded = text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\n/g, ' ')
    .replace(/\\"/g, '"');
  const patterns = [
    /"name"\s*:\s*"([^"<>]{2,60})"\s*,\s*"title"\s*:\s*"([^"<>]{2,85})"/g,
    /"title"\s*:\s*"([^"<>]{2,85})"\s*,\s*"name"\s*:\s*"([^"<>]{2,60})"/g,
  ];
  const skipKeys = [...EMBEDDED_SKIP_KEYS];
  for (let p = 0; p < patterns.length; p += 1) {
    for (const match of decoded.matchAll(patterns[p])) {
      const name = p === 0 ? match[1] : match[2];
      const title = p === 0 ? match[2] : match[1];
      if (!looksLikePersonName(name)) continue;
      if (!isRoleTitle(title)) continue;
      if (insideKeyedArray(decoded, match.index || 0, skipKeys)) continue;
      addPerson(store, { name, title, sourceUrl, evidence: 'Team data embedded on company site' });
    }
  }
}

function extractFromCards($, store, sourceUrl) {
  const selector = 'figure, figcaption, li, article, p, h2, h3, h4, h5, [class*="team"], [class*="member"], [class*="person"], [class*="staff"], [class*="leader"], [class*="profile"], [class*="card"], [class*="bio"], [class*="people"], div, section';
  const candidates = [];
  $(selector).each((_, el) => {
    const node = $(el);
    const text = elementText(el);
    if (text.length < 7 || text.length > 190) return;
    if (!TITLE_WORD_RE.test(text)) return;
    if (hasTestimonialContext($, el) || cardHasStoryCue($, el)) return;
    // A container spanning several team members (two or more headings) is a
    // list, not a card. Parsing it would glue one person's title onto another.
    if (node.find('h1, h2, h3, h4, h5, h6').length > 1) return;
    candidates.push({ el, text, len: text.length });
  });
  candidates.sort((a, b) => a.len - b.len);
  for (const { el, text } of candidates.slice(0, 250)) {
    let linkedin = '';
    const links = $(el).find('a[href*="linkedin.com/in/"]');
    if (links.length) linkedin = links.first().attr('href') || '';
    if (!linkedin) {
      const parentLink = $(el).closest('a[href*="linkedin.com/in/"]');
      if (parentLink.length) linkedin = parentLink.attr('href') || '';
    }
    parseTokensInLine(store, text, sourceUrl, linkedin, 'Team page on company website');
  }
}

function extractFromLines(lines, store, sourceUrl) {
  for (let i = 0; i < lines.length; i += 1) {
    parseTokensInLine(store, lines[i], sourceUrl, '', 'Company website page');
  }
  // Team lists come in two layouts: Name then Title (most common) or Title then
  // Name (some cards), and one page can mix both. Walk the lines once and mark
  // paired lines as consumed: without that, ("Ananya Rao", "Head of Analytics",
  // "Rohan Mehta", "Talent Partner") also pairs "Head of Analytics" with
  // "Rohan Mehta" and gives Rohan the wrong title.
  const used = new Array(lines.length).fill(false);
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (used[i]) continue;
    const a = lines[i];
    const b = lines[i + 1];
    if (used[i + 1]) continue;
    if (isRoleTitle(b) && looksLikePersonName(a)) {
      addPerson(store, { name: a, title: b, sourceUrl, evidence: 'Company website page' });
      used[i] = true;
      used[i + 1] = true;
    } else if (isRoleTitle(a) && looksLikePersonName(b)) {
      addPerson(store, { name: b, title: a, sourceUrl, evidence: 'Company website page' });
      used[i] = true;
      used[i + 1] = true;
    }
  }
}

function extractFromProse(lines, store, sourceUrl) {
  const text = lines.join(' ');
  // "Jane Doe (Head of Engineering)"
  const parenRe = /(\p{Lu}[\p{L}\p{M}'’.-]+(?:\s+(?:\p{Lu}[\p{L}\p{M}'’.-]+|van|von|de|der|da|del|la|le)){1,3})[^.!?()]{0,55}?\(([^()]{2,60})\)/gu;
  for (const match of text.matchAll(parenRe)) {
    const name = match[1];
    const title = match[2];
    if (looksLikePersonName(name) && isRoleTitle(title)) {
      addPerson(store, { name, title, sourceUrl, evidence: 'Company website page' });
    }
  }
  // "Jane Doe is the CEO / serves as Head of Engineering"
  const sentenceRe = /(\p{Lu}[\p{L}\p{M}'’.-]+(?:\s+(?:\p{Lu}[\p{L}\p{M}'’.-]+|van|von|de|der|da|del|la|le)){1,3})\s+(?:is|serves as|works as|was appointed as)\s+(?:the\s+)?([A-Z][^.;!?]{1,75})/gu;
  for (const match of text.matchAll(sentenceRe)) {
    const name = match[1];
    const rawTitle = match[2].split(',')[0].split(/\s+at\s+/)[0];
    const title = cleanTitle(rawTitle);
    if (looksLikePersonName(name) && isRoleTitle(title)) {
      addPerson(store, { name, title, sourceUrl, evidence: 'Company website page' });
    }
  }
}

function extractEmails($, html, site) {
  const emails = new Set();
  const add = (value) => {
    const cleaned = String(value || '').trim().toLowerCase().replace(/^mailto:/, '').split('?')[0];
    const valid = isLikelyEmail(cleaned, site);
    if (valid) emails.add(valid);
  };
  $('a[href^="mailto:" i]').each((_, el) => {
    add($(el).attr('href'));
    const text = cleanText($(el).text());
    if (text.includes('@')) add(text);
  });
  // Replace tags with spaces before scanning text so adjacent elements do not
  // fuse into a fake address ("Head of Analytics" + "ananya@..." -> "analyticsananya@...").
  // Strip script/style/template blocks: embedded JSON is handled by the decoded raw scan below.
  const visible = cheerio.load(String(html || ''));
  visible('script, style, noscript, template').remove();
  const bodyText = (visible('body').html() || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&');
  for (const m of bodyText.matchAll(/[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) add(m[0]);
  // Emails in JSON-LD / embedded data / attributes (including escaped variants).
  // Decode all \uXXXX escapes first so \u0040 becomes @ and a leading \u003e ("")
  // is not glued onto the address as "u003esupport@…".
  const raw = String(html || '')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\@/g, '@');
  for (const m of raw.matchAll(/[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) add(m[0]);
  return [...emails];
}

export function parsePageForContacts(html, pageUrl, siteDomainValue = '') {
  const $ = cheerio.load(String(html || ''));
  const host = (() => { try { return new URL(pageUrl).hostname; } catch { return ''; } })();
  const site = siteDomainValue || siteDomain(host);
  const people = new Map();
  extractFromJsonLd($, people, pageUrl);
  extractFromEmbeddedData(html, $, people, pageUrl);
  const lines = pageTextLines($, html);
  extractFromCards($, people, pageUrl);
  extractFromLines(lines, people, pageUrl);
  extractFromProse(lines, people, pageUrl);
  const emails = extractEmails($, html, site);
  const links = [];
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const text = cleanText($(el).text()).slice(0, 80);
    if (href) links.push({ href, text, rel: $(el).attr('rel') || '' });
  });
  return { people: [...people.values()], emails, links, lines };
}

// ---------------------------------------------------------------------------
// Relevance scoring
// ---------------------------------------------------------------------------

function seniorityScore(title) {
  const t = String(title || '').toLowerCase();
  if (/\b(founder|co[\s-]?founder|ceo|cto|coo|cro|cmo|cpo|ciso|cio|chief|president|owner|managing partner)\b/.test(t)) return 9;
  if (/\b((?:senior|executive)\s+vice president|svp|evp|vice president|vp|head of|director)\b/.test(t)) return 8;
  if (/\b(manager|lead|principal|partner)\b/.test(t)) return 5;
  if (/\b(talent|recruiter|recruiting|hiring|people)\b/.test(t)) return 4;
  return 2;
}

export function scoreContactForJob(job, person, emailInfo) {
  const fn = detectFunction(job?.title || '');
  const title = String(person.title || '');
  const lower = title.toLowerCase();
  let score = 38;
  const reasons = [];

  if (fn) {
    if (fn.titleRe.test(title)) {
      score += 28;
      reasons.push(`Works in ${fn.label} — the function this ${job.title} role sits in`);
    } else if (/\b(founder|co[\s-]?founder|ceo|coo|president|managing director|chief people|head of talent|talent|recruiter|recruiting|people|hiring)\b/i.test(title)) {
      score += 16;
      reasons.push('Senior decision-maker or hiring contact at the company');
    } else if (/\b(cto|cio|chief technology|engineering|technology)\b/i.test(title) && fn.key === 'data') {
      score += 14;
      reasons.push('Leads technology, which usually owns data roles');
    } else {
      score += 6;
    }
  } else if (/\b(founder|co[\s-]?founder|ceo|cto|coo|head of|director|(?:svp|evp|vp)|chief|talent|recruiter|people|hiring)\b/i.test(title)) {
    score += 18;
    reasons.push('Senior decision-maker or hiring contact');
  }

  score += seniorityScore(title);

  if (emailInfo) {
    if (emailInfo.email_type === 'public' && emailInfo.email_confirmed) {
      score += 12;
      reasons.push('Work email is publicly listed on the company site');
    } else if (emailInfo.email_type === 'pattern') {
      score += 4;
    } else if (emailInfo.email_type === 'generic') {
      score -= 12;
    }
  }

  if (emailInfo && emailInfo.email_confirmed === 0 && emailInfo.email_type === 'pattern') {
    reasons.push(`Email inferred from ${emailInfo.pattern_basis || 'the company pattern'} — verify before sending`);
  } else if (emailInfo && !emailInfo.email) {
    reasons.push('No public email found yet — use LinkedIn or the company site to find one');
  }

  if (person.evidence && /team data embedded/i.test(person.evidence)) {
    score -= 2;
  }
  score = Math.max(5, Math.min(99, Math.round(score)));
  return { score, rationale: reasons.slice(0, 3).join(' · ') };
}

// ---------------------------------------------------------------------------
// Email pattern resolution
// ---------------------------------------------------------------------------

function localMatchesPerson(email, person) {
  const local = String(email).split('@')[0].toLowerCase();
  const variants = emailVariantsForName(person.name);
  return variants.filter((v) => v.local === local).map((v) => v.pattern);
}

function resolveEmails(people, publicEmails) {
  const personalEmails = publicEmails.filter((e) => !isGenericEmail(e));
  const genericEmails = publicEmails.filter((e) => isGenericEmail(e));
  const byPerson = new Map();
  const observedPatterns = new Map(); // pattern -> Set(personKey)
  const matchedEmails = new Set();

  for (const person of people) {
    const key = normalizeKey(person.name);
    for (const email of personalEmails) {
      const patterns = localMatchesPerson(email, person);
      if (patterns.length) {
        // Prefer the most specific (longest) pattern when a name yields ambiguous matches.
        patterns.sort((a, b) => b.length - a.length);
        const pattern = patterns[0];
        byPerson.set(key, { email, email_type: 'public', email_confirmed: 1, email_confidence: 'high', matched_email_pattern: pattern });
        matchedEmails.add(email);
        if (!observedPatterns.has(pattern)) observedPatterns.set(pattern, new Set());
        observedPatterns.get(pattern).add(key);
        break;
      }
    }
  }

  // Dominant pattern from publicly listed named staff.
  let bestPattern = '';
  let bestCount = 0;
  let patternTotal = 0;
  let totalExamples = 0;
  for (const [pattern, set] of observedPatterns.entries()) {
    patternTotal += 1;
    totalExamples += set.size;
    if (set.size > bestCount) {
      bestCount = set.size;
      bestPattern = pattern;
    }
  }

  for (const person of people) {
    const key = normalizeKey(person.name);
    if (byPerson.has(key)) {
      const existing = byPerson.get(key);
      existing.pattern_basis = `observed public pattern (${bestPattern || existing.matched_email_pattern})`;
      continue;
    }
    if (bestPattern && bestCount >= 1) {
      const variant = emailVariantsForName(person.name).find((v) => v.pattern === bestPattern);
      if (variant) {
        const domain = personalEmails.find((e) => matchedEmails.has(e))?.split('@')[1] || publicEmails[0]?.split('@')[1];
        if (domain) {
          const email = `${variant.local}@${domain}`;
          byPerson.set(key, {
            email,
            email_type: 'pattern',
            email_confirmed: 0,
            email_confidence: bestCount >= 2 ? 'high' : 'medium',
            matched_email_pattern: bestPattern,
            pattern_examples: bestCount,
            pattern_basis: `${bestCount} public ${bestCount === 1 ? 'address' : 'addresses'} matching the “${bestPattern}” pattern`,
          });
        }
      }
    } else {
      byPerson.set(key, { email: null, email_type: 'none', email_confirmed: 0, email_confidence: 'none' });
    }
  }

  return { byPerson, genericEmails, personalEmails, bestPattern, bestCount, totalExamples };
}

function rankedGenericEmails(genericEmails) {
  const preferred = ['careers', 'jobs', 'talent', 'recruiting', 'recruitment', 'people', 'hr', 'hello', 'hi', 'info', 'contact', 'team', 'support'];
  // Only inboxes a candidate could reasonably write to. Never surface security@,
  // privacy@, press@, no-reply@ etc. — those are not hiring contacts.
  const useful = genericEmails.filter((email) => {
    const local = email.split('@')[0].toLowerCase().replace(/[+].*$/, '');
    return /^(careers?|jobs?|talent|recruiting|recruitment|people|hr|hello|hi|info|contact|team|support|enquir(?:y|ies)|inquir(?:y|ies)|office|admin)(?:[._-].*)?$/.test(local);
  });
  return [...useful].sort((a, b) => {
    const la = a.split('@')[0].replace(/[+].*$/, '');
    const lb = b.split('@')[0].replace(/[+].*$/, '');
    const ia = preferred.indexOf(la);
    const ib = preferred.indexOf(lb);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
}

// ---------------------------------------------------------------------------
// Domain resolution
// ---------------------------------------------------------------------------

const TLD_ORDER = ['com', 'io', 'co', 'ai', 'in', 'so', 'app', 'dev', 'org', 'net', 'tech'];

const domainCache = new Map();

function brandFromCompany(company) {
  return normalizeAscii(company)
    .replace(/\b(inc|incorporated|llc|ltd|limited|pvt|private|gmbh|corp|corporation|company|co|technologies|technology|labs|lab|software|solutions|services|group|holdings|global|the)\b/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

function descriptionDomain(description, jobUrl) {
  const urls = String(description || '').match(/https?:\/\/[^\s"'<>)]+/gi) || [];
  if (jobUrl) {
    try {
      const h = new URL(jobUrl).hostname.replace(/^www\./, '');
      const d = siteDomain(h);
      if (d && !/(greenhouse|lever|ashbyhq|remotive|remoteok|arbeitnow|jobicy|himalayas|linkedin|indeed|workable|smartrecruiters|workday|wellfound|glassdoor|naukri)/.test(d)) urls.push(`https://${h}`);
    } catch {
      /* ignore */
    }
  }
  for (const raw of urls) {
    try {
      const u = new URL(raw.replace(/[.,;]+$/, ''));
      const host = u.hostname.replace(/^www\./, '').toLowerCase();
      const d = siteDomain(host);
      if (!d) continue;
      if (/(greenhouse|lever|ashbyhq|remotive|remoteok|arbeitnow|jobicy|himalayas|linkedin|indeed|workable|smartrecruiters|workday|wellfound|glassdoor|naukri|twitter|x\.com|facebook|instagram|youtube|github|medium|google|apple|amazon|microsoft|notion\.site|webflow|wordpress|wixsite|squarespace|godaddysites|example)\./.test(host)) continue;
      if (/\.(png|jpe?g|gif|svg|pdf|webp|js|css)$/i.test(host)) continue;
      return host;
    } catch {
      /* ignore */
    }
  }
  return '';
}

async function verifyDomainCandidate(domain, company, config) {
  try {
    const res = await safeFetch(`https://${domain}/`, {
      fetchImpl: config.fetchImpl,
      allowPrivate: config.allowPrivateFetch,
      timeoutMs: 5500,
      maxBytes: 140_000,
      maxRedirects: 3,
      userAgent: config.userAgent,
    });
    if (!res.ok) return false;
    if (!/html/i.test(res.contentType) && !/<html/i.test(res.text().slice(0, 400))) return false;
    if (sameSite(res.url, `https://${domain}`) === false) return false;
    const brand = brandFromCompany(company);
    const probe = brand.length >= 3 ? brand : String(company).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (probe.length < 3) return false;
    const html = res.text().toLowerCase();
    const title = (html.match(/<title[^>]*>([\s\S]{0,200}?)<\/title>/) || [])[1] || '';
    const meta = (html.match(/<meta[^>]+(?:property|name)=["'](?:og:site_name|description)["'][^>]*>/i) || [''])[0].toLowerCase();
    const brandInTitle = normalizeAscii(title).replace(/[^a-z0-9]/g, '').includes(probe);
    const brandInMeta = normalizeAscii(meta).replace(/[^a-z0-9]/g, '').includes(probe);
    const brandInBody = html.slice(0, 60_000).replace(/<[^>]+>/g, ' ').includes(probe);
    return brandInTitle || brandInMeta || brandInBody;
  } catch {
    return false;
  }
}

export async function resolveCompanyDomain(ctx, job, { force = false } = {}) {
  if (job.company_domain) return normalizeDomain(job.company_domain);
  const cacheKey = normalizeAscii(job.company || '').trim();
  if (!force && cacheKey && domainCache.has(cacheKey)) {
    const cached = domainCache.get(cacheKey);
    if (cached) return cached;
  }
  let domain = descriptionDomain(job.description, job.url);
  if (!domain) {
    const brand = brandFromCompany(job.company || '');
    if (brand.length >= 3 && brand.length <= 28) {
      // Try likely TLDs in small concurrent batches and stop at the first verified site.
      for (let i = 0; i < TLD_ORDER.length; i += 4) {
        const batch = TLD_ORDER.slice(i, i + 4).map((tld) => `${brand}.${tld}`);
        const results = await Promise.all(batch.map(async (candidate) => ((await verifyDomainCandidate(candidate, job.company, ctx.config)) ? candidate : '')));
        const found = results.find(Boolean);
        if (found) {
          domain = found;
          break;
        }
      }
    }
  }
  if (cacheKey) domainCache.set(cacheKey, domain);
  if (domain) {
    run(ctx.db, 'UPDATE jobs SET company_domain = ?, updated_at = ? WHERE id = ?', domain, nowIso(), job.id);
    job.company_domain = domain;
  }
  return domain || '';
}

// ---------------------------------------------------------------------------
// Crawling
// ---------------------------------------------------------------------------

function linkScore(href, text) {
  const rawHref = String(href || '').toLowerCase();
  let path = rawHref;
  try {
    path = new URL(rawHref, 'https://example.invalid').pathname.toLowerCase();
  } catch {
    /* keep raw */
  }
  path = path.replace(/\/+$/, '') || '/';
  const linkText = String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
  let score = 0;

  // Look at the URL path and the visible label separately: "for finance teams"
  // is product marketing, while /about or "Meet the team" is a real company page.
  const teamPath = /(?:^|\/)(?:team|our-team|meet-the-team|people|staff|employees|leadership|leaders|executives?|founders?|management)(?:\/|$|[-_])/;
  const teamSubPath = /(?:^|\/)(?:about(?:-us)?|company|who-we-are)\/(?:team|our-team|people|leadership|leaders|management|executives?|founders?)(?:\/|$)/;
  const teamText = /\b(our team|meet the team|the team|leadership|leaders|executive team|management team|our people|founders?|who we are|people & culture)\b/;
  const aboutPath = /(?:^|\/)(?:about(?:-us)?|company|who-we-are|our-story)(?:\/|$)/;
  const aboutText = /\b(about us|about|company|our story|our company)\b/;

  if (teamPath.test(path) || teamSubPath.test(path)) score += 18;
  else if (teamText.test(linkText)) score += 14;
  else if (aboutPath.test(path) || aboutText.test(linkText)) score += 9;
  if (/(?:^|\/)contact(?:-us)?(?:\/|$)/.test(path) || /\b(contact(?: us)?|get in touch)\b/.test(linkText)) score += 3;

  if (/(?:^|\/)(?:careers?|jobs?|open-roles|join-us|openings?|apply)(?:\/|$)/.test(path)) score -= 20;
  if (/(?:^|\/)(?:blog|news|press|resources|events|customers?|case-stud(?:y|ies)|pricing|products?|solutions?|docs|help|support|login|signup|sign-up|register|legal|privacy|terms|cookie|investors?|security|partners?|integrations?|features?|agents?-for|billing|platform|tools?|templates?|stories|testimonials?)(?:\/|$|[-_])/.test(path)) score -= 15;
  if (/\b(customers?|case stud(?:y|ies)|pricing|product|solutions|docs|help|support|log ?in|sign ?up|register|legal|privacy|terms|cookies?|investors?|security|partners?|integrations?|features?|blog|news|press|demo|free trial|watch video|read story)\b/.test(linkText)) score -= 12;
  if (/\.(png|jpe?g|svg|pdf|zip|webp|mp4)$/i.test(path)) score -= 30;
  return score;
}

function sameWebsite(linkUrl, baseHost) {
  try {
    const u = new URL(linkUrl);
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    return sameSite(u.hostname, baseHost);
  } catch {
    return false;
  }
}

function normalizePath(url) {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '') || '/'}`.toLowerCase();
  } catch {
    return url;
  }
}

async function loadRobots(origin, config) {
  try {
    const res = await safeFetch(`${origin}/robots.txt`, {
      fetchImpl: config.fetchImpl,
      allowPrivate: config.allowPrivateFetch,
      timeoutMs: 5000,
      maxBytes: 120_000,
      userAgent: config.userAgent,
    });
    if (!res.ok) return null;
    return robotsParser(`${origin}/robots.txt`, res.text());
  } catch {
    return null;
  }
}

function allowedByRobots(robots, url) {
  if (!robots) return true;
  try {
    return robots.isAllowed(url, 'Knock') !== false;
  } catch {
    return true;
  }
}

function candidateLinks(homeUrl, links, host) {
  const homePath = normalizePath(homeUrl);
  const seen = new Set([homePath]);
  const scored = [];
  for (const link of links) {
    let url;
    try {
      url = new URL(link.href, homeUrl);
    } catch {
      continue;
    }
    if (!sameWebsite(url.toString(), host)) continue;
    // Stay on the marketing site (apex/www). App, auth, docs and other
    // subdomains are separate products — not company/team pages.
    const linkHost = url.hostname.toLowerCase().replace(/^www\./, '');
    if (linkHost !== siteDomain(linkHost)) continue;
    if (url.pathname === '/' || url.search) continue;
    if (!/\.(html?|php|aspx?)$/i.test(url.pathname) && /\.\w{2,5}$/.test(url.pathname)) continue;
    if (url.hash) url.hash = '';
    const key = normalizePath(url.toString());
    if (seen.has(key)) continue;
    const score = linkScore(url.pathname, link.text || '');
    if (score < 6) continue;
    seen.add(key);
    scored.push({ url: url.toString(), score, key });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

export function contactsFromPageData(job, pagesData, domain) {
  // pagesData: [{url, people, emails}]
  const allPeople = new Map();
  const allEmails = new Set();
  const emailSource = new Map();
  for (const page of pagesData) {
    for (const email of page.emails || []) {
      allEmails.add(email);
      if (!emailSource.has(email)) emailSource.set(email, page.url);
    }
    for (const person of page.people || []) {
      const key = normalizeKey(person.name);
      if (!key) continue;
      const existing = allPeople.get(key);
      if (existing) {
        if ((person.title || '').length > (existing.title || '').length && isRoleTitle(person.title)) existing.title = person.title;
        if (!existing.linkedin_url && person.linkedin_url) existing.linkedin_url = person.linkedin_url;
        existing.evidence = existing.evidence || '';
        if (person.evidence && !existing.evidence.includes(person.evidence)) {
          existing.evidence = existing.evidence ? `${existing.evidence}; ${person.evidence}` : person.evidence;
        }
        if (page.url && !existing.evidence.includes(page.url)) existing.evidence = `${existing.evidence} (${page.url})`.trim();
        if (!existing.source_url) existing.source_url = person.source_url || page.url;
      } else {
        allPeople.set(key, { ...person, evidence: person.evidence || '', source_url: person.source_url || page.url });
      }
    }
  }

  const people = [...allPeople.values()].map((person) => ({
    ...person,
    title: stripCompanySuffix(person.title, job?.company, domain),
  }));
  // Cap to avoid absurd pages producing hundreds of rows.
  people.sort((a, b) => seniorityScore(b.title) - seniorityScore(a.title));
  const limitedPeople = people.slice(0, 36);
  const emails = [...allEmails];
  const resolved = resolveEmails(limitedPeople, emails);
  const contacts = [];

  for (const person of limitedPeople) {
    const key = normalizeKey(person.name);
    const emailInfo = resolved.byPerson.get(key) || { email: null, email_type: 'none', email_confirmed: 0, email_confidence: 'none' };
    const scored = scoreContactForJob(job, person, emailInfo);
    let evidence = `Found on ${person.source_url || domain}: ${person.title}`;
    if (emailInfo.email_type === 'public') {
      evidence += `. Public email ${emailInfo.email} listed on ${emailSource.get(emailInfo.email) || 'the company site'}.`;
    } else if (emailInfo.email_type === 'pattern') {
      evidence += `. ${emailInfo.email} is INFERRED from the “${emailInfo.matched_email_pattern}” pattern seen in ${emailInfo.pattern_examples || 1} public staff ${emailInfo.pattern_examples === 1 ? 'address' : 'addresses'}; it was not published for this person and has not been verified.`;
    } else {
      evidence += '. No public email address found on the company site.';
    }
    contacts.push({
      name: person.name,
      title: person.title,
      email: emailInfo.email || null,
      email_type: emailInfo.email_type,
      email_confidence: emailInfo.email_confidence,
      email_confirmed: emailInfo.email_confirmed ? 1 : 0,
      source_url: person.source_url || `https://${domain}/`,
      evidence,
      linkedin_url: person.linkedin_url || '',
      score: scored.score,
      rationale: scored.rationale,
    });
  }

  // Generic team inboxes are useful when no named person can be reached.
  const generic = rankedGenericEmails(resolved.genericEmails).slice(0, 2);
  for (const email of generic) {
    const local = email.split('@')[0].toLowerCase();
    const isHiring = /^(careers?|jobs?|talent|recruit|hiring|people|hr)/.test(local);
    const contact = {
      name: isHiring ? 'Hiring Team' : 'Company Team',
      title: isHiring ? 'Recruiting team' : 'General inbox',
      email,
      email_type: 'generic',
      email_confidence: 'high',
      email_confirmed: 1,
      source_url: emailSource.get(email) || `https://${domain}/`,
      evidence: `Public team inbox ${email}, listed on ${emailSource.get(email) || 'the company site'}. Not a named hiring manager.`,
      linkedin_url: '',
      score: isHiring ? 58 : 42,
      rationale: isHiring ? 'Public recruiting inbox — a back-up if you cannot find the hiring manager' : 'Public general inbox — only use when no named contact is available',
    };
    if (contact.score > 10) contacts.push(contact);
  }

  contacts.sort((a, b) => b.score - a.score);
  return {
    contacts,
    diagnostics: {
      pagesChecked: pagesData.map((p) => p.url),
      peopleFound: limitedPeople.length,
      publicEmails: emails,
      pattern: resolved.bestPattern ? {
        pattern: resolved.bestPattern,
        examples: resolved.bestCount,
        confidence: resolved.bestCount >= 2 ? 'high' : 'medium',
      } : null,
    },
  };
}

export async function discoverContacts(ctx, job, { maxPages = 5, force = false } = {}) {
  const domain = await resolveCompanyDomain(ctx, job, { force });
  if (!domain) {
    throw new FetchError('We could not find this company’s website. Add the company domain on the job and try again.', 'domain_not_found', 422);
  }
  const homeUrl = `https://${domain}/`;
  const origin = `https://${domain}`;
  const robots = await loadRobots(origin, ctx.config);
  const fetchOpts = {
    fetchImpl: ctx.config.fetchImpl,
    allowPrivate: ctx.config.allowPrivateFetch,
    timeoutMs: 10000,
    maxBytes: 1_400_000,
    userAgent: ctx.config.userAgent,
    headers: { accept: 'text/html,application/xhtml+xml' },
  };

  const pagesData = [];
  const visited = new Set();
  const errors = [];
  let homeHtml = '';
  let homeRes = null;

  const tryFetchPage = async (url) => {
    const key = normalizePath(url);
    if (visited.has(key)) return null;
    visited.add(key);
    if (!allowedByRobots(robots, url)) {
      errors.push({ url, message: 'Blocked by robots.txt' });
      return null;
    }
    try {
      const res = await safeFetch(url, fetchOpts);
      if (!res.ok) {
        errors.push({ url, message: `HTTP ${res.status}` });
        return null;
      }
      if (!/html/i.test(res.contentType) && !/<html/i.test(res.text().slice(0, 600))) return null;
      // Remember the final URL too, so an /about -> /company redirect is not fetched twice.
      visited.add(normalizePath(res.url));
      return res;
    } catch (error) {
      errors.push({ url, message: error.message || 'Fetch failed' });
      return null;
    }
  };

  homeRes = await tryFetchPage(homeUrl);
  if (!homeRes) {
    // Some sites block the bare domain or redirect oddly; try www and a plain /about.
    for (const alt of [`https://www.${domain}/`, `${origin}/about`, `${origin}/about-us`, `${origin}/team`]) {
      homeRes = await tryFetchPage(alt);
      if (homeRes) break;
    }
  }
  if (!homeRes) {
    throw new FetchError(`We could not open ${domain}. The site may block automated requests or be offline.`, 'site_unreachable', 422);
  }
  homeHtml = homeRes.text();
  const homePage = parsePageForContacts(homeHtml, homeRes.url, domain);
  pagesData.push({ url: homeRes.url, people: homePage.people, emails: homePage.emails });

  // Pick the most promising about/team/leadership links found on the homepage,
  // then add guessed fallback paths. Failed guesses (404s) do not use up a page
  // slot, so real team pages still get fetched even if a site hides its nav.
  const links = candidateLinks(homeRes.url, homePage.links, domain);
  const queue = [];
  const queuedKeys = new Set([normalizePath(homeRes.url)]);
  const pushUrl = (url) => {
    const key = normalizePath(url);
    if (queuedKeys.has(key)) return;
    queuedKeys.add(key);
    queue.push(url);
  };
  for (const link of links.slice(0, maxPages - 1)) pushUrl(link.url);
  const fallbacks = [
    `${origin}/about`, `${origin}/team`, `${origin}/about-us`, `${origin}/company`,
    `${origin}/leadership`, `${origin}/company/leadership`, `${origin}/company/team`,
    `${origin}/about/team`, `${origin}/people`, `${origin}/contact`,
  ];
  for (const fallback of fallbacks) pushUrl(fallback);

  while (queue.length && pagesData.length < maxPages) {
    const url = queue.shift();
    const res = await tryFetchPage(url);
    if (!res) continue;
    const parsed = parsePageForContacts(res.text(), res.url, domain);
    pagesData.push({ url: res.url, people: parsed.people, emails: parsed.emails });
    if (pagesData.length >= maxPages) break;
    // Add any high-value team links discovered on this page (one level) ahead of
    // the remaining guessed paths.
    const extra = candidateLinks(res.url, parsed.links, domain).filter((l) => !queuedKeys.has(l.key) && l.score >= 12);
    for (const link of extra.reverse()) {
      if (pagesData.length + queue.length >= maxPages + 3) break;
      if (!queuedKeys.has(link.key)) {
        queuedKeys.add(link.key);
        queue.unshift(link.url);
      }
    }
  }

  const result = contactsFromPageData(job, pagesData, domain);

  // Replace auto-discovered contacts while preserving manual ones.
  const now = nowIso();
  run(ctx.db, "DELETE FROM contacts WHERE job_id = ? AND source = 'discovered'", job.id);
  const insert = ctx.db.prepare(`
    INSERT INTO contacts (job_id, name, title, company, email, email_type, email_confidence, email_confirmed, source_url, evidence, linkedin_url, score, rationale, source, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'discovered', ?, ?)
  `);
  let inserted = 0;
  const existingManual = many(ctx.db, "SELECT * FROM contacts WHERE job_id = ? AND source = 'manual'", job.id);
  for (const contact of result.contacts) {
    const duplicateManual = existingManual.some((m) => m.email && contact.email && m.email.toLowerCase() === contact.email.toLowerCase())
      || existingManual.some((m) => normalizeKey(m.name) === normalizeKey(contact.name));
    if (duplicateManual) continue;
    insert.run(
      job.id, contact.name, contact.title, job.company || domain, contact.email, contact.email_type, contact.email_confidence,
      contact.email_confirmed, contact.source_url, contact.evidence, contact.linkedin_url, contact.score, contact.rationale, now, now,
    );
    inserted += 1;
  }

  addEvent(
    ctx.db,
    'contacts_found',
    inserted ? `Found ${inserted} contact${inserted === 1 ? '' : 's'} at ${job.company}` : `No contacts found at ${job.company}`,
    inserted ? `${result.diagnostics.pagesChecked.length} page${result.diagnostics.pagesChecked.length === 1 ? '' : 's'} checked on ${domain}` : `Checked ${result.diagnostics.pagesChecked.length} pages on ${domain}. Try adding a contact manually.`,
  );

  return {
    inserted,
    contacts: listContactsForJob(ctx.db, job.id),
    diagnostics: { ...result.diagnostics, domain, errors },
  };
}

// ---------------------------------------------------------------------------
// Persistence helpers
// ---------------------------------------------------------------------------

export function rowToContact(row) {
  if (!row) return null;
  return {
    ...row,
    email_confirmed: Boolean(row.email_confirmed),
    email: row.email || null,
    linkedin_search_url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${row.name} ${row.company || ''}`.trim())}`,
  };
}

export function listContactsForJob(db, jobId) {
  return many(db, 'SELECT * FROM contacts WHERE job_id = ? ORDER BY score DESC, id ASC', jobId).map(rowToContact);
}

export function listAllContacts(db, { job_id, filter = 'all', search = '' } = {}) {
  const rows = job_id
    ? many(db, 'SELECT * FROM contacts WHERE job_id = ? ORDER BY score DESC, id ASC', Number(job_id))
    : many(db, 'SELECT * FROM contacts ORDER BY score DESC, id DESC');
  const jobs = new Map(many(db, 'SELECT id, title, company, company_domain, url, score, location, status FROM jobs').map((j) => [j.id, j]));
  let contacts = rows.map((r) => ({ ...rowToContact(r), job: jobs.get(r.job_id) || null }));
  if (filter === 'with_email') contacts = contacts.filter((c) => c.email && c.email_type !== 'pattern');
  else if (filter === 'inferred') contacts = contacts.filter((c) => c.email_type === 'pattern');
  else if (filter === 'sendable') contacts = contacts.filter((c) => c.email && c.email_type !== 'pattern');
  else if (filter === 'no_email') contacts = contacts.filter((c) => !c.email);
  const q = search.trim().toLowerCase();
  if (q) contacts = contacts.filter((c) => `${c.name} ${c.title} ${c.company} ${c.email || ''} ${c.job?.title || ''} ${c.job?.company || ''}`.toLowerCase().includes(q));
  return contacts;
}

export function addManualContact(ctx, job, fields) {
  const name = cleanText(fields.name || '').slice(0, 80);
  if (!name) throw new FetchError('Contact name is required.', 'invalid_request', 400);
  let email = String(fields.email || '').trim().toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new FetchError('That email address does not look valid.', 'invalid_request', 400);
  const title = cleanText(fields.title || 'Hiring contact').slice(0, 90) || 'Hiring contact';
  const emailType = email ? (fields.email_type || (isGenericEmail(email) ? 'generic' : 'manual')) : 'none';
  const confidence = email ? (fields.email_confidence || 'high') : 'none';
  // Inferred/pattern addresses are only 'confirmed' when the caller says so explicitly.
  const confirmed = email && fields.email_confirmed !== false && fields.email_confirmed !== 0 ? 1 : 0;
  const scored = scoreContactForJob(job, { name, title, evidence: 'Added manually' }, email ? { email, email_type: emailType, email_confirmed: confirmed } : null);
  const now = nowIso();
  const result = run(
    ctx.db,
    `INSERT INTO contacts (job_id, name, title, company, email, email_type, email_confidence, email_confirmed, source_url, evidence, linkedin_url, score, rationale, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
    job.id, name, title, job.company || '', email || null, emailType, confidence, confirmed,
    fields.source_url || job.url || '', fields.evidence || 'Added manually by you', fields.linkedin_url || '', scored.score, scored.rationale, now, now,
  );
  addEvent(ctx.db, 'contact_added', `Added ${name}`, job.company || '');
  return rowToContact(one(ctx.db, 'SELECT * FROM contacts WHERE id = ?', result.lastInsertRowid));
}

export function updateContact(ctx, contactId, patch) {
  const existing = one(ctx.db, 'SELECT * FROM contacts WHERE id = ?', contactId);
  if (!existing) throw new FetchError('Contact not found.', 'not_found', 404);
  const job = one(ctx.db, 'SELECT * FROM jobs WHERE id = ?', existing.job_id);
  const name = patch.name !== undefined ? cleanText(patch.name).slice(0, 80) : existing.name;
  const title = patch.title !== undefined ? cleanText(patch.title).slice(0, 90) : existing.title;
  let email = patch.email !== undefined ? String(patch.email || '').trim().toLowerCase() : (existing.email || '');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new FetchError('That email address does not look valid.', 'invalid_request', 400);
  let emailType = existing.email_type;
  let confirmed = existing.email_confirmed;
  let confidence = existing.email_confidence;
  let evidence = existing.evidence;
  if (patch.email !== undefined && patch.email !== existing.email) {
    emailType = email ? 'manual' : 'none';
    confirmed = email ? 1 : 0;
    confidence = email ? 'high' : 'none';
    if (email) evidence = `Email ${email} entered manually by you. ${existing.email_type === 'none' ? '' : 'Replaces an earlier auto-discovered value.'}`.trim();
  }
  if (patch.email_type) emailType = patch.email_type;
  if (patch.email_confidence) confidence = patch.email_confidence;
  if (patch.email_confirmed !== undefined) confirmed = patch.email_confirmed ? 1 : 0;
  const linkedin = patch.linkedin_url !== undefined ? String(patch.linkedin_url || '').slice(0, 300) : existing.linkedin_url;
  const scored = job ? scoreContactForJob(job, { name, title, evidence }, email ? { email, email_type: emailType, email_confirmed: confirmed } : null) : { score: existing.score, rationale: existing.rationale };
  run(
    ctx.db,
    `UPDATE contacts SET name = ?, title = ?, email = ?, email_type = ?, email_confidence = ?, email_confirmed = ?, linkedin_url = ?, evidence = ?, score = ?, rationale = ?, updated_at = ? WHERE id = ?`,
    name, title, email || null, emailType, confidence, confirmed, linkedin, evidence, scored.score, scored.rationale, nowIso(), contactId,
  );
  return rowToContact(one(ctx.db, 'SELECT * FROM contacts WHERE id = ?', contactId));
}

export function deleteContact(db, contactId) {
  const existing = one(db, 'SELECT * FROM contacts WHERE id = ?', contactId);
  if (!existing) throw new FetchError('Contact not found.', 'not_found', 404);
  run(db, 'DELETE FROM contacts WHERE id = ?', contactId);
  return { deleted: true };
}
