// Serverless-friendly "lazy" automation. Vercel functions have no long-lived
// background loop, so authenticated requests (and a scheduled cron ping) drive
// the scheduler and inbox poller whenever enough time has passed since the last
// run. Timestamps are kept in the shared database so warm and cold instances
// agree, with an in-memory short-circuit to avoid extra reads.

import { schedulerTick } from './scheduler.js';
import { pollInbox } from './mailer.js';

export const TICK_EVERY_MS = 20 * 1000;
export const POLL_EVERY_MS = 2 * 60 * 1000;

let lastTickMemory = 0;
let lastPollMemory = 0;
let running = null;

async function runAutoTick(ctx, now) {
  let settings;
  try {
    settings = ctx.settings.get();
  } catch (error) {
    console.error('[automation] could not read settings:', error.message);
    return { ticked: false, polled: false, error: error.message };
  }
  const auto = settings.automation || {};
  const result = { ticked: false, polled: false };

  const tickDue = now - lastTickMemory >= TICK_EVERY_MS;
  if (tickDue) {
    lastTickMemory = now;
    const last = Date.parse(auto.lastTickAt || '');
    if (!Number.isFinite(last) || now - last >= TICK_EVERY_MS) {
      result.ticked = true;
      try {
        ctx.settings.patch({ automation: { lastTickAt: new Date(now).toISOString() } });
        const tick = await schedulerTick(ctx, { budgetMs: 35000 });
        result.tick = tick;
        if (tick.sent || tick.failed || tick.completed) {
          console.log(`[automation] tick sent=${tick.sent} simulated=${tick.simulated} followups=${tick.followups} failed=${tick.failed} completed=${tick.completed}`);
        }
      } catch (error) {
        result.error = error.message;
        console.error('[automation] scheduler tick failed:', error.message);
      }
    }
  }

  if (!settings.email?.connected) {
    // Nothing to poll; remember that we checked so idle requests stay cheap.
    lastPollMemory = now;
    return result;
  }

  const pollDue = now - lastPollMemory >= POLL_EVERY_MS;
  if (pollDue) {
    lastPollMemory = now;
    const lastPoll = Date.parse(auto.lastPollAt || '');
    if (!Number.isFinite(lastPoll) || now - lastPoll >= POLL_EVERY_MS) {
      result.polled = true;
      try {
        ctx.settings.patch({ automation: { lastPollAt: new Date(now).toISOString() } });
        const poll = await pollInbox(ctx);
        result.poll = poll;
        if (poll.scanned || poll.failed) {
          console.log(`[automation] inbox scanned=${poll.scanned || 0} replies=${poll.replies || 0} bounces=${poll.bounces || 0}${poll.failed ? ` error=${poll.error}` : ''}`);
        }
      } catch (error) {
        result.error = error.message;
        console.error('[automation] inbox poll failed:', error.message);
      }
    }
  }
  return result;
}

export async function maybeAutoTick(ctx, { now = Date.now() } = {}) {
  if (running) return running;
  if (now - lastTickMemory < TICK_EVERY_MS && now - lastPollMemory < POLL_EVERY_MS) return { ticked: false, polled: false, skipped: true };
  running = runAutoTick(ctx, now).finally(() => {
    running = null;
  });
  return running;
}

/** Test helper: forget in-memory throttling between cases. */
export function resetAutomationMemory() {
  lastTickMemory = 0;
  lastPollMemory = 0;
}
