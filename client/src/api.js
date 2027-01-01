export async function api(path, { method = 'GET', body, formData, signal } = {}) {
  const opts = { method, signal, headers: {} };
  if (formData) {
    opts.body = formData;
  } else if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('Could not reach the Knock server. Is it still running?');
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text || `Request failed (${res.status})` };
  }
  if (!res.ok) {
    if (res.status === 401 && data?.code === 'unauthorized' && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('knock-unauthorized'));
    }
    const error = new Error(data?.error || `Request failed (${res.status})`);
    error.status = res.status;
    error.code = data?.code;
    error.details = data?.details;
    throw error;
  }
  return data;
}

export function formatDate(value, opts = {}) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...opts });
}

export function formatDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function relativeTime(value) {
  if (!value) return '';
  const d = new Date(value);
  const diff = d.getTime() - Date.now();
  if (Number.isNaN(diff)) return '';
  const abs = Math.abs(diff);
  const units = [
    ['day', 86400000],
    ['hour', 3600000],
    ['minute', 60000],
  ];
  if (abs < 60000) return diff <= 0 ? 'just now' : 'in under a minute';
  for (const [unit, ms] of units) {
    if (abs >= ms) {
      const n = Math.round(abs / ms);
      return diff > 0 ? `in ${n} ${unit}${n === 1 ? '' : 's'}` : `${n} ${unit}${n === 1 ? '' : 's'} ago`;
    }
  }
  return '';
}

export function initials(name = '') {
  return String(name)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('') || '?';
}

export function timezoneList() {
  try {
    const zones = Intl.supportedValuesOf('timeZone');
    if (Array.isArray(zones) && zones.length) return zones;
  } catch {
    /* ignore */
  }
  return ['Asia/Kolkata', 'UTC', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Asia/Singapore', 'Australia/Sydney'];
}

export function localTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
  } catch {
    return 'Asia/Kolkata';
  }
}

export function timezoneLabel(tz) {
  try {
    const parts = new Intl.DateTimeFormat('en', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date());
    return parts.find((p) => p.type === 'timeZoneName')?.value || tz;
  } catch {
    return tz;
  }
}

export function statusLabel(status) {
  const map = {
    draft: 'Draft', active: 'Active', paused: 'Paused', cancelled: 'Cancelled', completed: 'Completed',
    queued: 'Queued', scheduled: 'Scheduled', sent: 'Sent', replied: 'Replied', bounced: 'Bounced', failed: 'Failed', skipped: 'Skipped',
  };
  return map[status] || status;
}

export function initialsColor(name = '') {
  const colors = ['#5b3df5', '#d9488f', '#0f8a6a', '#c76a12', '#2778c4', '#7c3aed', '#b45309'];
  let sum = 0;
  for (const ch of String(name)) sum += ch.charCodeAt(0);
  return colors[sum % colors.length];
}

export function emailTypeMeta(type) {
  if (type === 'public') return { label: 'Public email', tone: 'green', note: 'Found on the company site' };
  if (type === 'pattern') return { label: 'Inferred pattern', tone: 'amber', note: 'Not published for this person — verify before sending' };
  if (type === 'generic') return { label: 'Team inbox', tone: 'blue', note: 'Public team inbox, not a named person' };
  if (type === 'manual') return { label: 'Manual email', tone: 'purple', note: 'Entered by you' };
  return { label: 'No email', tone: 'muted', note: '' };
}
