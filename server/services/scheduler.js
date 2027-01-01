import { DateTime } from 'luxon';
import { one, many, run, nowIso, parseJson } from '../db.js';
import { addEvent } from './events.js';
import { sendPlainEmail } from './mailer.js';
import { FetchError } from './http.js';

const DEFAULT_FOLLOWUP_DAYS = [3, 7];

export function resolveZone(tz) {
  try {
    const dt = DateTime.now().setZone(tz || 'UTC');
    return dt.isValid ? tz || 'UTC' : 'UTC';
  } catch {
    return 'UTC';
  }
}

export function parseWindow(campaign) {
  const parse = (value, fallback) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
    if (!m) return fallback;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
    return h * 60 + min;
  };
  return { start: parse(campaign.window_start, 9 * 60), end: parse(campaign.window_end, 17 * 60) };
}

export function validateWindow(start, end) {
  const re = /^([01]?\d|2[0-3]):([0-5]\d)$/;
  if (!re.test(String(start || '')) || !re.test(String(end || ''))) return false;
  const toMin = (v) => Number(v.split(':')[0]) * 60 + Number(v.split(':')[1]);
  return toMin(end) > toMin(start);
}

export function normalizeFollowupDays(value) {
  let arr = value;
  if (typeof arr === 'string') {
    try {
      arr = JSON.parse(arr);
    } catch {
      arr = arr.split(/[,\s]+/);
    }
  }
  if (!Array.isArray(arr)) return [...DEFAULT_FOLLOWUP_DAYS];
  const nums = [...new Set(arr.map((n) => Number.parseInt(n, 10)).filter((n) => Number.isFinite(n) && n >= 1 && n <= 30))].sort((a, b) => a - b);
  return nums.slice(0, 4);
}

export function parseCampaign(row) {
  if (!row) return null;
  return {
    ...row,
    daily_limit: Number(row.daily_limit) || 20,
    include_opt_out: Boolean(row.include_opt_out),
    confirm_inferred: Boolean(row.confirm_inferred),
    followup_days: normalizeFollowupDays(row.followup_days),
  };
}

export function parseCampaignEmail(row) {
  if (!row) return null;
  return {
    ...row,
    score: Number(row.score) || 0,
    fixes: parseJson(row.fixes, []),
    message_ids: parseJson(row.message_ids, []),
    followup_stage: Number(row.followup_stage) || 0,
    retry_count: Number(row.retry_count) || 0,
  };
}

function unitHash(seed) {
  let h = 2166136261;
  const s = String(seed);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function isWithinWindow(localNow, campaign) {
  const { start, end } = parseWindow(campaign);
  const mins = localNow.hour * 60 + localNow.minute + localNow.second / 60;
  return mins >= start && mins < end;
}

function isSameLocalDay(a, b) {
  return a.hasSame(b, 'day');
}

function windowForDay(dayStart, campaign) {
  const { start, end } = parseWindow(campaign);
  return { from: dayStart.plus({ minutes: start }), to: dayStart.plus({ minutes: end }) };
}

function countInitialSentOnDay(db, campaignId, dayStart, dayEnd) {
  const startIso = dayStart.toUTC().toISO();
  const endIso = dayEnd.toUTC().toISO();
  if (campaignId) {
    return one(db, 'SELECT COUNT(*) AS c FROM campaign_emails WHERE campaign_id = ? AND sent_at IS NOT NULL AND sent_at >= ? AND sent_at < ?', campaignId, startIso, endIso).c;
  }
  return one(db, 'SELECT COUNT(*) AS c FROM campaign_emails WHERE sent_at IS NOT NULL AND sent_at >= ? AND sent_at < ?', startIso, endIso).c;
}

function countFollowupsSentOnDay(db, campaignId, dayStart, dayEnd) {
  const startIso = dayStart.toUTC().toISO();
  const endIso = dayEnd.toUTC().toISO();
  if (campaignId) {
    return one(db, 'SELECT COUNT(*) AS c FROM campaign_emails WHERE campaign_id = ? AND followup_sent_at IS NOT NULL AND followup_sent_at >= ? AND followup_sent_at < ?', campaignId, startIso, endIso).c;
  }
  return one(db, 'SELECT COUNT(*) AS c FROM campaign_emails WHERE followup_sent_at IS NOT NULL AND followup_sent_at >= ? AND followup_sent_at < ?', startIso, endIso).c;
}

export function countSentOnLocalDay(db, jsDate, zone, campaignId = null) {
  const local = DateTime.fromJSDate(jsDate).setZone(resolveZone(zone));
  const dayStart = local.startOf('day');
  const dayEnd = dayStart.plus({ days: 1 });
  return countInitialSentOnDay(db, campaignId, dayStart, dayEnd) + countFollowupsSentOnDay(db, campaignId, dayStart, dayEnd);
}

// Assign future send times to queued emails that do not have one yet.
// Emails are spread evenly across each day's send window, capped at daily_limit.
export function assignSchedule(db, campaign, { now = new Date() } = {}) {
  const c = parseCampaign(campaign);
  if (!c || !['active', 'paused'].includes(c.status)) return 0;
  const pending = many(db, "SELECT id FROM campaign_emails WHERE campaign_id = ? AND status = 'queued' AND (scheduled_for IS NULL OR scheduled_for = '') ORDER BY id ASC", c.id);
  if (!pending.length) return 0;

  const zone = resolveZone(c.timezone);
  const nowLocal = DateTime.fromJSDate(now).setZone(zone);
  const dailyLimit = Math.max(1, Math.min(100, Number(c.daily_limit) || 20));
  let day = nowLocal.startOf('day');
  let placed = 0;
  let guard = 0;

  while (placed < pending.length && guard < 370) {
    guard += 1;
    const dayEnd = day.plus({ days: 1 });
    const { from, to } = windowForDay(day, c);
    const scheduledToday = one(
      db,
      "SELECT COUNT(*) AS c FROM campaign_emails WHERE campaign_id = ? AND status IN ('queued','scheduled') AND scheduled_for IS NOT NULL AND scheduled_for >= ? AND scheduled_for < ?",
      c.id, day.toUTC().toISO(), dayEnd.toUTC().toISO(),
    ).c;
    const sentToday = countInitialSentOnDay(db, c.id, day, dayEnd);
    const used = scheduledToday + sentToday;
    const remaining = dailyLimit - used;
    if (remaining > 0 && to > nowLocal) {
      const start = isSameLocalDay(day, nowLocal) && nowLocal > from ? nowLocal.plus({ minutes: 1 }) : from;
      if (start < to) {
        const batch = Math.min(remaining, pending.length - placed);
        const spanMs = to.toMillis() - start.toMillis();
        for (let i = 0; i < batch; i += 1) {
          const row = pending[placed + i];
          let fireAt;
          if (batch === 1) {
            fireAt = start.plus({ milliseconds: Math.min(Math.max(0, spanMs - 1000), Math.round(60_000 + unitHash(`k${row.id}:${now.getTime()}`) * 120_000)) });
          } else {
            const gap = spanMs / batch;
            const offset = Math.round((i + 0.08 + 0.38 * unitHash(`k${row.id}:${day.toISODate()}`)) * gap);
            fireAt = start.plus({ milliseconds: Math.min(spanMs - 1000, offset) });
          }
          run(db, "UPDATE campaign_emails SET scheduled_for = ?, status = 'scheduled', updated_at = ? WHERE id = ?", fireAt.toUTC().toISO(), nowIso(), row.id);
        }
        placed += batch;
      }
    }
    day = day.plus({ days: 1 });
  }
  return placed;
}

function nextWindowMoment(campaign, nowLocal) {
  const zone = resolveZone(campaign.timezone);
  const { end } = parseWindow(campaign);
  let day = nowLocal.startOf('day');
  for (let i = 0; i < 4; i += 1) {
    const { from, to } = windowForDay(day, campaign);
    if (nowLocal < to) return nowLocal > from ? nowLocal.plus({ minutes: 1 }) : from;
    day = day.plus({ days: 1 });
  }
  return nowLocal.setZone(zone).plus({ days: 1 }).startOf('day');
}

export function campaignMetricsFromRows(rows) {
  const m = {
    total: rows.length,
    pending: 0,
    queued: 0,
    scheduled: 0,
    sent: 0,
    initial_sent: 0,
    followed_up: 0,
    replied: 0,
    bounced: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    auto_replies: 0,
    reply_rate: 0,
  };
  for (const row of rows) {
    const status = row.status;
    if (status === 'queued') m.queued += 1;
    if (status === 'scheduled') m.scheduled += 1;
    if (status === 'queued' || status === 'scheduled') m.pending += 1;
    if (row.sent_at) m.initial_sent += 1;
    if ((row.followup_stage || 0) > 0 || row.followup_sent_at) m.followed_up += 1;
    if (status === 'replied') m.replied += 1;
    if (status === 'bounced') m.bounced += 1;
    if (status === 'failed') m.failed += 1;
    if (status === 'skipped') m.skipped += 1;
    if (status === 'cancelled') m.cancelled += 1;
  }
  // "Sent" counts every initial email that left the outbox, including later replies/bounces.
  m.sent = m.initial_sent;
  const deliveredBase = Math.max(1, m.initial_sent);
  m.reply_rate = m.initial_sent ? Math.round((m.replied / deliveredBase) * 1000) / 10 : 0;
  return m;
}

export function campaignMetrics(db, campaignId) {
  const rows = many(db, 'SELECT status, sent_at, followup_stage, followup_sent_at FROM campaign_emails WHERE campaign_id = ?', campaignId);
  const autoReplies = one(db, "SELECT COUNT(*) AS c FROM messages WHERE campaign_id = ? AND direction = 'inbound' AND is_auto_reply = 1", campaignId).c;
  const m = campaignMetricsFromRows(rows);
  m.auto_replies = autoReplies;
  return m;
}

function appendMessageId(row, messageId) {
  const ids = parseJson(row.message_ids, []);
  if (messageId) ids.push(messageId);
  return JSON.stringify(ids.slice(-10));
}

function followupDaysFor(campaign) {
  return normalizeFollowupDays(parseCampaign(campaign).followup_days);
}

function nextFollowupIso(now, days, stage) {
  if (!days.length || stage >= days.length) return null;
  return DateTime.fromJSDate(now).plus({ days: days[stage] }).toUTC().toISO();
}

function nextFollowupGapIso(now, days, nextStage) {
  if (nextStage >= days.length) return null;
  const prev = nextStage === 0 ? 0 : days[nextStage - 1];
  const gap = Math.max(1, days[nextStage] - prev);
  return DateTime.fromJSDate(now).plus({ days: gap }).toUTC().toISO();
}

function markFailedInitial(db, row, errorMessage, now) {
  const attempts = (Number(row.retry_count) || 0) + 1;
  if (attempts >= 3) {
    run(db, "UPDATE campaign_emails SET status = 'failed', retry_count = ?, last_error = ?, scheduled_for = NULL, updated_at = ? WHERE id = ?", attempts, String(errorMessage).slice(0, 300), nowIso(), row.id);
    addEvent(db, 'email_failed', `Could not send email to ${row.contact_name || row.contact_email}`, String(errorMessage).slice(0, 220));
    return 'failed';
  }
  const retryAt = new Date(now.getTime() + 5 * 60000).toISOString();
  run(db, "UPDATE campaign_emails SET retry_count = ?, last_error = ?, scheduled_for = ?, updated_at = ? WHERE id = ?", attempts, String(errorMessage).slice(0, 300), retryAt, nowIso(), row.id);
  return 'retry';
}

async function sendInitial(ctx, campaign, row, { now, dryRun, account }) {
  const { db, settings } = ctx;
  const nowIsoValue = now.toISOString();
  const suppressed = one(db, 'SELECT reason FROM suppressions WHERE email = ?', String(row.contact_email || '').toLowerCase());
  if (suppressed) {
    run(db, "UPDATE campaign_emails SET status = 'skipped', scheduled_for = NULL, last_error = ?, updated_at = ? WHERE id = ?", `Suppressed address (${suppressed.reason})`, nowIso(), row.id);
    return { outcome: 'skipped' };
  }
  if (!dryRun && !account) {
    run(db, 'UPDATE campaign_emails SET last_error = ?, updated_at = ? WHERE id = ?', 'Gmail is not connected.', nowIso(), row.id);
    return { outcome: 'no_account' };
  }
  try {
    let messageId;
    if (dryRun) {
      messageId = `dry-run-${row.id}-${now.getTime()}`;
    } else {
      const result = await sendPlainEmail(account, {
        to: row.contact_email,
        subject: row.subject,
        text: row.body,
        fromName: campaign.from_name || account.fromName || ctx.getProfile()?.name || '',
      });
      messageId = result.messageId || '';
    }
    const days = followupDaysFor(campaign);
    const followupDue = nextFollowupIso(now, days, 0);
    run(
      db,
      `UPDATE campaign_emails SET status = 'sent', sent_at = ?, followup_due_at = ?, followup_stage = 0, message_ids = ?, retry_count = 0, last_error = NULL, updated_at = ? WHERE id = ?`,
      nowIsoValue, followupDue, appendMessageId(row, messageId), nowIso(), row.id,
    );
    addEvent(
      db,
      'email_sent',
      dryRun ? `Dry run: simulated email to ${row.contact_name || row.contact_email}` : `Email sent to ${row.contact_name || row.contact_email}`,
      `${row.company || ''}${row.job_title ? ` · ${row.job_title}` : ''}${dryRun ? ' · simulated' : ''}`.replace(/^ · /, ''),
      { campaignId: campaign.id, emailId: row.id, dryRun },
    );
    return { outcome: 'sent', dryRun };
  } catch (error) {
    const outcome = markFailedInitial(db, row, error.message || 'Send failed', now);
    return { outcome };
  }
}

async function sendFollowup(ctx, campaign, row, { now, dryRun, account }) {
  const { db } = ctx;
  const days = followupDaysFor(campaign);
  const stage = Number(row.followup_stage) || 0;
  if (stage >= days.length) {
    run(db, 'UPDATE campaign_emails SET followup_due_at = NULL, updated_at = ? WHERE id = ?', nowIso(), row.id);
    return { outcome: 'done' };
  }
  const suppressed = one(db, 'SELECT reason FROM suppressions WHERE email = ?', String(row.contact_email || '').toLowerCase());
  if (suppressed) {
    run(db, 'UPDATE campaign_emails SET followup_due_at = NULL, last_error = ?, updated_at = ? WHERE id = ?', `Follow-up skipped: suppressed address (${suppressed.reason})`, nowIso(), row.id);
    return { outcome: 'skipped' };
  }
  if (!dryRun && !account) return { outcome: 'no_account' };
  const ids = parseJson(row.message_ids, []);
  const lastId = ids[ids.length - 1] || '';
  const subject = row.followup_subject || `Re: ${row.subject}`;
  const body = row.followup_body || `Hi ${String(row.contact_name || 'there').split(/\s+/)[0]},\n\nJust following up on my note about the ${row.job_title || 'role'} at ${row.company || 'your team'}. Would a quick 15-minute chat this week be useful?\n\nBest,\n${ctx.getProfile()?.name || ''}`;
  try {
    let messageId;
    if (dryRun) {
      messageId = `dry-run-followup-${row.id}-${now.getTime()}`;
    } else {
      const result = await sendPlainEmail(account, {
        to: row.contact_email,
        subject,
        text: body,
        fromName: campaign.from_name || account.fromName || '',
        inReplyTo: lastId && !String(lastId).startsWith('dry-run') ? lastId : undefined,
        references: ids.filter((id) => id && !String(id).startsWith('dry-run')).slice(-5).join(' ') || undefined,
      });
      messageId = result.messageId || '';
    }
    const newStage = stage + 1;
    const nextDue = nextFollowupGapIso(now, days, newStage);
    run(
      db,
      `UPDATE campaign_emails SET followup_stage = ?, followup_sent_at = ?, followup_due_at = ?, message_ids = ?, last_error = NULL, updated_at = ? WHERE id = ?`,
      newStage, now.toISOString(), nextDue, appendMessageId(row, messageId), nowIso(), row.id,
    );
    addEvent(
      db,
      'followup_sent',
      dryRun ? `Dry run: simulated follow-up to ${row.contact_name || row.contact_email}` : `Follow-up sent to ${row.contact_name || row.contact_email}`,
      `${row.company || ''} · step ${newStage} of ${days.length}${dryRun ? ' · simulated' : ''}`.replace(/^ · /, ''),
      { campaignId: campaign.id, emailId: row.id, dryRun },
    );
    return { outcome: 'followup', dryRun };
  } catch (error) {
    const attempts = (Number(row.retry_count) || 0) + 1;
    const retryAt = new Date(now.getTime() + 10 * 60000).toISOString();
    if (attempts >= 4) {
      run(db, 'UPDATE campaign_emails SET followup_due_at = NULL, retry_count = ?, last_error = ?, updated_at = ? WHERE id = ?', attempts, `Follow-up failed: ${String(error.message || '').slice(0, 240)}`, nowIso(), row.id);
      addEvent(db, 'followup_failed', `Follow-up failed for ${row.contact_name || row.contact_email}`, String(error.message || '').slice(0, 220));
      return { outcome: 'followup_failed' };
    }
    run(db, 'UPDATE campaign_emails SET followup_due_at = ?, retry_count = ?, last_error = ?, updated_at = ? WHERE id = ?', retryAt, attempts, `Follow-up failed: ${String(error.message || '').slice(0, 240)}`, nowIso(), row.id);
    return { outcome: 'followup_retry' };
  }
}

function maybeCompleteCampaign(db, campaignId, now) {
  const openInitial = one(db, "SELECT COUNT(*) AS c FROM campaign_emails WHERE campaign_id = ? AND status IN ('queued','scheduled')", campaignId).c;
  const openFollowups = one(db, "SELECT COUNT(*) AS c FROM campaign_emails WHERE campaign_id = ? AND status = 'sent' AND followup_due_at IS NOT NULL", campaignId).c;
  if (openInitial === 0 && openFollowups === 0) {
    run(db, "UPDATE campaigns SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ? AND status = 'active'", nowIso(), nowIso(), campaignId);
    return true;
  }
  return false;
}

const CLAIM_STALE_MS = 10 * 60 * 1000;

export async function schedulerTick(ctx, { now = new Date(), budgetMs = 45000 } = {}) {
  if (schedulerTick._running) return { busy: true, sent: 0, simulated: 0, followups: 0, failed: 0, completed: 0, campaigns: 0 };
  schedulerTick._running = true;
  const { db, settings } = ctx;
  const summary = { busy: false, sent: 0, simulated: 0, followups: 0, failed: 0, completed: 0, campaigns: 0 };
  const startedAt = Date.now();
  let budgetExceeded = false;
  try {
    // A live account that is not currently connected cannot send; dry campaigns can still run.
    const account = settings.getEmailAccount();
    const active = many(db, "SELECT * FROM campaigns WHERE status = 'active' ORDER BY id ASC");
    summary.campaigns = active.length;
    if (!active.length) return summary;
    // Release claims abandoned by a crashed or timed-out invocation so the
    // same email can be retried on a later tick.
    run(db, 'UPDATE campaign_emails SET claimed_at = NULL WHERE claimed_at IS NOT NULL AND claimed_at < ?', new Date(now.getTime() - CLAIM_STALE_MS).toISOString());
    const accountCap = Math.max(1, Number(settings.get().sending?.accountDailyCap) || 40);

    for (const rawCampaign of active) {
      if (budgetExceeded) break;
      const campaign = parseCampaign(rawCampaign);
      const dryRun = campaign.mode !== 'live';
      if (!dryRun && !account) continue;
      assignSchedule(db, campaign, { now });
      const zone = resolveZone(campaign.timezone);
      const localNow = DateTime.fromJSDate(now).setZone(zone);
      const { from, to } = windowForDay(localNow.startOf('day'), campaign);
      // If the window has already ended today, the next assignSchedule call will use tomorrow.
      if (!isWithinWindow(localNow, campaign)) {
        if (maybeCompleteCampaign(db, campaign.id, now)) summary.completed += 1;
        continue;
      }
      const dailyLimit = Math.max(1, Math.min(100, Number(campaign.daily_limit) || 20));
      const dayStart = localNow.startOf('day');
      const dayEnd = dayStart.plus({ days: 1 });
      let campaignSentToday = countInitialSentOnDay(db, campaign.id, dayStart, dayEnd) + countFollowupsSentOnDay(db, campaign.id, dayStart, dayEnd);
      let accountSentToday = countInitialSentOnDay(db, null, dayStart, dayEnd) + countFollowupsSentOnDay(db, null, dayStart, dayEnd);
      let campaignDay = localNow;
      // Campaigns in different timezones: account count uses the current campaign's local day.
      const dueInitial = many(
        db,
        "SELECT * FROM campaign_emails WHERE campaign_id = ? AND status IN ('queued','scheduled') AND scheduled_for IS NOT NULL AND scheduled_for <= ? ORDER BY scheduled_for ASC, id ASC",
        campaign.id, now.toISOString(),
      );
      const dueFollowups = many(
        db,
        "SELECT * FROM campaign_emails WHERE campaign_id = ? AND status = 'sent' AND followup_due_at IS NOT NULL AND followup_due_at <= ? ORDER BY followup_due_at ASC, id ASC",
        campaign.id, now.toISOString(),
      );
      const due = [
        ...dueInitial.map((r) => ({ row: r, kind: 'initial', dueAt: r.scheduled_for })),
        ...dueFollowups.map((r) => ({ row: r, kind: 'followup', dueAt: r.followup_due_at })),
      ].sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)));

      for (const item of due) {
        if (campaignSentToday >= dailyLimit || accountSentToday >= accountCap) break;
        if (Date.now() - startedAt > budgetMs) {
          budgetExceeded = true;
          break;
        }
        const fresh = one(db, 'SELECT * FROM campaign_emails WHERE id = ?', item.row.id);
        if (!fresh) continue;
        // Atomically claim the row so two warm serverless instances (or a
        // cron tick racing a manual tick) cannot send the same email twice.
        const claimStamp = now.toISOString();
        const claimed = run(db, 'UPDATE campaign_emails SET claimed_at = ? WHERE id = ? AND claimed_at IS NULL', claimStamp, fresh.id).changes === 1;
        if (!claimed) continue;
        try {
          if (item.kind === 'initial') {
            if (!['queued', 'scheduled'].includes(fresh.status)) continue;
            const result = await sendInitial(ctx, campaign, fresh, { now, dryRun, account });
            if (result.outcome === 'sent') {
              campaignSentToday += 1;
              accountSentToday += 1;
              summary.sent += 1;
              if (dryRun) summary.simulated += 1;
            } else if (result.outcome === 'failed') {
              summary.failed += 1;
            }
          } else {
            if (fresh.status !== 'sent' || !fresh.followup_due_at) continue;
            const result = await sendFollowup(ctx, campaign, fresh, { now, dryRun, account });
            if (result.outcome === 'followup') {
              campaignSentToday += 1;
              accountSentToday += 1;
              summary.followups += 1;
              summary.sent += 1;
              if (dryRun) summary.simulated += 1;
            } else if (result.outcome === 'followup_failed') {
              summary.failed += 1;
            }
          }
        } finally {
          run(db, 'UPDATE campaign_emails SET claimed_at = NULL WHERE id = ? AND claimed_at = ?', fresh.id, claimStamp);
        }
        if (Date.now() - startedAt > budgetMs) {
          budgetExceeded = true;
          break;
        }
      }
      if (maybeCompleteCampaign(db, campaign.id, now)) summary.completed += 1;
    }
    return summary;
  } finally {
    schedulerTick._running = false;
  }
}

// ---------------------------------------------------------------------------
// Campaign lifecycle actions
// ---------------------------------------------------------------------------

function loadCampaign(db, id) {
  const row = one(db, 'SELECT * FROM campaigns WHERE id = ?', id);
  if (!row) throw new FetchError('Campaign not found.', 'not_found', 404);
  return parseCampaign(row);
}

export function launchCampaign(ctx, campaignId, { now = new Date(), mode } = {}) {
  const { db, settings } = ctx;
  const campaign = loadCampaign(db, campaignId);
  if (!['draft', 'paused'].includes(campaign.status)) throw new FetchError(`This campaign is ${campaign.status} and cannot be launched.`, 'invalid_state', 409);
  const nextMode = ['dry', 'live'].includes(mode) ? mode : campaign.mode;
  if (nextMode === 'live') {
    const account = settings.getEmailAccount();
    if (!account || !account.connected) throw new FetchError('Connect and verify your Gmail account before launching a live campaign. Or switch to dry-run mode.', 'email_not_connected', 400);
  }
  if (!validateWindow(campaign.window_start, campaign.window_end)) throw new FetchError('Send window is invalid. Start must be earlier than end.', 'invalid_request', 400);
  const emailCount = one(db, "SELECT COUNT(*) AS c FROM campaign_emails WHERE campaign_id = ? AND status NOT IN ('cancelled','skipped')", campaign.id).c;
  if (!emailCount) throw new FetchError('Add at least one email before launching.', 'invalid_request', 400);
  const nowIsoValue = now.toISOString();
  run(
    db,
    "UPDATE campaigns SET status = 'active', mode = ?, launched_at = COALESCE(launched_at, ?), paused_at = NULL, cancelled_at = NULL, completed_at = NULL, updated_at = ? WHERE id = ?",
    nextMode, nowIsoValue, nowIsoValue, campaign.id,
  );
  const updated = loadCampaign(db, campaign.id);
  const scheduled = assignSchedule(db, updated, { now });
  addEvent(db, 'campaign_launched', `Launched “${updated.name}”`, `${nextMode === 'dry' ? 'Dry run (simulated sends)' : 'Live via Gmail'} · ${emailCount} email${emailCount === 1 ? '' : 's'} · up to ${updated.daily_limit}/day · ${scheduled} scheduled`, { campaignId: updated.id });
  return { campaign: loadCampaign(db, campaign.id), scheduled };
}

export function pauseCampaign(ctx, campaignId, { now = new Date() } = {}) {
  const { db } = ctx;
  const campaign = loadCampaign(db, campaignId);
  if (campaign.status !== 'active') throw new FetchError('Only active campaigns can be paused.', 'invalid_state', 409);
  run(db, "UPDATE campaigns SET status = 'paused', paused_at = ?, updated_at = ? WHERE id = ?", now.toISOString(), now.toISOString(), campaign.id);
  addEvent(db, 'campaign_paused', `Paused “${campaign.name}”`, 'Queued emails and follow-ups are on hold.', { campaignId: campaign.id });
  return loadCampaign(db, campaign.id);
}

export function cancelCampaign(ctx, campaignId, { now = new Date() } = {}) {
  const { db } = ctx;
  const campaign = loadCampaign(db, campaignId);
  if (['cancelled'].includes(campaign.status)) return campaign;
  if (campaign.status === 'completed') throw new FetchError('This campaign has already completed.', 'invalid_state', 409);
  const nowIsoValue = now.toISOString();
  run(db, "UPDATE campaigns SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?", nowIsoValue, nowIsoValue, campaign.id);
  run(db, "UPDATE campaign_emails SET status = 'cancelled', scheduled_for = NULL, updated_at = ? WHERE campaign_id = ? AND status IN ('queued','scheduled')", nowIsoValue, campaign.id);
  run(db, 'UPDATE campaign_emails SET followup_due_at = NULL, updated_at = ? WHERE campaign_id = ? AND status = \'sent\' AND followup_due_at IS NOT NULL', nowIsoValue, campaign.id);
  addEvent(db, 'campaign_cancelled', `Cancelled “${campaign.name}”`, 'All unsent emails and pending follow-ups were stopped.', { campaignId: campaign.id });
  return loadCampaign(db, campaign.id);
}

export function rescheduleCampaign(ctx, campaignId, { days = 1, now = new Date() } = {}) {
  const { db } = ctx;
  const campaign = loadCampaign(db, campaignId);
  if (!['active', 'paused'].includes(campaign.status)) throw new FetchError('Only active or paused campaigns can be rescheduled.', 'invalid_state', 409);
  const shift = Math.max(1, Math.min(14, Number.parseInt(days, 10) || 1));
  const shiftMs = shift * 86400000;
  const rows = many(db, "SELECT id, scheduled_for FROM campaign_emails WHERE campaign_id = ? AND status IN ('queued','scheduled')", campaign.id);
  const nowIsoValue = now.toISOString();
  for (const row of rows) {
    const base = Date.parse(row.scheduled_for || '') || now.getTime();
    run(db, "UPDATE campaign_emails SET scheduled_for = ?, status = 'scheduled', updated_at = ? WHERE id = ?", new Date(base + shiftMs).toISOString(), nowIsoValue, row.id);
  }
  const followups = many(db, "SELECT id, followup_due_at FROM campaign_emails WHERE campaign_id = ? AND status = 'sent' AND followup_due_at IS NOT NULL", campaign.id);
  for (const row of followups) {
    const base = Date.parse(row.followup_due_at || '') || now.getTime();
    run(db, 'UPDATE campaign_emails SET followup_due_at = ?, updated_at = ? WHERE id = ?', new Date(base + shiftMs).toISOString(), nowIsoValue, row.id);
  }
  if (rows.length === 0) assignSchedule(db, campaign, { now: new Date(now.getTime() + shiftMs) });
  addEvent(db, 'campaign_rescheduled', `Rescheduled “${campaign.name}”`, `Pending sends pushed back by ${shift} day${shift === 1 ? '' : 's'}.`, { campaignId: campaign.id });
  return loadCampaign(db, campaign.id);
}
