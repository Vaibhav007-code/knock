// Minimal single-user access gate for deployments (Vercel).
//
// When KNOCK_ACCESS_KEY is configured, every /api route except health, auth and
// the cron endpoint requires a signed, HttpOnly session cookie. Local `npm start`
// runs without a key by default, so tests and localhost keep working unchanged.
// Passwords and Gmail App Passwords are encrypted separately with
// KNOCK_SECRET_KEY (see services/crypto.js).

import crypto from 'node:crypto';

const COOKIE_NAME = 'knock_session';
const SESSION_TTL_MS = 30 * 86400000;
const MAX_FAILURES = 25;
const WINDOW_MS = 15 * 60 * 1000;

const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();

export function safeEqual(a, b) {
  return crypto.timingSafeEqual(digest(a), digest(b));
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function createAuth({ accessKey = '', sessionKey = '' } = {}) {
  const key = String(accessKey || '');
  const required = Boolean(key);
  const secret = sessionKey || crypto.createHash('sha256').update(`knock-session-v1:${key}`).digest('hex');
  const failures = new Map();

  function signature(exp) {
    return crypto.createHmac('sha256', secret).update(`v1.${exp}`).digest('base64url');
  }

  function cookieHeader(req, value, maxAgeSec) {
    const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const secure = req.secure || forwarded === 'https';
    return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
  }

  function clientKey(req) {
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }

  return {
    required,
    isAuthenticated(req) {
      if (!required) return true;
      const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
      if (!token) return false;
      const [expRaw, sig] = token.split('.');
      const exp = Number(expRaw);
      if (!Number.isFinite(exp) || exp <= Date.now() || !sig) return false;
      return safeEqual(sig, signature(expRaw));
    },
    checkKey(input) {
      if (!required) return true;
      return safeEqual(String(input || '').trim(), key);
    },
    retryAfter(req) {
      const entry = failures.get(clientKey(req));
      if (!entry) return 0;
      if (entry.resetAt <= Date.now()) {
        failures.delete(clientKey(req));
        return 0;
      }
      if (entry.count < MAX_FAILURES) return 0;
      return Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000));
    },
    recordFailure(req) {
      const id = clientKey(req);
      const now = Date.now();
      const entry = failures.get(id);
      if (!entry || entry.resetAt <= now) failures.set(id, { count: 1, resetAt: now + WINDOW_MS });
      else entry.count += 1;
      if (failures.size > 500) {
        for (const [k, v] of failures) if (v.resetAt <= now) failures.delete(k);
      }
    },
    clearFailures(req) {
      failures.delete(clientKey(req));
    },
    setSession(req, res) {
      const exp = Date.now() + SESSION_TTL_MS;
      res.setHeader('Set-Cookie', cookieHeader(req, `${exp}.${signature(String(exp))}`, Math.floor(SESSION_TTL_MS / 1000)));
    },
    clearSession(req, res) {
      res.setHeader('Set-Cookie', cookieHeader(req, '', 0));
    },
  };
}
