#!/usr/bin/env node
// Reset Knock to a reproducible demo workspace: sample resume, four fictional
// jobs, seven fictional contacts, two active dry-run campaigns, simulated
// sends, a small inbox (reply, opt-out, auto-reply, bounce) and suppressions.
//
//   npm run seed:demo
//
// WARNING: this deletes the existing Knock database (data/knock.sqlite) and
// encryption key for the target DATA_DIR, then rebuilds it from scratch. Stop
// the Knock server before running it. Every company, person and address below
// uses the reserved .example domain and does not exist.

import fs from 'node:fs';
import { loadConfig } from '../server/config.js';
import { createContext } from '../server/context.js';
import { seedDemoWorkspace } from '../server/services/demo.js';

const config = loadConfig();

async function assertServerStopped() {
  const host = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;
  try {
    const res = await fetch(`http://${host}:${config.port}/api/health`, { signal: AbortSignal.timeout(1200) });
    if (res.ok) {
      const body = await res.json().catch(() => ({}));
      if (body?.name === 'Knock') {
        console.error(`\nA Knock server is still running at http://${host}:${config.port}.`);
        console.error('Stop it first, then run `npm run seed:demo` again. Nothing was changed.\n');
        process.exit(1);
      }
    }
  } catch {
    /* nothing listening — safe to reseed */
  }
}

await assertServerStopped();

for (const file of [config.dbFile, `${config.dbFile}-wal`, `${config.dbFile}-shm`, config.keyFile]) {
  fs.rmSync(file, { force: true });
}

const ctx = createContext({ disableScheduler: true, skipMxCheck: true });

try {
  const { profile, stats, inbox, suppressions, outcomes } = await seedDemoWorkspace(ctx);
  console.log('\nKnock demo workspace seeded.\n');
  console.log(`  Data dir     ${config.dataDir}`);
  console.log(`  Profile      ${profile.name} · target: ${profile.targets.role} · ${profile.targets.location}`);
  console.log(`  Jobs         ${stats.jobs.total}`);
  console.log(`  Contacts     ${stats.contacts.total} (${stats.contacts.inferred} pattern-inferred, opt-in only)`);
  console.log(`  Campaigns    ${stats.campaigns.total} (both active, dry-run)`);
  console.log(`  Outreach     total ${stats.outreach.total} · sent ${stats.outreach.sent} · pending ${stats.outreach.pending} · replied ${stats.outreach.replied} · bounced ${stats.outreach.bounced} · auto-replies ${stats.outreach.auto_replies}`);
  console.log(`  Inbox        ${inbox.length} messages (${inbox.map((m) => m.kind).join(', ')})`);
  console.log(`  Suppression  ${suppressions.map((s) => `${s.email} (${s.reason})`).join(', ')}`);
  console.log(`  Inbound      ${outcomes.map((o) => o.type).join(', ')}`);
  console.log('\nRun `npm start` (or `npm run dev`) and open http://127.0.0.1:' + config.port + ' to explore.\n');
} finally {
  ctx.close();
}
