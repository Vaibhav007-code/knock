#!/usr/bin/env node
// End-to-end smoke test for Knock's HTTP API + built frontend.
//
//   npm run smoke
//
// Spawns the real server against a throwaway DATA_DIR on a random port, walks
// the core user journey (resume → profile → job → contacts → campaign →
// dry-run lifecycle → suppression guardrail → local SMTP connect/test-send →
// live-mode launch guard). A tiny in-process SMTP server stands in for Gmail,
// so no real inbox or credentials are ever touched.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const SMTP_USER = 'maya.sharma@example.com';
const SMTP_PASS = 'app-pass-123';

async function startSmtpDouble() {
  const messages = [];
  const server = new SMTPServer({
    authOptional: false,
    disabledCommands: ['STARTTLS'],
    onAuth(auth, session, callback) {
      if (auth.username === SMTP_USER && auth.password === SMTP_PASS) return callback(null, { user: auth.username });
      const err = new Error('Invalid username or password');
      err.responseCode = 535;
      return callback(err);
    },
    onData(stream, session, callback) {
      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', async () => {
        const raw = Buffer.concat(chunks);
        messages.push({ raw, parsed: await simpleParser(raw) });
        callback(null, 'OK: message queued');
      });
    },
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: server.server.address().port,
    messages,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

let passed = 0;
function ok(message) {
  passed += 1;
  console.log(`  ✓ ${message}`);
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knock-smoke-'));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      DISABLE_SCHEDULER: '1',
      SKIP_MX_CHECK: '1',
      KNOCK_NO_DOTENV: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += d; });
  child.stderr.on('data', (d) => { serverLog += d; });

  let smtp = null;
  const request = async (method, route, { body, expect = 200 } = {}) => {
    const res = await fetch(baseUrl + route, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = text;
    try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON (HTML) response */ }
    if (res.status !== expect) {
      throw new Error(`${method} ${route} expected ${expect}, got ${res.status}: ${typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data)}`);
    }
    return data;
  };

  try {
    // ---------------------------------------------------------------------
    // Boot
    // ---------------------------------------------------------------------
    let healthy = false;
    for (let i = 0; i < 120; i += 1) {
      if (child.exitCode !== null) throw new Error(`Server exited early with code ${child.exitCode}`);
      try {
        const res = await fetch(`${baseUrl}/api/health`);
        if (res.ok) { healthy = true; break; }
      } catch { /* not listening yet */ }
      await sleep(100);
    }
    assert.equal(healthy, true, 'server did not become healthy in time');
    const health = await request('GET', '/api/health');
    assert.equal(health.ok, true);
    assert.equal(health.name, 'Knock');
    assert.equal(health.zero_cost, true);
    ok('server healthy on a throwaway data dir');

    let dash = await request('GET', '/api/dashboard');
    assert.equal(dash.profile, null);
    assert.equal(dash.jobs.total, 0);
    assert.equal(dash.campaigns.total, 0);
    assert.equal(dash.email_connected, false);
    ok('fresh dashboard is empty');

    // ---------------------------------------------------------------------
    // Resume & profile
    // ---------------------------------------------------------------------
    const sample = await request('POST', '/api/resume/sample', { body: {} });
    assert.equal(sample.profile.name, 'Maya Sharma');
    assert.ok(sample.profile.skills.includes('SQL'));
    assert.ok(sample.profile.achievements.length >= 2);
    let profile = await request('GET', '/api/profile');
    assert.equal(profile.profile.email, 'maya.sharma@example.com');
    assert.equal(profile.complete, false, 'onboarding is not complete before targets are saved');

    const updated = await request('PUT', '/api/profile', {
      body: {
        targets: {
          role: 'Data Analyst',
          location: 'Bengaluru, India',
          remoteOnly: false,
          employmentTypes: ['Full-time'],
          minPay: '₹8 LPA',
          tone: 'warm',
          avoidCompanies: [],
        },
        onboardingComplete: true,
      },
    });
    assert.equal(updated.profile.targets.role, 'Data Analyst');
    assert.equal(updated.profile.onboardingComplete, true);
    profile = await request('GET', '/api/profile');
    assert.equal(profile.complete, true);
    ok('sample resume parsed and target preferences saved');

    // ---------------------------------------------------------------------
    // Jobs & contacts
    // ---------------------------------------------------------------------
    const jobBody = {
      title: 'Data Analyst',
      company: 'Northstar Labs',
      company_domain: 'northstarlabs.example',
      location: 'Bengaluru, India',
      remote: false,
      employment_type: 'Full-time',
      salary: '₹10–14 LPA',
      url: 'https://northstarlabs.example/careers/data-analyst',
      description:
        'Join our analytics team to build SQL models, Python pipelines and Power BI dashboards. ' +
        'You will use Excel and statistics to guide product decisions and automate reporting every week.',
    };
    const imported = await request('POST', '/api/jobs/import', { body: jobBody, expect: 201 });
    const job1 = imported.job;
    assert.ok(job1.id > 0);
    assert.ok(job1.score >= 80, `expected a strong job match, got ${job1.score}`);
    assert.ok(Array.isArray(job1.reasons) && job1.reasons.length > 0);
    assert.equal(job1.fitLabel, 'Strong fit');

    const patchedJob = await request('PATCH', `/api/jobs/${job1.id}`, { body: { status: 'shortlisted' } });
    assert.equal(patchedJob.job.status, 'shortlisted');
    ok(`job imported and scored ${job1.score}/100, shortlisted`);

    const addContact = (jobId, body) => request('POST', `/api/jobs/${jobId}/contacts`, { body, expect: 201 });
    const ananya = (await addContact(job1.id, {
      name: 'Ananya Rao', title: 'Head of Analytics', email: 'ananya.rao@northstarlabs.example',
      source_url: 'https://northstarlabs.example/team', evidence: 'Listed on the team page',
    })).contact;
    assert.equal(ananya.email_type, 'manual');
    assert.equal(ananya.email_confirmed, true);
    const team = (await addContact(job1.id, {
      name: 'Hiring Team', title: 'Recruiting team', email: 'careers@northstarlabs.example',
    })).contact;
    assert.equal(team.email_type, 'generic');
    const meera = (await addContact(job1.id, {
      name: 'Meera Joshi', title: 'Founder & CEO', email: 'meera.joshi@northstarlabs.example',
      email_type: 'pattern', email_confirmed: false, email_confidence: 'medium',
    })).contact;
    assert.equal(meera.email_type, 'pattern');
    assert.equal(meera.email_confirmed, false);

    const badContact = await request('POST', `/api/jobs/${job1.id}/contacts`, {
      body: { name: 'Bad Email', email: 'not-an-email' }, expect: 400,
    });
    assert.match(badContact.error, /valid/i);

    const inferred = await request('GET', '/api/contacts?filter=inferred');
    assert.deepEqual(inferred.contacts.map((c) => c.id), [meera.id]);
    assert.equal(inferred.contacts[0].email_confirmed, false);
    const sendable = await request('GET', '/api/contacts?filter=sendable');
    assert.deepEqual(sendable.contacts.map((c) => c.id).sort(), [ananya.id, team.id].sort());
    ok('contacts added, team inboxes labelled and inferred address kept opt-in');

    const jobDetail = await request('GET', `/api/jobs/${job1.id}`);
    assert.equal(jobDetail.contacts.length, 3);

    // ---------------------------------------------------------------------
    // Preview writer
    // ---------------------------------------------------------------------
    const preview = await request('POST', '/api/preview-email', {
      body: { job_id: job1.id, contact: { name: 'Ananya Rao', title: 'Head of Analytics' }, tone: 'warm' },
    });
    assert.ok(preview.email.score >= 8, `preview score ${preview.email.score}`);
    assert.match(preview.email.subject, /Northstar Labs|Data Analyst/i);
    assert.match(preview.email.body, /Hi Ananya,/);
    assert.match(preview.email.body, /Northstar Labs/);
    assert.ok(preview.email.word_count <= 120);
    assert.match(preview.email.body, /600 students|18,000|45 minutes/, 'email should cite a real resume result');
    ok(`local email writer grounded a ${preview.email.word_count}-word email scoring ${preview.email.score}/10`);

    // ---------------------------------------------------------------------
    // Campaign creation, editing & dry-run lifecycle
    // ---------------------------------------------------------------------
    const campaignPayload = {
      name: 'Data Analyst outreach — smoke',
      contact_ids: [ananya.id, team.id, meera.id],
      tone: 'warm',
      daily_limit: 2,
      window_start: '00:00',
      window_end: '23:59',
      timezone: 'UTC',
      followup_days: [3, 7],
      include_opt_out: true,
      include_inferred: false,
      from_name: 'Maya Sharma',
      mode: 'dry',
    };
    const created = await request('POST', '/api/campaigns', { body: campaignPayload, expect: 201 });
    const c1 = created.campaign;
    assert.equal(c1.status, 'draft');
    assert.equal(c1.mode, 'dry');
    assert.equal(c1.emails.length, 2);
    assert.equal(c1.metrics.pending, 2);
    assert.equal(created.skipped.length, 1);
    assert.equal(created.skipped[0].id, meera.id);
    assert.match(created.skipped[0].reason, /Inferred email pattern/i);
    assert.equal(c1.emails.every((e) => e.status === 'queued' && e.scheduled_for === null && e.score >= 7), true);
    assert.equal(c1.emails.every((e) => e.subject && e.body && e.followup_subject && e.followup_body), true);

    // Same leads again are blocked from duplicate open outreach.
    const duplicate = await request('POST', '/api/campaigns', {
      body: { ...campaignPayload, name: 'Duplicate attempt' }, expect: 400,
    });
    assert.equal(duplicate.code, 'no_eligible_contacts');
    assert.equal(duplicate.details.skipped.filter((s) => /Already in an open/i.test(s.reason)).length, 2);
    assert.equal(duplicate.details.skipped.some((s) => s.id === meera.id && /Inferred email pattern/.test(s.reason)), true);
    ok('campaign drafted from public/generic contacts; inferred address skipped unless opted in');

    const email1 = c1.emails[0];
    const editedEmail = await request('PATCH', `/api/campaigns/${c1.id}/emails/${email1.id}`, {
      body: { subject: 'Quick question about the Data Analyst role', body: 'Hi Ananya,\n\nI built a SQL dashboard used by 600 students. Open to a 15-minute chat?\n\nBest,\nMaya Sharma' },
    });
    assert.equal(editedEmail.email.subject, 'Quick question about the Data Analyst role');
    assert.equal(editedEmail.email.subject.length > 0, true);
    const emptyEdit = await request('PATCH', `/api/campaigns/${c1.id}/emails/${email1.id}`, {
      body: { subject: '   ' }, expect: 400,
    });
    assert.match(emptyEdit.error, /Subject cannot be empty/i);

    const regenOne = await request('POST', `/api/campaigns/${c1.id}/emails/${email1.id}/regenerate`, {
      body: { tone: 'formal', variant: 1 },
    });
    assert.equal(regenOne.email.engine, 'local');
    assert.ok(regenOne.email.score >= 7);
    assert.notEqual(regenOne.email.subject, 'Quick question about the Data Analyst role');

    const regenAll = await request('POST', `/api/campaigns/${c1.id}/regenerate`, { body: { tone: 'direct' } });
    assert.equal(regenAll.campaign.tone, 'direct');
    assert.equal(regenAll.campaign.emails.length, 2);
    assert.equal(regenAll.campaign.emails[0].subject, 'Quick question: Data Analyst at Northstar Labs');
    assert.equal(regenAll.campaign.emails[1].subject, 'Data Analyst at Northstar Labs');
    assert.equal(regenAll.campaign.emails.every((e) => e.score >= 7), true);
    assert.match(regenAll.campaign.emails[0].body, /is hiring a Data Analyst/);
    assert.match(regenAll.campaign.emails[1].body, /opening at Northstar Labs/);
    assert.equal(regenAll.campaign.emails.every((e) => /rather not hear from me/i.test(e.body)), true, 'opt-out line included');
    ok('email editing, validation and tone regeneration work');

    const launched = await request('POST', `/api/campaigns/${c1.id}/launch`, { body: { mode: 'dry' } });
    assert.equal(launched.campaign.status, 'active');
    assert.equal(launched.scheduled, 2);
    assert.equal(launched.campaign.emails.every((e) => e.status === 'scheduled' && e.scheduled_for), true);
    const firstScheduled = launched.campaign.emails.map((e) => e.scheduled_for).sort();

    const paused = await request('POST', `/api/campaigns/${c1.id}/pause`, { body: {} });
    assert.equal(paused.campaign.status, 'paused');
    assert.ok(paused.campaign.paused_at);
    const resumed = await request('POST', `/api/campaigns/${c1.id}/resume`, { body: {} });
    assert.equal(resumed.campaign.status, 'active');
    assert.equal(resumed.scheduled, 0);

    const rescheduled = await request('POST', `/api/campaigns/${c1.id}/reschedule`, { body: { days: 1 } });
    const shiftedScheduled = rescheduled.campaign.emails.map((e) => e.scheduled_for).sort();
    for (let i = 0; i < firstScheduled.length; i += 1) {
      assert.equal(Date.parse(shiftedScheduled[i]) - Date.parse(firstScheduled[i]), 86400000);
    }

    const cancelled = await request('POST', `/api/campaigns/${c1.id}/cancel`, { body: {} });
    assert.equal(cancelled.campaign.status, 'cancelled');
    assert.equal(cancelled.campaign.emails.every((e) => e.status === 'cancelled' && e.scheduled_for === null), true);
    const relaunch = await request('POST', `/api/campaigns/${c1.id}/launch`, { body: {}, expect: 409 });
    assert.equal(relaunch.code, 'invalid_state');
    ok('dry-run campaign launches, pauses, resumes, reschedules and cancels');

    const deleted1 = await request('DELETE', `/api/campaigns/${c1.id}`);
    assert.equal(deleted1.deleted, true);
    await request('GET', `/api/campaigns/${c1.id}`, { expect: 404 });
    ok('campaign deleted; missing campaign returns 404');

    // ---------------------------------------------------------------------
    // Suppression guardrail
    // ---------------------------------------------------------------------
    const job2 = (await request('POST', '/api/jobs/import', {
      body: {
        title: 'Business Intelligence Analyst', company: 'Kestrel Commerce', company_domain: 'kestrel.example',
        location: 'Remote (India)', remote: true, employment_type: 'Full-time',
        description: 'Own SQL models, Power BI dashboards and Python reporting for the growth team.',
      },
      expect: 201,
    })).job;
    const priya = (await addContact(job2.id, { name: 'Priya Nair', title: 'Head of Data', email: 'priya.nair@kestrel.example' })).contact;
    const ananya2 = (await addContact(job2.id, { name: 'Ananya Rao', title: 'Head of Analytics', email: 'ananya.rao@northstarlabs.example' })).contact;
    const suppressed = await request('POST', '/api/suppressions', {
      body: { email: 'Ananya.Rao@northstarlabs.example', reason: 'manual' }, expect: 201,
    });
    assert.equal(suppressed.suppression.email, 'ananya.rao@northstarlabs.example');
    assert.equal(suppressed.suppressions.length, 1);

    const created2 = await request('POST', '/api/campaigns', {
      body: {
        name: 'BI outreach — smoke', contact_ids: [priya.id, ananya2.id], tone: 'warm', daily_limit: 5,
        window_start: '09:00', window_end: '17:00', timezone: 'Asia/Kolkata', mode: 'dry',
      },
      expect: 201,
    });
    assert.equal(created2.campaign.emails.length, 1);
    assert.equal(created2.campaign.emails[0].contact_email, 'priya.nair@kestrel.example');
    assert.equal(created2.skipped.length, 1);
    assert.equal(created2.skipped[0].id, ananya2.id);
    assert.match(created2.skipped[0].reason, /do-not-contact list/i);
    await request('DELETE', `/api/campaigns/${created2.campaign.id}`);
    await request('DELETE', `/api/suppressions/${suppressed.suppression.id}`);
    const suppressionsAfter = await request('GET', '/api/suppressions');
    assert.equal(suppressionsAfter.suppressions.length, 0);
    ok('suppression list blocks matching addresses at campaign creation and can be removed');

    // ---------------------------------------------------------------------
    // Settings, local SMTP connect, test send and live-mode launch
    // ---------------------------------------------------------------------
    let settings = await request('GET', '/api/settings');
    assert.equal(settings.settings.email.appPassword, '');
    assert.equal(settings.settings.email.hasPassword, false);
    assert.equal(settings.settings.sending.accountDailyCap, 40);
    assert.equal('hunterApiKey' in settings.settings, false);
    settings = await request('PATCH', '/api/settings', { body: { sending: { accountDailyCap: 25 } } });
    assert.equal(settings.settings.sending.accountDailyCap, 25);
    await request('PATCH', '/api/settings', { body: { sending: { accountDailyCap: 0 } }, expect: 400 });
    await request('PATCH', '/api/settings', { body: { ai: { provider: 'paid-magic' } }, expect: 400 });
    const badUrl = await request('PATCH', '/api/settings', { body: { ai: { baseUrl: 'ftp://nope' } }, expect: 400 });
    assert.match(badUrl.error, /valid http/i);
    ok('settings validate input and never expose secrets');

    smtp = await startSmtpDouble();
    const badEmail = await request('POST', '/api/email/connect', {
      body: { email: 'not-an-email', appPassword: SMTP_PASS }, expect: 400,
    });
    assert.match(badEmail.error, /full Gmail address/i);
    const shortPassword = await request('POST', '/api/email/connect', {
      body: { email: SMTP_USER, appPassword: 'short' }, expect: 400,
    });
    assert.match(shortPassword.error, /16-character|App Password/i);
    const badLogin = await request('POST', '/api/email/connect', {
      body: { email: SMTP_USER, appPassword: 'wrong-password-123', smtpHost: '127.0.0.1', smtpPort: smtp.port }, expect: 400,
    });
    assert.equal(badLogin.code, 'smtp_auth_failed');
    assert.match(badLogin.error, /did not accept that login/i);

    const connected = await request('POST', '/api/email/connect', {
      body: {
        email: SMTP_USER, appPassword: SMTP_PASS, fromName: 'Maya Sharma',
        smtpHost: '127.0.0.1', smtpPort: smtp.port, imapHost: '127.0.0.1', imapPort: 9993,
      },
    });
    assert.equal(connected.settings.email.connected, true);
    assert.equal(connected.settings.email.email, SMTP_USER);
    assert.equal(connected.settings.email.appPassword, '');
    assert.equal(connected.settings.email.hasPassword, true);
    assert.ok(connected.settings.email.lastVerifiedAt);
    const settingsAfterConnect = await request('GET', '/api/settings');
    assert.ok(!JSON.stringify(settingsAfterConnect).includes(SMTP_PASS), 'App Password must never be returned by the API');
    ok('local SMTP login verified and the App Password stays encrypted/server-side only');

    const job3 = (await request('POST', '/api/jobs/import', {
      body: {
        title: 'Data Analyst', company: 'Lumen Health', company_domain: 'lumenhealth.example',
        location: 'Bengaluru, India', employment_type: 'Full-time',
        description: 'SQL, Python and Power BI reporting for clinical operations teams.',
      },
      expect: 201,
    })).job;
    const lumen = (await addContact(job3.id, { name: 'Hiring Team', title: 'Recruiting team', email: 'careers@lumenhealth.example' })).contact;
    const liveDraft = (await request('POST', '/api/campaigns', {
      body: {
        name: 'Live mode smoke', contact_ids: [lumen.id], tone: 'warm', daily_limit: 5,
        window_start: '00:00', window_end: '23:59', timezone: 'UTC', followup_days: [3, 7], mode: 'live',
      },
      expect: 201,
    })).campaign;
    assert.equal(liveDraft.mode, 'live');
    const liveEmail = liveDraft.emails[0];

    const testSend = await request('POST', `/api/campaigns/${liveDraft.id}/test-send`, {
      body: { to: SMTP_USER, email_id: liveEmail.id },
    });
    assert.equal(testSend.ok, true);
    assert.equal(testSend.to, SMTP_USER);
    assert.equal(smtp.messages.length, 1);
    assert.match(smtp.messages[0].parsed.subject, /^\[Test\] /);
    assert.equal(smtp.messages[0].parsed.to.value[0].address, SMTP_USER);

    const accountTest = await request('POST', '/api/email/test', { body: { to: SMTP_USER } });
    assert.equal(accountTest.ok, true);
    assert.equal(accountTest.to, SMTP_USER);
    assert.equal(smtp.messages.length, 2);
    assert.equal(smtp.messages[1].parsed.subject, 'Knock test — your email connection is working');
    assert.match(smtp.messages[1].parsed.text, /Knock/);
    ok('test-send and account test email delivered through SMTP');

    const liveLaunch = await request('POST', `/api/campaigns/${liveDraft.id}/launch`, { body: { mode: 'live' } });
    assert.equal(liveLaunch.campaign.status, 'active');
    assert.equal(liveLaunch.campaign.mode, 'live');
    assert.equal(liveLaunch.scheduled, 1);
    const cancelledLive = await request('POST', `/api/campaigns/${liveDraft.id}/cancel`, { body: {} });
    assert.equal(cancelledLive.campaign.status, 'cancelled');
    await request('DELETE', `/api/campaigns/${liveDraft.id}`);
    await request('DELETE', `/api/jobs/${job3.id}`);

    const disconnected = await request('POST', '/api/email/disconnect', { body: {} });
    assert.equal(disconnected.settings.email.connected, false);
    assert.equal(disconnected.settings.email.hasPassword, false);
    const testAfterDisconnect = await request('POST', '/api/email/test', { body: { to: SMTP_USER }, expect: 400 });
    assert.equal(testAfterDisconnect.code, 'email_not_connected');
    ok('live-mode campaign can launch while connected and disconnect clears the stored password');

    // ---------------------------------------------------------------------
    // Inbox, scheduler tick, dashboard & static SPA
    // ---------------------------------------------------------------------
    const inbox = await request('GET', '/api/inbox');
    assert.deepEqual(inbox.messages, []);
    assert.equal(inbox.email_connected, false);
    const tick = await request('POST', '/api/scheduler/tick', { body: {} });
    assert.equal(tick.busy, false);
    assert.equal(tick.sent, 0);

    dash = await request('GET', '/api/dashboard');
    assert.equal(dash.profile.name, 'Maya Sharma');
    assert.equal(dash.profile.onboardingComplete, true);
    assert.equal(dash.jobs.total, 2, 'two jobs remain (Lumen Health was deleted)');
    assert.equal(dash.contacts.total, 5, '3 contacts on Northstar Labs + 2 on Kestrel Commerce');
    assert.equal(dash.contacts.inferred, 1);
    assert.equal(dash.campaigns.total, 0);
    assert.equal(dash.outreach.total, 0);
    assert.equal(dash.email_connected, false);
    assert.ok(dash.events.length > 0);
    ok('dashboard reflects the final state');

    const home = await fetch(`${baseUrl}/`);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(home.headers.get('content-type') || '', /text\/html/);
    assert.match(html, /<div id="root">/);
    assert.match(html, /Knock/i);
    const spaRoute = await fetch(`${baseUrl}/campaigns`);
    assert.equal(spaRoute.status, 200);
    assert.match(await spaRoute.text(), /<div id="root">/);
    const api404 = await request('GET', '/api/definitely-not-a-route', { expect: 404 });
    assert.match(api404.error, /not found/i);
    ok('built frontend, SPA fallback and JSON 404 all served correctly');

    console.log(`\nSmoke test passed — ${passed} checks against ${baseUrl}.\n`);
  } catch (error) {
    console.error('\nSmoke test FAILED:', error.stack || error.message);
    if (serverLog) console.error('\n--- server log (tail) ---\n' + serverLog.split('\n').slice(-30).join('\n'));
    process.exitCode = 1;
  } finally {
    if (smtp) await smtp.close().catch(() => {});
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(3000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

await main();
