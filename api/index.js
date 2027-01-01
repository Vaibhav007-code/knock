// Vercel serverless entry point.
//
// On Vercel, data lives in a remote libSQL/Turso database (TURSO_DATABASE_URL +
// TURSO_AUTH_TOKEN) so everything persists across cold starts and is reachable
// from your phone. Access is gated by KNOCK_ACCESS_KEY and secrets are encrypted
// with KNOCK_SECRET_KEY. There are no long-lived background loops on serverless,
// so authenticated requests trigger a throttled scheduler tick + inbox poll in
// the background (waitUntil), and a scheduled cron hits /api/cron/tick.
//
// If TURSO_DATABASE_URL is not configured, the app falls back to an ephemeral
// SQLite file in /tmp (data does not survive cold starts).

import { waitUntil } from '@vercel/functions';

const DATA_DIR = process.env.DATA_DIR || '/tmp/knock-data';
process.env.DATA_DIR = DATA_DIR;

const { createContext } = await import('../server/context.js');
const { createApp } = await import('../server/app.js');
const { maybeAutoTick } = await import('../server/services/automation.js');

function build() {
  const remote = Boolean(process.env.TURSO_DATABASE_URL);
  const key = `${remote ? process.env.TURSO_DATABASE_URL : 'local'}|${DATA_DIR}`;
  let cached = globalThis.__knockVercel;
  if (!cached || cached.key !== key || !cached.app) {
    const ctx = createContext({ dataDir: DATA_DIR, disableScheduler: true, skipMxCheck: true });
    // Lazy automation defaults on for Vercel unless explicitly disabled.
    ctx.config.lazyAutomation = process.env.KNOCK_LAZY_AUTOMATION !== '0';
    ctx.triggerAutoTick = () => {
      waitUntil(
        maybeAutoTick(ctx).catch((error) => {
          console.error('[knock] background automation failed:', error?.message || error);
        }),
      );
    };
    cached = { key, app: createApp(ctx), ctx };
    globalThis.__knockVercel = cached;
  }
  return cached;
}

export default function handler(req, res) {
  let built;
  try {
    built = build();
  } catch (error) {
    console.error('[knock] startup failed:', error);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'Knock could not open its database. Check the deployment environment variables.', code: 'startup_failed' }));
    return;
  }
  return built.app(req, res);
}
