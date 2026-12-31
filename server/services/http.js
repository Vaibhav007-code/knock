import dns from 'node:dns/promises';
import net from 'node:net';
import { getDomain } from 'tldts';

export class FetchError extends Error {
  constructor(message, code = 'fetch_failed', status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

export function isPrivateIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true;
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      if (net.isIPv4(mapped)) return isPrivateIp(mapped);
    }
    return false;
  }
  return true;
}

export async function assertSafeUrl(url, { allowPrivate = false } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new FetchError('That does not look like a valid URL.', 'invalid_url');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new FetchError('Only public http and https URLs are supported.', 'invalid_url');
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) throw new FetchError('The URL has no hostname.', 'invalid_url');
  if (allowPrivate) return parsed;
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new FetchError('Private and local network addresses are blocked.', 'blocked_host');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new FetchError('Private and local network addresses are blocked.', 'blocked_host');
    return parsed;
  }
  let records;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new FetchError(`Could not resolve ${host}.`, 'dns_failed');
  }
  if (!records.length || records.some((r) => isPrivateIp(r.address))) {
    throw new FetchError('That hostname resolves to a private network address and is blocked.', 'blocked_host');
  }
  return parsed;
}

async function readLimited(response, maxBytes) {
  if (!response.body) return { buffer: Buffer.alloc(0), truncated: false };
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      chunks.push(Buffer.from(value.subarray(0, Math.max(0, value.byteLength - (total - maxBytes)))));
      truncated = true;
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      break;
    }
    chunks.push(Buffer.from(value));
  }
  return { buffer: Buffer.concat(chunks), truncated };
}

export async function safeFetch(url, options = {}) {
  const {
    fetchImpl = globalThis.fetch,
    allowPrivate = false,
    timeoutMs = 12000,
    maxBytes = 2_000_000,
    headers = {},
    method = 'GET',
    body,
    maxRedirects = 4,
    userAgent = 'Knock/1.0 (local zero-cost career agent)',
  } = options;

  let current = await assertSafeUrl(url, { allowPrivate });
  let redirects = 0;
  for (;;) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(current.toString(), {
        method,
        body,
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': userAgent,
          accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          'accept-language': 'en-US,en;q=0.8',
          ...headers,
        },
      });
    } catch (error) {
      clearTimeout(timer);
      const aborted = error?.name === 'AbortError' || error?.name === 'TimeoutError';
      throw new FetchError(aborted ? `Request timed out after ${Math.round(timeoutMs / 1000)}s.` : `Could not reach ${current.hostname}.`, aborted ? 'timeout' : 'network_error');
    }
    clearTimeout(timer);

    const status = response.status;
    const location = response.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(status) && location) {
      if (redirects >= maxRedirects) throw new FetchError('Too many redirects.', 'too_many_redirects');
      redirects += 1;
      const next = new URL(location, current).toString();
      current = await assertSafeUrl(next, { allowPrivate });
      try {
        await response.body?.cancel();
      } catch {
        /* ignore */
      }
      continue;
    }

    const { buffer, truncated } = await readLimited(response, maxBytes);
    return {
      ok: status >= 200 && status < 300,
      status,
      url: current.toString(),
      contentType: response.headers.get('content-type') || '',
      headers: response.headers,
      buffer,
      truncated,
      text() {
        return buffer.toString('utf8');
      },
      json() {
        return JSON.parse(buffer.toString('utf8'));
      },
    };
  }
}

export function siteDomain(urlOrHost) {
  try {
    const host = String(urlOrHost).includes('://') ? new URL(urlOrHost).hostname : String(urlOrHost);
    return getDomain(host, { allowPrivateDomains: true }) || host.toLowerCase();
  } catch {
    return '';
  }
}

export function sameSite(a, b) {
  const da = siteDomain(a);
  const db = siteDomain(b);
  return Boolean(da && db && da === db);
}

export async function checkMx(domain, { skip = false, resolveMx = dns.resolveMx } = {}) {
  if (!domain) return { valid: false, exchanges: [] };
  if (skip) return { valid: true, exchanges: ['mx.skip-check'] };
  try {
    const records = await resolveMx(domain);
    const exchanges = (records || []).map((r) => r.exchange).filter(Boolean);
    return { valid: exchanges.length > 0, exchanges };
  } catch {
    return { valid: false, exchanges: [] };
  }
}

export function normalizeDomain(value) {
  if (!value) return '';
  let v = String(value).trim().toLowerCase();
  if (!/^https?:\/\//.test(v)) v = `https://${v}`;
  try {
    const u = new URL(v);
    return u.hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
