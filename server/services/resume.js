import mammoth from 'mammoth';
import { extractText as extractPdfText, getDocumentProxy } from 'unpdf';

export const MAX_RESUME_BYTES = 10 * 1024 * 1024;

export const sampleResumeText = `MAYA SHARMA
Bengaluru, India • maya.sharma@example.com • +91 98765 43210
linkedin.com/in/mayasharma • github.com/mayasharma

SUMMARY
Final-year Computer Science student who turns messy data into decisions. Comfortable owning a problem from raw SQL to a dashboard a busy team actually uses.

SKILLS
SQL, Python, Excel, Power BI, Statistics, A/B Testing, React, JavaScript, Git, Data Visualization

EXPERIENCE
Data Analyst Intern — Canteenly (Jun 2026 – Sep 2026)
• Built a SQL and Power BI dashboard used by 600 students every week, cutting manual reporting from 6 hours to 45 minutes.
• Analyzed 18,000 campus orders to find a checkout drop-off, then redesigned the flow and lifted repeat orders by 11%.
• Automated weekly reports with Python scripts, saving the operations team about 5 hours a week.

PROJECTS
Campus Spend Tracker — React, Node.js, SQLite (2026)
• Built a budgeting web app adopted by 300 students, with a 4.6/5 average rating.
• Wrote 40+ SQL queries and added CSV export for monthly spending reviews.

ACHIEVEMENTS
• Won 2nd place among 84 teams at HackBengaluru 2026 for a fraud-detection dashboard.
• Completed Google Data Analytics Professional Certificate (2026).

EDUCATION
B.Tech in Computer Science, Riverview Institute of Technology, Bengaluru — 2027
CGPA: 8.7/10
`;

export async function extractResumeText({ buffer, filename = '', mimetype = '' }) {
  if (!buffer || !buffer.length) throw new HttpError(400, 'The uploaded file is empty.');
  if (buffer.length > MAX_RESUME_BYTES) throw new HttpError(413, 'That file is over 10MB. Please upload a smaller PDF or DOCX.');

  const lower = filename.toLowerCase();
  const isPdf = mimetype === 'application/pdf' || lower.endsWith('.pdf');
  const isDocx = mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || lower.endsWith('.docx');
  const isText = mimetype.startsWith('text/') || /\.(txt|md|markdown)$/.test(lower);

  if (isPdf) {
    try {
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      const result = await extractPdfText(pdf, { mergePages: true });
      const text = String(result.text || '').trim();
      if (!text) throw new Error('No selectable text found in PDF.');
      return text;
    } catch (error) {
      throw new HttpError(422, `We couldn't read text from that PDF. If it is a scanned image, export a text-based PDF or paste your resume text instead. (${error.message})`);
    }
  }
  if (isDocx) {
    try {
      const result = await mammoth.extractRawText({ buffer });
      return String(result.value || '').trim();
    } catch (error) {
      throw new HttpError(422, `We couldn't read that DOCX file. Try exporting it as a PDF or paste the text instead. (${error.message})`);
    }
  }
  if (isText) return buffer.toString('utf8').trim();

  // Some browsers send an empty MIME type; sniff for PDF magic bytes as a fallback.
  if (buffer.subarray(0, 5).toString() === '%PDF-') {
    try {
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      const result = await extractPdfText(pdf, { mergePages: true });
      return String(result.text || '').trim();
    } catch {
      /* handled below */
    }
  }
  throw new HttpError(415, 'Please upload a PDF, DOCX or plain-text resume.');
}

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const SKILL_DICTIONARY = [
  'SQL', 'Python', 'Java', 'JavaScript', 'TypeScript', 'C++', 'C#', 'Go', 'Rust', 'Ruby', 'PHP', 'Kotlin', 'Swift', 'R',
  'React', 'Next.js', 'Vue', 'Angular', 'Node.js', 'Express', 'Django', 'Flask', 'FastAPI', 'Spring Boot', 'Rails',
  'HTML', 'CSS', 'Tailwind', 'Sass', 'Redux', 'GraphQL', 'REST APIs', 'PostgreSQL', 'MySQL', 'SQLite', 'MongoDB', 'Redis',
  'Excel', 'Power BI', 'Tableau', 'Looker', 'Google Analytics', 'Data Analysis', 'Data Visualization', 'Statistics', 'A/B Testing',
  'Machine Learning', 'Deep Learning', 'NLP', 'Computer Vision', 'TensorFlow', 'PyTorch', 'scikit-learn', 'Pandas', 'NumPy',
  'AWS', 'Azure', 'GCP', 'Docker', 'Kubernetes', 'Terraform', 'Linux', 'Git', 'GitHub Actions', 'CI/CD', 'Jenkins',
  'Figma', 'Sketch', 'Adobe XD', 'Photoshop', 'Illustrator', 'UI Design', 'UX Research', 'Wireframing', 'Prototyping',
  'SEO', 'Content Marketing', 'Google Ads', 'Meta Ads', 'HubSpot', 'Salesforce', 'Email Marketing', 'Copywriting',
  'Financial Modeling', 'Accounting', 'QuickBooks', 'Bloomberg', 'Product Management', 'Jira', 'Notion', 'Agile', 'Scrum',
  'Project Management', 'Communication', 'Leadership', 'Problem Solving', 'Customer Success', 'Recruiting', 'Hiring',
  'Spark', 'Airflow', 'dbt', 'Snowflake', 'BigQuery', 'Databricks', 'Kafka', 'Microservices', 'System Design',
];

const ROLE_WORDS = /(engineer|developer|analyst|scientist|designer|manager|intern|consultant|marketer|researcher|student|architect|administrator|associate|specialist|writer|accountant|recruiter|product|operations|founder)/i;
const ACTION_VERBS = /^(built|led|designed|analy[sz]ed|created|developed|improved|cut|increased|lifted|launched|reduced|grew|managed|ran|organized|wrote|shipped|deployed|implemented|streamlined|trained|coordinated|spearheaded|delivered|automated|won|completed|drove|generated|saved|boosted|scaled|owned|conducted|produced|earned|published|taught|mentored|migrated|optimized|optimi[sz]ed|raised|secured|closed|negotiated|forecasted|modeled|modelled)\b/i;
const BULLET_RE = /^\s*(?:[•●▪◦*\-–—]|\d+[.)])\s+/;

const CITY_WORDS = [
  'Bengaluru', 'Bangalore', 'Mumbai', 'Delhi', 'New Delhi', 'Gurgaon', 'Gurugram', 'Noida', 'Hyderabad', 'Chennai', 'Kolkata',
  'Pune', 'Ahmedabad', 'Jaipur', 'Chandigarh', 'Indore', 'Coimbatore', 'Kochi', 'Trivandrum', 'Thiruvananthapuram', 'Bhopal',
  'Lucknow', 'Nagpur', 'Surat', 'Vadodara', 'Visakhapatnam', 'Mysore', 'Mysuru', 'Dehradun', 'Patna', 'Raipur', 'Bhubaneswar',
  'London', 'New York', 'San Francisco', 'Seattle', 'Austin', 'Boston', 'Chicago', 'Toronto', 'Vancouver', 'Berlin', 'Paris',
  'Amsterdam', 'Dublin', 'Singapore', 'Dubai', 'Abu Dhabi', 'Sydney', 'Melbourne', 'Auckland', 'Tokyo', 'Seoul', 'Remote',
];

function cleanLine(line) {
  return String(line || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function titleCaseSkill(skill) {
  const special = {
    sql: 'SQL', 'c++': 'C++', 'c#': 'C#', javascript: 'JavaScript', typescript: 'TypeScript', react: 'React', 'next.js': 'Next.js',
    'node.js': 'Node.js', postgresql: 'PostgreSQL', mysql: 'MySQL', sqlite: 'SQLite', mongodb: 'MongoDB', 'power bi': 'Power BI',
    'a/b testing': 'A/B Testing', 'machine learning': 'Machine Learning', 'deep learning': 'Deep Learning', nlp: 'NLP',
    'computer vision': 'Computer Vision', tensorflow: 'TensorFlow', pytorch: 'PyTorch', 'scikit-learn': 'scikit-learn',
    pandas: 'Pandas', numpy: 'NumPy', aws: 'AWS', gcp: 'GCP', 'ci/cd': 'CI/CD', 'rest apis': 'REST APIs', 'ux research': 'UX Research',
    'ui design': 'UI Design', 'ux design': 'UX Design', html: 'HTML', css: 'CSS', 'google analytics': 'Google Analytics',
    'google ads': 'Google Ads', 'meta ads': 'Meta Ads', hubspot: 'HubSpot', salesforce: 'Salesforce', jira: 'Jira', notion: 'Notion',
    'github actions': 'GitHub Actions', go: 'Go', r: 'R', tailwind: 'Tailwind', sass: 'Sass', graphql: 'GraphQL',
    airflow: 'Airflow', dbt: 'dbt', snowflake: 'Snowflake', bigquery: 'BigQuery', databricks: 'Databricks', kafka: 'Kafka',
    'system design': 'System Design', 'financial modeling': 'Financial Modeling', quickbooks: 'QuickBooks', bloomberg: 'Bloomberg',
  };
  return special[skill.toLowerCase()] || skill;
}

function sectionOf(line) {
  const clean = line.replace(/^[#*\s]+/, '').replace(/[:\s]+$/, '').toLowerCase();
  if (clean.length > 42) return null;
  if (/^(professional\s+)?summary$|^profile$|^objective$|^about( me)?$/.test(clean)) return 'summary';
  if (/^(technical\s+|core\s+|key\s+)?skills?$|^technologies$|^tools(?: ?(&|and) ?(?:technologies|skills))?$|^tech(nical)? stack$|^competencies$|^core competencies$/.test(clean)) return 'skills';
  if (/^(work\s+|professional\s+|relevant\s+)?experience$|^employment( history)?$|^work history$|^internships?$/.test(clean)) return 'experience';
  if (/^(academic\s+|personal\s+|key\s+|selected\s+)?projects?$/.test(clean)) return 'projects';
  if (/^(education|academics?|academic background|qualifications)$/.test(clean)) return 'education';
  if (/^(achievements?|accomplishments?|awards?|honors?|honours?|highlights?|certifications?|certificates)$/.test(clean)) return 'achievements';
  return null;
}

function splitSections(lines) {
  const sections = { header: [] };
  let current = 'header';
  for (const raw of lines) {
    const line = cleanLine(raw);
    if (!line) continue;
    const sec = sectionOf(line);
    if (sec) {
      current = sec;
      if (!sections[current]) sections[current] = [];
      continue;
    }
    if (!sections[current]) sections[current] = [];
    sections[current].push(line);
  }
  return sections;
}

function extractLinks(text) {
  const urlRe = /(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})(\/[^\s,;)]*)?/gi;
  const links = { linkedin: '', github: '', portfolio: '' };
  // Email domains are not portfolio links.
  const scrubbed = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ' ');
  for (const match of scrubbed.matchAll(urlRe)) {
    const host = match[1].toLowerCase();
    const hasSchemeOrWww = /^(?:https?:\/\/|www\.)/i.test(match[0]);
    const hasPath = Boolean(match[2]);
    if (!hasSchemeOrWww && !hasPath) continue;
    const full = `https://${match[1]}${match[2] || ''}`.replace(/[.)]+$/, '');
    if (host.includes('linkedin.com') && !links.linkedin) links.linkedin = full;
    else if (host.includes('github.com') && !links.github) links.github = full;
    else if (!host.includes('example.com') && !/\.(pdf|docx?)$/i.test(host) && !links.portfolio) links.portfolio = full;
  }
  return links;
}

function tidyName(value) {
  const name = String(value || '').trim();
  if (!name) return '';
  if (name === name.toUpperCase()) {
    return name.toLowerCase().replace(/\b[a-zà-öø-ÿ]/g, (c) => c.toUpperCase());
  }
  return name;
}

function looksLikeName(line) {
  if (!line || line.length > 48) return false;
  if (/[@\d]|https?:|www\.|linkedin|github/.test(line)) return false;
  if (ROLE_WORDS.test(line) || /resume|curriculum vitae|vitae/i.test(line)) return false;
  const words = line.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 4) return false;
  return words.every((w) => /^[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’.-]*\.?$/.test(w) || /^(de|da|van|von|der|la|bin|al)$/i.test(w));
}

function extractLocation(text, sections) {
  const explicit = text.match(/(?:location|based in|city)\s*[:\-–]\s*([^\n|•]{2,50})/i);
  if (explicit) return cleanLine(explicit[1]).replace(/[.,;]+$/, '');
  for (const line of sections.header.slice(0, 8)) {
    for (const city of CITY_WORDS) {
      const re = new RegExp(`\\b${city}\\b`, 'i');
      const m = line.match(re);
      if (m) {
        if (/remote/i.test(m[0]) && line.length > 18) continue;
        const parts = line.split(/[•|·]/).map((p) => cleanLine(p));
        const hit = parts.find((p) => re.test(p));
        return cleanLine(hit || m[0]).slice(0, 60);
      }
    }
  }
  return '';
}

function extractSkills(sections, fullText) {
  const found = [];
  const add = (skill) => {
    const cleaned = cleanLine(skill).replace(/^[•●▪◦*\-–—\s]+/, '').replace(/[.;]+$/, '');
    if (!cleaned || cleaned.length > 34 || cleaned.split(/\s+/).length > 4) return;
    if (!/[A-Za-z]/.test(cleaned)) return;
    const canonical = titleCaseSkill(cleaned);
    if (!found.some((s) => s.toLowerCase() === canonical.toLowerCase())) found.push(canonical);
  };

  for (const line of sections.skills || []) {
    let content = line.replace(/^[^:]{1,24}:\s*/, (m) => (line.includes(',') || line.includes('|') ? m : ''));
    for (const part of content.split(/[,|;•●▪◦·]/)) add(part);
  }

  const lowerText = fullText.toLowerCase();
  for (const skill of SKILL_DICTIONARY) {
    const escaped = skill.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^a-z0-9+#.])${escaped}([^a-z0-9+#.]|$)`, 'i');
    if (re.test(lowerText) && !found.some((s) => s.toLowerCase() === skill.toLowerCase())) found.push(skill);
  }
  return found.slice(0, 24);
}

function extractAchievements(sections, fullText) {
  const pool = [];
  for (const key of ['experience', 'projects', 'achievements']) {
    for (const line of sections[key] || []) {
      const wasBullet = BULLET_RE.test(line);
      const text = cleanLine(line.replace(BULLET_RE, ''));
      if (!text) continue;
      if (sectionOf(text)) continue;
      if (text.length < 12) continue;
      const hasNumber = /(\d|\b(one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|million)\b)/i.test(text);
      const startsVerb = ACTION_VERBS.test(text);
      const isHeadingLike = !wasBullet && !hasNumber && !/[.]/.test(text) && text.length < 85;
      if (isHeadingLike) continue;
      let score = 0;
      if (hasNumber) score += 2;
      if (wasBullet) score += 1;
      if (startsVerb) score += 1;
      if (text.length >= 35 && text.length <= 230) score += 1;
      if (/\b(built|designed|led|created|automated|analysed|analyzed|won|increased|lifted|reduced|cut|saved|improved|launched|developed)\b/i.test(text)) score += 1;
      pool.push({ text: text.slice(0, 240), score });
    }
  }
  if (pool.length === 0) {
    for (const sentence of fullText.split(/(?<=[.!?])\s+|\n+/)) {
      const s = cleanLine(sentence.replace(BULLET_RE, ''));
      if (s.length >= 25 && s.length <= 230 && /\d/.test(s) && !/@/.test(s) && ACTION_VERBS.test(s)) pool.push({ text: s, score: 2 });
    }
  }
  pool.sort((a, b) => b.score - a.score);
  const out = [];
  for (const item of pool) {
    if (!out.some((x) => x.toLowerCase() === item.text.toLowerCase())) out.push(item.text);
    if (out.length >= 7) break;
  }
  return out;
}

function extractHeadline(sections, lines) {
  for (const key of ['experience', 'projects', 'summary']) {
    for (const line of sections[key] || []) {
      if (BULLET_RE.test(line)) continue;
      const plain = cleanLine(line.replace(/^[#*\s]+/, ''));
      if (!ROLE_WORDS.test(plain)) continue;
      if (plain.length > 120) continue;
      let title = plain.split(/\s+[—–|]\s+|\s+-\s+|\s+at\s+/i)[0].replace(/\s*\([^)]*\)\s*$/, '').trim();
      if (title.length > 60) title = title.slice(0, 60).replace(/\s+\S*$/, '');
      if (title && ROLE_WORDS.test(title)) return title;
    }
  }
  for (const line of sections.summary || []) {
    if (ROLE_WORDS.test(line) && line.length <= 90) return cleanLine(line.replace(/[.!]+$/, ''));
  }
  return '';
}

function extractEducation(sections) {
  const out = [];
  for (const line of sections.education || []) {
    const text = cleanLine(line.replace(BULLET_RE, ''));
    if (text && text.length > 3) out.push(text.slice(0, 200));
    if (out.length >= 4) break;
  }
  return out;
}

function estimateYears(text) {
  const monthNames = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const toMonth = (token, fallbackMonth = 1) => {
    if (!token) return fallbackMonth;
    const m = token.match(/([A-Za-z]{3,9})\.?\s*(\d{4})/);
    if (m) return (Number(m[2]) * 12) + ((monthNames[m[1].slice(0, 3).toLowerCase()] || fallbackMonth) - 1);
    const y = token.match(/(\d{4})/);
    return y ? Number(y[1]) * 12 : null;
  };
  let min = Infinity;
  let max = -Infinity;
  const dateToken = '(?:[A-Za-z]{3,9}\\.?\\s*)?(?:19|20)\\d{2}';
  const re = new RegExp(`(${dateToken})\\s*(?:–|—|-|to)\\s*(Present|Current|Now|${dateToken})`, 'gi');
  for (const m of text.matchAll(re)) {
    const start = toMonth(m[1], 1);
    const end = /present|current|now/i.test(m[2]) ? (new Date().getFullYear() * 12 + new Date().getMonth()) : toMonth(m[2], 12);
    if (start != null && end != null && end >= start) {
      min = Math.min(min, start);
      max = Math.max(max, end);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return 0;
  return Math.max(0, Math.round(((max - min) / 12) * 10) / 10);
}

function suggestRole(headline, skills) {
  const text = `${headline} ${skills.join(' ')}`.toLowerCase();
  if (/(data analyst|power bi|tableau|excel|sql|statistics|data visualization|looker|a\/b testing)/.test(text) && /(sql|excel|power bi|tableau|python|statistics|looker)/.test(text)) return 'Data Analyst';
  if (/(machine learning|pytorch|tensorflow|deep learning|nlp)/.test(text)) return 'Machine Learning Engineer';
  if (/(frontend|react|next\.js|vue|angular|html|css|javascript|typescript)/.test(text)) return 'Frontend Engineer';
  if (/(backend|node\.js|django|flask|fastapi|java|spring|go|rust|api)/.test(text)) return 'Backend Engineer';
  if (/(product manager|product management|roadmap|prd)/.test(text)) return 'Product Manager';
  if (/(ui design|ux research|figma|wireframing|prototyping|product design)/.test(text)) return 'Product Designer';
  if (/(marketing|seo|content|google ads|meta ads|social media)/.test(text)) return 'Marketing Associate';
  if (/(finance|accounting|financial modeling|audit|tax)/.test(text)) return 'Finance Analyst';
  if (headline) {
    return headline
      .replace(/\b(intern|student|aspiring|junior|senior|associate)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim() || 'Software Engineer';
  }
  return 'Software Engineer';
}

export function parseResumeText(rawText) {
  const text = String(rawText || '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
  if (text.trim().length < 30) throw new HttpError(422, 'That resume looks too short to read. Paste a little more text and try again.');
  const rawLines = text.split('\n').map(cleanLine).filter(Boolean);
  const sections = splitSections(rawLines);

  const email = (text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i) || [''])[0].toLowerCase();
  const phoneMatch = text.match(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{4,5}/);
  const phone = phoneMatch && phoneMatch[0].replace(/\s+/g, ' ').trim().length >= 8 ? phoneMatch[0].trim() : '';

  let name = '';
  for (const line of rawLines.slice(0, 8)) {
    if (looksLikeName(line.replace(/[|•].*$/, '').trim())) {
      name = tidyName(line.replace(/[|•].*$/, '').trim());
      break;
    }
  }
  const links = extractLinks(text);
  const location = extractLocation(text, sections);
  const skills = extractSkills(sections, text);
  const headline = extractHeadline(sections, rawLines);
  const achievements = extractAchievements(sections, text);
  const education = extractEducation(sections);
  const yearsExperience = estimateYears(text);
  const summaryLines = (sections.summary || []).slice(0, 3).join(' ').slice(0, 420);
  const role = suggestRole(headline || summaryLines, skills);
  let summary = summaryLines;
  if (!summary) {
    const bits = [];
    if (headline) bits.push(headline);
    if (skills.length) bits.push(`Hands-on with ${skills.slice(0, 5).join(', ')}.`);
    if (achievements[0]) bits.push(achievements[0]);
    summary = bits.join(' ').slice(0, 420);
  }

  return normalizeProfile({
    name,
    email,
    phone,
    location,
    headline: headline || role,
    summary,
    skills,
    achievements,
    experience: (sections.experience || []).slice(0, 6).map((l) => l.replace(BULLET_RE, '').slice(0, 220)),
    education,
    links,
    yearsExperience,
    targets: {
      role,
      location: location && !/remote/i.test(location) ? location : '',
      remoteOnly: /\bremote\b/i.test(text) && !location,
    },
  });
}

function stringArray(value, limit = 20, maxLen = 260) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const clean = cleanLine(item).slice(0, maxLen);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

export function normalizeProfile(input = {}, existing = null) {
  const base = existing || {};
  const targetBase = base.targets || {};
  const t = input.targets || {};
  const cleanStr = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const allowedTones = ['warm', 'direct', 'formal'];
  const employmentTypes = stringArray(t.employmentTypes ?? targetBase.employmentTypes, 6, 40);
  const avoid = t.avoidCompanies !== undefined
    ? (Array.isArray(t.avoidCompanies) ? t.avoidCompanies : String(t.avoidCompanies).split(/[\n,]/))
    : (targetBase.avoidCompanies || []);
  const linksIn = input.links || base.links || {};
  const profile = {
    name: cleanStr(input.name ?? base.name, 80),
    email: cleanStr(input.email ?? base.email, 120).toLowerCase(),
    phone: cleanStr(input.phone ?? base.phone, 40),
    location: cleanStr(input.location ?? base.location, 80),
    headline: cleanStr(input.headline ?? base.headline, 120),
    summary: cleanStr(input.summary ?? base.summary, 700),
    skills: stringArray(input.skills ?? base.skills, 30, 40),
    achievements: stringArray(input.achievements ?? base.achievements, 10, 260),
    experience: stringArray(input.experience ?? base.experience, 12, 260),
    education: stringArray(input.education ?? base.education, 8, 220),
    links: {
      linkedin: cleanStr(linksIn.linkedin ?? base.links?.linkedin, 240),
      github: cleanStr(linksIn.github ?? base.links?.github, 240),
      portfolio: cleanStr(linksIn.portfolio ?? base.links?.portfolio, 240),
    },
    yearsExperience: (() => {
      const n = Number(input.yearsExperience ?? base.yearsExperience ?? 0);
      return Number.isFinite(n) ? Math.max(0, Math.min(50, Math.round(n * 10) / 10)) : 0;
    })(),
    targets: {
      role: cleanStr(t.role ?? targetBase.role, 100),
      location: cleanStr(t.location ?? targetBase.location, 80),
      remoteOnly: Boolean(t.remoteOnly ?? targetBase.remoteOnly ?? false),
      minPay: cleanStr(t.minPay ?? targetBase.minPay, 60),
      employmentTypes: employmentTypes.map((x) => x.slice(0, 36)),
      tone: allowedTones.includes(t.tone ?? targetBase.tone) ? (t.tone ?? targetBase.tone) : 'warm',
      avoidCompanies: stringArray(avoid, 40, 80),
    },
    onboardingComplete: Boolean(input.onboardingComplete ?? base.onboardingComplete ?? false),
    resumeUpdatedAt: cleanStr(input.resumeUpdatedAt ?? base.resumeUpdatedAt, 40) || new Date().toISOString(),
  };
  return profile;
}
