import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { freshCtx, seedProfile, addJob, addContact, TZ } from './helpers.js';
import { createCampaign, getCampaign } from '../server/services/campaigns.js';
import {
  launchCampaign, pauseCampaign, cancelCampaign, rescheduleCampaign, schedulerTick,
  assignSchedule, parseCampaign, validateWindow, parseWindow, normalizeFollowupDays,
  resolveZone, countSentOnLocalDay, campaignMetrics, campaignMetricsFromRows,
} from '../server/services/scheduler.js';
import { one, many, run } from '../server/db.js';

const NAMES = [
  ['Ananya Rao', 'Head of Analytics'],
  ['Rohan Mehta', 'Talent Partner'],
  ['Meera Joshi', 'Founder & CEO'],
  ['Vikram Nair', 'Recruiter'],
  ['Sneha Iyer', 'Director of Business Intelligence'],
];

/** Create a job + N contacts and a dry-run draft campaign, returning everything. */
async function setupCampaign(ctx, { count = 2, ...payload } = {}) {
  seedProfile(ctx);
  const job = addJob(ctx);
  const contacts = [];
  for (let i = 0; i < count; i += 1) {
    const [name, title] = NAMES[i % NAMES.length];
    const email = `${name.toLowerCase().replace(/\s+/g, '.')}${i >= NAMES.length ? i : ''}@northstarlabs.example`;
    contacts.push(addContact(ctx, job, { name, title, email }));
  }
  const result = await createCampaign(ctx, {
    name: 'Scheduler test campaign',
    contact_ids: contacts.map((c) => c.id),
    tone: 'warm',
    daily_limit: 10,
    window_start: '09:00',
    window_end: '17:00',
    timezone: TZ,
    followup_days: [3, 7],
    mode: 'dry',
    ...payload,
  });
  return { job, contacts, campaign: result, skipped: result.skipped };
}

function scheduledRows(db, campaignId) {
  return many(db, 'SELECT * FROM campaign_emails WHERE campaign_id = ? ORDER BY scheduled_for ASC, id ASC', campaignId);
}

function localDate(iso, zone = TZ) {
  return DateTime.fromISO(iso, { zone: 'utc' }).setZone(zone).toISODate();
}

function localMinutes(iso, zone = TZ) {
  const dt = DateTime.fromISO(iso, { zone: 'utc' }).setZone(zone);
  return dt.hour * 60 + dt.minute;
}

test('window, follow-up and timezone helpers validate and normalise input', () => {
  assert.equal(validateWindow('09:00', '17:00'), true);
  assert.equal(validateWindow('9:00', '17:00'), true);
  assert.equal(validateWindow('00:00', '23:59'), true);
  assert.equal(validateWindow('17:00', '09:00'), false);
  assert.equal(validateWindow('09:00', '09:00'), false);
  assert.equal(validateWindow('09:60', '17:00'), false);
  assert.equal(validateWindow('24:00', '23:00'), false);
  assert.equal(validateWindow('', '17:00'), false);
  assert.equal(validateWindow(null, undefined), false);

  assert.deepEqual(parseWindow({}), { start: 540, end: 1020 });
  assert.deepEqual(parseWindow({ window_start: '7:05', window_end: '18:30' }), { start: 425, end: 1110 });
  assert.deepEqual(parseWindow({ window_start: 'garbage', window_end: '25:00' }), { start: 540, end: 1020 });

  assert.deepEqual(normalizeFollowupDays(undefined), [3, 7]);
  assert.deepEqual(normalizeFollowupDays(null), [3, 7]);
  assert.deepEqual(normalizeFollowupDays([]), []);
  assert.deepEqual(normalizeFollowupDays([7, 3, 3, 0, 31, 'x', 2]), [2, 3, 7]);
  assert.deepEqual(normalizeFollowupDays('[4, 9, 12]'), [4, 9, 12]);
  assert.deepEqual(normalizeFollowupDays('2, 5'), [2, 5]);
  assert.deepEqual(normalizeFollowupDays([1, 2, 3, 4, 5, 6, 7]), [1, 2, 3, 4]);

  assert.equal(resolveZone('Asia/Kolkata'), 'Asia/Kolkata');
  assert.equal(resolveZone('Not/A_Real_Zone'), 'UTC');
  assert.equal(resolveZone(''), 'UTC');
  assert.equal(resolveZone(undefined), 'UTC');

  const parsed = parseCampaign({ id: 1, daily_limit: '0', include_opt_out: 1, confirm_inferred: 0, followup_days: '[2,5]' });
  assert.equal(parsed.daily_limit, 20);
  assert.equal(parsed.include_opt_out, true);
  assert.equal(parsed.confirm_inferred, false);
  assert.deepEqual(parsed.followup_days, [2, 5]);
  assert.equal(parseCampaign(null), null);
});

test('campaignMetricsFromRows computes sent, reply-rate and pending counts', () => {
  const rows = [
    { status: 'replied', sent_at: 'x' },
    { status: 'sent', sent_at: 'x', followup_stage: 1, followup_sent_at: 'y' },
    { status: 'bounced', sent_at: 'x' },
    { status: 'queued' },
    { status: 'scheduled' },
    { status: 'failed' },
    { status: 'skipped' },
    { status: 'cancelled' },
  ];
  const m = campaignMetricsFromRows(rows);
  assert.equal(m.total, 8);
  assert.equal(m.pending, 2);
  assert.equal(m.queued, 1);
  assert.equal(m.scheduled, 1);
  assert.equal(m.initial_sent, 3);
  assert.equal(m.sent, 3);
  assert.equal(m.followed_up, 1);
  assert.equal(m.replied, 1);
  assert.equal(m.bounced, 1);
  assert.equal(m.failed, 1);
  assert.equal(m.skipped, 1);
  assert.equal(m.cancelled, 1);
  assert.equal(m.reply_rate, 33.3);
  assert.equal(campaignMetricsFromRows([]).reply_rate, 0);
});

test('launch spreads queued emails evenly across days, capped at daily_limit and inside the window', async () => {
  const ctx = freshCtx();
  try {
    const { campaign } = await setupCampaign(ctx, { count: 5, daily_limit: 2, followup_days: [] });
    assert.equal(campaign.status, 'draft');
    assert.equal(campaign.emails.every((e) => e.status === 'queued' && e.scheduled_for === null), true);

    // 07:30 IST on Monday 2 March 2026 — before the 09:00 window opens.
    const now = new Date('2026-03-02T02:00:00.000Z');
    const launched = launchCampaign(ctx, campaign.id, { now });
    assert.equal(launched.campaign.status, 'active');
    assert.equal(launched.scheduled, 5);
    const launchedEmails = getCampaign(ctx, campaign.id).emails;
    assert.equal(launchedEmails.every((e) => e.status === 'scheduled' && e.scheduled_for), true);

    const rows = scheduledRows(ctx.db, campaign.id);
    const byDay = {};
    for (const row of rows) {
      const day = localDate(row.scheduled_for);
      byDay[day] = (byDay[day] || 0) + 1;
      const minutes = localMinutes(row.scheduled_for);
      assert.ok(minutes >= 9 * 60 && minutes < 17 * 60, `scheduled at ${row.scheduled_for} must fall inside 09:00–17:00 IST`);
      assert.ok(Date.parse(row.scheduled_for) > now.getTime(), 'scheduled in the future');
    }
    assert.deepEqual(byDay, { '2026-03-02': 2, '2026-03-03': 2, '2026-03-04': 1 });

    // Scheduling is idempotent: nothing is queued without a time any more.
    assert.equal(assignSchedule(ctx.db, parseCampaign(one(ctx.db, 'SELECT * FROM campaigns WHERE id = ?', campaign.id)), { now }), 0);

    // Unknown timezone falls back to UTC; drafts cannot be rescheduled.
    assert.equal(assignSchedule(ctx.db, { ...parseCampaign(one(ctx.db, 'SELECT * FROM campaigns WHERE id = ?', campaign.id)), status: 'draft' }, { now }), 0);
  } finally {
    ctx.close();
  }
});

test('assignSchedule starts after "now" inside the window and rolls to tomorrow after it', async () => {
  const ctx = freshCtx();
  try {
    const { campaign } = await setupCampaign(ctx, { count: 3, daily_limit: 10, followup_days: [] });
    const insideNow = new Date('2026-03-02T05:00:00.000Z'); // 10:30 IST
    const launched = launchCampaign(ctx, campaign.id, { now: insideNow });
    assert.equal(launched.scheduled, 3);
    for (const row of scheduledRows(ctx.db, campaign.id)) {
      const fire = Date.parse(row.scheduled_for);
      assert.ok(fire >= insideNow.getTime() + 60_000 - 1, 'first send waits at least a minute after now');
      assert.equal(localDate(row.scheduled_for), '2026-03-02');
      const minutes = localMinutes(row.scheduled_for);
      assert.ok(minutes >= 10 * 60 + 30 && minutes < 17 * 60);
    }

    // A second campaign launched at 17:30 IST should start the next local day at 09:00.
    const ctx2 = freshCtx();
    try {
      const second = await setupCampaign(ctx2, { count: 2, daily_limit: 10, followup_days: [] });
      const afterNow = new Date('2026-03-02T12:00:00.000Z'); // 17:30 IST
      launchCampaign(ctx2, second.campaign.id, { now: afterNow });
      for (const row of scheduledRows(ctx2.db, second.campaign.id)) {
        assert.equal(localDate(row.scheduled_for), '2026-03-03');
        const minutes = localMinutes(row.scheduled_for);
        assert.ok(minutes >= 9 * 60 && minutes < 17 * 60);
      }
    } finally {
      ctx2.close();
    }
  } finally {
    ctx.close();
  }
});

test('schedulerTick only sends due emails inside the send window and is idempotent', async () => {
  const ctx = freshCtx();
  try {
    const { campaign } = await setupCampaign(ctx, { count: 2, daily_limit: 10, followup_days: [3, 7] });
    launchCampaign(ctx, campaign.id, { now: new Date('2026-03-02T02:00:00.000Z') }); // 07:30 IST
    const rows = scheduledRows(ctx.db, campaign.id);
    const firstAt = new Date(Math.min(...rows.map((r) => Date.parse(r.scheduled_for))));
    const lastAt = new Date(Math.max(...rows.map((r) => Date.parse(r.scheduled_for))));

    // 08:00 IST — active campaign, but before the window opens.
    const before = await schedulerTick(ctx, { now: new Date('2026-03-02T02:30:00.000Z') });
    assert.equal(before.campaigns, 1);
    assert.equal(before.sent, 0);
    assert.equal(scheduledRows(ctx.db, campaign.id).filter((r) => r.status === 'scheduled').length, 2);

    // One second before the first scheduled time: still nothing.
    const early = await schedulerTick(ctx, { now: new Date(firstAt.getTime() - 1000) });
    assert.equal(early.sent, 0);

    // At the first scheduled time exactly one goes out.
    const firstTick = await schedulerTick(ctx, { now: firstAt });
    assert.equal(firstTick.sent, 1);
    assert.equal(firstTick.simulated, 1);
    assert.equal(firstTick.followups, 0);
    let after = scheduledRows(ctx.db, campaign.id);
    const firstSent = after.find((r) => r.status === 'sent');
    assert.ok(firstSent);
    assert.equal(firstSent.sent_at, firstAt.toISOString());
    assert.equal(firstSent.followup_stage, 0);
    assert.equal(Date.parse(firstSent.followup_due_at), firstAt.getTime() + 3 * 86400000);
    assert.match(JSON.parse(firstSent.message_ids)[0], /^dry-run-/);

    // Re-running at the same instant does nothing.
    const repeat = await schedulerTick(ctx, { now: firstAt });
    assert.equal(repeat.sent, 0);

    // At the second scheduled time the last one goes out.
    const secondTick = await schedulerTick(ctx, { now: lastAt });
    assert.equal(secondTick.sent, 1);
    after = scheduledRows(ctx.db, campaign.id);
    assert.equal(after.every((r) => r.status === 'sent' && r.sent_at), true);
    const metrics = campaignMetrics(ctx.db, campaign.id);
    assert.equal(metrics.sent, 2);
    assert.equal(metrics.pending, 0);
    assert.equal(countSentOnLocalDay(ctx.db, firstAt, TZ, campaign.id), 2);
    assert.equal(countSentOnLocalDay(ctx.db, firstAt, TZ), 2);

    const events = many(ctx.db, "SELECT type FROM events WHERE type = 'email_sent'");
    assert.equal(events.length, 2);
  } finally {
    ctx.close();
  }
});

test('daily_limit is enforced per campaign-local day even when many emails are due at once', async () => {
  const ctx = freshCtx();
  try {
    const { campaign } = await setupCampaign(ctx, {
      count: 5, daily_limit: 2, window_start: '09:00', window_end: '17:00', timezone: TZ, followup_days: [],
    });
    launchCampaign(ctx, campaign.id, { now: new Date('2026-03-02T02:00:00.000Z') });
    const dueAt = '2026-03-02T05:00:00.000Z'; // 10:30 IST
    run(ctx.db, "UPDATE campaign_emails SET scheduled_for = ?, status = 'scheduled' WHERE campaign_id = ?", dueAt, campaign.id);

    const day1 = await schedulerTick(ctx, { now: new Date('2026-03-02T05:00:00.000Z') });
    assert.equal(day1.sent, 2, 'only daily_limit emails leave on day one');
    let rows = scheduledRows(ctx.db, campaign.id);
    assert.equal(rows.filter((r) => r.status === 'sent').length, 2);
    assert.equal(rows.filter((r) => r.status === 'scheduled').length, 3);
    // Emails that missed the cap keep their due time so they go out the next day.
    const lateSameDay = await schedulerTick(ctx, { now: new Date('2026-03-02T05:05:00.000Z') });
    assert.equal(lateSameDay.sent, 0);

    const day2 = await schedulerTick(ctx, { now: new Date('2026-03-03T05:05:00.000Z') });
    assert.equal(day2.sent, 2);
    const day2Again = await schedulerTick(ctx, { now: new Date('2026-03-03T06:00:00.000Z') });
    assert.equal(day2Again.sent, 0);

    const day3 = await schedulerTick(ctx, { now: new Date('2026-03-04T05:05:00.000Z') });
    assert.equal(day3.sent, 1);
    assert.equal(day3.completed, 1);
    rows = scheduledRows(ctx.db, campaign.id);
    assert.equal(rows.every((r) => r.status === 'sent'), true);
    const c = one(ctx.db, 'SELECT status, completed_at FROM campaigns WHERE id = ?', campaign.id);
    assert.equal(c.status, 'completed');
    assert.ok(c.completed_at);

    // Completed campaigns are not picked up again.
    const later = await schedulerTick(ctx, { now: new Date('2026-03-05T05:05:00.000Z') });
    assert.equal(later.campaigns, 0);
    assert.equal(later.sent, 0);
  } finally {
    ctx.close();
  }
});

test('follow-ups fire on schedule after the configured gaps and then complete the campaign', async () => {
  const ctx = freshCtx();
  try {
    const { campaign } = await setupCampaign(ctx, { count: 1, daily_limit: 10, followup_days: [3, 7] });
    launchCampaign(ctx, campaign.id, { now: new Date('2026-03-02T02:00:00.000Z') });
    const row0 = scheduledRows(ctx.db, campaign.id)[0];
    const t1 = new Date(row0.scheduled_for);
    const first = await schedulerTick(ctx, { now: t1 });
    assert.equal(first.sent, 1);
    const due1 = t1.getTime() + 3 * 86400000;

    // Not due a minute early.
    const early = await schedulerTick(ctx, { now: new Date(due1 - 60_000) });
    assert.equal(early.followups, 0);
    assert.equal(early.sent, 0);

    // First follow-up at +3 days.
    const follow1 = await schedulerTick(ctx, { now: new Date(due1) });
    assert.equal(follow1.followups, 1);
    assert.equal(follow1.sent, 1);
    let row = one(ctx.db, 'SELECT * FROM campaign_emails WHERE id = ?', row0.id);
    assert.equal(row.followup_stage, 1);
    assert.equal(row.followup_sent_at, new Date(due1).toISOString());
    assert.equal(Date.parse(row.followup_due_at), due1 + 4 * 86400000, 'next gap is 7 - 3 = 4 days');
    assert.equal(row.status, 'sent');
    assert.equal(JSON.parse(row.message_ids).length, 2);
    assert.match(JSON.parse(row.message_ids)[1], /^dry-run-followup-/);
    assert.equal(campaignMetrics(ctx.db, campaign.id).followed_up, 1);
    assert.equal(one(ctx.db, 'SELECT status FROM campaigns WHERE id = ?', campaign.id).status, 'active');

    // Second follow-up at +7 days from the original send.
    const due2 = due1 + 4 * 86400000;
    const follow2 = await schedulerTick(ctx, { now: new Date(due2) });
    assert.equal(follow2.followups, 1);
    assert.equal(follow2.completed, 1);
    row = one(ctx.db, 'SELECT * FROM campaign_emails WHERE id = ?', row0.id);
    assert.equal(row.followup_stage, 2);
    assert.equal(row.followup_due_at, null);
    assert.equal(JSON.parse(row.message_ids).length, 3);

    const c = one(ctx.db, 'SELECT status FROM campaigns WHERE id = ?', campaign.id);
    assert.equal(c.status, 'completed');
    const later = await schedulerTick(ctx, { now: new Date(due2 + 86400000) });
    assert.equal(later.sent, 0);
  } finally {
    ctx.close();
  }
});

test('suppressed addresses are skipped on send and on follow-up, and missing windows wait', async () => {
  const ctx = freshCtx();
  try {
    const { campaign, contacts } = await setupCampaign(ctx, { count: 2, daily_limit: 10, followup_days: [] });
    launchCampaign(ctx, campaign.id, { now: new Date('2026-03-02T02:00:00.000Z') });
    run(ctx.db, "INSERT INTO suppressions (email, reason, created_at) VALUES (?, 'opt_out', datetime('now'))", contacts[1].email.toLowerCase());
    for (const row of scheduledRows(ctx.db, campaign.id)) {
      run(ctx.db, "UPDATE campaign_emails SET scheduled_for = ? WHERE id = ?", '2026-03-02T05:00:00.000Z', row.id);
    }
    const tick = await schedulerTick(ctx, { now: new Date('2026-03-02T05:00:00.000Z') });
    assert.equal(tick.sent, 1);
    assert.equal(tick.completed, 1);
    const skipped = one(ctx.db, 'SELECT status, last_error, scheduled_for FROM campaign_emails WHERE contact_email = ?', contacts[1].email.toLowerCase());
    assert.equal(skipped.status, 'skipped');
    assert.equal(skipped.scheduled_for, null);
    assert.match(skipped.last_error, /Suppressed address \(opt_out\)/);

    // A paused campaign never sends, even when emails are due inside the window.
    const ctx2 = freshCtx();
    try {
      const second = await setupCampaign(ctx2, { count: 1, daily_limit: 10, followup_days: [] });
      launchCampaign(ctx2, second.campaign.id, { now: new Date('2026-03-02T02:00:00.000Z') });
      pauseCampaign(ctx2, second.campaign.id, { now: new Date('2026-03-02T02:05:00.000Z') });
      const pausedTick = await schedulerTick(ctx2, { now: new Date('2026-03-02T06:00:00.000Z') });
      assert.equal(pausedTick.sent, 0);
      assert.equal(pausedTick.campaigns, 0);
    } finally {
      ctx2.close();
    }
  } finally {
    ctx.close();
  }
});

test('accountDailyCap limits total sends across campaigns on the same local day', async () => {
  const ctx = freshCtx();
  try {
    ctx.settings.patch({ sending: { accountDailyCap: 2 } });
    const a = await setupCampaign(ctx, {
      count: 2, daily_limit: 10, window_start: '00:00', window_end: '23:59', timezone: 'UTC', followup_days: [],
    });
    // setupCampaign calls seedProfile/addJob again, which is harmless; create a second campaign on new contacts.
    const job = addJob(ctx, { title: 'Business Intelligence Analyst', company: 'Kestrel Commerce', company_domain: 'kestrel.example' });
    const extraContacts = [
      addContact(ctx, job, { name: 'Priya Nair', title: 'Head of Data', email: 'priya.nair@kestrel.example' }),
      addContact(ctx, job, { name: 'Arjun Sethi', title: 'Analytics Manager', email: 'arjun.sethi@kestrel.example' }),
    ];
    const b = await createCampaign(ctx, {
      name: 'Second campaign', contact_ids: extraContacts.map((c) => c.id), tone: 'warm',
      daily_limit: 10, window_start: '00:00', window_end: '23:59', timezone: 'UTC', followup_days: [], mode: 'dry',
    });
    const launchAt = new Date('2026-03-02T02:00:00.000Z');
    launchCampaign(ctx, a.campaign.id, { now: launchAt });
    launchCampaign(ctx, b.id, { now: launchAt });
    const dueAt = '2026-03-02T10:00:00.000Z';
    run(ctx.db, "UPDATE campaign_emails SET scheduled_for = ?, status = 'scheduled' WHERE campaign_id IN (?, ?)", dueAt, a.campaign.id, b.id);

    const tick1 = await schedulerTick(ctx, { now: new Date(dueAt) });
    assert.equal(tick1.sent, 2, 'account cap of 2 across both campaigns');
    assert.equal(campaignMetrics(ctx.db, a.campaign.id).sent, 2);
    assert.equal(campaignMetrics(ctx.db, b.id).sent, 0);

    const tick2 = await schedulerTick(ctx, { now: new Date('2026-03-02T11:00:00.000Z') });
    assert.equal(tick2.sent, 0);

    const nextDay = await schedulerTick(ctx, { now: new Date('2026-03-03T10:00:00.000Z') });
    assert.equal(nextDay.sent, 2);
    assert.equal(campaignMetrics(ctx.db, b.id).sent, 2);
    assert.equal(campaignMetrics(ctx.db, a.campaign.id).sent, 2);
    const c = one(ctx.db, 'SELECT status FROM campaigns WHERE id = ?', b.id);
    assert.equal(c.status, 'completed');
  } finally {
    ctx.close();
  }
});

test('pause, resume, reschedule and cancel manage pending emails and follow-ups', async () => {
  const ctx = freshCtx();
  try {
    const { campaign } = await setupCampaign(ctx, { count: 2, daily_limit: 10, followup_days: [3, 7] });
    const t0 = new Date('2026-03-02T02:00:00.000Z');
    launchCampaign(ctx, campaign.id, { now: t0 });
    const initial = scheduledRows(ctx.db, campaign.id).map((r) => r.scheduled_for);

    const paused = pauseCampaign(ctx, campaign.id, { now: new Date('2026-03-02T02:10:00.000Z') });
    assert.equal(paused.status, 'paused');
    assert.ok(paused.paused_at);
    assert.throws(() => pauseCampaign(ctx, campaign.id), /Only active campaigns can be paused/);
    assert.equal((await schedulerTick(ctx, { now: new Date('2026-03-02T12:00:00.000Z') })).sent, 0);

    // Resuming a paused campaign leaves existing schedules in place and accepts a new mode.
    const resumed = launchCampaign(ctx, campaign.id, { now: new Date('2026-03-02T03:00:00.000Z'), mode: 'dry' });
    assert.equal(resumed.campaign.status, 'active');
    assert.equal(resumed.scheduled, 0);
    assert.equal(resumed.campaign.paused_at, null);
    assert.deepEqual(scheduledRows(ctx.db, campaign.id).map((r) => r.scheduled_for), initial);

    // Rescheduling pushes pending sends and pending follow-ups back by N days.
    const shifted = rescheduleCampaign(ctx, campaign.id, { days: 2, now: new Date('2026-03-02T03:05:00.000Z') });
    assert.equal(shifted.status, 'active');
    const shiftedRows = scheduledRows(ctx.db, campaign.id);
    for (let i = 0; i < shiftedRows.length; i += 1) {
      assert.equal(Date.parse(shiftedRows[i].scheduled_for) - Date.parse(initial[i]), 2 * 86400000);
    }
    assert.throws(() => rescheduleCampaign(ctx, 99999, { days: 1 }), /Campaign not found/);

    // Cancel stops everything that has not gone out.
    const cancelled = cancelCampaign(ctx, campaign.id, { now: new Date('2026-03-02T03:10:00.000Z') });
    assert.equal(cancelled.status, 'cancelled');
    assert.ok(cancelled.cancelled_at);
    const rows = scheduledRows(ctx.db, campaign.id);
    assert.equal(rows.every((r) => r.status === 'cancelled' && r.scheduled_for === null), true);
    assert.equal(cancelCampaign(ctx, campaign.id).status, 'cancelled', 'cancelling twice is idempotent');
    assert.throws(() => launchCampaign(ctx, campaign.id), /cannot be launched/);
    assert.throws(() => rescheduleCampaign(ctx, campaign.id, { days: 1 }), /Only active or paused/);
    assert.equal((await schedulerTick(ctx, { now: new Date('2026-03-02T06:00:00.000Z') })).sent, 0);
  } finally {
    ctx.close();
  }
});

test('launch validation blocks live sends without an account, bad windows and empty campaigns', async () => {
  const ctx = freshCtx();
  try {
    // Creating a live campaign up-front is rejected too.
    await assert.rejects(() => setupCampaign(ctx, { count: 1, mode: 'live' }), /Connect and verify your Gmail account/);

    const { campaign } = await setupCampaign(ctx, { count: 1 });
    await assert.rejects(
      () => createCampaign(ctx, { name: 'Live attempt', contact_ids: [1], mode: 'live' }),
      /Connect and verify your Gmail account/,
    );
    assert.throws(
      () => launchCampaign(ctx, campaign.id, { mode: 'live' }),
      (err) => err.code === 'email_not_connected' && err.status === 400,
    );
    assert.throws(() => launchCampaign(ctx, 99999), (err) => err.status === 404);

    run(ctx.db, "UPDATE campaigns SET window_start = '17:00', window_end = '09:00' WHERE id = ?", campaign.id);
    assert.throws(() => launchCampaign(ctx, campaign.id), /Send window is invalid/);
    run(ctx.db, "UPDATE campaigns SET window_start = '09:00', window_end = '17:00' WHERE id = ?", campaign.id);

    run(ctx.db, 'DELETE FROM campaign_emails WHERE campaign_id = ?', campaign.id);
    assert.throws(() => launchCampaign(ctx, campaign.id), /Add at least one email/);
    assert.equal(one(ctx.db, 'SELECT status FROM campaigns WHERE id = ?', campaign.id).status, 'draft');
  } finally {
    ctx.close();
  }
});

test('a live claim on a campaign email blocks duplicate sends until the claim goes stale', async () => {
  const ctx = freshCtx();
  try {
    const { campaign } = await setupCampaign(ctx, { count: 1, daily_limit: 5, followup_days: [] });
    launchCampaign(ctx, campaign.id, { now: new Date('2026-03-02T02:00:00.000Z') });
    const row = scheduledRows(ctx.db, campaign.id)[0];
    const dueAt = new Date(row.scheduled_for);

    // Another warm serverless instance has claimed the row and is sending it.
    run(ctx.db, 'UPDATE campaign_emails SET claimed_at = ? WHERE id = ?', dueAt.toISOString(), row.id);
    const blocked = await schedulerTick(ctx, { now: dueAt });
    assert.equal(blocked.sent, 0);
    assert.equal(scheduledRows(ctx.db, campaign.id)[0].status, 'scheduled');
    assert.equal(scheduledRows(ctx.db, campaign.id)[0].claimed_at, dueAt.toISOString());

    // An abandoned claim expires after 10 minutes; the next tick sends the email.
    const later = new Date(dueAt.getTime() + 11 * 60 * 1000);
    const retried = await schedulerTick(ctx, { now: later });
    assert.equal(retried.sent, 1);
    const sent = scheduledRows(ctx.db, campaign.id)[0];
    assert.equal(sent.status, 'sent');
    assert.equal(sent.claimed_at, null);
  } finally {
    ctx.close();
  }
});

test('live campaigns do nothing when the Gmail account is not connected', async () => {
  const ctx = freshCtx();
  try {
    const { campaign } = await setupCampaign(ctx, { count: 1, followup_days: [] });
    launchCampaign(ctx, campaign.id, { now: new Date('2026-03-02T02:00:00.000Z') });
    run(ctx.db, "UPDATE campaigns SET mode = 'live' WHERE id = ?", campaign.id);
    run(ctx.db, "UPDATE campaign_emails SET scheduled_for = '2026-03-02T05:00:00.000Z' WHERE campaign_id = ?", campaign.id);
    const tick = await schedulerTick(ctx, { now: new Date('2026-03-02T05:00:00.000Z') });
    assert.equal(tick.sent, 0);
    assert.equal(tick.campaigns, 1);
    assert.equal(one(ctx.db, 'SELECT status FROM campaign_emails WHERE campaign_id = ?', campaign.id).status, 'scheduled');
  } finally {
    ctx.close();
  }
});
