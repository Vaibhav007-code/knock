import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createContext } from '../server/context.js';
import { normalizeProfile, parseResumeText, sampleResumeText } from '../server/services/resume.js';
import { importManualJob } from '../server/services/jobs.js';
import { addManualContact } from '../server/services/contacts.js';
import { one, run, nowIso } from '../server/db.js';

export const TZ = 'Asia/Kolkata';

export function tempDataDir(prefix = 'knock-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Fresh isolated context backed by a throwaway data directory. */
export function freshCtx(overrides = {}) {
  const dataDir = overrides.dataDir || tempDataDir();
  return createContext({
    dataDir,
    disableScheduler: true,
    skipMxCheck: true,
    ...overrides,
  });
}

/** Store a realistic profile (parsed from the bundled sample resume) with tech targets. */
export function seedProfile(ctx, overrides = {}) {
  const parsed = parseResumeText(sampleResumeText);
  const profile = normalizeProfile({
    ...parsed,
    ...overrides,
    targets: {
      ...parsed.targets,
      role: 'Data Analyst',
      location: 'Bengaluru, India',
      remoteOnly: false,
      employmentTypes: ['Full-time'],
      minPay: '₹8 LPA',
      tone: 'warm',
      ...(overrides.targets || {}),
    },
    onboardingComplete: true,
  });
  ctx.setProfile(profile);
  return profile;
}

export function addJob(ctx, fields = {}) {
  const result = importManualJob(ctx, {
    title: 'Data Analyst',
    company: 'Northstar Labs',
    company_domain: 'northstarlabs.example',
    location: 'Bengaluru, India',
    remote: false,
    employment_type: 'Full-time',
    salary: '₹10–14 LPA',
    url: 'https://northstarlabs.example/careers/data-analyst',
    description:
      'Join our analytics team to build SQL models, Python pipelines and Power BI dashboards. Work with Excel and statistics to guide product decisions.',
    ...fields,
  });
  return result.job;
}

export function addContact(ctx, job, fields = {}) {
  return addManualContact(ctx, job, {
    name: 'Ananya Rao',
    title: 'Head of Analytics',
    email: 'ananya.rao@northstarlabs.example',
    source_url: job.url || 'https://northstarlabs.example/careers',
    evidence: 'Listed on the company team page',
    ...fields,
  });
}

/**
 * Seed one campaign with a single already-sent email row (skipping scheduling),
 * used to test inbound reply / bounce / follow-up behaviour in isolation.
 */
export function seedSentEmail(ctx, fields = {}) {
  const { db } = ctx;
  const now = nowIso();
  const nowMs = Date.parse(fields.sentAt || now);
  const followupDue = fields.followupDue === undefined
    ? new Date(nowMs + 3 * 86400000).toISOString()
    : fields.followupDue;
  const campaignResult = run(
    db,
    `INSERT INTO campaigns (name, status, mode, tone, daily_limit, window_start, window_end, timezone, followup_days,
       include_opt_out, from_name, sender_email, confirm_inferred, created_at, launched_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?, ?)`,
    fields.campaignName || 'Test campaign',
    fields.campaignStatus || 'active',
    fields.mode || 'dry',
    fields.tone || 'warm',
    fields.dailyLimit ?? 20,
    fields.windowStart || '00:00',
    fields.windowEnd || '23:59',
    fields.timezone || 'UTC',
    JSON.stringify(fields.followupDays || [3, 7]),
    fields.fromName || 'Maya Sharma',
    fields.senderEmail || '',
    now,
    fields.campaignStatus === 'draft' ? null : now,
    now,
  );
  const campaignId = Number(campaignResult.lastInsertRowid);
  const email = fields.email || 'ananya.rao@northstarlabs.example';
  const emailResult = run(
    db,
    `INSERT INTO campaign_emails (campaign_id, company, company_domain, contact_name, contact_title, contact_email, email_type,
       email_confidence, job_title, subject, body, score, fixes, engine, followup_subject, followup_body, status,
       scheduled_for, sent_at, followup_due_at, followup_stage, message_ids, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'high', ?, ?, ?, 9, '[]', 'local', ?, ?, ?, NULL, ?, ?, 0, ?, ?, ?)`,
    campaignId,
    fields.company || 'Northstar Labs',
    fields.companyDomain || 'northstarlabs.example',
    fields.name || 'Ananya Rao',
    fields.title || 'Head of Analytics',
    email,
    fields.emailType || 'public',
    fields.jobTitle || 'Data Analyst',
    fields.subject || 'Data Analyst at Northstar Labs',
    fields.body || 'Hi Ananya,\n\nI would love to talk about the Data Analyst role.\n\nBest,\nMaya Sharma',
    fields.followupSubject || 'Re: Data Analyst at Northstar Labs',
    fields.followupBody || 'Hi Ananya,\n\nJust following up on my note.\n\nBest,\nMaya Sharma',
    fields.status || 'sent',
    fields.sentAt || now,
    followupDue,
    fields.messageIds || JSON.stringify(['<msg-1@northstarlabs.example>']),
    now,
    now,
  );
  const emailId = Number(emailResult.lastInsertRowid);
  return {
    campaignId,
    emailId,
    email: one(db, 'SELECT * FROM campaign_emails WHERE id = ?', emailId),
    campaign: one(db, 'SELECT * FROM campaigns WHERE id = ?', campaignId),
  };
}

/** Build a mailparser-shaped inbound message for processInboundMessage. */
export function inboundMessage({
  from = 'ananya.rao@northstarlabs.example',
  name = 'Ananya Rao',
  subject = 'Re: Data Analyst at Northstar Labs',
  text = 'Hi Maya, thanks for reaching out — happy to chat.',
  headers = {},
  messageId = `<reply-${Math.random().toString(36).slice(2)}@example.com>`,
  inReplyTo = '<msg-1@northstarlabs.example>',
  date = new Date(),
} = {}) {
  return {
    from: { value: [{ address: from, name }] },
    to: { value: [{ address: 'maya.sharma@example.com' }] },
    subject,
    text,
    date,
    messageId,
    inReplyTo,
    headers,
  };
}
