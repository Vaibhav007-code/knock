import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { freshCtx } from './helpers.js';
import { createApp } from '../server/app.js';
import { maybeAutoTick, resetAutomationMemory } from '../server/services/automation.js';

async function startApp(ctx) {
  const app = createApp(ctx);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function jsonHeaders(extra = {}) {
  return { 'content-type': 'application/json', ...extra };
}

test('access key gate protects API routes and issues a signed HttpOnly cookie', async () => {
  const ctx = freshCtx({ accessKey: 'test-access-key-123', secretKey: 'unit-test-session-secret' });
  const { baseUrl, close } = await startApp(ctx);
  try {
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200, 'health stays public');
    assert.equal(health.headers.get('cache-control'), 'no-store');

    const status = await (await fetch(`${baseUrl}/api/auth/status`)).json();
    assert.deepEqual(status, { required: true, authenticated: false });

    const locked = await fetch(`${baseUrl}/api/dashboard`);
    assert.equal(locked.status, 401);
    assert.equal((await locked.json()).code, 'unauthorized');

    const bad = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ key: 'wrong-key' }),
    });
    assert.equal(bad.status, 401);
    assert.equal((await bad.json()).code, 'invalid_access_key');

    const good = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ key: 'test-access-key-123' }),
    });
    assert.equal(good.status, 200);
    const setCookie = good.headers.get('set-cookie') || '';
    assert.match(setCookie, /knock_session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    const cookie = setCookie.split(';')[0];

    const authedStatus = await (await fetch(`${baseUrl}/api/auth/status`, { headers: { cookie } })).json();
    assert.deepEqual(authedStatus, { required: true, authenticated: true });
    const dash = await fetch(`${baseUrl}/api/dashboard`, { headers: { cookie } });
    assert.equal(dash.status, 200);

    const cross = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: jsonHeaders({ cookie, origin: 'https://evil.example' }),
      body: JSON.stringify({ sending: { accountDailyCap: 25 } }),
    });
    assert.equal(cross.status, 403);
    assert.equal((await cross.json()).code, 'bad_origin');
    assert.equal(ctx.settings.get().sending.accountDailyCap, 40, 'blocked mutation did not apply');

    const sameOrigin = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: jsonHeaders({ cookie, origin: baseUrl }),
      body: JSON.stringify({ sending: { accountDailyCap: 25 } }),
    });
    assert.equal(sameOrigin.status, 200);
    assert.equal(ctx.settings.get().sending.accountDailyCap, 25);

    const last = cookie.at(-1);
    const tamperedCookie = `${cookie.slice(0, -1)}${last === 'A' ? 'B' : 'A'}`;
    const tampered = await fetch(`${baseUrl}/api/dashboard`, { headers: { cookie: tamperedCookie } });
    assert.equal(tampered.status, 401);

    const out = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { cookie } });
    assert.equal(out.status, 200);
    assert.match(out.headers.get('set-cookie') || '', /knock_session=;/);
  } finally {
    await close();
    ctx.close();
  }
});

test('cron endpoint requires the configured secret and runs scheduler + notes timestamps', async () => {
  const ctx = freshCtx({ accessKey: 'gate-key', cronSecret: 'cron-secret-123' });
  const { baseUrl, close } = await startApp(ctx);
  try {
    const noAuth = await fetch(`${baseUrl}/api/cron/tick`, { method: 'POST' });
    assert.equal(noAuth.status, 401);
    assert.equal((await noAuth.json()).code, 'unauthorized');

    const wrong = await fetch(`${baseUrl}/api/cron/tick`, {
      method: 'POST', headers: { authorization: 'Bearer wrong-secret' },
    });
    assert.equal(wrong.status, 401);

    const ok = await fetch(`${baseUrl}/api/cron/tick`, {
      method: 'POST', headers: { authorization: 'Bearer cron-secret-123' },
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.equal(body.tick.busy, false);
    assert.equal(body.tick.sent, 0);
    assert.equal(body.inbox, null);
    assert.ok(Date.parse(ctx.settings.get().automation.lastTickAt) > 0);
  } finally {
    await close();
    ctx.close();
  }

  const unconfigured = freshCtx();
  const second = await startApp(unconfigured);
  try {
    const res = await fetch(`${second.baseUrl}/api/cron/tick`, { method: 'POST' });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, 'cron_not_configured');
  } finally {
    await second.close();
    unconfigured.close();
  }
});

test('maybeAutoTick runs a throttled scheduler tick and records shared timestamps', async () => {
  const ctx = freshCtx();
  resetAutomationMemory();
  try {
    const before = Date.now();
    const first = await maybeAutoTick(ctx);
    assert.equal(first.ticked, true);
    assert.equal(first.polled, false);
    const auto = ctx.settings.get().automation;
    assert.ok(Date.parse(auto.lastTickAt) >= before);
    assert.equal(auto.lastPollAt, null);

    const second = await maybeAutoTick(ctx);
    assert.equal(second.skipped, true, 'in-memory throttle short-circuits');

    resetAutomationMemory();
    const third = await maybeAutoTick(ctx);
    assert.equal(third.ticked, false, 'database timestamp still throttles across instances');
    assert.equal(third.polled, false);
  } finally {
    ctx.close();
  }
});

test('local mode without an access key keeps the API open (npm start unchanged)', async () => {
  const ctx = freshCtx();
  const { baseUrl, close } = await startApp(ctx);
  try {
    const status = await (await fetch(`${baseUrl}/api/auth/status`)).json();
    assert.deepEqual(status, { required: false, authenticated: true });
    const dash = await fetch(`${baseUrl}/api/dashboard`);
    assert.equal(dash.status, 200);
  } finally {
    await close();
    ctx.close();
  }
});
