import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import mailparser from 'mailparser';
import { one, many, run, nowIso, parseJson } from '../db.js';
import { addEvent } from './events.js';

const { simpleParser } = mailparser;

export function createSmtpTransport(account, overrides = {}) {
  return nodemailer.createTransport({
    host: overrides.host || account.smtpHost || 'smtp.gmail.com',
    port: Number(overrides.port || account.smtpPort || 465),
    secure: overrides.secure ?? Number(overrides.port || account.smtpPort || 465) === 465,
    auth: { user: account.email, pass: account.appPassword },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    ...(overrides.transportOptions || {}),
  });
}

export async function verifyEmailAccount(account, overrides = {}) {
  const transporter = createSmtpTransport(account, overrides);
  await transporter.verify();
  return true;
}

export async function sendPlainEmail(account, { to, subject, text, fromName, inReplyTo, references, headers }, overrides = {}) {
  const transporter = overrides.transporter || createSmtpTransport(account, overrides);
  const displayName = String(fromName || account.fromName || '').trim();
  const from = displayName ? `${displayName} <${account.email}>` : account.email;
  const message = {
    from,
    to,
    subject: String(subject || '').replace(/[\r\n]+/g, ' ').slice(0, 250),
    text: String(text || ''),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(references ? { references } : {}),
    ...(headers && Object.keys(headers).length ? { headers } : {}),
  };
  const info = await transporter.sendMail(message);
  const accepted = Array.isArray(info.accepted) ? info.accepted : [];
  const rejected = Array.isArray(info.rejected) ? info.rejected : [];
  if (accepted.length === 0 && rejected.length > 0) {
    throw new Error(`The mail server rejected ${rejected.join(', ')}.`);
  }
  return {
    messageId: info.messageId || '',
    accepted,
    rejected,
    response: info.response || '',
  };
}

export async function sendTestEmail(account, { to, fromName } = {}, overrides = {}) {
  const recipient = String(to || account.email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw new Error('Enter a valid email address for the test message.');
  const subject = 'Knock test — your email connection is working';
  const text = [
    'Hi,',
    '',
    'This is a test message from Knock, your local career outreach agent.',
    'If you are reading it, sending email from your account works. Campaign replies and bounces will be checked automatically in this inbox.',
    '',
    '— Knock',
  ].join('\n');
  return sendPlainEmail(account, { to: recipient, subject, text, fromName }, overrides);
}

// ---------------------------------------------------------------------------
// Inbound mail processing (shared by IMAP polling and tests)
// ---------------------------------------------------------------------------

function headerValue(headers, name) {
  if (!headers) return '';
  if (headers instanceof Map) {
    const v = headers.get(name.toLowerCase());
    return v == null ? '' : String(v);
  }
  const lowered = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lowered) return v == null ? '' : String(v);
  }
  return '';
}

function htmlToPlain(html) {
  return String(html || '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

function normalizeMessage(parsed) {
  const fromEntry = parsed?.from?.value?.[0] || {};
  const fromEmail = String(fromEntry.address || '').trim().toLowerCase();
  const fromName = String(fromEntry.name || '').trim();
  const subject = String(parsed?.subject || '').replace(/\s+/g, ' ').trim();
  const text = String(parsed?.text || '').trim() || htmlToPlain(parsed?.html || '');
  const date = parsed?.date instanceof Date && !Number.isNaN(parsed.date.getTime()) ? parsed.date.toISOString() : nowIso();
  const messageId = String(parsed?.messageId || '').trim();
  const inReplyTo = String(parsed?.inReplyTo || '').trim();
  const headers = parsed?.headers;
  const autoSubmitted = headerValue(headers, 'auto-submitted').toLowerCase();
  const precedence = headerValue(headers, 'precedence').toLowerCase();
  const autoReplyHeader = headerValue(headers, 'x-autoreply') || headerValue(headers, 'x-autoresponder') || headerValue(headers, 'x-auto-response-suppress');
  return {
    fromEmail,
    fromName,
    subject,
    text: text.slice(0, 20000),
    date,
    messageId,
    inReplyTo,
    headers,
    autoSubmitted,
    precedence,
    autoReplyHeader,
    toEmail: (parsed?.to?.value || []).map((t) => t.address).filter(Boolean).join(', '),
  };
}

function isAutoReply(msg) {
  if (msg.autoSubmitted && !['no', 'none'].includes(msg.autoSubmitted)) return true;
  if (msg.autoReplyHeader) return true;
  if (['bulk', 'junk', 'list', 'auto_reply'].includes(msg.precedence)) return true;
  if (/^(auto(matic)?[:\s-]|out of (the )?office|away from (the )?office|vacation reply|auto[- ]?reply)/i.test(msg.subject)) return true;
  if (headerValue(msg.headers, 'list-unsubscribe') && headerValue(msg.headers, 'list-id')) return true;
  return false;
}

function isBounceSender(msg) {
  return /^(mailer-daemon|postmaster|mail-delivery|mail-delivery-subsystem|bounce|bounces)/i.test(msg.fromEmail)
    || /(?:mail delivery (?:failed|subsystem)|delivery status notification|undeliverable|failure notice|returned mail)/i.test(msg.subject);
}

function looksLikeOptOut(text, subject) {
  const body = `${subject}\n${text}`;
  if (/\b(unsubscribe|remove me|take me off|opt me out|opt-out|stop emailing|stop contacting|do not contact|don't contact|do not email|no more emails)\b/i.test(body)) return true;
  const trimmed = String(text || '').trim().toLowerCase().replace(/^[\s>]+/, '');
  return /^(no|stop|unsubscribe|remove|not interested|no thanks|no thank you|please stop|leave me alone)[.!\s]*$/i.test(trimmed);
}

function insertMessage(db, { campaignId, campaignEmailId, direction = 'inbound', msg, isOptOut = 0, isAutoReply = 0, dedupeKey }) {
  try {
    run(
      db,
      `INSERT INTO messages (campaign_id, campaign_email_id, direction, from_email, to_email, subject, body, snippet, message_id, in_reply_to, is_opt_out, is_auto_reply, received_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      campaignId, campaignEmailId, direction, msg.fromEmail, msg.toEmail || '', msg.subject, msg.text,
      msg.text.replace(/\s+/g, ' ').trim().slice(0, 260), dedupeKey, msg.inReplyTo || null, isOptOut ? 1 : 0, isAutoReply ? 1 : 0, msg.date, nowIso(),
    );
    return true;
  } catch (error) {
    // A concurrent IMAP poll (warm serverless instance or cron racing a lazy
    // tick) may insert the same Message-ID between our lookup and insert.
    if (/UNIQUE constraint failed/i.test(String(error?.message || ''))) return false;
    throw error;
  }
}

export function processInboundMessage(ctx, parsed) {
  const { db } = ctx;
  const msg = normalizeMessage(parsed);
  if (!msg.fromEmail) return { type: 'ignored', reason: 'no_sender' };
  const dedupeKey = msg.messageId || `synthetic:${crypto.createHash('sha1').update(`${msg.fromEmail}|${msg.subject}|${msg.date}|${msg.text.slice(0, 200)}`).digest('hex')}`;

  const existing = one(db, 'SELECT id FROM messages WHERE message_id = ?', dedupeKey);
  if (existing) return { type: 'duplicate', message_id: existing.id };

  // 1. Delivery failure / bounce
  if (isBounceSender(msg)) {
    const sentRows = many(db, "SELECT * FROM campaign_emails WHERE status = 'sent' AND contact_email IS NOT NULL");
    const bodyLower = `${msg.subject}\n${msg.text}`.toLowerCase();
    const matched = sentRows.filter((row) => row.contact_email && bodyLower.includes(row.contact_email.toLowerCase()));
    if (!matched.length) return { type: 'ignored', reason: 'unmatched_bounce' };
    const now = nowIso();
    for (const row of matched) {
      run(db, "UPDATE campaign_emails SET status = 'bounced', followup_due_at = NULL, last_error = ?, updated_at = ? WHERE id = ?", `Bounced: ${msg.subject || 'delivery failure'}`.slice(0, 300), now, row.id);
      if (row.contact_email) {
        run(db, "INSERT INTO suppressions (email, reason, created_at) VALUES (?, 'bounce', ?) ON CONFLICT(email) DO NOTHING", row.contact_email.toLowerCase(), now);
      }
      addEvent(db, 'email_bounced', `Email bounced: ${row.contact_name || row.contact_email}`, `${row.company || row.contact_email} — ${msg.subject || 'delivery failure'}`.slice(0, 240));
    }
    const first = matched[0];
    if (!insertMessage(db, { campaignId: first.campaign_id, campaignEmailId: first.id, msg, dedupeKey })) {
      return { type: 'duplicate' };
    }
    return { type: 'bounce', matched: matched.map((m) => ({ email: m.contact_email, id: m.id, campaign_id: m.campaign_id })) };
  }

  // 2. Reply to a sent campaign email
  const sender = msg.fromEmail.toLowerCase();
  const suppressed = one(db, 'SELECT id FROM suppressions WHERE email = ?', sender);
  const candidates = many(
    db,
    `SELECT ce.*, c.name AS campaign_name, c.status AS campaign_status
     FROM campaign_emails ce JOIN campaigns c ON c.id = ce.campaign_id
     WHERE lower(ce.contact_email) = ? AND ce.status = 'sent'
     ORDER BY COALESCE(ce.followup_sent_at, ce.sent_at) DESC, ce.id DESC LIMIT 5`,
    sender,
  );
  const match = candidates.find((row) => {
    const last = Date.parse(row.followup_sent_at || row.sent_at || row.updated_at || '');
    return Number.isFinite(last) && Date.now() - last < 75 * 86400000;
  }) || candidates[0];
  // Only treat it as a campaign reply if this is not a suppressed address we never emailed, or if it matches a sent email.
  if (!match) {
    if (suppressed) return { type: 'ignored', reason: 'suppressed_sender' };
    return { type: 'ignored', reason: 'no_matching_sent_email' };
  }

  if (isAutoReply(msg)) {
    if (!insertMessage(db, { campaignId: match.campaign_id, campaignEmailId: match.id, msg, isAutoReply: 1, dedupeKey })) {
      return { type: 'duplicate' };
    }
    addEvent(db, 'auto_reply', `Auto-reply from ${match.contact_name || match.contact_email}`, 'Sequence continues — this looks automatic, not a real reply.');
    return { type: 'auto_reply', campaign_email_id: match.id, campaign_id: match.campaign_id };
  }

  const optOut = looksLikeOptOut(msg.text, msg.subject);
  const now = nowIso();
  run(db, "UPDATE campaign_emails SET status = 'replied', replied_at = ?, followup_due_at = NULL, updated_at = ? WHERE id = ?", now, now, match.id);
  if (optOut) {
    run(db, "INSERT INTO suppressions (email, reason, created_at) VALUES (?, 'opt_out', ?) ON CONFLICT(email) DO NOTHING", sender, now);
  }
  if (!insertMessage(db, { campaignId: match.campaign_id, campaignEmailId: match.id, msg, isOptOut: optOut ? 1 : 0, dedupeKey })) {
    return { type: 'duplicate' };
  }
  addEvent(
    db,
    optOut ? 'opt_out' : 'reply',
    optOut ? `Opt-out reply from ${match.contact_name || match.contact_email}` : `New reply from ${match.contact_name || match.contact_email}`,
    `${match.campaign_name || 'Campaign'} — ${msg.subject || '(no subject)'}`.slice(0, 240),
    { campaignId: match.campaign_id, emailId: match.id },
  );
  return { type: optOut ? 'opt_out' : 'reply', campaign_email_id: match.id, campaign_id: match.campaign_id };
}

// ---------------------------------------------------------------------------
// IMAP polling
// ---------------------------------------------------------------------------

export async function pollInbox(ctx, { ImapFlowImpl = ImapFlow, maxMessages = 60 } = {}) {
  const account = ctx.settings.getEmailAccount();
  if (!account) return { skipped: true, reason: 'No email account connected.' };
  if (!account.connected) return { skipped: true, reason: 'Email account is not verified.' };
  const client = new ImapFlowImpl({
    host: account.imapHost || 'imap.gmail.com',
    port: Number(account.imapPort || 993),
    secure: true,
    auth: { user: account.email, pass: account.appPassword },
    logger: false,
    socketTimeout: 40000,
    greetingTimeout: 15000,
    connectionTimeout: 15000,
  });
  const results = { replies: 0, bounces: 0, autoReplies: 0, auto_replies: 0, scanned: 0, failed: false };
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const emailSettings = ctx.settings.get().email || {};
      const lastPoll = Date.parse(emailSettings.lastPollAt || '');
      // Overlap by 2 days so delayed replies/bounces are not missed. Dedupe prevents double counting.
      const since = new Date((Number.isFinite(lastPoll) ? Math.min(lastPoll, Date.now()) : Date.now() - 7 * 86400000) - 2 * 86400000);
      const uids = await client.search({ since }, { uid: true });
      const recent = (Array.isArray(uids) ? uids : []).slice(-maxMessages);
      if (recent.length) {
        for await (const message of client.fetch(recent.join(','), { source: true }, { uid: true })) {
          if (!message.source) continue;
          results.scanned += 1;
          let parsed;
          try {
            parsed = await simpleParser(message.source);
          } catch {
            continue;
          }
          const outcome = processInboundMessage(ctx, parsed);
          if (outcome.type === 'reply' || outcome.type === 'opt_out') results.replies += 1;
          else if (outcome.type === 'bounce') results.bounces += 1;
          else if (outcome.type === 'auto_reply') results.autoReplies += 1;
        }
      }
    } finally {
      lock.release();
    }
    ctx.settings.patch({ email: { ...(ctx.settings.get().email || {}), lastPollAt: nowIso() } });
    results.auto_replies = results.autoReplies;
    return results;
  } catch (error) {
    results.failed = true;
    results.error = error.message || 'Could not check the inbox.';
    addEvent(ctx.db, 'inbox_error', 'Could not check your inbox', results.error.slice(0, 200));
    return results;
  } finally {
    try {
      await client.logout();
    } catch {
      /* ignore */
    }
  }
}

export function messageIdsFor(row) {
  return parseJson(row?.message_ids, []);
}
