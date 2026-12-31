import { one, many, run, tx, nowIso, parseJson } from '../db.js';
import { addEvent } from './events.js';
import { FetchError } from './http.js';
import { generateEmail, scoreEmail } from './writer.js';
import {
  parseCampaign, parseCampaignEmail, normalizeFollowupDays, validateWindow, resolveZone,
  campaignMetrics, campaignMetricsFromRows, assignSchedule,
} from './scheduler.js';
import { sendPlainEmail } from './mailer.js';

const TONES = ['warm', 'direct', 'formal'];
const VALID_TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeTone(value, fallback = 'warm') {
  return TONES.includes(value) ? value : fallback;
}

function normalizeTime(value, fallback) {
  const s = String(value || '').trim();
  if (!VALID_TIME_RE.test(s)) return fallback;
  const [h, m] = s.split(':');
  return `${String(Number(h)).padStart(2, '0')}:${m}`;
}

function slugTitle(title) {
  return String(title || '').trim().toLowerCase();
}

export function rowToCampaignEmail(row) {
  const parsed = parseCampaignEmail(row);
  if (!parsed) return null;
  return {
    ...parsed,
    scheduled_for: parsed.scheduled_for || null,
    sent_at: parsed.sent_at || null,
    followup_due_at: parsed.followup_due_at || null,
    followup_sent_at: parsed.followup_sent_at || null,
    replied_at: parsed.replied_at || null,
    last_error: parsed.last_error || null,
  };
}

function campaignSummary(db, row) {
  const campaign = parseCampaign(row);
  const metrics = campaignMetrics(db, campaign.id);
  const nextScheduled = one(db, "SELECT MIN(scheduled_for) AS t FROM campaign_emails WHERE campaign_id = ? AND status IN ('queued','scheduled') AND scheduled_for IS NOT NULL", campaign.id).t;
  const nextFollowup = one(db, "SELECT MIN(followup_due_at) AS t FROM campaign_emails WHERE campaign_id = ? AND status = 'sent' AND followup_due_at IS NOT NULL", campaign.id).t;
  const nextCandidates = [nextScheduled, nextFollowup].filter(Boolean).sort();
  return {
    ...campaign,
    metrics,
    next_activity_at: nextCandidates[0] || null,
    completed_at: campaign.completed_at || null,
    launched_at: campaign.launched_at || null,
    paused_at: campaign.paused_at || null,
    cancelled_at: campaign.cancelled_at || null,
  };
}

export function getCampaign(ctx, id) {
  const row = one(ctx.db, 'SELECT * FROM campaigns WHERE id = ?', id);
  if (!row) throw new FetchError('Campaign not found.', 'not_found', 404);
  const summary = campaignSummary(ctx.db, row);
  const emails = many(ctx.db, 'SELECT * FROM campaign_emails WHERE campaign_id = ? ORDER BY id ASC', id).map(rowToCampaignEmail);
  return { ...summary, emails };
}

export function listCampaigns(ctx) {
  return many(ctx.db, 'SELECT * FROM campaigns ORDER BY id DESC').map((row) => campaignSummary(ctx.db, row));
}

function existingOutreachMatch(db, email, jobTitle) {
  const rows = many(
    db,
    `SELECT ce.id FROM campaign_emails ce JOIN campaigns c ON c.id = ce.campaign_id
     WHERE lower(ce.contact_email) = ? AND lower(ce.job_title) = ?
       AND c.status IN ('draft','active','paused')
       AND ce.status NOT IN ('cancelled','skipped','failed')
     LIMIT 1`,
    String(email).toLowerCase(), slugTitle(jobTitle),
  );
  return rows.length > 0;
}

export async function createCampaign(ctx, payload = {}) {
  const { db } = ctx;
  const profile = ctx.getProfile();
  if (!profile || !profile.name) throw new FetchError('Finish your profile and resume before creating a campaign.', 'profile_incomplete', 400);
  const contactIds = [...new Set((Array.isArray(payload.contact_ids) ? payload.contact_ids : []).map((n) => Number.parseInt(n, 10)).filter((n) => Number.isFinite(n) && n > 0))];
  if (!contactIds.length) throw new FetchError('Select at least one contact for this campaign.', 'no_contacts_selected', 400);

  const name = String(payload.name || '').trim().slice(0, 80) || `Outreach ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  const tone = normalizeTone(payload.tone || profile.targets?.tone || 'warm');
  const dailyLimitRaw = Number.parseInt(payload.daily_limit, 10);
  const dailyLimit = Number.isFinite(dailyLimitRaw) ? Math.max(1, Math.min(100, dailyLimitRaw)) : 20;
  const windowStart = normalizeTime(payload.window_start, '09:00');
  const windowEnd = normalizeTime(payload.window_end, '17:00');
  if (!validateWindow(windowStart, windowEnd)) throw new FetchError('The send window is invalid: the end time must be after the start time.', 'invalid_window', 400);
  const timezone = resolveZone(payload.timezone || 'Asia/Kolkata');
  const followupDays = normalizeFollowupDays(payload.followup_days ?? [3, 7]);
  const includeOptOut = payload.include_opt_out !== false;
  const includeInferred = Boolean(payload.include_inferred ?? payload.confirm_inferred ?? false);
  const mode = payload.mode === 'live' ? 'live' : 'dry';
  if (mode === 'live') {
    const account = ctx.settings.getEmailAccount();
    if (!account || !account.connected) throw new FetchError('Connect and verify your Gmail account before creating a live campaign, or choose dry-run mode.', 'email_not_connected', 400);
  }
  const fromName = String(payload.from_name ?? profile.name ?? '').trim().slice(0, 80);

  const skipped = [];
  const eligible = [];
  const seen = new Set();
  for (const id of contactIds) {
    const contact = one(db, 'SELECT * FROM contacts WHERE id = ?', id);
    if (!contact) {
      skipped.push({ id, reason: 'Contact no longer exists' });
      continue;
    }
    if (!contact.email || !EMAIL_RE.test(contact.email)) {
      skipped.push({ id, name: contact.name, reason: 'No valid email address' });
      continue;
    }
    if (contact.email_type === 'pattern' && !includeInferred) {
      skipped.push({ id, name: contact.name, reason: 'Inferred email pattern — opt in to contact pattern-inferred addresses' });
      continue;
    }
    if (one(db, 'SELECT id FROM suppressions WHERE email = ?', contact.email.toLowerCase())) {
      skipped.push({ id, name: contact.name, reason: 'Address is on your do-not-contact list' });
      continue;
    }
    const job = one(db, 'SELECT * FROM jobs WHERE id = ?', contact.job_id);
    if (!job) {
      skipped.push({ id, name: contact.name, reason: 'Linked job no longer exists' });
      continue;
    }
    const key = `${contact.email.toLowerCase()}|${slugTitle(job.title)}`;
    if (seen.has(key)) {
      skipped.push({ id, name: contact.name, reason: 'Duplicate contact in this selection' });
      continue;
    }
    if (existingOutreachMatch(db, contact.email, job.title)) {
      skipped.push({ id, name: contact.name, reason: 'Already in an open or completed outreach campaign for this role' });
      continue;
    }
    seen.add(key);
    eligible.push({ contact, job });
  }
  if (!eligible.length) {
    const reason = skipped[0]?.reason || 'No contacts were selected.';
    const error = new FetchError(`No eligible contacts for this campaign. ${reason}`, 'no_eligible_contacts', 400);
    error.details = { skipped };
    throw error;
  }

  const aiConfig = ctx.settings.getAiConfig();
  const generated = [];
  for (let i = 0; i < eligible.length; i += 1) {
    const { contact, job } = eligible[i];
    const contactForWriter = {
      name: contact.name,
      title: contact.title,
      company: contact.company || job.company,
    };
    const email = await generateEmail({
      profile,
      job: { ...job, tags: parseJson(job.tags, []), reasons: parseJson(job.reasons, []) },
      contact: contactForWriter,
      tone,
      variant: i,
      includeOptOut: includeOptOut,
      aiConfig,
      fetchImpl: ctx.config.fetchImpl,
    });
    generated.push({ contact, job, email });
  }

  const now = nowIso();
  const created = tx(db, () => {
    const res = run(
      db,
      `INSERT INTO campaigns (name, status, mode, tone, daily_limit, window_start, window_end, timezone, followup_days, include_opt_out, from_name, sender_email, confirm_inferred, created_at)
       VALUES (?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      name, mode, tone, dailyLimit, windowStart, windowEnd, timezone, JSON.stringify(followupDays), includeOptOut ? 1 : 0, fromName,
      ctx.settings.getEmailAccount()?.email || '', includeInferred ? 1 : 0, now,
    );
    const campaignId = res.lastInsertRowid;
    const insert = db.prepare(
      `INSERT INTO campaign_emails (campaign_id, contact_id, job_id, company, company_domain, contact_name, contact_title, contact_email, email_type, email_confidence, job_title, subject, body, score, fixes, engine, followup_subject, followup_body, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
    );
    for (const { contact, job, email } of generated) {
      insert.run(
        campaignId, contact.id, job.id, job.company || contact.company || '', job.company_domain || '', contact.name, contact.title || '',
        contact.email.toLowerCase(), contact.email_type || 'manual', contact.email_confidence || 'high', job.title || '',
        email.subject, email.body, email.score, JSON.stringify(email.fixes || []), email.engine || 'local',
        email.followup_subject || `Re: ${email.subject}`, email.followup_body || '', now, now,
      );
    }
    return campaignId;
  });

  addEvent(
    db,
    'campaign_created',
    `Drafted “${name}”`,
    `${generated.length} email${generated.length === 1 ? '' : 's'} ready to review${skipped.length ? ` · ${skipped.length} skipped` : ''}`,
    { campaignId: created },
  );
  return { ...getCampaign(ctx, created), skipped };
}

function cleanEmailFields(patch = {}) {
  const out = {};
  if (patch.subject !== undefined) {
    const subject = String(patch.subject || '').replace(/[\r\n]+/g, ' ').trim();
    if (!subject) throw new FetchError('Subject cannot be empty.', 'invalid_request', 400);
    if (subject.length > 200) throw new FetchError('Subject is too long (200 characters max).', 'invalid_request', 400);
    out.subject = subject;
  }
  if (patch.body !== undefined) {
    const body = String(patch.body || '').trim();
    if (!body) throw new FetchError('Email body cannot be empty.', 'invalid_request', 400);
    if (body.length > 12000) throw new FetchError('Email body is too long.', 'invalid_request', 400);
    out.body = body;
  }
  if (patch.followup_subject !== undefined) {
    out.followup_subject = String(patch.followup_subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  }
  if (patch.followup_body !== undefined) {
    out.followup_body = String(patch.followup_body || '').trim().slice(0, 8000);
  }
  return out;
}

export function updateCampaign(ctx, id, patch = {}) {
  const { db } = ctx;
  const existing = one(db, 'SELECT * FROM campaigns WHERE id = ?', id);
  if (!existing) throw new FetchError('Campaign not found.', 'not_found', 404);
  const campaign = parseCampaign(existing);
  const updates = {};
  if (patch.name !== undefined) {
    const name = String(patch.name || '').trim().slice(0, 80);
    if (!name) throw new FetchError('Campaign name cannot be empty.', 'invalid_request', 400);
    updates.name = name;
  }
  const editableWhileRunning = new Set(['name', 'daily_limit', 'from_name']);
  const providedKeys = Object.keys(patch).filter((k) => patch[k] !== undefined);
  if (campaign.status !== 'draft') {
    const blocked = providedKeys.filter((k) => !editableWhileRunning.has(k));
    if (blocked.length) throw new FetchError('Only the campaign name, daily limit and sender name can be changed after launch.', 'invalid_state', 409);
  }
  if (patch.tone !== undefined && campaign.status === 'draft') updates.tone = normalizeTone(patch.tone, campaign.tone);
  if (patch.mode !== undefined && campaign.status === 'draft') {
    const mode = patch.mode === 'live' ? 'live' : 'dry';
    if (mode === 'live') {
      const account = ctx.settings.getEmailAccount();
      if (!account || !account.connected) throw new FetchError('Connect and verify Gmail before selecting live sending.', 'email_not_connected', 400);
    }
    updates.mode = mode;
  }
  if (patch.daily_limit !== undefined) {
    const n = Number.parseInt(patch.daily_limit, 10);
    if (!Number.isFinite(n) || n < 1 || n > 100) throw new FetchError('Daily limit must be between 1 and 100.', 'invalid_request', 400);
    updates.daily_limit = n;
  }
  if (campaign.status === 'draft') {
    if (patch.window_start !== undefined || patch.window_end !== undefined) {
      const ws = normalizeTime(patch.window_start ?? campaign.window_start, campaign.window_start);
      const we = normalizeTime(patch.window_end ?? campaign.window_end, campaign.window_end);
      if (!validateWindow(ws, we)) throw new FetchError('Send window is invalid: the end time must be after the start time.', 'invalid_window', 400);
      updates.window_start = ws;
      updates.window_end = we;
    }
    if (patch.timezone !== undefined) updates.timezone = resolveZone(patch.timezone || 'UTC');
    if (patch.followup_days !== undefined) updates.followup_days = JSON.stringify(normalizeFollowupDays(patch.followup_days));
    if (patch.include_opt_out !== undefined) updates.include_opt_out = patch.include_opt_out ? 1 : 0;
    if (patch.include_inferred !== undefined || patch.confirm_inferred !== undefined) updates.confirm_inferred = (patch.include_inferred ?? patch.confirm_inferred) ? 1 : 0;
    if (patch.from_name !== undefined) updates.from_name = String(patch.from_name || '').trim().slice(0, 80);
  } else if (patch.from_name !== undefined) {
    updates.from_name = String(patch.from_name || '').trim().slice(0, 80);
  }
  const keys = Object.keys(updates);
  if (keys.length) {
    const params = keys.map((k) => updates[k]);
    run(db, `UPDATE campaigns SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...params, nowIso(), id);
  }
  return getCampaign(ctx, id);
}

function loadCampaignEmail(db, campaignId, emailId) {
  const campaignRow = one(db, 'SELECT * FROM campaigns WHERE id = ?', campaignId);
  if (!campaignRow) throw new FetchError('Campaign not found.', 'not_found', 404);
  const campaign = parseCampaign(campaignRow);
  const email = one(db, 'SELECT * FROM campaign_emails WHERE id = ? AND campaign_id = ?', emailId, campaignId);
  if (!email) throw new FetchError('Campaign email not found.', 'not_found', 404);
  return { campaign, email };
}

function assertEditable(campaign, email) {
  if (['replied', 'bounced', 'cancelled'].includes(email.status) || email.sent_at) {
    throw new FetchError('This email has already been sent and can no longer be edited.', 'invalid_state', 409);
  }
  if (campaign.status === 'active') throw new FetchError('Pause the campaign before editing pending emails.', 'invalid_state', 409);
  if (campaign.status === 'completed') throw new FetchError('This campaign is completed.', 'invalid_state', 409);
  if (campaign.status === 'cancelled') throw new FetchError('This campaign was cancelled.', 'invalid_state', 409);
}

export function updateCampaignEmail(ctx, campaignId, emailId, patch = {}) {
  const { db } = ctx;
  const { campaign, email } = loadCampaignEmail(db, campaignId, emailId);
  assertEditable(campaign, email);
  const fields = cleanEmailFields(patch);
  if (!Object.keys(fields).length) return rowToCampaignEmail(email);
  const nextSubject = fields.subject ?? email.subject;
  const nextBody = fields.body ?? email.body;
  const job = email.job_id ? one(db, 'SELECT * FROM jobs WHERE id = ?', email.job_id) || {} : {};
  const scored = scoreEmail({
    subject: nextSubject,
    body: nextBody,
    profile: ctx.getProfile() || {},
    job: { ...job, title: email.job_title || job.title || '', company: email.company || job.company || '' },
    contact: { name: email.contact_name, company: email.company },
    includeOptOut: campaign.include_opt_out,
  });
  const keys = Object.keys(fields);
  const params = keys.map((k) => fields[k]);
  run(
    db,
    `UPDATE campaign_emails SET ${keys.map((k) => `${k} = ?`).join(', ')}, score = ?, fixes = ?, updated_at = ? WHERE id = ?`,
    ...params, scored.score, JSON.stringify(scored.fixes), nowIso(), email.id,
  );
  return rowToCampaignEmail(one(db, 'SELECT * FROM campaign_emails WHERE id = ?', email.id));
}

export async function regenerateCampaignEmail(ctx, campaignId, emailId, { tone, variant = 0 } = {}) {
  const { db } = ctx;
  const { campaign, email } = loadCampaignEmail(db, campaignId, emailId);
  assertEditable(campaign, email);
  const profile = ctx.getProfile();
  if (!profile) throw new FetchError('Profile is missing.', 'profile_incomplete', 400);
  const job = email.job_id ? one(db, 'SELECT * FROM jobs WHERE id = ?', email.job_id) : null;
  const jobForWriter = job
    ? { ...job, tags: parseJson(job.tags, []), reasons: parseJson(job.reasons, []) }
    : { title: email.job_title, company: email.company, description: '', tags: [], location: '', remote: false };
  const nextTone = normalizeTone(tone, campaign.tone);
  const generated = await generateEmail({
    profile,
    job: jobForWriter,
    contact: { name: email.contact_name, title: email.contact_title, company: email.company },
    tone: nextTone,
    variant: Math.max(0, Number.parseInt(variant, 10) || 0),
    includeOptOut: campaign.include_opt_out,
    aiConfig: ctx.settings.getAiConfig(),
    fetchImpl: ctx.config.fetchImpl,
  });
  run(
    db,
    `UPDATE campaign_emails SET subject = ?, body = ?, followup_subject = ?, followup_body = ?, score = ?, fixes = ?, engine = ?, updated_at = ? WHERE id = ?`,
    generated.subject, generated.body, generated.followup_subject, generated.followup_body, generated.score,
    JSON.stringify(generated.fixes), generated.engine || 'local', nowIso(), email.id,
  );
  return rowToCampaignEmail(one(db, 'SELECT * FROM campaign_emails WHERE id = ?', email.id));
}

export async function regenerateCampaign(ctx, campaignId, { tone, email_ids, variant_offset = 0 } = {}) {
  const { db } = ctx;
  const campaignRow = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(campaignId);
  if (!campaignRow) throw new FetchError('Campaign not found.', 'not_found', 404);
  const campaign = parseCampaign(campaignRow);
  if (campaign.status === 'active') throw new FetchError('Pause the campaign before regenerating emails.', 'invalid_state', 409);
  if (!['draft', 'paused'].includes(campaign.status)) throw new FetchError('Only draft or paused campaigns can be regenerated.', 'invalid_state', 409);
  const nextTone = tone !== undefined ? normalizeTone(tone, campaign.tone) : campaign.tone;
  if (tone !== undefined && campaign.status === 'draft') run(db, 'UPDATE campaigns SET tone = ?, updated_at = ? WHERE id = ?', nextTone, nowIso(), campaignId);
  const ids = Array.isArray(email_ids) && email_ids.length ? new Set(email_ids.map((n) => Number(n))) : null;
  const rows = many(db, 'SELECT * FROM campaign_emails WHERE campaign_id = ? ORDER BY id ASC', campaignId);
  let changed = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (ids && !ids.has(row.id)) continue;
    if (row.sent_at || ['replied', 'bounced', 'cancelled'].includes(row.status)) continue;
    await regenerateCampaignEmail(ctx, campaignId, row.id, { tone: nextTone, variant: i + Number(variant_offset || 0) });
    changed += 1;
  }
  addEvent(db, 'emails_regenerated', `Regenerated ${changed} email${changed === 1 ? '' : 's'}`, `Tone: ${nextTone} · “${campaign.name}”`, { campaignId });
  return getCampaign(ctx, campaignId);
}

export function deleteCampaign(ctx, id) {
  const { db } = ctx;
  const row = one(db, 'SELECT * FROM campaigns WHERE id = ?', id);
  if (!row) throw new FetchError('Campaign not found.', 'not_found', 404);
  if (!['draft', 'cancelled'].includes(row.status)) throw new FetchError('Only draft or cancelled campaigns can be deleted. Cancel an active campaign first.', 'invalid_state', 409);
  run(db, 'DELETE FROM campaigns WHERE id = ?', id);
  addEvent(db, 'campaign_deleted', `Deleted “${row.name}”`, '');
  return { deleted: true };
}

export async function sendCampaignTest(ctx, campaignId, { to, email_id } = {}) {
  const { db } = ctx;
  const campaign = parseCampaign(one(db, 'SELECT * FROM campaigns WHERE id = ?', campaignId));
  if (!campaign) throw new FetchError('Campaign not found.', 'not_found', 404);
  const account = ctx.settings.getEmailAccount();
  if (!account || !account.connected) throw new FetchError('Connect and verify your Gmail account first.', 'email_not_connected', 400);
  const recipient = String(to || account.email || '').trim();
  if (!EMAIL_RE.test(recipient)) throw new FetchError('Enter a valid email address for the test message.', 'invalid_request', 400);
  let row = email_id ? one(db, 'SELECT * FROM campaign_emails WHERE id = ? AND campaign_id = ?', email_id, campaignId) : null;
  if (!row) row = one(db, 'SELECT * FROM campaign_emails WHERE campaign_id = ? ORDER BY id ASC LIMIT 1', campaignId);
  if (!row) throw new FetchError('There are no emails in this campaign yet.', 'invalid_request', 400);
  const result = await sendPlainEmail(account, {
    to: recipient,
    subject: `[Test] ${row.subject}`,
    text: row.body,
    fromName: campaign.from_name || account.fromName || ctx.getProfile()?.name || '',
  });
  addEvent(db, 'test_email_sent', `Sent a test email to ${recipient}`, `Preview of “${row.subject}” from ${campaign.name}`, { campaignId });
  return { to: recipient, messageId: result.messageId };
}

export function listInbox(ctx, { campaign_id } = {}) {
  const params = [];
  let where = "WHERE m.direction = 'inbound'";
  if (campaign_id) {
    where += ' AND m.campaign_id = ?';
    params.push(Number(campaign_id));
  }
  const rows = many(
    ctx.db,
    `SELECT m.*, c.name AS campaign_name, ce.contact_name AS contact_name, ce.contact_title AS contact_title,
            ce.company AS company, ce.job_title AS job_title, ce.contact_email AS contact_email, ce.status AS email_status
     FROM messages m
     LEFT JOIN campaigns c ON c.id = m.campaign_id
     LEFT JOIN campaign_emails ce ON ce.id = m.campaign_email_id
     ${where}
     ORDER BY m.received_at DESC, m.id DESC LIMIT 200`,
    ...params,
  );
  return rows.map((m) => {
    let kind = 'reply';
    if (m.is_auto_reply) kind = 'auto_reply';
    else if (m.is_opt_out) kind = 'opt_out';
    else if (m.email_status === 'bounced') kind = 'bounce';
    return {
      ...m,
      kind,
      is_opt_out: Boolean(m.is_opt_out),
      is_auto_reply: Boolean(m.is_auto_reply),
    };
  });
}

export function listSuppressions(db) {
  return many(db, 'SELECT * FROM suppressions ORDER BY created_at DESC, id DESC');
}

export function addSuppression(db, email, reason = 'manual') {
  const clean = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(clean)) throw new FetchError('Enter a valid email address to suppress.', 'invalid_request', 400);
  run(db, 'INSERT INTO suppressions (email, reason, created_at) VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING', clean, String(reason || 'manual').slice(0, 60), nowIso());
  return one(db, 'SELECT * FROM suppressions WHERE email = ?', clean);
}

export function removeSuppression(db, id) {
  run(db, 'DELETE FROM suppressions WHERE id = ?', id);
  return { deleted: true };
}

export function dashboardStats(ctx) {
  const { db, settings } = ctx;
  const jobs = many(db, "SELECT id, title, company, company_domain, score, status, created_at FROM jobs WHERE status != 'skipped' ORDER BY score DESC, id DESC");
  const jobCount = jobs.length;
  const strongJobs = jobs.filter((j) => j.score >= 80).length;
  const contacts = many(db, "SELECT id, email, email_type, email_confirmed, score, job_id FROM contacts");
  const contactsWithEmail = contacts.filter((c) => c.email && c.email_type !== 'pattern').length;
  const inferredContacts = contacts.filter((c) => c.email_type === 'pattern').length;
  const campaignRows = many(db, 'SELECT * FROM campaigns ORDER BY id DESC');
  const emailRows = many(db, 'SELECT status, sent_at, followup_stage, followup_sent_at, campaign_id FROM campaign_emails');
  const metrics = campaignMetricsFromRows(emailRows);
  const active = campaignRows.filter((c) => c.status === 'active').length;
  const drafts = campaignRows.filter((c) => c.status === 'draft').length;
  const completed = campaignRows.filter((c) => c.status === 'completed').length;
  const autoReplies = one(db, "SELECT COUNT(*) AS c FROM messages WHERE direction = 'inbound' AND is_auto_reply = 1").c;
  metrics.auto_replies = autoReplies;
  // Spotlight whatever is running; otherwise the most recent campaign (paused, draft, etc.).
  const latestCampaignRow = campaignRows.find((c) => c.status === 'active') || campaignRows.find((c) => c.status === 'paused') || campaignRows[0] || null;
  const latestCampaign = latestCampaignRow ? campaignSummary(db, latestCampaignRow) : null;
  if (latestCampaign) {
    latestCampaign.emails = many(
      db,
      `SELECT id, contact_name, contact_title, contact_email, email_type, company, job_title, subject, status, score, scheduled_for, sent_at, followup_due_at, followup_sent_at, replied_at
       FROM campaign_emails WHERE campaign_id = ? ORDER BY id ASC LIMIT 12`,
      latestCampaign.id,
    );
  }
  const events = many(db, 'SELECT * FROM events ORDER BY id DESC LIMIT 12').map((e) => ({ ...e, meta: parseJson(e.meta, {}) }));
  const profile = ctx.getProfile();
  const publicSettings = settings.getPublic();
  const lastReply = one(db, "SELECT received_at FROM messages WHERE direction = 'inbound' AND is_auto_reply = 0 ORDER BY received_at DESC LIMIT 1");
  return {
    profile: profile ? { name: profile.name, headline: profile.headline, targetRole: profile.targets?.role || '', onboardingComplete: Boolean(profile.onboardingComplete) } : null,
    jobs: { total: jobCount, strong: strongJobs },
    contacts: { total: contacts.length, with_email: contactsWithEmail, inferred: inferredContacts },
    campaigns: { total: campaignRows.length, active, drafts, completed },
    outreach: metrics,
    email_connected: Boolean(publicSettings.email.connected),
    email_address: publicSettings.email.email || '',
    ai_provider: publicSettings.ai.provider,
    latest_campaign: latestCampaign,
    events,
    watchlist_count: (publicSettings.watchlist || []).length,
    last_reply_at: lastReply?.received_at || null,
  };
}
