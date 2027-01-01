// Worker thread that owns the remote libSQL/Turso connection for the
// synchronous bridge in db-remote.js. Every query is executed here; results are
// written into a SharedArrayBuffer so the main thread can block on Atomics.wait
// and keep the rest of the codebase's synchronous database helpers unchanged.

import { parentPort, workerData } from 'node:worker_threads';
import { createClient } from '@libsql/client/web';

const { url, authToken, shared, control, maxBytes } = workerData;
const ctrl = new Int32Array(control);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function writeData(value) {
  const json = JSON.stringify(value, (key, v) => {
    if (typeof v === 'bigint') {
      return v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(v) : v.toString();
    }
    return v;
  });
  const bytes = encoder.encode(json);
  const needed = 4 + bytes.byteLength;
  if (needed > maxBytes) throw new Error(`Remote database response too large (${needed} bytes).`);
  if (shared.byteLength < needed) {
    const next = Math.min(maxBytes, Math.max(needed, shared.byteLength * 2));
    shared.grow(next);
  }
  new Uint32Array(shared, 0, 1)[0] = bytes.byteLength;
  new Uint8Array(shared, 4, bytes.byteLength).set(bytes);
}

function reply(payload, ok) {
  try {
    writeData(payload);
    Atomics.store(ctrl, 0, ok ? 2 : 3);
  } catch (error) {
    // Last-resort error framing (very unlikely: only if the serialized error itself is huge).
    const bytes = encoder.encode(JSON.stringify(ok ? { message: 'Could not encode database response.' } : payload));
    const clipped = bytes.byteLength > shared.byteLength - 4 ? bytes.subarray(0, shared.byteLength - 4) : bytes;
    new Uint32Array(shared, 0, 1)[0] = clipped.byteLength;
    new Uint8Array(shared, 4, clipped.byteLength).set(clipped);
    Atomics.store(ctrl, 0, 3);
  }
  Atomics.notify(ctrl, 0);
}

function splitSql(sql) {
  const out = [];
  let current = '';
  let quote = '';
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (lineComment) {
      if (ch === '\n') {
        lineComment = false;
        current += ch;
      }
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) {
        if (next === quote) {
          current += next;
          i += 1;
        } else {
          quote = '';
        }
      }
      continue;
    }
    if (ch === '-' && next === '-') {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ';') {
      if (current.trim()) out.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

function rowToObject(columns, row) {
  if (!Array.isArray(row)) return row;
  const obj = {};
  for (let i = 0; i < columns.length; i += 1) obj[columns[i]] = row[i];
  return obj;
}

let client;
let tx = null;

function normalizeParams(params) {
  return (params || []).map((value) => {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value;
  });
}

async function execute(sql, params = []) {
  const args = normalizeParams(params);
  const target = tx || client;
  const statement = args.length ? { sql, args } : sql;
  return target.execute(statement);
}

async function handle(msg) {
  switch (msg.op) {
    case 'exec': {
      const statements = splitSql(String(msg.sql || ''));
      for (const statement of statements) {
        const upper = statement.replace(/\s+/g, ' ').trim().toUpperCase();
        if (upper === 'BEGIN' || upper.startsWith('BEGIN ')) {
          if (tx) throw new Error('A transaction is already active.');
          tx = await client.transaction('write');
          continue;
        }
        if (upper === 'COMMIT' || upper.startsWith('COMMIT ')) {
          if (!tx) throw new Error('No active transaction to commit.');
          const current = tx;
          tx = null;
          await current.commit();
          continue;
        }
        if (upper === 'ROLLBACK' || upper.startsWith('ROLLBACK ')) {
          if (!tx) throw new Error('No active transaction to roll back.');
          const current = tx;
          tx = null;
          await current.rollback();
          continue;
        }
        // Local-only tuning pragmas are meaningless or unsupported over the
        // remote protocol; table_info pragmas arrive through query ops instead.
        if (/^PRAGMA\s+(JOURNAL_MODE|BUSY_TIMEOUT|FOREIGN_KEYS|SYNCHRONOUS|WAL_CHECKPOINT)/i.test(statement)) continue;
        await execute(statement);
      }
      return null;
    }
    case 'all': {
      const rs = await execute(msg.sql, msg.params);
      const columns = rs.columns || [];
      return (rs.rows || []).map((row) => rowToObject(columns, row));
    }
    case 'get': {
      const rs = await execute(msg.sql, msg.params);
      const columns = rs.columns || [];
      const first = rs.rows && rs.rows[0];
      return first ? rowToObject(columns, first) : undefined;
    }
    case 'run': {
      const rs = await execute(msg.sql, msg.params);
      return {
        changes: Number(rs.rowsAffected || 0),
        lastInsertRowid: Number(rs.lastInsertRowid || 0),
      };
    }
    case 'batch': {
      const statements = (msg.statements || []).map((sql) => String(sql || '').trim()).filter(Boolean);
      if (!statements.length) return null;
      if (tx) {
        for (const statement of statements) await tx.execute(statement);
        return null;
      }
      await client.batch(statements, 'write');
      return null;
    }
    case 'close': {
      if (tx) {
        try { await tx.rollback(); } catch { /* ignore */ }
        tx = null;
      }
      try { client.close(); } catch { /* ignore */ }
      return null;
    }
    default:
      throw new Error(`Unknown database operation: ${msg.op}`);
  }
}

parentPort.on('message', async (msg) => {
  try {
    const result = await handle(msg);
    reply({ ok: true, result }, true);
  } catch (error) {
    reply({
      ok: false,
      error: { message: error?.message || String(error), code: error?.code, rawCode: error?.rawCode },
    }, false);
  }
});

try {
  client = createClient({ url, authToken });
  Atomics.store(ctrl, 1, 1);
  Atomics.notify(ctrl, 1);
} catch (error) {
  const bytes = encoder.encode(JSON.stringify({ message: error?.message || String(error) }));
  if (shared.byteLength >= 4 + bytes.byteLength) {
    new Uint32Array(shared, 0, 1)[0] = bytes.byteLength;
    new Uint8Array(shared, 4, bytes.byteLength).set(bytes);
  }
  Atomics.store(ctrl, 1, 4);
  Atomics.notify(ctrl, 1);
}
