import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateLocalEmail, generateEmail, scoreEmail, countWords, greetingName, displayRole, pickAchievements,
} from '../server/services/writer.js';
import { parseResumeText, sampleResumeText, normalizeProfile } from '../server/services/resume.js';

const profile = normalizeProfile(parseResumeText(sampleResumeText));
const job = {
  title: 'Data Analyst',
  company: 'Northstar Labs',
  location: 'Bengaluru, India',
  remote: false,
  tags: ['SQL', 'Power BI'],
  description: 'Build SQL models, Python pipelines and Power BI dashboards. Work with Excel and statistics.',
};
const contact = { name: 'Ananya Rao', title: 'Head of Analytics', company: 'Northstar Labs' };

test('countWords ignores URLs and counts only words with letters or digits', () => {
  assert.equal(countWords('Hello there'), 2);
  assert.equal(countWords('See https://example.com/a/b/c now'), 3);
  assert.equal(countWords('one — two – three'), 3);
  assert.equal(countWords('   '), 0);
});

test('greetingName picks the first name (skipping honorifics) and handles team inboxes', () => {
  assert.equal(greetingName({ name: 'Ananya Rao' }), 'Ananya');
  assert.equal(greetingName({ name: 'Dr. Farah Khan' }), 'Farah');
  assert.equal(greetingName({ name: 'Hiring Team' }), 'Hiring Team');
  assert.equal(greetingName({ name: '' }), 'there');
  assert.equal(greetingName(null), 'there');
});

test('displayRole strips the company suffix from a job title', () => {
  assert.equal(displayRole('Data Analyst at Northstar Labs', 'Northstar Labs'), 'Data Analyst');
  assert.equal(displayRole('Data Analyst — Northstar Labs', 'Northstar Labs'), 'Data Analyst');
  assert.equal(displayRole('', ''), 'the role');
});

test('pickAchievements prefers quantified, action-led results and respects the limit', () => {
  const picked = pickAchievements(profile.achievements, 3);
  assert.equal(picked.length, 3);
  assert.ok(picked.every((a) => /\d/.test(a)), 'quantified achievements should rank first');
  assert.ok(picked[0].length >= 18);
});

test('the local writer produces short, grounded, well-scored emails in every tone', () => {
  for (const tone of ['warm', 'direct', 'formal']) {
    const email = generateLocalEmail({ profile, job, contact, tone, variant: 0, includeOptOut: true });
    assert.equal(email.engine, 'local');
    assert.ok(email.subject.length >= 5 && email.subject.length <= 78, `${tone} subject length`);
    assert.match(email.body, /^Hi Ananya,/);
    assert.match(email.body, /Northstar Labs/);
    assert.match(email.body, /Data Analyst/);
    assert.ok(email.word_count <= 120, `${tone} email should stay under 120 words (got ${email.word_count})`);
    assert.equal(email.word_count, countWords(email.body));
    assert.ok(email.score >= 8, `${tone} generated email should score at least 8 (got ${email.score})`);
    assert.deepEqual(email.fixes, []);
    assert.ok(email.subject_variants.length >= 2);
    assert.match(email.followup_subject, /^Re: /);
    assert.match(email.followup_body, /^Hi Ananya,/);
    assert.ok(email.facts.length >= 2);

    // Grounding: the email must quote a real result from the resume, not invented numbers.
    const numbers = (email.body.match(/\d[\d,]*/g) || []).filter((n) => Number(n.replace(/,/g, '')) > 100);
    assert.ok(numbers.length >= 1, `${tone} email should include a quantified result`);
    for (const n of numbers) {
      assert.ok(profile.achievements.some((a) => a.includes(n)), `number ${n} should come from a resume achievement`);
    }
    assert.ok(!/\[(company|name|role)\]|lorem ipsum/i.test(email.body));
  }
});

test('tone changes the voice and subject while staying deterministic', () => {
  const warm = generateLocalEmail({ profile, job, contact, tone: 'warm', variant: 0 });
  const direct = generateLocalEmail({ profile, job, contact, tone: 'direct', variant: 0 });
  const formal = generateLocalEmail({ profile, job, contact, tone: 'formal', variant: 0 });
  assert.notEqual(warm.body, direct.body);
  assert.notEqual(warm.body, formal.body);
  assert.match(direct.subject, /^Quick question:/);
  assert.match(formal.subject, /^Interest in the/);
  assert.match(warm.subject, /quick question/i);
  assert.deepEqual(generateLocalEmail({ profile, job, contact, tone: 'warm', variant: 0 }), warm);

  const nextVariant = generateLocalEmail({ profile, job, contact, tone: 'warm', variant: 1 });
  assert.notEqual(nextVariant.subject, warm.subject);
  assert.ok(nextVariant.score >= 7, 'variant should remain sendable');
});

test('opt-out line is included only when requested', () => {
  const withOptOut = generateLocalEmail({ profile, job, contact, tone: 'warm', includeOptOut: true });
  const without = generateLocalEmail({ profile, job, contact, tone: 'warm', includeOptOut: false });
  assert.match(withOptOut.body, /rather not hear from me/i);
  assert.doesNotMatch(without.body, /rather not hear from me/i);
});

test('writer copes with an empty resume (no achievements, no skills, no links)', () => {
  const emptyProfile = normalizeProfile({ name: 'Sam Lee', headline: 'Career switcher', targets: { role: 'Data Analyst' } });
  const email = generateLocalEmail({ profile: emptyProfile, job, contact: { name: 'Hiring Team' }, tone: 'warm' });
  assert.match(email.body, /^Hi Hiring Team,/);
  assert.ok(email.word_count <= 120);
  assert.ok(email.score >= 4, 'still produces a usable draft');
  assert.ok(email.fixes.length >= 1, 'flags missing quantified results');
});

test('scoreEmail catches weak emails with concrete fixes', () => {
  const longBody = [
    'Hi Ananya,',
    'I am writing to you today because I have always been passionate about analytics and I think that your company is doing truly incredible work in the space of data and dashboards. '.repeat(4),
    'Best,\nMaya Sharma',
  ].join('\n');
  const long = scoreEmail({ subject: 'ACT NOW!!!', body: longBody, profile, job, contact, includeOptOut: false });
  assert.ok(long.word_count > 120);
  assert.equal(long.checks.underLimit, false);
  assert.equal(long.checks.goodSubject, false);
  assert.equal(long.checks.noSpam, false);
  assert.ok(long.score <= 6, `spammy long email should be capped, got ${long.score}`);
  assert.ok(long.fixes.some((f) => /120 words/.test(f)));

  const spam = scoreEmail({
    subject: 'ACT NOW — Data Analyst at Northstar Labs',
    body: 'Hi Ananya,\n\nNorthstar Labs is hiring a Data Analyst and I built a dashboard used by 600 students. ACT NOW for a 15-minute chat?\n\nBest,\nMaya Sharma',
    profile,
    job,
    contact,
    includeOptOut: false,
  });
  assert.equal(spam.checks.noSpam, false);
  assert.ok(spam.score <= 6, `spam should be capped at 6, got ${spam.score}`);
  assert.ok(spam.fixes.some((f) => /spammy|all-caps/i.test(f)));

  const vague = scoreEmail({
    subject: 'Hello',
    body: 'Hi Ananya,\n\nI would love to work with your team someday. Let me know.\n\nThanks,\nSomeone Else',
    profile,
    job,
    contact,
    includeOptOut: false,
  });
  assert.equal(vague.checks.mentionsCompany, false);
  assert.equal(vague.checks.hasNumber, false);
  assert.equal(vague.checks.signoff, false);
  assert.ok(vague.score <= 5);
  assert.ok(vague.fixes.some((f) => /Northstar Labs/.test(f)));
  assert.ok(vague.fixes.some((f) => /quantified result/i.test(f)));
  assert.equal(vague.checks.signoff, false);

  const badSignoff = scoreEmail({
    subject: 'Data Analyst at Northstar Labs',
    body: 'Hi Ananya,\n\nNorthstar Labs is hiring a Data Analyst and I built a dashboard used by 600 students with SQL and Power BI. The analytics focus stood out to me. Would you be open to a 15-minute chat this week?\n\nThanks,\nSomeone Else',
    profile,
    job,
    contact,
    includeOptOut: false,
  });
  assert.equal(badSignoff.checks.signoff, false);
  assert.ok(badSignoff.fixes.some((f) => /Sign off with your full name/i.test(f)));
  assert.ok(badSignoff.score < 10);

  const placeholders = scoreEmail({
    subject: 'Data Analyst at Northstar Labs',
    body: 'Hi Ananya,\n\nNorthstar Labs is hiring a Data Analyst and the SQL focus stood out to me. I built a dashboard used by 600 students with SQL and Power BI, cutting reporting time from 6 hours to 45 minutes every week. Would you be open to a 15-minute chat this week? If not, could you point me toward the [role] owner?\n\nBest,\nMaya Sharma',
    profile,
    job,
    contact,
    includeOptOut: false,
  });
  assert.equal(placeholders.checks.noPlaceholders, false);
  assert.ok(placeholders.fixes.some((f) => /placeholder/i.test(f)));
  assert.ok(placeholders.score <= 6);
});

test('generateEmail falls back to the built-in writer when the AI provider fails', async () => {
  const failingFetch = async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:11434'); };
  const result = await generateEmail({
    profile,
    job,
    contact,
    tone: 'warm',
    aiConfig: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', apiKey: '' },
    fetchImpl: failingFetch,
  });
  assert.equal(result.engine, 'local-fallback');
  assert.match(result.ai_error, /ECONNREFUSED/);
  assert.ok(result.score >= 8);
  assert.ok(result.word_count <= 120);
});

test('generateEmail uses an OpenAI-compatible AI response when available', async () => {
  const aiBody = [
    'Hi Ananya,',
    '',
    'Northstar Labs’ Data Analyst opening caught my eye because of the SQL and Power BI focus.',
    'I built a SQL and Power BI dashboard used by 600 students every week, cutting reporting from 6 hours to 45 minutes.',
    '',
    'Would you be open to a 15-minute chat this week? If someone else leads hiring, could you point me their way?',
    '',
    'If you\'d rather not hear from me, just reply "no" and I\'ll close the loop.',
    '',
    'Best,',
    'Maya Sharma',
  ].join('\n');
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              subject: 'Northstar Labs Data Analyst — quick question',
              body: aiBody,
              followup_subject: 'Re: Northstar Labs Data Analyst — quick question',
              followup_body: 'Hi Ananya,\n\nJust floating this back up — open to a quick chat?\n\nBest,\nMaya Sharma',
            }),
          },
        }],
      }),
    };
  };
  const result = await generateEmail({
    profile,
    job,
    contact,
    tone: 'warm',
    aiConfig: { provider: 'openai', baseUrl: 'http://localhost:1234/v1/', model: 'local-model', apiKey: '' },
    fetchImpl: fakeFetch,
  });
  assert.equal(result.engine, 'openai-compatible');
  assert.equal(result.subject, 'Northstar Labs Data Analyst — quick question');
  assert.match(result.body, /600 students/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://localhost:1234/v1/chat/completions');
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.model, 'local-model');
  assert.equal(sent.messages[0].role, 'system');
  assert.ok(result.score >= 7);
});
