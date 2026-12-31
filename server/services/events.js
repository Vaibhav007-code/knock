import { run, many, nowIso } from '../db.js';

export function addEvent(db, type, title, detail = '', meta = {}) {
  run(
    db,
    'INSERT INTO events (type, title, detail, meta, created_at) VALUES (?, ?, ?, ?, ?)',
    type,
    title,
    detail,
    JSON.stringify(meta || {}),
    nowIso(),
  );
}

export function listEvents(db, limit = 20) {
  return many(db, 'SELECT * FROM events ORDER BY id DESC LIMIT ?', limit).map((e) => ({
    ...e,
    meta: safeParse(e.meta),
  }));
}

function safeParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}
