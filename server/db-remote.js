// Synchronous database facade over a remote libSQL/Turso database.
//
// The rest of Knock uses synchronous node:sqlite-style helpers (prepare().get /
// all / run, exec, transactions). Serverless platforms like Vercel cannot keep
// a SQLite file between invocations, so when TURSO_DATABASE_URL is configured we
// open a remote libSQL database instead. A worker thread performs the async
// network queries and hands results back through shared memory, letting the
// main thread block in Atomics.wait. Warm queries on the same region take a few
// milliseconds; a cold instance pays one connection setup.

import { Worker } from 'node:worker_threads';

const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const INITIAL_RESPONSE_BYTES = 256 * 1024;

function normalizeParam(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'bigint') {
    return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(value) : value.toString();
  }
  return value;
}

export function openRemoteDb({ url, authToken, timeoutMs = 30000 } = {}) {
  if (!url) throw new Error('A remote database URL is required.');
  const controlBuffer = new SharedArrayBuffer(8);
  const ctrl = new Int32Array(controlBuffer);
  let shared;
  try {
    shared = new SharedArrayBuffer(INITIAL_RESPONSE_BYTES, { maxByteLength: MAX_RESPONSE_BYTES });
  } catch {
    shared = new SharedArrayBuffer(MAX_RESPONSE_BYTES);
  }
  const decoder = new TextDecoder();
  let closed = false;

  const worker = new Worker(new URL('./db-worker.js', import.meta.url), {
    workerData: { url, authToken, shared, control: controlBuffer, maxBytes: MAX_RESPONSE_BYTES },
    // The worker is a real ES module file; don't inherit flags such as
    // --input-type or --test from the parent process.
    execArgv: [],
  });
  // Do not keep short-lived CLI scripts or serverless instances alive just
  // because the database worker exists.
  worker.unref();

  let fatal = null;
  worker.on('error', (error) => {
    fatal = error;
    Atomics.store(ctrl, 0, 3);
    Atomics.notify(ctrl, 0);
  });
  worker.on('exit', (code) => {
    if (code !== 0 && !closed && !fatal) {
      fatal = new Error(`Database worker exited with code ${code}.`);
      Atomics.store(ctrl, 0, 3);
      Atomics.notify(ctrl, 0);
    }
  });

  function readResponse() {
    const sizeBuf = shared;
    const length = new Uint32Array(sizeBuf, 0, 1)[0];
    const bytes = new Uint8Array(sizeBuf, 4, length);
    return JSON.parse(decoder.decode(bytes));
  }

  function waitForReady() {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const ready = Atomics.load(ctrl, 1);
      if (ready !== 0) {
        if (ready === 4) {
          let detail = 'Could not start the remote database client.';
          try {
            const info = readResponse();
            if (info?.message) detail = info.message;
          } catch { /* ignore */ }
          throw new Error(detail);
        }
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Timed out starting the remote database client.');
      Atomics.wait(ctrl, 1, 0, remaining);
    }
  }

  function call(payload) {
    if (closed) throw new Error('The database connection is closed.');
    if (fatal) throw fatal;
    waitForReady();
    Atomics.store(ctrl, 0, 0);
    worker.postMessage(payload);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const state = Atomics.load(ctrl, 0);
      if (state !== 0) {
        const body = readResponse();
        if (state === 3 || !body?.ok) {
          const error = new Error(body?.error?.message || body?.message || 'Remote database request failed.');
          if (body?.error?.code) error.code = body.error.code;
          throw error;
        }
        return body.result;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Remote database request timed out.');
      Atomics.wait(ctrl, 0, 0, remaining);
    }
  }

  const db = {
    dialect: 'libsql-remote',
    remote: true,
    prepare(sql) {
      return {
        get(...params) {
          return call({ op: 'get', sql, params: params.map(normalizeParam) });
        },
        all(...params) {
          return call({ op: 'all', sql, params: params.map(normalizeParam) });
        },
        run(...params) {
          return call({ op: 'run', sql, params: params.map(normalizeParam) });
        },
      };
    },
    exec(sql) {
      call({ op: 'exec', sql });
    },
    batch(statements) {
      call({ op: 'batch', statements });
    },
    close() {
      if (closed) return;
      try {
        call({ op: 'close' });
      } catch { /* ignore */ }
      closed = true;
      Promise.resolve(worker.terminate()).catch(() => {});
    },
  };
  return db;
}
