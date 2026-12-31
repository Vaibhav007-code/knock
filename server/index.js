import { createContext } from './context.js';
import { createApp } from './app.js';
import { schedulerTick } from './services/scheduler.js';
import { pollInbox } from './services/mailer.js';

const ctx = createContext();
const app = createApp(ctx);

let schedulerTimer = null;
let inboxTimer = null;
let tickBusy = false;
let pollBusy = false;

function startBackgroundLoops() {
  if (ctx.config.disableScheduler) return;
  schedulerTimer = setInterval(async () => {
    if (tickBusy) return;
    tickBusy = true;
    try {
      const result = await schedulerTick(ctx);
      if (result.sent || result.failed || result.completed) {
        console.log(`[scheduler] sent=${result.sent} simulated=${result.simulated} followups=${result.followups} failed=${result.failed} completed=${result.completed}`);
      }
    } catch (error) {
      console.error('[scheduler] tick failed:', error.message);
    } finally {
      tickBusy = false;
    }
  }, Math.max(2000, ctx.config.schedulerIntervalMs));

  inboxTimer = setInterval(async () => {
    if (pollBusy) return;
    const account = ctx.settings.getEmailAccount();
    if (!account || !account.connected) return;
    pollBusy = true;
    try {
      const result = await pollInbox(ctx);
      if (result.scanned || result.failed) {
        console.log(`[inbox] scanned=${result.scanned || 0} replies=${result.replies || 0} bounces=${result.bounces || 0}${result.failed ? ` error=${result.error}` : ''}`);
      }
    } catch (error) {
      console.error('[inbox] poll failed:', error.message);
    } finally {
      pollBusy = false;
    }
  }, Math.max(10000, ctx.config.imapPollIntervalMs));
}

const server = app.listen(ctx.config.port, ctx.config.host, () => {
  const url = `http://${ctx.config.host}:${ctx.config.port}`;
  console.log(`\n  Knock is running at ${url}`);
  console.log('  Zero-cost outreach agent · no accounts, no credits, no paid APIs.');
  console.log(`  Data stays on this machine: ${ctx.config.dataDir}\n`);
  startBackgroundLoops();
});

function shutdown() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  if (inboxTimer) clearInterval(inboxTimer);
  server.close(() => {
    ctx.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
