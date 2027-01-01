import fs from 'node:fs';
import path from 'node:path';

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const idx = trimmed.indexOf('=');
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export function loadConfig(overrides = {}) {
  const rootDir = path.resolve(overrides.rootDir ?? path.join(import.meta.dirname, '..'));
  if (!overrides.skipDotEnv && process.env.KNOCK_NO_DOTENV !== '1') {
    loadDotEnv(path.join(rootDir, '.env'));
  }
  const dataDir = path.resolve(overrides.dataDir ?? process.env.DATA_DIR ?? path.join(rootDir, 'data'));
  fs.mkdirSync(dataDir, { recursive: true });

  const int = (value, fallback) => {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? n : fallback;
  };

  return {
    rootDir,
    dataDir,
    dbFile: path.join(dataDir, 'knock.sqlite'),
    keyFile: path.join(dataDir, 'secret.key'),
    tursoUrl: overrides.tursoUrl ?? process.env.TURSO_DATABASE_URL ?? '',
    tursoAuthToken: overrides.tursoAuthToken ?? process.env.TURSO_AUTH_TOKEN ?? '',
    dbTimeoutMs: overrides.dbTimeoutMs ?? int(process.env.KNOCK_DB_TIMEOUT_MS, 30000),
    secretKey: overrides.secretKey ?? process.env.KNOCK_SECRET_KEY ?? '',
    accessKey: overrides.accessKey ?? process.env.KNOCK_ACCESS_KEY ?? '',
    cronSecret: overrides.cronSecret ?? (process.env.KNOCK_CRON_SECRET || process.env.CRON_SECRET || ''),
    lazyAutomation: overrides.lazyAutomation ?? process.env.KNOCK_LAZY_AUTOMATION === '1',
    clientDist: path.join(rootDir, 'client', 'dist'),
    port: overrides.port ?? int(process.env.PORT, 8787),
    host: overrides.host ?? process.env.HOST ?? '127.0.0.1',
    schedulerIntervalMs: overrides.schedulerIntervalMs ?? int(process.env.SCHEDULER_INTERVAL_MS, 20000),
    imapPollIntervalMs: overrides.imapPollIntervalMs ?? int(process.env.IMAP_POLL_INTERVAL_MS, 120000),
    disableScheduler: overrides.disableScheduler ?? process.env.DISABLE_SCHEDULER === '1',
    allowPrivateFetch: overrides.allowPrivateFetch ?? process.env.ALLOW_PRIVATE_FETCH === '1',
    skipMxCheck: overrides.skipMxCheck ?? process.env.SKIP_MX_CHECK === '1',
    fetchImpl: overrides.fetchImpl ?? globalThis.fetch,
    version: '1.1.0',
    userAgent: 'Knock/1.0 (local zero-cost career agent; respects robots.txt)',
  };
}
