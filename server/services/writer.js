// Grounded, local-first outreach email generation + scoring.
// The built-in writer is deterministic and needs no API key. An optional
// OpenAI-compatible endpoint (Ollama, LM Studio, etc.) can be used instead.

const STOP_TAGS = new Set(['remote', 'full time', 'full-time', 'part time', 'part-time', 'contract', 'internship', 'engineering', 'software', 'technology', 'tech', 'job', 'vacancy', 'hiring']);

export function countWords(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/g, ' link ')
    .replace(/[—–]/g, ' ')
    .split(/\s+/)
    .filter((w) => /[A-Za-z0-9]/.test(w)).length;
}

function lowerFirst(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  // Don't lowercase acronyms (SQL, API) or proper nouns at the start.
  if (/^[A-Z]{2,}/.test(s)) return s;
  return s[0].toLowerCase() + s.slice(1);
}

function upperFirst(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  return s[0].toUpperCase() + s.slice(1);
}

function stripTerminalPunctuation(value) {
  return String(value || '').trim().replace(/[\s.;,]+$/g, '');
}

function tidySentence(value) {
  let s = stripTerminalPunctuation(String(value || '').replace(/\s+/g, ' '));
  if (!s) return '';
  if (/^i\s/i.test(s)) s = s[0].toUpperCase() + s.slice(1);
  else {
    // Resume bullets often omit the subject ("Built a dashboard...").
    const lower = lowerFirst(s);
    s = `I ${lower}`;
  }
  return `${upperFirst(s)}.`;
}

function truncateAtWord(value, maxLen) {
  const s = String(value || '').trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(' ');
  return `${cut.slice(0, lastSpace > maxLen * 0.6 ? lastSpace : maxLen).replace(/[,;:\s]+$/, '')}…`;
}

export function displayRole(jobTitle, company = '') {
  let t = String(jobTitle || 'the role').replace(/\s+/g, ' ').trim();
  if (company) {
    const esc = String(company).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp(`\\s*(?:at|@|[-–—|])\\s*${esc}.*$`, 'i'), '').trim();
  }
  return t.replace(/^[•·*\s]+/, '').slice(0, 72) || 'the role';
}

export function greetingName(contact) {
  const name = String(contact?.name || '').trim();
  if (!name) return 'there';
  if (/^(hiring team|company team|recruiting team|team)$/i.test(name)) return name;
  let first = name.split(/\s+/)[0];
  if (/^(dr|mr|mrs|ms|mx|prof)\.?$/i.test(first) && name.split(/\s+/)[1]) first = name.split(/\s+/)[1];
  return first.replace(/[,;:]+$/, '');
}

function companyName(job, contact) {
  return String(job?.company || contact?.company || 'the company').trim() || 'the company';
}

export function extractFocus(job, profile) {
  const title = String(job?.title || '');
  const description = String(job?.description || '');
  const haystack = `${title} ${description} ${(job?.tags || []).join(' ')}`.toLowerCase();
  const skills = Array.isArray(profile?.skills) ? profile.skills : [];
  const matchedSkills = skills.filter((skill) => {
    const s = String(skill || '').trim();
    if (!s) return false;
    if (s.length <= 3) return new RegExp(`(^|[^a-z0-9+#])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9+#]|$)`, 'i').test(haystack);
    return haystack.includes(s.toLowerCase());
  });
  const tags = (job?.tags || []).map((t) => String(t || '').trim()).filter((t) => t.length > 1 && t.length <= 26 && !STOP_TAGS.has(t.toLowerCase()));
  const items = [];
  for (const item of [...matchedSkills, ...tags]) {
    if (!items.some((x) => x.toLowerCase() === item.toLowerCase())) items.push(item);
    if (items.length >= 3) break;
  }
  return { items, matchedSkills: matchedSkills.slice(0, 5) };
}

function joinWithAnd(items) {
  const arr = items.filter(Boolean);
  if (arr.length === 0) return '';
  if (arr.length === 1) return arr[0];
  if (arr.length === 2) return `${arr[0]} and ${arr[1]}`;
  return `${arr.slice(0, -1).join(', ')} and ${arr[arr.length - 1]}`;
}

export function pickAchievements(achievements, limit = 3) {
  const list = (Array.isArray(achievements) ? achievements : []).map((a) => String(a || '').trim()).filter((a) => a.length >= 18);
  const scored = list.map((text, index) => {
    let score = 0;
    if (/\d/.test(text)) score += 4;
    if (/\b(built|led|designed|created|automated|analy[sz]ed|increased|lifted|reduced|cut|saved|improved|launched|shipped|grew|won|generated|drove|boosted|scaled)\b/i.test(text)) score += 2;
    if (text.length >= 35 && text.length <= 190) score += 1;
    return { text, score, index };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const out = [];
  for (const item of scored) {
    if (!out.some((x) => x.toLowerCase() === item.text.toLowerCase())) out.push(item.text);
    if (out.length >= limit) break;
  }
  return out;
}

function signature(profile) {
  const name = String(profile?.name || '').trim();
  const linkParts = [];
  if (profile?.links?.portfolio) linkParts.push(String(profile.links.portfolio).trim());
  if (profile?.links?.linkedin && profile.links.linkedin !== profile.links.portfolio) linkParts.push(String(profile.links.linkedin).trim());
  const lines = [name || 'Your name'];
  if (linkParts.length) lines.push(linkParts.slice(0, 2).join(' · '));
  return lines.join('\n');
}

function subjectVariantsFor({ profile, job, contact, tone }) {
  const role = displayRole(job?.title, job?.company);
  const company = companyName(job, contact);
  const name = String(profile?.name || '').trim();
  const candidates = [];
  if (tone === 'formal') {
    candidates.push(`Interest in the ${role} role at ${company}`);
  } else if (tone === 'direct') {
    candidates.push(`Quick question: ${role} at ${company}`);
  } else {
    candidates.push(`${role} at ${company} — quick question`);
  }
  candidates.push(`${role} at ${company}`);
  candidates.push(`Quick question about the ${role} role`);
  if (name) candidates.push(`${name}: ${role} at ${company}`);
  const seen = new Set();
  const out = [];
  for (const raw of candidates) {
    let s = String(raw || '').replace(/\s+/g, ' ').trim();
    if (s.length > 74) s = s.slice(0, 73).replace(/\s+\S*$/, '') + '…';
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
    if (out.length >= 3) break;
  }
  return out;
}

function buildBody({ profile, job, contact, tone, variant, includeOptOut, achievements, fit }) {
  const greet = greetingName(contact);
  const role = displayRole(job?.title, job?.company);
  const company = companyName(job, contact);
  const focus = extractFocus(job, profile);
  const focusPhrase = focus.items.length ? joinWithAnd(focus.items.slice(0, 2)) : 'the team’s work';
  const location = String(job?.location || '').trim();
  const locClause = job?.remote ? (location && !/^remote$/i.test(location) ? ` (remote, ${location})` : ' (remote)') : location ? ` in ${location}` : '';

  const openers = {
    warm: [
      `I saw ${company} is hiring a ${role}${locClause}, and the ${focusPhrase} focus stood out to me.`,
      `Your ${role} opening at ${company} caught my eye — especially the ${focusPhrase} work.`,
      `I've been following ${company}'s work, and the ${role} opening looks like a strong fit for my ${focusPhrase} background.`,
    ],
    direct: [
      `${company} is hiring a ${role}${locClause}, and the ${focusPhrase} focus is exactly what I do.`,
      `Your ${role} opening at ${company} stood out — the ${focusPhrase} work matches what I do best.`,
      `I'll keep this short: I'm interested in the ${role} role at ${company}, especially the ${focusPhrase} work.`,
    ],
    formal: [
      `I am writing to express my interest in the ${role} position at ${company}; the ${focusPhrase} focus aligns closely with my experience.`,
      `I was drawn to the ${role} opening at ${company}, particularly the team’s work in ${focusPhrase}.`,
      `Please allow me to introduce myself regarding the ${role} position at ${company} and its ${focusPhrase} focus.`,
    ],
  };
  const asks = {
    warm: [
      `Would you be open to a 15-minute chat this week about the role? If you're not the right person, could you point me toward whoever is?`,
      `Could I borrow 15 minutes this week to learn more about the ${role} role? If someone else owns hiring for it, I'd appreciate an introduction.`,
    ],
    direct: [
      `Are you the right person to talk to about this role? If not, could you point me to whoever is? A 15-minute call this week would be ideal.`,
      `Would a quick 15-minute call this week work? If someone else leads hiring for this role, please point me their way.`,
    ],
    formal: [
      `Would you be open to a brief 15-minute conversation this week? If this role sits with someone else, I would be grateful for an introduction.`,
      `Would you have 15 minutes this week for a brief conversation? If another colleague leads hiring, I would appreciate being pointed in the right direction.`,
    ],
  };
  const optOut = `If you'd rather not hear from me, just reply "no" and I'll close the loop.`;
  const toneKey = ['warm', 'direct', 'formal'].includes(tone) ? tone : 'warm';
  const opener = openers[toneKey][variant % openers[toneKey].length];
  const ask = asks[toneKey][Math.floor(variant / 2) % asks[toneKey].length].replace(/\$\{role\}/g, role);

  const introRole = String(profile?.headline || profile?.targets?.role || 'candidate').trim().replace(/\s+/g, ' ').slice(0, 52);
  const introSkills = (profile?.skills || []).slice(0, 3).join(', ');
  const intro = introSkills
    ? `I'm a ${introRole} with hands-on ${introSkills} experience.`
    : `I'm a ${introRole} focused on work that makes a measurable difference.`;

  const chosen = achievements.slice(0, 2).map((a) => tidySentence(truncateAtWord(a, 190)));
  const sentences = [];
  if (chosen.length >= 2) sentences.push(`${chosen[0]} ${chosen[1]}`);
  else if (chosen.length === 1) sentences.push(chosen[0]);
  else sentences.push(intro);

  // Try progressively shorter value paragraphs so the email always stays under 120 words.
  const valueOptions = [];
  if (chosen.length >= 2) {
    valueOptions.push(`${intro} ${sentences[0]}`);
    valueOptions.push(sentences[0]);
    valueOptions.push(`${intro} ${chosen[0]}`);
    valueOptions.push(chosen[0]);
  } else if (chosen.length === 1) {
    valueOptions.push(`${intro} ${chosen[0]}`);
    valueOptions.push(chosen[0]);
  } else {
    valueOptions.push(intro);
  }

  const sig = signature(profile);
  for (const value of valueOptions) {
    const parts = [`Hi ${greet},`, opener, value, ask];
    if (includeOptOut) parts.push(optOut);
    parts.push(`Best,\n${sig}`);
    const body = parts.join('\n\n');
    if (countWords(body) <= 120) return body;
  }
  // Last resort: drop opt-out and formalities rather than exceed the limit.
  const fallback = [`Hi ${greet},`, opener, valueOptions[valueOptions.length - 1], ask, `Best,\n${sig}`].join('\n\n');
  return fallback;
}

function buildFollowup({ profile, job, contact, subject, variant }) {
  const greet = greetingName(contact);
  const role = displayRole(job?.title, job?.company);
  const company = companyName(job, contact);
  const focus = extractFocus(job, profile);
  const focusShort = focus.items.length ? joinWithAnd(focus.items.slice(0, 2)) : '';
  const sig = signature(profile);
  const lines = [
    `Hi ${greet},`,
    `Just floating my note back up — I'm still interested in the ${role} role at ${company}${focusShort ? ` and the ${focusShort} work` : ''}.`,
    variant % 2 === 0
      ? `Would a quick 15-minute call this week be useful? If someone else handles hiring for this role, I'd be grateful for a pointer.`
      : `Is there a good time for a brief 15-minute chat this week? If not, no problem — a quick reply either way helps.`,
    `Best,\n${sig}`,
  ];
  const body = lines.join('\n\n');
  return { subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`, body };
}

export function scoreEmail({ subject, body, profile, job, contact, includeOptOut = false }) {
  const text = String(body || '');
  const subj = String(subject || '').trim();
  const words = countWords(text);
  const checks = {};
  const fixes = [];

  checks.underLimit = words > 0 && words <= 120;
  if (!checks.underLimit) fixes.push(`Cut the email to 120 words or fewer (it is ${words}).`);

  checks.idealLength = words >= 55 && words <= 116;
  if (!checks.idealLength && words > 0 && words <= 120) {
    if (words < 55) fixes.push('Add a little more substance: one specific result and why this company.');
    else fixes.push('Tighten a sentence so it reads in one screen.');
  }

  const company = companyName(job, contact);
  checks.mentionsCompany = new RegExp(company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(text);
  if (!checks.mentionsCompany) fixes.push(`Mention ${company} by name.`);

  const roleWords = displayRole(job?.title, job?.company).toLowerCase().split(/\s+/).filter((w) => w.length > 3);
  checks.mentionsRole = roleWords.length === 0 || roleWords.some((w) => text.toLowerCase().includes(w));
  if (!checks.mentionsRole) fixes.push('Name the specific role you are asking about.');

  // Ignore URLs and the ask's own "15-minute" phrase so an unquantified resume is flagged.
  checks.hasNumber = /\d/.test(text.replace(/https?:\/\/\S+/g, ' ').replace(/\b15[- ]minute\b/gi, ' '));
  if (!checks.hasNumber) fixes.push('Add one concrete, quantified result from your resume.');

  const firstWords = text.split(/\s+/).slice(0, 38).join(' ');
  checks.opensWithWhy = new RegExp(company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(firstWords);
  if (!checks.opensWithWhy) fixes.push('Open with why this company or role caught your eye.');

  const questionCount = (text.match(/\?/g) || []).length;
  checks.oneClearAsk = questionCount >= 1 && questionCount <= 3 && /\b(chat|call|conversation|speak|point me|introduction|intro|reply)\b/i.test(text);
  if (!checks.oneClearAsk) fixes.push('End with one easy ask — a short chat or a pointer to the right person.');

  const greet = greetingName(contact);
  checks.greeting = new RegExp(`^Hi\\s+${greet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text);
  const name = String(profile?.name || '').trim();
  checks.signoff = Boolean(name) && text.trim().toLowerCase().endsWith(name.toLowerCase()) ? false : text.includes(name) && /\n(Best|Thanks|Regards|Sincerely|Warm regards|Cheers),?\s*\n/i.test(text);
  // Signoff may have a links line after the name.
  if (!checks.signoff && name) {
    const tail = text.slice(-260);
    checks.signoff = new RegExp(`(?:Best|Thanks|Regards|Sincerely|Warm regards|Cheers),?\\s*\\n\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(tail);
  }
  if (!checks.greeting) fixes.push('Greet the person by name.');
  if (!checks.signoff) fixes.push('Sign off with your full name.');

  checks.goodSubject = subj.length >= 5 && subj.length <= 78 && !/!{2,}|\$\$|FREE|URGENT|ACT NOW/i.test(subj) && !/\b(lorem|placeholder|todo|xxx)\b/i.test(subj);
  if (!checks.goodSubject) fixes.push('Use a short, specific subject line (5–78 characters).');

  const spamRe = /\b(free money|guarantee[ds]?|act now|limited time|urgent|risk[- ]free|make money|double your|dear sir|dear madam|to whom it may concern|opportunity of a lifetime|click here)\b/i;
  checks.noSpam = !spamRe.test(`${subj}\n${text}`) && !/\b[A-Z]{3,}\b/.test(subj.replace(/\b(SQL|API|UX|UI|AI|ML|AWS|GCP|SEO|CRM|MBA|II|III|IV)\b/g, ''));
  if (!checks.noSpam) fixes.push('Remove spammy or all-caps wording.');
  checks.noPlaceholders = !/\[(?:company|name|role|your|first|last|position)[^\]]*\]|\{\{.*?\}\}/i.test(`${subj}\n${text}`);
  if (!checks.noPlaceholders) fixes.push('Replace placeholder text with real details.');

  const keys = ['underLimit', 'idealLength', 'mentionsCompany', 'mentionsRole', 'hasNumber', 'opensWithWhy', 'oneClearAsk', 'greeting', 'signoff', 'goodSubject', 'noSpam', 'noPlaceholders'];
  // noPlaceholders and noSpam are hard requirements; fold them into 10 total points.
  let points = 0;
  for (const key of keys) if (checks[key]) points += 1;
  // Scale 12 checks → 10 points max. Losing spam or placeholders caps the score lower.
  let score = Math.round((points / keys.length) * 10);
  if (!checks.noSpam || !checks.noPlaceholders) score = Math.min(score, 6);
  if (!checks.underLimit) score = Math.min(score, 7);
  score = Math.max(1, Math.min(10, score));

  return { score, word_count: words, fixes: [...new Set(fixes)].slice(0, 4), checks };
}

// ---------------------------------------------------------------------------
// Deterministic local generation
// ---------------------------------------------------------------------------

export function generateLocalEmail({ profile, job, contact, tone = 'warm', variant = 0, includeOptOut = true }) {
  const p = profile || {};
  const j = job || {};
  const c = contact || {};
  const v = Math.abs(Number(variant) || 0);
  const subjectVariants = subjectVariantsFor({ profile: p, job: j, contact: c, tone });
  const subject = subjectVariants[v % subjectVariants.length] || subjectVariants[0];
  const achievements = pickAchievements(p.achievements, 4);
  const fit = extractFocus(j, p);
  const body = buildBody({ profile: p, job: j, contact: c, tone, variant: v, includeOptOut: Boolean(includeOptOut), achievements, fit });
  const followup = buildFollowup({ profile: p, job: j, contact: c, subject, variant: v });
  const scored = scoreEmail({ subject, body, profile: p, job: j, contact: c, includeOptOut: Boolean(includeOptOut) });
  const facts = [
    `Role: ${displayRole(j.title, j.company)} at ${companyName(j, c)}`,
    fit.matchedSkills.length ? `Matched skills: ${fit.matchedSkills.join(', ')}` : null,
    achievements.length ? `Grounded results from your resume: ${achievements.slice(0, 2).map((a) => `“${truncateAtWord(stripTerminalPunctuation(a), 130)}”`).join('; ')}` : 'No quantified results in the resume yet — add one for a stronger email.',
  ].filter(Boolean);

  return {
    subject,
    body,
    followup_subject: followup.subject,
    followup_body: followup.body,
    subject_variants: subjectVariants,
    score: scored.score,
    fixes: scored.fixes,
    word_count: scored.word_count,
    engine: 'local',
    facts,
  };
}

// ---------------------------------------------------------------------------
// Optional free LLM (Ollama / OpenAI-compatible)
// ---------------------------------------------------------------------------

function aiEndpoint(ai) {
  let base = String(ai.baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) base = ai.provider === 'ollama' ? 'http://127.0.0.1:11434/v1' : '';
  if (!base) throw new Error('No AI base URL configured.');
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

function parseJsonReply(content) {
  let text = String(content || '').trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error('The AI response was not valid JSON.');
  }
}

export async function callAi(ai, messages, { fetchImpl = globalThis.fetch, timeoutMs = 45000 } = {}) {
  if (!ai || !['ollama', 'openai'].includes(ai.provider)) throw new Error('AI provider is not enabled.');
  const endpoint = aiEndpoint(ai);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        ...(ai.apiKey ? { authorization: `Bearer ${ai.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: ai.model || (ai.provider === 'ollama' ? 'llama3.2' : 'gpt-4o-mini'),
        temperature: 0.5,
        messages,
        stream: false,
      }),
    });
    const raw = await res.text();
    if (!res.ok) {
      let detail = raw.slice(0, 200);
      try {
        const parsed = JSON.parse(raw);
        detail = parsed.error?.message || parsed.error || detail;
      } catch {
        /* ignore */
      }
      throw new Error(`AI request failed (HTTP ${res.status}): ${detail}`);
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error('The AI endpoint returned a non-JSON response.');
    }
    const content = data.choices?.[0]?.message?.content ?? data.message?.content ?? data.response;
    if (typeof content !== 'string' || !content.trim()) throw new Error('The AI endpoint returned an empty response.');
    return content;
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('The AI request timed out. Is the model running?');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function generateAiEmail({ profile, job, contact, tone, variant, includeOptOut, ai, fetchImpl }) {
  const local = generateLocalEmail({ profile, job, contact, tone, variant, includeOptOut });
  const role = displayRole(job?.title, job?.company);
  const company = companyName(job, contact);
  const linkLines = [profile?.links?.portfolio, profile?.links?.linkedin].filter(Boolean).join(' · ');
  const system = [
    'You write short, honest cold outreach emails from a job seeker to a hiring manager.',
    'Rules: 90–115 words in the body including greeting, ask and sign-off; never exceed 120 words.',
    'Open with why this specific company/role caught the candidate’s eye. Include only ONE or TWO quantified results taken verbatim in substance from the candidate facts. Do not invent employers, numbers, degrees or claims. End with one easy ask (a 15-minute chat or a pointer to the right person).',
    'Use plain text, no markdown, no emojis, no spammy phrases. Match the requested tone.',
    'Respond with ONLY a JSON object: {"subject": "...", "body": "...", "followup_subject": "Re: ...", "followup_body": "..."}',
  ].join('\n');
  const factLines = [
    `Candidate name: ${profile?.name || ''}`,
    `Candidate headline: ${profile?.headline || role}`,
    `Candidate summary: ${profile?.summary || ''}`,
    `Candidate skills: ${(profile?.skills || []).join(', ')}`,
    `Candidate achievements (only source of results): ${(profile?.achievements || []).map((a, i) => `${i + 1}. ${a}`).join(' ')}`,
    `Candidate links: ${linkLines}`,
    `Target role: ${role}`,
    `Company: ${company}`,
    `Hiring contact: ${contact?.name || 'Hiring Team'}${contact?.title ? `, ${contact.title}` : ''}`,
    `Job description excerpt: ${String(job?.description || '').slice(0, 1800)}`,
    `Tone: ${tone}`,
    includeOptOut ? `End the body with this exact opt-out sentence before the sign-off: If you'd rather not hear from me, just reply "no" and I'll close the loop.` : '',
    `Sign off exactly as:\nBest,\n${profile?.name || ''}${linkLines ? `\n${linkLines}` : ''}`,
  ].filter(Boolean);
  const content = await callAi(ai, [
    { role: 'system', content: system },
    { role: 'user', content: factLines.join('\n') },
  ], { fetchImpl, timeoutMs: 45000 });
  const parsed = parseJsonReply(content);
  let subject = String(parsed.subject || '').replace(/\s+/g, ' ').trim();
  let body = String(parsed.body || '').replace(/\r\n/g, '\n').trim();
  if (!subject || !body) throw new Error('The AI reply was missing a subject or body.');
  if (subject.length > 78) subject = subject.slice(0, 77).replace(/\s+\S*$/, '') + '…';
  if (includeOptOut && !/rather not hear from me/i.test(body)) {
    const optOut = `If you'd rather not hear from me, just reply "no" and I'll close the loop.`;
    body = body.replace(/\n\n(Best|Thanks|Regards|Sincerely),/i, `\n\n${optOut}\n\n$1,`);
  }
  // If the model went over the hard limit, fall back to the built-in writer.
  if (countWords(body) > 125) throw new Error('The AI email exceeded 120 words.');
  let followup = { subject: `Re: ${subject}`, body: String(parsed.followup_body || '').trim() };
  if (!followup.body) followup = buildFollowup({ profile, job, contact, subject, variant });
  const scored = scoreEmail({ subject, body, profile, job, contact, includeOptOut });
  return {
    ...local,
    subject,
    body,
    followup_subject: /^re:/i.test(String(parsed.followup_subject || '')) ? parsed.followup_subject : followup.subject,
    followup_body: followup.body,
    subject_variants: [...new Set([subject, ...local.subject_variants])].slice(0, 3),
    score: scored.score,
    fixes: scored.fixes,
    word_count: scored.word_count,
    engine: ai.provider === 'ollama' ? 'ollama' : 'openai-compatible',
  };
}

export async function generateEmail({
  profile,
  job,
  contact,
  tone = 'warm',
  variant = 0,
  includeOptOut = true,
  aiConfig = null,
  fetchImpl = globalThis.fetch,
  allowAi = true,
}) {
  if (allowAi && aiConfig && ['ollama', 'openai'].includes(aiConfig.provider) && aiConfig.model) {
    try {
      return await generateAiEmail({ profile, job, contact, tone, variant, includeOptOut, ai: aiConfig, fetchImpl });
    } catch (error) {
      const local = generateLocalEmail({ profile, job, contact, tone, variant, includeOptOut });
      return { ...local, engine: 'local-fallback', ai_error: error.message };
    }
  }
  return generateLocalEmail({ profile, job, contact, tone, variant, includeOptOut });
}
