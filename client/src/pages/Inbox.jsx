import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle, ArrowRight, Ban, BellRing, Check, ChevronDown, ChevronUp, ExternalLink, Inbox as InboxIcon,
  Mail, MailCheck, MailOpen, MailX, RefreshCw, Reply, ShieldBan, Sparkles, XCircle,
} from 'lucide-react';
import { api, formatDateTime, relativeTime } from '../api.js';
import { Button, Card, EmptyState, Spinner, useToast } from '../components/ui.jsx';

const KIND_META = {
  reply: { label: 'Reply', tone: 'green', icon: Reply },
  opt_out: { label: 'Opted out', tone: 'amber', icon: Ban },
  auto_reply: { label: 'Auto-reply', tone: 'muted', icon: BellRing },
  bounce: { label: 'Bounced', tone: 'rose', icon: MailX },
};

function gmailSearchUrl(email) {
  return `https://mail.google.com/mail/u/0/#search/from%3A${encodeURIComponent(email || '')}`;
}

function MessageCard({ message }) {
  const [open, setOpen] = useState(false);
  const meta = KIND_META[message.kind] || KIND_META.reply;
  const Icon = meta.icon;
  return (
    <article className={`msg-card msg-${message.kind} ${open ? 'open' : ''}`}>
      <div className="msg-head">
        <span className={`msg-kind msg-kind-${meta.tone}`}><Icon size={13} /> {meta.label}</span>
        <div className="msg-from">
          <strong>{message.contact_name || message.from_email}</strong>
          <span className="msg-addr">{message.from_email}</span>
        </div>
        <time className="msg-time" title={formatDateTime(message.received_at)}>{relativeTime(message.received_at) || formatDateTime(message.received_at)}</time>
      </div>
      <div className="msg-context">
        <span>{message.contact_title ? `${message.contact_title} · ` : ''}{message.company || ''}</span>
        {message.campaign_name ? <Link to={`/campaigns/${message.campaign_id}`} className="text-link">{message.campaign_name}{message.job_title ? ` — ${message.job_title}` : ''}</Link> : null}
      </div>
      <div className="msg-subject">{message.subject || '(no subject)'}</div>
      <p className={`msg-body ${open ? 'full' : ''}`}>{message.body || '(empty message)'}</p>
      <div className="msg-foot">
        <button type="button" className="text-link" onClick={() => setOpen((v) => !v)}>
          {open ? <>Show less <ChevronUp size={14} /></> : <>Read full message <ChevronDown size={14} /></>}
        </button>
        <div className="msg-foot-actions">
          {message.kind === 'opt_out' ? <span className="msg-note"><ShieldBan size={13} /> Added to your do-not-contact list — follow-ups stopped.</span> : null}
          {message.kind === 'bounce' ? <span className="msg-note"><AlertTriangle size={13} /> Address suppressed after this bounce.</span> : null}
          {message.kind === 'auto_reply' ? <span className="msg-note">Sequence continues — this looks automatic.</span> : null}
          <a href={gmailSearchUrl(message.from_email)} target="_blank" rel="noreferrer noopener" className="btn btn-outline btn-sm">
            <ExternalLink size={14} /> Reply from Gmail
          </a>
        </div>
      </div>
      {message.in_reply_to ? <div className="msg-thread">In reply to your message</div> : null}
    </article>
  );
}

export default function InboxPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [messages, setMessages] = useState([]);
  const [suppressions, setSuppressions] = useState([]);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [polling, setPolling] = useState(false);
  const [filter, setFilter] = useState('all');

  const load = useCallback(async () => {
    try {
      const data = await api('/api/inbox');
      setMessages(data.messages || []);
      setSuppressions(data.suppressions || []);
      setConnected(Boolean(data.email_connected));
      setError('');
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 25000);
    return () => clearInterval(timer);
  }, [load]);

  async function poll() {
    setPolling(true);
    try {
      const res = await api('/api/inbox/poll', { method: 'POST' });
      const fresh = res.replies || 0;
      const parts = [];
      if (res.scanned) parts.push(`${res.scanned} message${res.scanned === 1 ? '' : 's'} scanned`);
      if (fresh) parts.push(`${fresh} new repl${fresh === 1 ? 'y' : 'ies'}`);
      if (res.bounces) parts.push(`${res.bounces} bounce${res.bounces === 1 ? '' : 's'}`);
      if (res.auto_replies) parts.push(`${res.auto_replies} auto-repl${res.auto_replies === 1 ? 'y' : 'ies'}`);
      toast(parts.length ? `Inbox checked: ${parts.join(', ')}.` : 'Inbox checked. Nothing new.', fresh ? 'success' : 'info');
      await load();
    } catch (e) {
      toast(e.message, 'error');
    } finally { setPolling(false); }
  }

  const stats = useMemo(() => ({
    reply: messages.filter((m) => m.kind === 'reply').length,
    opt_out: messages.filter((m) => m.kind === 'opt_out').length,
    auto_reply: messages.filter((m) => m.kind === 'auto_reply').length,
    bounce: messages.filter((m) => m.kind === 'bounce').length,
  }), [messages]);

  const tabs = [
    { id: 'all', label: 'All', count: messages.length },
    { id: 'reply', label: 'Replies', count: stats.reply },
    { id: 'opt_out', label: 'Opt-outs', count: stats.opt_out },
    { id: 'auto_reply', label: 'Auto-replies', count: stats.auto_reply },
    { id: 'bounce', label: 'Bounces', count: stats.bounce },
  ];
  const visible = filter === 'all' ? messages : messages.filter((m) => m.kind === filter);

  if (loading) return <div className="page"><Spinner label="Opening inbox…" /></div>;

  return (
    <div className="page inbox-page">
      <div className="page-header">
        <div className="page-header-copy">
          <div className="eyebrow">Inbox</div>
          <h1>Replies, bounces & opt-outs</h1>
          <p>Knock reads your Gmail inbox over IMAP, matches real replies to campaigns, ignores vacation auto-replies and automatically suppresses bounced or opted-out addresses.</p>
        </div>
        <div className="page-header-actions">
          {connected ? (
            <Button variant="primary" icon={RefreshCw} onClick={poll} loading={polling}>Check for new replies</Button>
          ) : (
            <Button variant="primary" icon={MailCheck} onClick={() => navigate('/settings')}>Connect Gmail to read replies</Button>
          )}
        </div>
      </div>

      {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}

      {!connected ? (
        <div className="alert alert-info">
          <Mail size={18} />
          <div>
            <strong>Gmail isn’t connected yet.</strong>
            <span>You can still run dry-run campaigns, but live replies, bounces and opt-outs are only detected once your Gmail account is connected in Settings. Dry-run sends are simulated, so there is nothing to track in your inbox.</span>
          </div>
          <Link to="/settings" className="btn btn-outline btn-sm">Open settings</Link>
        </div>
      ) : null}

      <div className="inbox-stats">
        <button type="button" className={`inbox-stat inbox-stat-green ${filter === 'reply' ? 'active' : ''}`} onClick={() => setFilter('reply')}>
          <span className="inbox-stat-icon"><Reply size={18} /></span>
          <div><strong>{stats.reply}</strong><small>real repl{stats.reply === 1 ? 'y' : 'ies'}</small></div>
        </button>
        <button type="button" className={`inbox-stat inbox-stat-amber ${filter === 'opt_out' ? 'active' : ''}`} onClick={() => setFilter('opt_out')}>
          <span className="inbox-stat-icon"><Ban size={18} /></span>
          <div><strong>{stats.opt_out}</strong><small>opt-out repl{stats.opt_out === 1 ? 'y' : 'ies'}</small></div>
        </button>
        <button type="button" className={`inbox-stat inbox-stat-muted ${filter === 'auto_reply' ? 'active' : ''}`} onClick={() => setFilter('auto_reply')}>
          <span className="inbox-stat-icon"><BellRing size={18} /></span>
          <div><strong>{stats.auto_reply}</strong><small>auto-replies ignored</small></div>
        </button>
        <button type="button" className={`inbox-stat inbox-stat-rose ${filter === 'bounce' ? 'active' : ''}`} onClick={() => setFilter('bounce')}>
          <span className="inbox-stat-icon"><MailX size={18} /></span>
          <div><strong>{stats.bounce}</strong><small>bounce notice{stats.bounce === 1 ? '' : 's'}</small></div>
        </button>
      </div>

      <div className="inbox-grid">
        <section className="inbox-main">
          <div className="filter-tabs email-filter-tabs" role="tablist" aria-label="Inbox filters">
            {tabs.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={filter === t.id} className={`filter-tab ${filter === t.id ? 'active' : ''}`} onClick={() => setFilter(t.id)}>
                {t.label} <i>{t.count}</i>
              </button>
            ))}
          </div>
          {visible.length === 0 ? (
            <Card>
              <EmptyState
                icon={filter === 'all' ? InboxIcon : MailOpen}
                title={filter === 'all' ? (connected ? 'No replies yet' : 'Nothing here yet') : 'No messages in this lane'}
                text={filter === 'all'
                  ? connected
                    ? 'When someone replies to a campaign email, it will show up here within a few minutes of Knock checking your inbox.'
                    : 'Connect Gmail so Knock can check for replies, bounces and opt-outs automatically.'
                  : 'Try another filter to see the rest of your inbox.'}
                action={filter === 'all'
                  ? (connected ? <Button variant="outline" icon={RefreshCw} onClick={poll} loading={polling}>Check now</Button> : <Button icon={MailCheck} onClick={() => navigate('/settings')}>Connect Gmail</Button>)
                  : <Button variant="outline" onClick={() => setFilter('all')}>Show all messages</Button>}
              />
            </Card>
          ) : (
            <div className="msg-list">
              {visible.map((m) => <MessageCard key={m.id} message={m} />)}
            </div>
          )}
        </section>

        <aside className="inbox-side">
          <Card className="inbox-side-card">
            <h3><ShieldBan size={17} /> Do-not-contact list</h3>
            <p className="muted-text">Addresses here are never emailed again. Opt-outs, bounces and anyone you add manually are included.</p>
            {suppressions.length ? (
              <ul className="inbox-sup-list">
                {suppressions.slice(0, 8).map((s) => (
                  <li key={s.id}>
                    <span>{s.email}</span>
                    <i className={`badge ${s.reason === 'opt_out' ? 'badge-amber' : s.reason === 'bounce' ? 'badge-rose' : 'badge-muted'}`}>{s.reason === 'opt_out' ? 'Opt-out' : s.reason === 'bounce' ? 'Bounce' : 'Manual'}</i>
                  </li>
                ))}
              </ul>
            ) : <p className="muted-text">Nobody is suppressed yet.</p>}
            <Link to="/leads" className="text-link">Manage on the Leads page <ArrowRight size={14} /></Link>
          </Card>

          <Card className="inbox-side-card inbox-how-card">
            <h3><Sparkles size={17} /> How replies are matched</h3>
            <ul className="check-list check-list-sm">
              <li><Check size={14} /><span>Sender address matches a campaign email sent in the last 75 days.</span></li>
              <li><Check size={14} /><span>Real replies stop all follow-ups to that person immediately.</span></li>
              <li><Check size={14} /><span>Messages with auto-reply or out-of-office headers are logged but don’t stop the sequence.</span></li>
              <li><Check size={14} /><span>Only replies that arrived after your connection was set up are checked on the first poll.</span></li>
            </ul>
            <p className="muted-text">Knock only reads your inbox — it never sends replies automatically.</p>
          </Card>
        </aside>
      </div>
    </div>
  );
}
