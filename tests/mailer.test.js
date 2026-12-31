import test from 'node:test';
import assert from 'node:assert/strict';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';
import {
  createSmtpTransport, verifyEmailAccount, sendPlainEmail, sendTestEmail, processInboundMessage,
} from '../server/services/mailer.js';
import { listInbox } from '../server/services/campaigns.js';
import { campaignMetrics } from '../server/services/scheduler.js';
import { freshCtx, seedSentEmail, inboundMessage } from './helpers.js';
import { one, many, run } from '../server/db.js';

const ACCOUNT = {
  email: 'maya.sharma@example.com',
  appPassword: 'app-pass-123',
  fromName: 'Maya Sharma',
  smtpHost: 'smtp.gmail.com',
  smtpPort: 465,
};

/** In-process SMTP server that records messages and enforces AUTH. */
async function startSmtpServer({ user = ACCOUNT.email, pass = ACCOUNT.appPassword, rejectRecipient = 'blocked@example.com' } = {}) {
  const messages = [];
  const authAttempts = [];
  const server = new SMTPServer({
    authOptional: false,
    disabledCommands: ['STARTTLS'],
    onAuth(auth, session, callback) {
      authAttempts.push({ username: auth.username, method: auth.method });
      if (auth.username === user && auth.password === pass) {
        callback(null, { user: auth.username });
      } else {
        const err = new Error('Invalid username or password');
        err.responseCode = 535;
        callback(err);
      }
    },
    onRcptTo(address, session, callback) {
      if (address.address.toLowerCase() === rejectRecipient) {
        const err = new Error('Mailbox unavailable');
        err.responseCode = 550;
        return callback(err);
      }
      return callback();
    },
    onData(stream, session, callback) {
      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => {
        messages.push({ raw: Buffer.concat(chunks).toString('utf8'), envelope: session.envelope, user: session.user });
        callback(null, 'OK: message queued');
      });
    },
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.server.address().port;
  return {
    server,
    port,
    messages,
    authAttempts,
    overrides: { host: '127.0.0.1', port, secure: false, transportOptions: { ignoreTLS: true } },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('sendPlainEmail authenticates and delivers through an SMTP server', async () => {
  const smtp = await startSmtpServer();
  try {
    assert.equal(await verifyEmailAccount(ACCOUNT, smtp.overrides), true);
    assert.equal(smtp.authAttempts.at(-1).username, ACCOUNT.email);

    const result = await sendPlainEmail(ACCOUNT, {
      to: 'ananya.rao@northstarlabs.example',
      subject: 'Data Analyst at Northstar Labs',
      text: 'Hi Ananya,\n\nI built a dashboard used by 600 students. Open to a quick chat?\n\nBest,\nMaya',
      fromName: 'Maya Sharma',
      inReplyTo: '<msg-1@northstarlabs.example>',
      references: '<msg-1@northstarlabs.example>',
      headers: { 'X-Knock-Test': '1' },
    }, smtp.overrides);

    assert.deepEqual(result.accepted, ['ananya.rao@northstarlabs.example']);
    assert.deepEqual(result.rejected, []);
    assert.match(result.messageId, /^<.+@.+>$/);
    assert.equal(smtp.messages.length, 1);
    const delivered = smtp.messages[0];
    assert.equal(delivered.user, ACCOUNT.email);
    assert.equal(delivered.envelope.mailFrom.address, ACCOUNT.email);
    assert.deepEqual(delivered.envelope.rcptTo.map((r) => r.address), ['ananya.rao@northstarlabs.example']);

    const parsed = await simpleParser(delivered.raw);
    assert.equal(parsed.from.value[0].address, ACCOUNT.email);
    assert.equal(parsed.from.value[0].name, 'Maya Sharma');
    assert.equal(parsed.to.value[0].address, 'ananya.rao@northstarlabs.example');
    assert.equal(parsed.subject, 'Data Analyst at Northstar Labs');
    assert.match(parsed.text, /600 students/);
    assert.match(parsed.text, /Best,\nMaya/);
    assert.equal(parsed.inReplyTo, '<msg-1@northstarlabs.example>');
    assert.match(String(parsed.references), /msg-1@northstarlabs\.example/);
    assert.equal(parsed.headers.get('x-knock-test'), '1');
    assert.equal(parsed.messageId, result.messageId);

    // Without a display name the From header is just the bare address.
    const plain = await sendPlainEmail({ ...ACCOUNT, fromName: '' }, {
      to: 'rohan.mehta@northstarlabs.example', subject: 'Hello', text: 'Body',
    }, smtp.overrides);
    assert.ok(plain.messageId);
    const parsedPlain = await simpleParser(smtp.messages[1].raw);
    assert.equal(parsedPlain.from.value[0].address, ACCOUNT.email);
    assert.ok(!parsedPlain.from.value[0].name);
  } finally {
    await smtp.close();
  }
});

test('SMTP authentication failures and rejected recipients surface as errors', async () => {
  const smtp = await startSmtpServer();
  try {
    await assert.rejects(
      () => verifyEmailAccount({ ...ACCOUNT, appPassword: 'wrong-password' }, smtp.overrides),
      /invalid|username|password|535|auth/i,
    );
    assert.equal(smtp.messages.length, 0);

    await assert.rejects(
      () => sendPlainEmail(ACCOUNT, {
        to: 'blocked@example.com', subject: 'Should fail', text: 'Body',
      }, smtp.overrides),
      /mailbox unavailable|550|rejected|recipient/i,
    );
    assert.equal(smtp.messages.length, 0);
  } finally {
    await smtp.close();
  }
});

test('createSmtpTransport defaults to Gmail SMTP with port-derived TLS settings', () => {
  const secure = createSmtpTransport(ACCOUNT);
  assert.equal(secure.options.host, 'smtp.gmail.com');
  assert.equal(secure.options.port, 465);
  assert.equal(secure.options.secure, true);
  const starttls = createSmtpTransport({ ...ACCOUNT, smtpPort: 587 });
  assert.equal(starttls.options.port, 587);
  assert.equal(starttls.options.secure, false);
  const empty = createSmtpTransport({ email: 'a@b.co', appPassword: 'x' });
  assert.equal(empty.options.host, 'smtp.gmail.com');
  assert.equal(empty.options.port, 465);
  assert.equal(empty.options.secure, true);
});

test('subject line breaks are stripped and sendTestEmail validates its recipient', async () => {
  const smtp = await startSmtpServer();
  try {
    await assert.rejects(() => sendTestEmail(ACCOUNT, { to: 'not-an-email' }, smtp.overrides), /valid email address/i);
    assert.equal(smtp.messages.length, 0);

    const testResult = await sendTestEmail(ACCOUNT, { to: 'maya.sharma@example.com' }, smtp.overrides);
    assert.ok(testResult.messageId);
    const parsedTest = await simpleParser(smtp.messages[0].raw);
    assert.equal(parsedTest.subject, 'Knock test — your email connection is working');
    assert.match(parsedTest.text, /local career outreach agent/);

    await sendPlainEmail(ACCOUNT, {
      to: 'ananya.rao@northstarlabs.example',
      subject: 'Line one\r\nBcc: evil@example.com\nLine two',
      text: 'Body',
    }, smtp.overrides);
    const parsed = await simpleParser(smtp.messages[1].raw);
    assert.equal(parsed.subject, 'Line one Bcc: evil@example.com Line two');
    assert.ok(!parsed.headers.has('bcc'), 'no injected Bcc header');
  } finally {
    await smtp.close();
  }
});

test('processInboundMessage records a reply, stops follow-ups and dedupes retries', () => {
  const ctx = freshCtx();
  try {
    const seeded = seedSentEmail(ctx);
    const message = inboundMessage({ messageId: '<reply-1@example.com>' });
    const result = processInboundMessage(ctx, message);
    assert.deepEqual(result, { type: 'reply', campaign_email_id: seeded.emailId, campaign_id: seeded.campaignId });

    const row = one(ctx.db, 'SELECT * FROM campaign_emails WHERE id = ?', seeded.emailId);
    assert.equal(row.status, 'replied');
    assert.ok(row.replied_at);
    assert.equal(row.followup_due_at, null);

    const messages = many(ctx.db, 'SELECT * FROM messages');
    assert.equal(messages.length, 1);
    assert.equal(messages[0].direction, 'inbound');
    assert.equal(messages[0].from_email, 'ananya.rao@northstarlabs.example');
    assert.equal(messages[0].is_opt_out, 0);
    assert.equal(messages[0].is_auto_reply, 0);
    assert.match(messages[0].body, /happy to chat/);
    assert.match(messages[0].snippet, /happy to chat/);

    const inbox = listInbox(ctx);
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].kind, 'reply');
    assert.equal(inbox[0].contact_name, 'Ananya Rao');
    assert.equal(inbox[0].campaign_name, 'Test campaign');

    const metrics = campaignMetrics(ctx.db, seeded.campaignId);
    assert.equal(metrics.replied, 1);
    assert.equal(metrics.reply_rate, 100);
    assert.equal(one(ctx.db, "SELECT COUNT(*) AS c FROM events WHERE type = 'reply'").c, 1);
    assert.equal(many(ctx.db, 'SELECT * FROM suppressions').length, 0, 'a normal reply does not suppress the address');

    // The same Message-ID is ignored on the next IMAP poll.
    const duplicate = processInboundMessage(ctx, message);
    assert.equal(duplicate.type, 'duplicate');
    assert.equal(duplicate.message_id, messages[0].id);
    assert.equal(many(ctx.db, 'SELECT * FROM messages').length, 1);
  } finally {
    ctx.close();
  }
});

test('replies use the HTML body when no plain text part exists, and ambiguous negatives stay replies', () => {
  const ctx = freshCtx();
  try {
    const seeded = seedSentEmail(ctx);
    const htmlMsg = {
      ...inboundMessage({ messageId: '<html-reply@example.com>', text: undefined }),
      text: undefined,
      html: '<html><body><p>Hi Maya,</p><p>Happy to chat next week &amp; compare notes.</p><script>alert(1)</script></body></html>',
    };
    const result = processInboundMessage(ctx, htmlMsg);
    assert.equal(result.type, 'reply');
    const stored = one(ctx.db, 'SELECT body FROM messages');
    assert.match(stored.body, /Happy to chat next week & compare notes\./);
    assert.ok(!stored.body.includes('alert(1)'));

    const ctx2 = freshCtx();
    try {
      const second = seedSentEmail(ctx2);
      // A conditional negative ("no, thank you — but …") is a real reply, not an opt-out.
      const reply = processInboundMessage(ctx2, inboundMessage({
        messageId: '<conditional@example.com>',
        text: 'No, thank you — but happy to chat next month after the launch.',
      }));
      assert.equal(reply.type, 'reply');
      assert.equal(one(ctx2.db, 'SELECT status FROM campaign_emails WHERE id = ?', second.emailId).status, 'replied');
      assert.equal(many(ctx2.db, 'SELECT * FROM suppressions').length, 0);
    } finally {
      ctx2.close();
    }
    assert.equal(seeded.emailId > 0, true);
  } finally {
    ctx.close();
  }
});

test('opt-out replies suppress the address and are labelled in the inbox', () => {
  for (const [label, text, subject] of [
    ['explicit', 'Please stop emailing me and remove me from your list.', 'Re: Data Analyst at Northstar Labs'],
    ['terse', 'No thanks', 'Re: Data Analyst at Northstar Labs'],
    ['unsubscribe', 'UNSUBSCRIBE', 'Re: Data Analyst at Northstar Labs'],
  ]) {
    const ctx = freshCtx();
    try {
      const seeded = seedSentEmail(ctx);
      const result = processInboundMessage(ctx, inboundMessage({ text, subject, messageId: `<optout-${label}@example.com>` }));
      assert.equal(result.type, 'opt_out', label);
      const row = one(ctx.db, 'SELECT status, followup_due_at FROM campaign_emails WHERE id = ?', seeded.emailId);
      assert.equal(row.status, 'replied');
      assert.equal(row.followup_due_at, null);
      const suppression = one(ctx.db, 'SELECT email, reason FROM suppressions');
      assert.equal(suppression.email, 'ananya.rao@northstarlabs.example');
      assert.equal(suppression.reason, 'opt_out');
      const inbox = listInbox(ctx);
      assert.equal(inbox[0].kind, 'opt_out');
      assert.equal(inbox[0].is_opt_out, true);
      assert.equal(one(ctx.db, "SELECT COUNT(*) AS c FROM events WHERE type = 'opt_out'").c, 1);
    } finally {
      ctx.close();
    }
  }
});

test('auto-replies are flagged, leave the sequence running and do not block a later real reply', () => {
  const variants = [
    ['header', { headers: { 'Auto-Submitted': 'auto-replied' }, text: 'I am away.', subject: 'Re: Data Analyst at Northstar Labs' }],
    ['x-autoreply', { headers: { 'X-Autoreply': 'yes' }, text: 'Got it, thanks.', subject: 'Re: Data Analyst at Northstar Labs' }],
    ['subject', { subject: 'Automatic reply: Data Analyst at Northstar Labs', text: 'Out of office until Monday.' }],
    ['precedence', { headers: { Precedence: 'auto_reply' }, subject: 'Re: Data Analyst at Northstar Labs', text: 'Received.' }],
  ];
  for (const [label, fields] of variants) {
    const ctx = freshCtx();
    try {
      const seeded = seedSentEmail(ctx);
      const result = processInboundMessage(ctx, inboundMessage({ messageId: `<auto-${label}@example.com>`, ...fields }));
      assert.deepEqual(result, { type: 'auto_reply', campaign_email_id: seeded.emailId, campaign_id: seeded.campaignId }, label);

      const row = one(ctx.db, 'SELECT * FROM campaign_emails WHERE id = ?', seeded.emailId);
      assert.equal(row.status, 'sent', `${label}: sequence keeps running`);
      assert.ok(row.followup_due_at, `${label}: follow-up still scheduled`);
      assert.equal(row.replied_at, null);

      const message = one(ctx.db, 'SELECT * FROM messages');
      assert.equal(message.is_auto_reply, 1);
      assert.equal(message.is_opt_out, 0);
      assert.equal(listInbox(ctx)[0].kind, 'auto_reply');
      assert.equal(many(ctx.db, 'SELECT * FROM suppressions').length, 0);
      const metrics = campaignMetrics(ctx.db, seeded.campaignId);
      assert.equal(metrics.auto_replies, 1);
      assert.equal(metrics.replied, 0);
      assert.equal(one(ctx.db, "SELECT COUNT(*) AS c FROM events WHERE type = 'auto_reply'").c, 1);

      // A real human reply afterwards still lands.
      const human = processInboundMessage(ctx, inboundMessage({
        messageId: `<human-after-auto-${label}@example.com>`,
        subject: 'Re: Data Analyst at Northstar Labs',
        text: 'Hi Maya, yes — happy to talk this week.',
      }));
      assert.equal(human.type, 'reply');
      assert.equal(one(ctx.db, 'SELECT status FROM campaign_emails WHERE id = ?', seeded.emailId).status, 'replied');
      const inbox = listInbox(ctx);
      assert.equal(inbox.length, 2);
      assert.deepEqual(inbox.map((m) => m.kind).sort(), ['auto_reply', 'reply']);
    } finally {
      ctx.close();
    }
  }
});

test('bounces mark the email bounced, suppress the address and are ignored when unmatched', () => {
  const ctx = freshCtx();
  try {
    const seeded = seedSentEmail(ctx, { email: 'ananya.rao@northstarlabs.example' });
    const bounce = processInboundMessage(ctx, inboundMessage({
      from: 'mailer-daemon@googlemail.com',
      name: 'Mail Delivery Subsystem',
      subject: 'Delivery Status Notification (Failure)',
      text: 'Your message to ananya.rao@northstarlabs.example could not be delivered: mailbox full.',
      messageId: '<bounce-1@googlemail.com>',
      inReplyTo: '',
    }));
    assert.equal(bounce.type, 'bounce');
    assert.equal(bounce.matched.length, 1);
    assert.equal(bounce.matched[0].email, 'ananya.rao@northstarlabs.example');

    const row = one(ctx.db, 'SELECT * FROM campaign_emails WHERE id = ?', seeded.emailId);
    assert.equal(row.status, 'bounced');
    assert.equal(row.followup_due_at, null);
    assert.match(row.last_error, /^Bounced: Delivery Status Notification/);
    const suppression = one(ctx.db, 'SELECT email, reason FROM suppressions');
    assert.equal(suppression.email, 'ananya.rao@northstarlabs.example');
    assert.equal(suppression.reason, 'bounce');

    const inbox = listInbox(ctx);
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].kind, 'bounce');
    assert.equal(inbox[0].is_opt_out, false);
    assert.equal(inbox[0].email_status, 'bounced');
    assert.equal(campaignMetrics(ctx.db, seeded.campaignId).bounced, 1);
    assert.equal(one(ctx.db, "SELECT COUNT(*) AS c FROM events WHERE type = 'email_bounced'").c, 1);

    // Duplicate bounce notification is deduped.
    assert.equal(processInboundMessage(ctx, inboundMessage({
      from: 'mailer-daemon@googlemail.com',
      subject: 'Delivery Status Notification (Failure)',
      text: 'Your message to ananya.rao@northstarlabs.example could not be delivered.',
      messageId: '<bounce-1@googlemail.com>',
    })).type, 'duplicate');

    // A bounce for an address we never emailed is ignored and creates no suppression.
    const unmatched = processInboundMessage(ctx, inboundMessage({
      from: 'postmaster@example.net',
      subject: 'Undeliverable: something else',
      text: 'Your message to nobody@elsewhere.example could not be delivered.',
      messageId: '<bounce-unmatched@example.net>',
    }));
    assert.deepEqual(unmatched, { type: 'ignored', reason: 'unmatched_bounce' });
    assert.equal(many(ctx.db, 'SELECT * FROM suppressions').length, 1);
    assert.equal(many(ctx.db, 'SELECT * FROM messages').length, 1);

    // Bounce with no recognised sender or subject is treated as an ordinary sender.
    const strange = processInboundMessage(ctx, inboundMessage({
      from: 'random@example.org',
      subject: 'Hello',
      text: 'Just saying hi.',
      messageId: '<stranger@example.org>',
    }));
    assert.deepEqual(strange, { type: 'ignored', reason: 'no_matching_sent_email' });
  } finally {
    ctx.close();
  }
});

test('messages from unknown or suppressed senders without a sent email are ignored', () => {
  const ctx = freshCtx();
  try {
    seedSentEmail(ctx);
    const unknown = processInboundMessage(ctx, inboundMessage({
      from: 'stranger@example.org', name: 'Stranger', messageId: '<unknown-1@example.org>',
    }));
    assert.deepEqual(unknown, { type: 'ignored', reason: 'no_matching_sent_email' });

    run(ctx.db, "INSERT INTO suppressions (email, reason, created_at) VALUES ('stranger@example.org', 'manual', datetime('now'))");
    const suppressed = processInboundMessage(ctx, inboundMessage({
      from: 'stranger@example.org', name: 'Stranger', messageId: '<unknown-2@example.org>',
    }));
    assert.deepEqual(suppressed, { type: 'ignored', reason: 'suppressed_sender' });

    const noSender = processInboundMessage(ctx, { from: { value: [] }, subject: 'No sender', text: 'Hello' });
    assert.deepEqual(noSender, { type: 'ignored', reason: 'no_sender' });
    assert.equal(many(ctx.db, 'SELECT * FROM messages').length, 0);
  } finally {
    ctx.close();
  }
});

test('listInbox classifies all five kinds, orders newest first and filters by campaign', () => {
  const ctx = freshCtx();
  try {
    const replySeed = seedSentEmail(ctx, {
      campaignName: 'Reply campaign', email: 'ananya.rao@northstarlabs.example', name: 'Ananya Rao',
    });
    const optOutSeed = seedSentEmail(ctx, {
      campaignName: 'Opt-out campaign', email: 'rohan.mehta@northstarlabs.example', name: 'Rohan Mehta',
    });
    const autoSeed = seedSentEmail(ctx, {
      campaignName: 'Auto campaign', email: 'meera.joshi@northstarlabs.example', name: 'Meera Joshi',
    });
    const bounceSeed = seedSentEmail(ctx, {
      campaignName: 'Bounce campaign', email: 'vikram.nair@northstarlabs.example', name: 'Vikram Nair',
    });

    processInboundMessage(ctx, inboundMessage({
      from: 'ananya.rao@northstarlabs.example', name: 'Ananya Rao', messageId: '<r1@example.com>',
      text: 'Happy to chat.', date: new Date('2026-01-05T10:00:00.000Z'),
    }));
    processInboundMessage(ctx, inboundMessage({
      from: 'rohan.mehta@northstarlabs.example', name: 'Rohan Mehta', messageId: '<r2@example.com>',
      text: 'Please remove me.', date: new Date('2026-01-05T10:05:00.000Z'),
    }));
    processInboundMessage(ctx, inboundMessage({
      from: 'meera.joshi@northstarlabs.example', name: 'Meera Joshi', messageId: '<r3@example.com>',
      text: 'I am out of office.', headers: { 'Auto-Submitted': 'auto-replied' }, date: new Date('2026-01-05T10:10:00.000Z'),
    }));
    processInboundMessage(ctx, inboundMessage({
      from: 'mailer-daemon@googlemail.com', name: 'Mail Delivery Subsystem', messageId: '<r4@example.com>',
      subject: 'Delivery Status Notification (Failure)',
      text: 'Your message to vikram.nair@northstarlabs.example could not be delivered.',
      date: new Date('2026-01-05T10:15:00.000Z'),
    }));

    const inbox = listInbox(ctx);
    assert.equal(inbox.length, 4);
    assert.deepEqual(inbox.map((m) => m.kind), ['bounce', 'auto_reply', 'opt_out', 'reply']);
    assert.deepEqual(inbox.map((m) => m.campaign_name), ['Bounce campaign', 'Auto campaign', 'Opt-out campaign', 'Reply campaign']);
    assert.equal(inbox.every((m) => m.direction === 'inbound'), true);

    const onlyReply = listInbox(ctx, { campaign_id: replySeed.campaignId });
    assert.equal(onlyReply.length, 1);
    assert.equal(onlyReply[0].kind, 'reply');
    assert.equal(onlyReply[0].campaign_email_id, replySeed.emailId);
    assert.equal(listInbox(ctx, { campaign_id: bounceSeed.campaignId })[0].kind, 'bounce');
    assert.equal(listInbox(ctx, { campaign_id: 99999 }).length, 0);
    assert.equal(optOutSeed.campaignId > 0 && autoSeed.campaignId > 0, true);

    // Suppression list is deduped: opt-out + bounce = 2 rows.
    const suppressions = many(ctx.db, 'SELECT email, reason FROM suppressions ORDER BY email');
    assert.deepEqual(suppressions.map((s) => ({ email: s.email, reason: s.reason })), [
      { email: 'rohan.mehta@northstarlabs.example', reason: 'opt_out' },
      { email: 'vikram.nair@northstarlabs.example', reason: 'bounce' },
    ]);
  } finally {
    ctx.close();
  }
});
