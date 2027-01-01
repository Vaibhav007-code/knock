import { DatabaseSync } from 'node:sqlite';

export const nowIso = () => new Date().toISOString();
const SCHEMA_VERSION = '3';

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db) {
  // Fast path for remote databases: one cheap lookup skips all DDL once the
  // schema is current, keeping cold starts quick.
  try {
    const versionRow = db.prepare("SELECT value FROM knock_meta WHERE key = 'schema_version'").get();
    if (versionRow && String(versionRow.value) === SCHEMA_VERSION) return;
  } catch {
    /* metadata table does not exist yet — fall through to full migration */
  }

  const schemaSql = `
    CREATE TABLE IF NOT EXISTS knock_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      external_id TEXT NOT NULL,
      title TEXT NOT NULL,
      company TEXT NOT NULL,
      company_domain TEXT,
      company_info TEXT NOT NULL DEFAULT '{}',
      location TEXT NOT NULL DEFAULT '',
      remote INTEGER NOT NULL DEFAULT 0,
      employment_type TEXT NOT NULL DEFAULT '',
      salary TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      posted_at TEXT,
      score INTEGER NOT NULL DEFAULT 0,
      reasons TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'new',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(source, external_id)
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      company TEXT NOT NULL DEFAULT '',
      email TEXT,
      email_type TEXT NOT NULL DEFAULT 'none',
      email_confidence TEXT NOT NULL DEFAULT 'none',
      email_confirmed INTEGER NOT NULL DEFAULT 0,
      source_url TEXT NOT NULL DEFAULT '',
      evidence TEXT NOT NULL DEFAULT '',
      linkedin_url TEXT NOT NULL DEFAULT '',
      score INTEGER NOT NULL DEFAULT 0,
      rationale TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'discovered',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_contacts_job ON contacts(job_id);

    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      mode TEXT NOT NULL DEFAULT 'dry',
      tone TEXT NOT NULL DEFAULT 'warm',
      daily_limit INTEGER NOT NULL DEFAULT 20,
      window_start TEXT NOT NULL DEFAULT '09:00',
      window_end TEXT NOT NULL DEFAULT '17:00',
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      followup_days TEXT NOT NULL DEFAULT '[3,7]',
      include_opt_out INTEGER NOT NULL DEFAULT 1,
      from_name TEXT NOT NULL DEFAULT '',
      sender_email TEXT NOT NULL DEFAULT '',
      confirm_inferred INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      launched_at TEXT,
      paused_at TEXT,
      cancelled_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS campaign_emails (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      contact_id INTEGER,
      job_id INTEGER,
      company TEXT NOT NULL DEFAULT '',
      company_domain TEXT NOT NULL DEFAULT '',
      contact_name TEXT NOT NULL DEFAULT '',
      contact_title TEXT NOT NULL DEFAULT '',
      contact_email TEXT NOT NULL,
      email_type TEXT NOT NULL DEFAULT 'none',
      email_confidence TEXT NOT NULL DEFAULT 'none',
      job_title TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      score INTEGER NOT NULL DEFAULT 0,
      fixes TEXT NOT NULL DEFAULT '[]',
      engine TEXT NOT NULL DEFAULT 'local',
      followup_subject TEXT NOT NULL DEFAULT '',
      followup_body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      scheduled_for TEXT,
      sent_at TEXT,
      followup_due_at TEXT,
      followup_sent_at TEXT,
      followup_stage INTEGER NOT NULL DEFAULT 0,
      replied_at TEXT,
      message_ids TEXT NOT NULL DEFAULT '[]',
      retry_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      claimed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_campaign_emails_campaign ON campaign_emails(campaign_id);
    CREATE INDEX IF NOT EXISTS idx_campaign_emails_status ON campaign_emails(status);

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER,
      campaign_email_id INTEGER,
      direction TEXT NOT NULL DEFAULT 'inbound',
      from_email TEXT NOT NULL DEFAULT '',
      to_email TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      snippet TEXT NOT NULL DEFAULT '',
      message_id TEXT,
      in_reply_to TEXT,
      is_opt_out INTEGER NOT NULL DEFAULT 0,
      is_auto_reply INTEGER NOT NULL DEFAULT 0,
      received_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_campaign ON messages(campaign_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_message_id ON messages(message_id);

    CREATE TABLE IF NOT EXISTS suppressions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      reason TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL
    );
  `;
  if (db.remote && typeof db.batch === 'function') {
    db.batch(schemaSql.split(';').map((s) => s.trim()).filter(Boolean));
  } else {
    db.exec(schemaSql);
  }

  // Lightweight column migrations for databases created by earlier builds.
  const ensureColumn = (table, column, ddl) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === column)) {
      try {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      } catch (error) {
        // Two cold serverless instances can race the same migration.
        if (!/duplicate column name/i.test(String(error?.message || ''))) throw error;
      }
    }
  };
  ensureColumn('campaigns', 'updated_at', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('contacts', 'source', "TEXT NOT NULL DEFAULT 'discovered'");
  ensureColumn('messages', 'is_auto_reply', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('campaign_emails', 'claimed_at', 'TEXT');

  db.prepare("INSERT INTO knock_meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SCHEMA_VERSION);
}

export function ensureSchema(db) {
  migrate(db);
}

export function one(db, sql, ...params) {
  return db.prepare(sql).get(...params);
}

export function many(db, sql, ...params) {
  return db.prepare(sql).all(...params);
}

export function run(db, sql, ...params) {
  const result = db.prepare(sql).run(...params);
  return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function parseJson(value, fallback) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
