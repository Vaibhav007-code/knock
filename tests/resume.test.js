import test from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import {
  extractResumeText, parseResumeText, normalizeProfile, sampleResumeText, HttpError,
} from '../server/services/resume.js';

function makePdf(text) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.font('Helvetica').fontSize(10);
    for (const line of text.split('\n')) doc.text(line);
    doc.end();
  });
}

test('parseResumeText extracts the core fields from a plain-text resume', () => {
  const profile = parseResumeText(sampleResumeText);
  assert.equal(profile.name, 'Maya Sharma');
  assert.equal(profile.email, 'maya.sharma@example.com');
  assert.match(profile.phone, /98765/);
  assert.match(profile.location, /Bengaluru/i);
  for (const skill of ['SQL', 'Python', 'Power BI', 'Excel', 'Statistics']) {
    assert.ok(profile.skills.includes(skill), `expected skill ${skill}`);
  }
  assert.ok(profile.achievements.length >= 2, 'should extract quantified achievements');
  assert.ok(profile.achievements.some((a) => /600 students|18,000/.test(a)));
  assert.ok(profile.education.length >= 1);
  assert.equal(profile.links.linkedin, 'https://linkedin.com/in/mayasharma');
  assert.equal(profile.links.github, 'https://github.com/mayasharma');
  assert.equal(profile.targets.role, 'Data Analyst');
  assert.equal(profile.onboardingComplete, false);
});

test('parseResumeText rejects text that is too short with a 422 HttpError', () => {
  assert.throws(
    () => parseResumeText('Too short'),
    (err) => err instanceof HttpError && err.status === 422,
  );
});

test('parseResumeText handles resumes without experience or links gracefully', () => {
  const text = [
    'Ravi Kumar',
    'ravi.kumar@example.org | Pune, India | +91 90000 11111',
    '',
    'SKILLS',
    'Python, SQL, Excel',
    '',
    'EDUCATION',
    'B.Sc. Statistics, Pune University, 2026',
  ].join('\n');
  const profile = parseResumeText(text);
  assert.equal(profile.name, 'Ravi Kumar');
  assert.equal(profile.email, 'ravi.kumar@example.org');
  assert.deepEqual(profile.achievements, []);
  assert.ok(profile.skills.includes('Python'));
  assert.ok(profile.headline.length > 0, 'headline falls back to a sensible default');
  assert.equal(profile.links.linkedin, '');
});

test('normalizeProfile applies defaults, clamps values and preserves existing targets', () => {
  const existing = normalizeProfile({
    name: 'Maya Sharma',
    skills: ['SQL', 'Python'],
    targets: { role: 'Data Analyst', location: 'Bengaluru, India', tone: 'direct', remoteOnly: false },
    onboardingComplete: true,
  });
  const updated = normalizeProfile({ headline: '  Analytics Intern  ', yearsExperience: 99, targets: { minPay: '₹8 LPA', tone: 'weird' } }, existing);
  assert.equal(updated.name, 'Maya Sharma');
  assert.equal(updated.headline, 'Analytics Intern');
  assert.equal(updated.yearsExperience, 50);
  assert.equal(updated.targets.role, 'Data Analyst');
  assert.equal(updated.targets.minPay, '₹8 LPA');
  assert.equal(updated.targets.tone, 'warm', 'invalid tone falls back to the safe default');
  assert.equal(updated.onboardingComplete, true);

  const fresh = normalizeProfile({});
  assert.equal(fresh.targets.tone, 'warm');
  assert.equal(fresh.targets.remoteOnly, false);
  assert.deepEqual(fresh.skills, []);
  assert.equal(fresh.links.portfolio, '');
});

test('extractResumeText reads plain text and text-based PDF files', async () => {
  const txt = await extractResumeText({ buffer: Buffer.from(sampleResumeText, 'utf8'), filename: 'maya.txt', mimetype: 'text/plain' });
  assert.match(txt, /MAYA SHARMA/);
  const parsedFromTxt = parseResumeText(txt);
  assert.equal(parsedFromTxt.email, 'maya.sharma@example.com');

  const pdfBuffer = await makePdf(sampleResumeText);
  assert.equal(pdfBuffer.subarray(0, 5).toString(), '%PDF-');
  const pdfText = await extractResumeText({ buffer: pdfBuffer, filename: 'maya.pdf', mimetype: 'application/pdf' });
  assert.match(pdfText, /Maya Sharma|MAYA SHARMA/);
  assert.match(pdfText, /maya\.sharma@example\.com/);
  const fromPdf = parseResumeText(pdfText);
  assert.equal(fromPdf.email, 'maya.sharma@example.com');
  assert.ok(fromPdf.skills.includes('SQL'));

  // PDF magic bytes are detected even when the MIME type and filename are missing.
  const sniffed = await extractResumeText({ buffer: pdfBuffer, filename: 'resume', mimetype: '' });
  assert.match(sniffed, /maya\.sharma@example\.com/);
});

test('extractResumeText rejects empty or unsupported uploads', async () => {
  await assert.rejects(
    () => extractResumeText({ buffer: Buffer.alloc(0), filename: 'empty.pdf', mimetype: 'application/pdf' }),
    (err) => err instanceof HttpError && err.status === 400,
  );
  await assert.rejects(
    () => extractResumeText({ buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]), filename: 'photo.png', mimetype: 'image/png' }),
    (err) => err instanceof HttpError && err.status === 415,
  );
  await assert.rejects(
    () => extractResumeText({ buffer: Buffer.from('not really a pdf'), filename: 'broken.pdf', mimetype: 'application/pdf' }),
    (err) => err instanceof HttpError && err.status === 422,
  );
});
