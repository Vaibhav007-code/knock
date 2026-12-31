// Reusable demo workspace seeder. Used by `npm run seed:demo` locally and
// by the Vercel serverless adapter to give a fresh instance realistic data.
// Every company, person and address below uses the reserved .example domain
// and is fictional.

import { many, run } from '../db.js';
import { addEvent } from './events.js';
import { normalizeProfile, parseResumeText, sampleResumeText } from './resume.js';
import { importManualJob, getJob } from './jobs.js';
import { addManualContact } from './contacts.js';
import { createCampaign, dashboardStats, listInbox, listSuppressions, addSuppression } from './campaigns.js';
import { launchCampaign, schedulerTick } from './scheduler.js';
import { processInboundMessage } from './mailer.js';

export async function seedDemoWorkspace(ctx, { now } = {}) {
  // Anchor demo sends just before "now" so the inbox and dashboard look alive.
  // If it is almost midnight UTC, anchor at noon so the wide 00:00–23:59 window
  // is still open when the simulated tick runs.
  const anchor = now ? new Date(now) : new Date();
  if (anchor.getUTCHours() === 23 && anchor.getUTCMinutes() >= 50) {
    anchor.setUTCHours(12, 0, 0, 0);
  }
  const nowIsoValue = anchor.toISOString();

  // ---------------------------------------------------------------------------
  // Profile — the built-in sample resume, target role set
  // ---------------------------------------------------------------------------
  const parsed = parseResumeText(sampleResumeText);
  const profile = normalizeProfile({
    ...parsed,
    targets: {
      role: 'Data Analyst',
      location: 'Bengaluru, India',
      remoteOnly: false,
      minPay: '₹8 LPA',
      employmentTypes: ['full-time'],
      tone: 'warm',
      avoidCompanies: [],
    },
    onboardingComplete: true,
    resumeUpdatedAt: nowIsoValue,
  });
  ctx.setProfile(profile);
  addEvent(ctx.db, 'resume_parsed', 'Resume parsed for Maya Sharma', `${profile.skills.length} skills · ${profile.achievements.length} results found · sample resume`);
  addEvent(ctx.db, 'profile_updated', 'Target role set to Data Analyst', `${profile.skills.length} skills · Bengaluru, India`);

  // ---------------------------------------------------------------------------
  // Jobs (all fictional, reserved .example domains)
  // ---------------------------------------------------------------------------
  const jobInputs = [
    {
      title: 'Data Analyst',
      company: 'Northstar Labs',
      company_domain: 'northstarlabs.example',
      location: 'Bengaluru, India',
      remote: true,
      employment_type: 'Full-time',
      salary: '₹10–14 LPA',
      url: 'https://northstarlabs.example/careers/data-analyst',
      description:
        'We are looking for a Data Analyst to turn product and operations data into decisions. You will write SQL against our warehouse, build Power BI dashboards for the leadership team, and run experiments with the growth squad. Requirements: 1+ years with SQL, Excel, Python (pandas), and a strong eye for clear visual storytelling. You will partner with operations and product managers and present findings every month. Experience with A/B testing and statistics is a plus.',
    },
    {
      title: 'Business Intelligence Analyst',
      company: 'Kestrel Commerce',
      company_domain: 'kestrelcommerce.example',
      location: 'Remote (India)',
      remote: true,
      employment_type: 'Full-time',
      salary: '₹9–13 LPA',
      url: 'https://kestrelcommerce.example/jobs/bi-analyst',
      description:
        'Kestrel Commerce is hiring a BI Analyst to own reporting for the marketplace business. Build dashboards in Power BI, model data in SQL, and automate recurring reports with Python. You will work closely with category managers and finance to track KPIs and improve decision speed. Requirements: SQL, Excel, data visualisation, strong communication. Bonus: e-commerce or marketplace background.',
    },
    {
      title: 'Junior Data Analyst',
      company: 'Lumen Health',
      company_domain: 'lumenhealth.example',
      location: 'Hyderabad, India',
      remote: false,
      employment_type: 'Full-time',
      salary: '₹6–9 LPA',
      url: 'https://lumenhealth.example/careers/junior-data-analyst',
      description:
        'Join Lumen Health as a Junior Data Analyst supporting patient operations. You will clean data in SQL and Python, build weekly Excel and Power BI reports, and help the team track appointment no-shows. We value curiosity, careful numbers and clear writing. Requirements: SQL basics, Excel, statistics coursework or projects.',
    },
    {
      title: 'Product Analyst',
      company: 'Tidepool Ventures',
      company_domain: 'tidepoolventures.example',
      location: 'Remote',
      remote: true,
      employment_type: 'Full-time',
      salary: '$55k–$75k',
      url: 'https://tidepoolventures.example/roles/product-analyst',
      description:
        'Tidepool Ventures is a seed-stage fintech studio. We need a Product Analyst to instrument funnels, write SQL, and turn experiment results into product recommendations. Work directly with founders, own dashboards, and run A/B tests. Requirements: SQL, Python or R, statistics, experimentation, comfort with ambiguity. This is a remote role open to candidates in India.',
    },
  ];
  const [jobNorthstar, jobKestrel, jobLumen, jobTidepool] = jobInputs.map((fields) => {
    const saved = importManualJob(ctx, { ...fields, posted_at: nowIsoValue });
    addEvent(ctx.db, 'job_imported', `Added ${fields.title}`, fields.company);
    return getJob(ctx.db, saved.id);
  });

  // ---------------------------------------------------------------------------
  // Contacts
  // ---------------------------------------------------------------------------
  const contact = (job, fields) => addManualContact(ctx, job, fields);
  const ananya = contact(jobNorthstar, {
    name: 'Ananya Rao', title: 'Head of Analytics', email: 'ananya.rao@northstarlabs.example',
    email_type: 'public', email_confidence: 'high', email_confirmed: true,
    source_url: 'https://northstarlabs.example/team', linkedin_url: 'https://www.linkedin.com/in/ananya-rao',
  });
  const rohan = contact(jobNorthstar, {
    name: 'Rohan Mehta', title: 'Talent Partner', email: 'rohan.mehta@northstarlabs.example',
    email_type: 'public', email_confidence: 'high', email_confirmed: true,
    source_url: 'https://northstarlabs.example/careers',
  });
  const kunal = contact(jobNorthstar, {
    name: 'Kunal Verma', title: 'VP Engineering', email: 'kunal.verma@northstarlabs.example',
    email_type: 'pattern', email_confidence: 'high', email_confirmed: true,
    source_url: 'https://northstarlabs.example/about',
    evidence: 'Pattern-inferred from the public first.last@northstarlabs.example pattern (demo data)',
  });
  const sneha = contact(jobKestrel, {
    name: 'Sneha Iyer', title: 'Director of Business Intelligence', email: 'sneha.iyer@kestrelcommerce.example',
    email_type: 'public', email_confidence: 'high', email_confirmed: true,
    source_url: 'https://kestrelcommerce.example/leadership',
  });
  contact(jobLumen, {
    name: 'Dr. Farah Khan', title: 'Head of Operations Analytics', email: 'farah.khan@lumenhealth.example',
    email_type: 'public', email_confidence: 'high', email_confirmed: true,
    source_url: 'https://lumenhealth.example/team',
  });
  const vikram = contact(jobLumen, {
    name: 'Vikram Nair', title: 'Recruiter', email: 'careers@lumenhealth.example',
    email_type: 'generic', email_confidence: 'high', email_confirmed: true,
    source_url: 'https://lumenhealth.example/careers',
  });
  const meera = contact(jobTidepool, {
    name: 'Meera Joshi', title: 'Founder & CEO', email: 'meera.joshi@tidepoolventures.example',
    email_type: 'public', email_confidence: 'high', email_confirmed: true,
    source_url: 'https://tidepoolventures.example/about',
  });

  // Small manual suppression, unrelated to the contacts above.
  addSuppression(ctx.db, 'noreply@oldvendor.example', 'manual');

  // ---------------------------------------------------------------------------
  // Campaign 1 — warm, 2/day cap, three public contacts. Two send, one waits.
  // ---------------------------------------------------------------------------
  const c1 = await createCampaign(ctx, {
    name: 'Data Analyst outreach — Bengaluru & remote',
    contact_ids: [sneha.id, ananya.id, meera.id],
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
  });
  launchCampaign(ctx, c1.id, { now: anchor, mode: 'dry' });

  // Make the scheduled queue due right now; Ananya first, Sneha second, Meera last.
  const dueOffsetsMs = { 'Ananya Rao': 180000, 'Sneha Iyer': 120000, 'Meera Joshi': 60000 };
  const c1rows = many(ctx.db, "SELECT id, contact_name, status FROM campaign_emails WHERE campaign_id = ? ORDER BY id", c1.id);
  for (const row of c1rows) {
    if (row.status !== 'scheduled') continue;
    const offset = dueOffsetsMs[row.contact_name] ?? 60000;
    run(ctx.db, 'UPDATE campaign_emails SET scheduled_for = ? WHERE id = ?', new Date(anchor.getTime() - offset).toISOString(), row.id);
  }
  await schedulerTick(ctx, { now: anchor });

  // ---------------------------------------------------------------------------
  // Campaign 2 — direct tone, 10/day, inferred address explicitly opted in.
  // All three send immediately in dry-run mode.
  // ---------------------------------------------------------------------------
  const c2 = await createCampaign(ctx, {
    name: 'BI & analytics leads — with inferred opt-in',
    contact_ids: [rohan.id, kunal.id, vikram.id],
    tone: 'direct',
    daily_limit: 10,
    window_start: '00:00',
    window_end: '23:59',
    timezone: 'UTC',
    followup_days: [4],
    include_opt_out: true,
    include_inferred: true,
    from_name: 'Maya Sharma',
    mode: 'dry',
  });
  launchCampaign(ctx, c2.id, { now: anchor, mode: 'dry' });
  const c2rows = many(ctx.db, "SELECT id FROM campaign_emails WHERE campaign_id = ? AND status = 'scheduled' ORDER BY id", c2.id);
  c2rows.forEach((row, index) => {
    run(ctx.db, 'UPDATE campaign_emails SET scheduled_for = ? WHERE id = ?', new Date(anchor.getTime() - (180000 - index * 20000)).toISOString(), row.id);
  });
  await schedulerTick(ctx, { now: anchor });

  // Campaign 1 is capped at 2/day, so Meera stays pending for the next day.
  run(ctx.db, "UPDATE campaign_emails SET scheduled_for = ? WHERE campaign_id = ? AND contact_name = 'Meera Joshi'", new Date(anchor.getTime() - 30000).toISOString(), c1.id);

  // ---------------------------------------------------------------------------
  // Inbox — reply, opt-out, second reply, auto-reply and a bounce
  // ---------------------------------------------------------------------------
  const sentRows = many(ctx.db, "SELECT id, campaign_id, contact_name, contact_email, subject, status FROM campaign_emails WHERE status IN ('sent','bounced') ORDER BY id");
  const byEmail = Object.fromEntries(sentRows.map((r) => [String(r.contact_email || '').toLowerCase(), r]));

  const inboxMessage = ({ from, name, subject, text, headers = {}, messageId }) => ({
    from: { value: [{ address: from, name }] },
    to: { value: [{ address: 'maya.sharma@example.com' }] },
    subject,
    text,
    date: new Date(anchor.getTime() + 1000),
    messageId,
    inReplyTo: null,
    headers,
  });

  const outcomes = [];
  const replyTo = (email) => byEmail[email];

  if (replyTo('ananya.rao@northstarlabs.example')) {
    outcomes.push(processInboundMessage(ctx, inboxMessage({
      from: 'ananya.rao@northstarlabs.example', name: 'Ananya Rao',
      subject: `Re: ${replyTo('ananya.rao@northstarlabs.example').subject}`,
      text: 'Hi Maya,\n\nThanks for reaching out — this sounds interesting. Are you free for a short call on Thursday afternoon?\n\nBest,\nAnanya',
      messageId: '<reply-ananya-1@northstarlabs.example>',
    })));
  }
  if (replyTo('sneha.iyer@kestrelcommerce.example')) {
    outcomes.push(processInboundMessage(ctx, inboxMessage({
      from: 'sneha.iyer@kestrelcommerce.example', name: 'Sneha Iyer',
      subject: `Re: ${replyTo('sneha.iyer@kestrelcommerce.example').subject}`,
      text: 'Please remove me from your list.',
      messageId: '<optout-sneha-1@kestrelcommerce.example>',
    })));
  }
  if (replyTo('kunal.verma@northstarlabs.example')) {
    outcomes.push(processInboundMessage(ctx, inboxMessage({
      from: 'kunal.verma@northstarlabs.example', name: 'Kunal Verma',
      subject: `Re: ${replyTo('kunal.verma@northstarlabs.example').subject}`,
      text: 'Hi Maya — thanks for the note. We are not hiring for this role right now, but I would be happy to stay in touch.',
      messageId: '<reply-kunal-1@northstarlabs.example>',
    })));
  }
  if (replyTo('rohan.mehta@northstarlabs.example')) {
    outcomes.push(processInboundMessage(ctx, inboxMessage({
      from: 'rohan.mehta@northstarlabs.example', name: 'Rohan Mehta',
      subject: `Automatic reply: ${replyTo('rohan.mehta@northstarlabs.example').subject}`,
      text: 'I am out of office until January 6 with limited access to email.',
      headers: { 'Auto-Submitted': 'auto-replied' },
      messageId: '<auto-rohan-1@northstarlabs.example>',
    })));
  }
  if (replyTo('careers@lumenhealth.example')) {
    outcomes.push(processInboundMessage(ctx, inboxMessage({
      from: 'mailer-daemon@googlemail.com', name: 'Mail Delivery Subsystem',
      subject: 'Delivery Status Notification (Failure)',
      text: 'Delivery to vikram.nair@lumenhealth.example failed. Address not found. Final-Recipient: rfc822; careers@lumenhealth.example',
      messageId: '<bounce-vikram-1@googlemail.com>',
    })));
  }

  const stats = dashboardStats(ctx);
  const inbox = listInbox(ctx);
  const suppressions = listSuppressions(ctx.db);
  return { profile, stats, inbox, suppressions, outcomes };
}
