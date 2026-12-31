import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreJob, fitLabel, tokenize, updateJobScores } from '../server/services/matching.js';
import { freshCtx, seedProfile, addJob } from './helpers.js';
import { one } from '../server/db.js';

function baseProfile(overrides = {}) {
  return {
    name: 'Maya Sharma',
    yearsExperience: 0,
    skills: ['SQL', 'Python', 'Excel', 'Power BI', 'Statistics', 'A/B Testing'],
    targets: {
      role: 'Data Analyst',
      location: 'Bengaluru, India',
      remoteOnly: false,
      employmentTypes: ['Full-time'],
      avoidCompanies: [],
      ...overrides.targets,
    },
    ...overrides,
  };
}

function baseJob(overrides = {}) {
  return {
    title: 'Data Analyst',
    company: 'Northstar Labs',
    location: 'Bengaluru, India',
    remote: false,
    salary: '₹10–14 LPA',
    tags: ['SQL', 'Power BI'],
    posted_at: new Date().toISOString(),
    description:
      'We are hiring a Data Analyst to build SQL models, automate reporting with Python, and craft Power BI dashboards. You will use Excel and statistics to guide product decisions every week. ' +
      'This is a full-time role based in Bengaluru with a collaborative analytics team and clear growth paths. '.repeat(3),
    ...overrides,
  };
}

test('tokenize lowercases, drops stopwords and keeps technical tokens', () => {
  const tokens = tokenize('Senior Data Analyst (Remote) — SQL, Python & A/B Testing');
  assert.ok(tokens.includes('data'));
  assert.ok(tokens.includes('analyst'));
  assert.ok(tokens.includes('sql'));
  assert.ok(tokens.includes('python'));
  assert.ok(tokens.includes('testing'));
  assert.ok(!tokens.includes('a'), 'single-letter tokens are dropped');
  assert.ok(!tokens.includes('senior'), 'seniority words are treated as stopwords');
  assert.ok(!tokens.includes('remote'));
});

test('scoreJob gives a strong fit to an exact role with matching skills and location', () => {
  const result = scoreJob(baseProfile(), baseJob());
  assert.ok(result.score >= 85, `expected strong score, got ${result.score}`);
  assert.equal(fitLabel(result.score), 'Strong fit');
  assert.deepEqual(result.reasons.length >= 2, true);
  assert.ok(result.reasons.some((r) => /Title matches/i.test(r)));
  assert.ok(result.reasons.some((r) => /Location fits Bengaluru/i.test(r)));
  assert.ok(result.matchedSkills.includes('SQL'));
  assert.ok(result.matchedSkills.includes('Power BI'));
  assert.equal(result.breakdown.role, 35);
  assert.ok(result.breakdown.skills >= 24);
  assert.equal(result.breakdown.location, 15);
});

test('remote-only preference rewards remote roles and penalises on-site ones', () => {
  const profile = baseProfile({ targets: { remoteOnly: true } });
  const remote = scoreJob(profile, baseJob({ location: 'Remote (India)', remote: true }));
  const onsite = scoreJob(profile, baseJob({ location: 'Bengaluru, India', remote: false }));
  assert.ok(remote.score > onsite.score, 'remote should outrank on-site for remote-only candidates');
  assert.ok(remote.reasons.some((r) => /Remote/i.test(r)));
  assert.ok(!onsite.reasons.some((r) => /Remote/i.test(r)));
  assert.equal(remote.breakdown.location, 15);
  assert.equal(onsite.breakdown.location, 0);
  assert.ok(onsite.breakdown.penalty >= 10);
});

test('adjacent titles score lower than exact matches and avoid-list companies are penalised', () => {
  const profile = baseProfile();
  const exact = scoreJob(profile, baseJob());
  const adjacent = scoreJob(profile, baseJob({ title: 'Product Analyst' }));
  assert.ok(adjacent.score < exact.score, 'adjacent title should score lower');
  assert.ok(adjacent.reasons.some((r) => /Adjacent title/i.test(r)));

  const avoided = scoreJob(
    baseProfile({ targets: { avoidCompanies: ['Northstar Labs'] } }),
    baseJob(),
  );
  assert.ok(exact.score - avoided.score >= 50, 'avoid list should heavily penalise the company');
  assert.match(avoided.reasons[0], /avoid list/i);
  assert.equal(fitLabel(avoided.score), 'Low fit');
});

test('unrelated roles with no matching skills score low', () => {
  const result = scoreJob(
    baseProfile(),
    baseJob({ title: 'Senior Brand Designer', description: 'Own illustration, typography and campaign visuals for our marketing team.', tags: ['Figma'] }),
  );
  assert.ok(result.score < 50, `expected low score, got ${result.score}`);
  assert.equal(fitLabel(result.score), 'Low fit');
});

test('fitLabel boundaries', () => {
  assert.equal(fitLabel(80), 'Strong fit');
  assert.equal(fitLabel(79), 'Good fit');
  assert.equal(fitLabel(65), 'Good fit');
  assert.equal(fitLabel(64), 'Stretch');
  assert.equal(fitLabel(50), 'Stretch');
  assert.equal(fitLabel(49), 'Low fit');
});

test('region-restricted remote roles do not get open-remote credit for a candidate elsewhere', () => {
  const usOnly = scoreJob(baseProfile(), baseJob({ location: 'US Only', remote: true }));
  assert.ok(usOnly.breakdown.location <= 2, `expected no remote credit, got ${usOnly.breakdown.location}`);
  assert.ok(usOnly.breakdown.penalty >= 24, 'region mismatch should add a meaningful penalty');
  assert.ok(usOnly.score < 65, `a US-only role is not a Good fit for a Bengaluru candidate (got ${usOnly.score})`);
  assert.ok(usOnly.reasons.some((r) => /limited to US Only/i.test(r)));

  const indiaRemote = scoreJob(baseProfile(), baseJob({ location: 'Remote (India)', remote: true }));
  assert.equal(indiaRemote.breakdown.location, 15, 'a remote role open to India still fits');
  assert.ok(indiaRemote.score > usOnly.score);
});

test('title relevance caps and seniority keep unrelated or over-levelled roles out of the good-fit band', () => {
  const mismatched = scoreJob(
    baseProfile(),
    baseJob({
      title: 'Senior Software Engineer',
      location: 'Remote',
      remote: true,
      tags: ['SQL', 'Python', 'Power BI'],
      description: baseJob().description.replace(/Data Analyst/g, 'Senior Software Engineer'),
    }),
  );
  assert.equal(mismatched.breakdown.titleMatch, 'none');
  assert.equal(mismatched.breakdown.cap, 49);
  assert.ok(mismatched.score < 50, `expected Low fit for a non-analyst title, got ${mismatched.score}`);
  assert.equal(fitLabel(mismatched.score), 'Low fit');

  const adjacent = scoreJob(baseProfile(), baseJob({ title: 'Product Analyst' }));
  assert.equal(adjacent.breakdown.titleMatch, 'partial');
  assert.equal(adjacent.breakdown.cap, 74);
  assert.ok(adjacent.score <= 74);
  assert.notEqual(fitLabel(adjacent.score), 'Strong fit');

  const senior = scoreJob(baseProfile(), baseJob({ title: 'Senior Data Analyst' }));
  const plain = scoreJob(baseProfile(), baseJob({ title: 'Data Analyst' }));
  assert.ok(senior.score <= plain.score - 8, 'a senior title is penalised for an early-career profile');
  assert.equal(senior.breakdown.titleMatch, 'exact');
});

test('updateJobScores stores computed scores for all saved jobs', () => {
  const ctx = freshCtx();
  try {
    const profile = seedProfile(ctx);
    const strong = addJob(ctx, { title: 'Data Analyst' });
    const weak = addJob(ctx, { title: 'Brand Designer', company: 'Pigment Studio', company_domain: 'pigment.example', description: 'Illustration and typography for campaigns.' });
    assert.equal(updateJobScores(ctx.db, profile), 2);
    const strongRow = one(ctx.db, 'SELECT score, reasons FROM jobs WHERE id = ?', strong.id);
    const weakRow = one(ctx.db, 'SELECT score, reasons FROM jobs WHERE id = ?', weak.id);
    assert.ok(strongRow.score > weakRow.score);
    assert.ok(JSON.parse(strongRow.reasons).length >= 1);
    assert.ok(Number(strongRow.score) >= 80);
  } finally {
    ctx.close();
  }
});
