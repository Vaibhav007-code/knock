// Vercel serverless entry point.
//
// Vercel functions have a read-only filesystem except for /tmp, and every cold
// start gets a fresh instance. Knock's SQLite database is therefore kept in
// /tmp on Vercel and seeded with the fictional demo workspace on first use.
// Changes made through the UI persist only for the life of that warm instance.
// The real zero-cost home is still `npm start` on your own machine, where data
// lives in ./data and the background scheduler runs.

import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.DATA_DIR || '/tmp/knock-data';
process.env.DATA_DIR = DATA_DIR;

const { createContext } = await import('../server/context.js');
const { createApp } = await import('../server/app.js');

let cached = globalThis.__knockVercel;
if (!cached || !cached.app || cached.dataDir !== DATA_DIR) {
  const fresh = !fs.existsSync(path.join(DATA_DIR, 'knock.sqlite'));
  const ctx = createContext({ dataDir: DATA_DIR, disableScheduler: true, skipMxCheck: true });
  if (fresh) {
    try {
      const { seedDemoWorkspace } = await import('../server/services/demo.js');
      await seedDemoWorkspace(ctx);
    } catch (error) {
      console.error('[knock] demo seed failed:', error);
    }
  }
  cached = { app: createApp(ctx), ctx, dataDir: DATA_DIR };
  globalThis.__knockVercel = cached;
}

export default cached.app;
