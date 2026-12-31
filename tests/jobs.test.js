import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAtsJobUrl,
  extractJobPostingFromHtml,
  cleanEscapedHtml,
  cleanHtml,
} from '../server/services/jobs.js';

test('parseAtsJobUrl recognises Greenhouse, Lever and Ashby job URLs and ignores ordinary pages', () => {
  assert.deepEqual(parseAtsJobUrl('https://job-boards.greenhouse.io/gitlab/jobs/8963786002'), {
    provider: 'greenhouse', token: 'gitlab', jobId: '8963786002',
  });
  assert.deepEqual(parseAtsJobUrl('https://boards.greenhouse.io/acme/jobs/123?gh_src=abc'), {
    provider: 'greenhouse', token: 'acme', jobId: '123',
  });
  assert.deepEqual(parseAtsJobUrl('https://jobs.lever.co/palantir/6ed76ce8-4156-4b60-b120-403538bd66cd'), {
    provider: 'lever', token: 'palantir', jobId: '6ed76ce8-4156-4b60-b120-403538bd66cd', eu: false,
  });
  assert.deepEqual(parseAtsJobUrl('https://jobs.ashbyhq.com/resend/404cec1c-35bb-4a66-8778-a47f93521724'), {
    provider: 'ashby', token: 'resend', jobId: '404cec1c-35bb-4a66-8778-a47f93521724',
  });
  assert.equal(parseAtsJobUrl('https://example.com/careers/data-analyst'), null);
  assert.equal(parseAtsJobUrl('not a url'), null);
});

test('fallback job extraction reads role and company from ATS page titles', () => {
  const greenhouse = extractJobPostingFromHtml(
    '<html><head><title>Job Application for Data Analyst at GitLab</title></head><body><main>Build dashboards with SQL and Python.</main></body></html>',
    'https://job-boards.greenhouse.io/gitlab/jobs/123',
  );
  assert.equal(greenhouse.partial, true);
  assert.equal(greenhouse.title, 'Data Analyst');
  assert.equal(greenhouse.company, 'GitLab', 'the board host is not mistaken for the company name');

  const ashby = extractJobPostingFromHtml(
    '<html><head><title>Recruiter @ Resend</title><meta property="og:title" content="Recruiter"></head><body></body></html>',
    'https://jobs.ashbyhq.com/resend/abc',
  );
  assert.equal(ashby.title, 'Recruiter');
  assert.equal(ashby.company, 'Resend');

  const generic = extractJobPostingFromHtml(
    '<html><head><title>Data Analyst | Northstar Labs</title><meta property="og:site_name" content="Northstar Labs"></head><body>Remote role.</body></html>',
    'https://northstarlabs.io/careers/data-analyst',
  );
  assert.equal(generic.company, 'Northstar Labs');
  assert.equal(generic.company_domain, 'northstarlabs.io');
});

test('cleanEscapedHtml turns Greenhouse-style escaped markup into readable text', () => {
  const escaped = '&lt;div class=&quot;content-intro&quot;&gt;&lt;p&gt;We are hiring a Data Analyst.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;SQL and Python&lt;/li&gt;&lt;/ul&gt;&lt;/div&gt;';
  const text = cleanEscapedHtml(escaped);
  assert.match(text, /We are hiring a Data Analyst\./);
  assert.match(text, /SQL and Python/);
  assert.doesNotMatch(text, /&lt;|&gt;|class=|<\/?div/i);
  assert.equal(cleanHtml('<p>Hello <b>world</b></p>'), 'Hello world');
});
