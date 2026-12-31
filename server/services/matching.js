import { many, run, parseJson } from '../db.js';

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'for', 'in', 'on', 'at', 'to', 'with', 'as', 'by', 'from', 'is', 'are', 'be',
  'job', 'role', 'position', 'opening', 'remote', 'full', 'time', 'part', 'intern', 'internship', 'senior', 'junior',
  'associate', 'staff', 'lead', 'principal', 'head', 'manager', 'director', 'mid', 'level', 'entry', 'fresher', 'work',
]);

export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9+#./\s-]/g, ' ')
    .split(/[\s/]+/)
    .map((t) => t.replace(/^[-.]+|[-.]+$/g, ''))
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasWord(haystack, needle) {
  const n = String(needle || '').trim().toLowerCase();
  if (!n) return false;
  if (n.length <= 3) {
    // Avoid matching "go", "r", "c" inside ordinary words.
    return new RegExp(`(^|[^a-z0-9+#])${escapeRegex(n)}([^a-z0-9+#]|$)`, 'i').test(haystack);
  }
  return haystack.includes(n);
}

const SENIOR_HEAVY_RE = /\b(staff|principal|distinguished|head of|director|vp|vice president|chief|cto|ceo|coo|cfo|cmo|cpo|president|owner|managing partner)\b/i;
const SENIOR_LIGHT_RE = /\b(senior|sr\.?|lead)\b/i;
const INTERN_RE = /\b(intern|internship|trainee|new grad)\b/i;
const EARLY_RE = /\b(intern|internship|trainee|new grad|entry[- ]level|junior|jr\.?)\b/i;

// Remote is not borderless: "US Only", "Remote, United Kingdom" and "EMEA" are
// restricted to a region. These buckets let us compare a job's location with
// the candidate's target location instead of rewarding any remote listing.
const LOCATION_ZONES = [
  { key: 'india', re: /\b(india|indian|bengaluru|bangalore|hyderabad|pune|mumbai|delhi|new delhi|ncr|gurugram|gurgaon|noida|chennai|kolkata|ahmedabad|jaipur|kochi|chandigarh)\b/i },
  { key: 'us', re: /(?:^|[\s,(/])(?:united states(?: of america)?|north america|usa?|u\.s\.?a?\.?)(?=$|[\s,;)/])|\b(new york|san francisco|california|seattle|austin|boston|chicago|denver|atlanta|dallas|washington|texas)\b/i },
  { key: 'canada', re: /\b(canada|canadian|toronto|vancouver|montreal|ontario|british columbia|quebec)\b/i },
  { key: 'uk', re: /\b(united kingdom|uk|u\.k\.?|london|manchester|england|scotland|wales|britain|british)\b/i },
  { key: 'europe', re: /\b(europe|european|emea|eu|germany|berlin|munich|france|paris|spain|madrid|barcelona|netherlands|amsterdam|portugal|lisbon|poland|warsaw|sweden|stockholm|ireland|dublin|switzerland|zurich|italy|milan|estonia|tallinn|czech|romania|ukraine|austria|vienna|belgium|brussels|denmark|copenhagen|norway|oslo|finland|helsinki)\b/i },
  { key: 'apac', re: /\b(apac|asia|singapore|australia|sydney|melbourne|japan|tokyo|indonesia|jakarta|philippines|vietnam|malaysia|new zealand|auckland|hong kong|korea|seoul|china|shanghai|beijing|taiwan|taipei|thailand|bangkok)\b/i },
  { key: 'latam', re: /\b(latam|latin america|south america|brazil|brasil|argentina|mexico|colombia|chile|peru|uruguay)\b/i },
  { key: 'africa', re: /\b(africa|nigeria|kenya|south africa|cape town|lagos|nairobi|egypt|cairo|morocco|ghana)\b/i },
  { key: 'middle_east', re: /\b(middle east|uae|dubai|abu dhabi|saudi|riyadh|israel|tel aviv|qatar|doha)\b/i },
];

const ZONE_ALIASES = [['india', 'apac'], ['uk', 'europe']];

export function detectLocationZones(location) {
  const text = String(location || '');
  if (!text.trim()) return [];
  return LOCATION_ZONES.filter((zone) => zone.re.test(text)).map((zone) => zone.key);
}

function zonesOverlap(a, b) {
  for (const x of a) {
    for (const y of b) {
      if (x === y) return true;
      if (ZONE_ALIASES.some(([p, q]) => (x === p && y === q) || (x === q && y === p))) return true;
    }
  }
  return false;
}

export function scoreJob(profile, job) {
  const targets = profile?.targets || {};
  const title = String(job.title || '');
  const titleLower = title.toLowerCase();
  const description = String(job.description || '');
  const descLower = description.toLowerCase();
  const tags = Array.isArray(job.tags) ? job.tags.join(' ') : String(job.tags || '');
  const tagsLower = tags.toLowerCase();
  const haystack = `${titleLower} ${tagsLower} ${descLower}`;
  const reasons = [];

  // 1. Role match — 35 points
  const role = String(targets.role || '').trim();
  const roleLower = role.toLowerCase().replace(/\s+/g, ' ');
  let roleScore = 12;
  let titleMatch = 'none'; // exact | partial | desc | none
  if (roleLower) {
    const roleTokens = tokenize(role);
    const titleTokens = new Set(tokenize(title));
    if (titleLower.includes(roleLower)) {
      roleScore = 35;
      titleMatch = 'exact';
      reasons.push(`Title matches “${role}”`);
    } else if (roleTokens.length) {
      const inTitle = roleTokens.filter((t) => titleTokens.has(t));
      const inRest = roleTokens.filter((t) => !titleTokens.has(t) && hasWord(haystack, t)).length;
      if (inTitle.length === roleTokens.length) {
        roleScore = 35;
        titleMatch = 'exact';
        reasons.push(`Title matches “${role}”`);
      } else if (inTitle.length > 0) {
        const share = inTitle.length / roleTokens.length;
        roleScore = Math.round(6 + 14 * share);
        titleMatch = 'partial';
        reasons.push(`Adjacent title — shares ${inTitle.map((t) => `“${t}”`).join(', ')} with your target role`);
      } else if (inRest === roleTokens.length) {
        roleScore = 12;
        titleMatch = 'desc';
        reasons.push(`Your target role, “${role}”, is mentioned in the description`);
      } else if (inRest > 0) {
        roleScore = 8;
        titleMatch = 'desc';
        reasons.push(`Title does not match “${role}” — only a related word appears in the description`);
      } else {
        roleScore = 4;
        reasons.push(`Title does not match “${role}”`);
      }
    }
  }

  // 2. Skills match — 30 points
  const skills = Array.isArray(profile?.skills) ? profile.skills.filter(Boolean) : [];
  const matchedSkills = skills.filter((skill) => hasWord(haystack, skill));
  const skillScore = Math.min(30, matchedSkills.length * 6);
  if (matchedSkills.length) {
    const names = matchedSkills.slice(0, 5).join(', ');
    reasons.push(`Uses ${matchedSkills.length} of your skills: ${names}`);
  }

  // 3. Location match — 15 points
  let locationScore = 8;
  let locationReason = '';
  let locationMismatch = false;
  const targetLocation = String(targets.location || '').trim();
  const jobLocation = String(job.location || '').trim();
  const jobLocationLower = jobLocation.toLowerCase();
  const jobZones = detectLocationZones(jobLocation);
  const targetZones = detectLocationZones(targetLocation);
  const genericRemote = /\b(remote|anywhere|worldwide|global|work from home|wfh|distributed|work from anywhere)\b/i.test(jobLocation)
    || /\b(anywhere in the world|worldwide|work from anywhere|fully remote|remote[- ]first)\b/i.test(descLower);
  const jobRemote = Boolean(job.remote) || genericRemote;
  const zonesRestrictedAway = targetZones.length > 0 && jobZones.length > 0 && !zonesOverlap(targetZones, jobZones);
  if (targets.remoteOnly) {
    if (jobRemote && !zonesRestrictedAway) {
      locationScore = 15;
      locationReason = 'Remote — matches your remote-only preference';
    } else {
      locationScore = 0;
      if (zonesRestrictedAway) locationMismatch = true;
    }
  } else if (targetLocation) {
    const locTokens = tokenize(targetLocation);
    const directMatch = locTokens.some((t) => hasWord(jobLocationLower, t));
    if (directMatch) {
      locationScore = 15;
      locationReason = `Location fits ${targetLocation}`;
    } else if (zonesRestrictedAway) {
      locationScore = 2;
      locationMismatch = true;
    } else if (jobZones.length && targetZones.length && zonesOverlap(targetZones, jobZones)) {
      locationScore = 14;
      locationReason = `Location region fits ${targetLocation}`;
    } else if (jobRemote) {
      locationScore = /\b(anywhere|worldwide|global|work from anywhere)\b/i.test(jobLocation) ? 13 : 11;
      locationReason = `Remote role — open to ${targetLocation}`;
    } else if (locTokens.some((t) => t.length > 3 && descLower.includes(t))) {
      locationScore = 8;
      locationReason = `Mentions ${targetLocation} in the description`;
    } else {
      locationScore = 2;
    }
  } else {
    locationScore = jobRemote && !zonesRestrictedAway ? 15 : 10;
    if (jobRemote && !zonesRestrictedAway) locationReason = 'Remote role';
    if (zonesRestrictedAway) locationScore = 4;
  }
  if (locationMismatch) reasons.push(`Location is limited to ${jobLocation || 'another region'}`);
  if (locationReason) reasons.push(locationReason);

  // 4. Employment type — 10 points
  const types = (targets.employmentTypes || []).map((t) => t.toLowerCase());
  const years = Number(profile?.yearsExperience || 0);
  const titleIsIntern = INTERN_RE.test(titleLower);
  let typeScore = 6;
  if (types.length) {
    const wantsIntern = types.some((t) => t.includes('intern') || t.includes('research'));
    const wantsFull = types.some((t) => t.includes('full'));
    if (wantsIntern && titleIsIntern) typeScore = 10;
    else if (wantsFull && !titleIsIntern) typeScore = 10;
    else typeScore = 4;
  } else if (titleIsIntern && years < 2) {
    typeScore = 10;
    reasons.push('Early-career role — matches your experience level');
  }

  // Seniority fit — a penalty, applied even when the employment type matches.
  let seniorityPenalty = 0;
  const heavySeniority = SENIOR_HEAVY_RE.test(title);
  const lightSeniority = !heavySeniority && SENIOR_LIGHT_RE.test(title);
  if (years < 2) {
    if (heavySeniority) {
      seniorityPenalty = 30;
      reasons.push('Seniority looks well above your experience — a stretch role');
    } else if (lightSeniority) {
      seniorityPenalty = 22;
      reasons.push('More senior than your current experience — a stretch role');
    }
  } else if (years < 5) {
    if (heavySeniority) {
      seniorityPenalty = 16;
      reasons.push('Senior leadership title — likely above your current level');
    }
  } else if (years >= 7 && EARLY_RE.test(title)) {
    seniorityPenalty = 8;
    reasons.push('Early-career title — likely below your experience level');
  }
  const asksYears = descLower.match(/\b(\d{1,2})\+?\s*(?:-\s*\d{1,2}\s*)?years?\b/);
  if (asksYears && years < 2 && Number(asksYears[1]) >= 4) {
    seniorityPenalty = Math.max(seniorityPenalty, 14);
  }

  // 5. Listing quality / freshness — 10 points
  let quality = 0;
  if (description.length > 400) quality += 3;
  else if (description.length > 150) quality += 1;
  if (String(job.salary || '').trim()) quality += 3;
  const posted = Date.parse(job.posted_at || '');
  if (Number.isFinite(posted)) {
    const ageDays = (Date.now() - posted) / 86400000;
    if (ageDays <= 14) quality += 4;
    else if (ageDays <= 45) quality += 2;
  } else {
    quality += 2;
  }

  // Penalties
  let penalty = 0;
  const companyLower = String(job.company || '').toLowerCase();
  const avoid = (targets.avoidCompanies || []).map((c) => String(c).toLowerCase().trim()).filter(Boolean);
  if (avoid.some((c) => c && (companyLower === c || companyLower.includes(c)))) {
    penalty += 55;
    reasons.unshift('Company is on your avoid list');
  }
  if (matchedSkills.length === 0 && roleLower && titleMatch !== 'exact') penalty += 8;
  // A role restricted to another region is not commutable, even remotely.
  if (locationMismatch) penalty += 24;
  penalty += seniorityPenalty;
  if (targets.remoteOnly && !jobRemote) penalty += 10;

  const raw = roleScore + skillScore + locationScore + typeScore + quality - penalty;
  let score = Math.max(0, Math.min(100, Math.round(raw)));

  // Title relevance: a role only counts as a fit if the title is the target
  // role (or shares words with it). Shared skills alone cannot make a software
  // engineering or design role a "Good fit" for a data analyst. Scaling (rather
  // than clamping) keeps relevant non-matches ranked above random ones while
  // capping the band: partial titles top out at 74, non-matches at 49.
  let cap = 100;
  if (roleLower) {
    if (titleMatch === 'partial') cap = 74;
    else if (titleMatch !== 'exact') cap = 49;
  }
  if (cap < 100) score = Math.min(cap, Math.round(score * (cap / 100)));

  // Keep the most useful 3 reasons.
  const uniqueReasons = [];
  for (const reason of reasons) {
    if (reason && !uniqueReasons.includes(reason)) uniqueReasons.push(reason);
    if (uniqueReasons.length >= 3) break;
  }
  if (uniqueReasons.length === 0) uniqueReasons.push('Shares some signals with your profile');
  if (quality >= 7 && uniqueReasons.length < 3) uniqueReasons.push(posted && (Date.now() - posted) / 86400000 <= 14 ? 'Fresh listing with pay listed' : 'Complete listing with pay listed');

  return {
    score,
    reasons: uniqueReasons,
    matchedSkills,
    breakdown: { role: roleScore, skills: skillScore, location: locationScore, type: typeScore, quality, penalty, titleMatch, cap },
  };
}

export function fitLabel(score) {
  if (score >= 80) return 'Strong fit';
  if (score >= 65) return 'Good fit';
  if (score >= 50) return 'Stretch';
  return 'Low fit';
}

export function updateJobScores(db, profile) {
  if (!profile) return 0;
  const rows = many(db, 'SELECT * FROM jobs');
  const stmt = db.prepare('UPDATE jobs SET score = ?, reasons = ?, updated_at = ? WHERE id = ?');
  const now = new Date().toISOString();
  for (const row of rows) {
    const job = { ...row, tags: parseJson(row.tags, []) };
    const { score, reasons } = scoreJob(profile, job);
    stmt.run(score, JSON.stringify(reasons), now, row.id);
  }
  return rows.length;
}
