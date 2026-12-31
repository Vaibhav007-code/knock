import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, BadgeCheck, Ban, CalendarClock, Check, CheckCircle2, ChevronDown, ChevronUp,
  Clock3, Copy, Eye, Heart, Info, Mail, MailCheck, MailX, Pause, Pencil, Play, Plus, RefreshCw,
  Reply, RotateCcw, Save, Send, Settings2, ShieldCheck, Sparkles, Trash2, Wand2, X, XCircle, Zap,
} from 'lucide-react';
import {
  api, emailTypeMeta, formatDateTime, localTimezone, relativeTime, statusLabel, timezoneLabel, timezoneList,
} from '../api.js';
import {
  Avatar, Button, Card, ConfirmDialog, EmptyState, Field, Modal, ScoreBadge, Spinner, useToast,
} from '../components/ui.jsx';

function clientWordCount(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/g, ' link ')
    .replace(/[—–]/g, ' ')
    .split(/\s+/)
    .filter((w) => /[A-Za-z0-9]/.test(w)).length;
}

function parseFollowupInput(value) {
  const arr = Array.isArray(value) ? value : String(value || '').split(/[^0-9]+/).map((s) => Number.parseInt(s, 10));
  return [...new Set(arr.map((n) => Number.parseInt(n, 10)).filter((n) => Number.isFinite(n) && n >= 1 && n <= 30))].sort((a, b) => a - b).slice(0, 4);
}

const ACTIVE_STATUSES = ['active', 'paused'];

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------

function LaunchModal({ open, onClose, campaign, emailConnected, emailAddress, onLaunch }) {
  const [mode, setMode] = useState(campaign?.mode || 'dry');
  const [confirmLive, setConfirmLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (open) {
      setMode(emailConnected ? (campaign?.mode || 'dry') : 'dry');
      setConfirmLive(false);
      setError('');
    }
  }, [open, campaign?.mode, emailConnected]);
  if (!campaign) return null;
  const m = campaign.metrics || {};
  const pending = campaign.emails.filter((e) => ['queued', 'scheduled'].includes(e.status));
  const inferred = pending.filter((e) => e.email_type === 'pattern').length;
  const days = campaign.followup_days || [];
  const needsConfirm = mode === 'live' && !confirmLive;

  async function launch() {
    setBusy(true); setError('');
    try {
      await onLaunch(mode);
      onClose();
    } catch (e) {
      setError(e.message);
    } finally { setBusy(false); }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={campaign.status === 'paused' ? 'Resume campaign' : 'Launch campaign'}
      subtitle="You can pause at any time. Replies, bounces and opt-outs stop the sequence automatically."
      size="md"
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Not yet</Button>
          <Button onClick={launch} loading={busy} disabled={needsConfirm || (mode === 'live' && !emailConnected)} icon={mode === 'live' ? Send : Play}>
            {mode === 'live' ? 'Launch live campaign' : 'Launch dry run'}
          </Button>
        </>
      )}
    >
      <div className="form-stack">
        {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}
        <div className="launch-summary">
          <div className="launch-summary-row"><span>Emails ready to schedule</span><strong>{pending.length}</strong></div>
          <div className="launch-summary-row"><span>Pace</span><strong>up to {campaign.daily_limit}/day · {campaign.window_start}–{campaign.window_end} ({campaign.timezone})</strong></div>
          <div className="launch-summary-row"><span>Follow-ups</span><strong>{days.length ? `on day${days.length === 1 ? '' : 's'} ${days.join(', ')} after initial send` : 'none'}</strong></div>
          <div className="launch-summary-row"><span>Tone</span><strong>{campaign.tone}</strong></div>
          {inferred > 0 ? <div className="launch-summary-row launch-summary-warn"><span>Pattern-inferred addresses</span><strong>{inferred} included (you opted in)</strong></div> : null}
          {m.skipped ? <div className="launch-summary-row"><span>Previously skipped</span><strong>{m.skipped}</strong></div> : null}
        </div>

        <div className="field">
          <span className="field-label">How should this campaign send?</span>
          <div className="mode-grid">
            <button type="button" className={`mode-card ${mode === 'dry' ? 'on' : ''}`} onClick={() => setMode('dry')} aria-pressed={mode === 'dry'}>
              <span className="mode-card-icon"><Eye size={19} /></span>
              <strong>Dry run <span className="badge badge-muted">Zero risk</span></strong>
              <small>Simulates every send and follow-up on schedule. Nothing leaves your computer; perfect for checking timing.</small>
            </button>
            <button
              type="button"
              className={`mode-card ${mode === 'live' ? 'on' : ''} ${!emailConnected ? 'disabled' : ''}`}
              onClick={() => emailConnected && setMode('live')}
              disabled={!emailConnected}
              aria-pressed={mode === 'live'}
            >
              <span className="mode-card-icon"><MailCheck size={19} /></span>
              <strong>Live via Gmail {emailConnected ? <span className="badge badge-green">Connected</span> : <span className="badge badge-amber">Not connected</span>}</strong>
              <small>{emailConnected ? `Real emails will be sent from ${emailAddress || 'your connected Gmail'}. Replies and bounces are tracked over IMAP.` : 'Connect Gmail in Settings first, or launch as a dry run.'}</small>
            </button>
          </div>
          {!emailConnected ? <span className="field-hint"><Link to="/settings" className="text-link">Connect Gmail in Settings <ArrowLeft size={12} style={{ transform: 'rotate(180deg)' }} /></Link></span> : null}
        </div>

        {mode === 'live' ? (
          <label className={`optin-box ${confirmLive ? 'on' : ''}`}>
            <input type="checkbox" checked={confirmLive} onChange={(e) => setConfirmLive(e.target.checked)} />
            <span>
              <strong><Send size={14} /> I’m ready to send real emails from {emailAddress || 'my Gmail'}</strong>
              <small>{pending.length} email{pending.length === 1 ? '' : 's'} will go out over the coming day{pending.length > campaign.daily_limit ? 's' : ''}, followed by {days.length} follow-up{days.length === 1 ? '' : 's'} per reply-less contact. Replies come to your Gmail inbox.</small>
            </span>
          </label>
        ) : null}
      </div>
    </Modal>
  );
}

function SettingsModal({ open, onClose, campaign, emailConnected, onSave }) {
  const toast = useToast();
  const draft = campaign?.status === 'draft';
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (open && campaign) {
      setForm({
        name: campaign.name,
        tone: campaign.tone,
        mode: campaign.mode,
        daily_limit: campaign.daily_limit,
        window_start: campaign.window_start,
        window_end: campaign.window_end,
        timezone: campaign.timezone,
        followupText: (campaign.followup_days || []).join(', '),
        include_opt_out: Boolean(campaign.include_opt_out),
        include_inferred: Boolean(campaign.confirm_inferred),
        from_name: campaign.from_name || '',
      });
      setError('');
    }
  }, [open, campaign]);
  if (!form) return null;
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    setBusy(true); setError('');
    try {
      const payload = { name: form.name, daily_limit: Number(form.daily_limit), from_name: form.from_name };
      if (draft) {
        Object.assign(payload, {
          tone: form.tone,
          mode: form.mode,
          window_start: form.window_start,
          window_end: form.window_end,
          timezone: form.timezone,
          followup_days: parseFollowupInput(form.followupText),
          include_opt_out: form.include_opt_out,
          include_inferred: form.include_inferred,
        });
      }
      await onSave(payload);
      toast('Campaign settings saved.', 'success');
      onClose();
    } catch (e) {
      setError(e.message);
    } finally { setBusy(false); }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Campaign settings"
      subtitle={draft ? 'Adjust anything before launch.' : 'While a campaign is running you can change its name, daily limit and sender name.'}
      size="md"
      footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button><Button onClick={save} loading={busy}>Save settings</Button></>}
    >
      {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}
      <div className="form-stack">
        <div className="form-grid two">
          <Field label="Campaign name"><input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} /></Field>
          <Field label="Send from name"><input className="input" value={form.from_name} onChange={(e) => set('from_name', e.target.value)} /></Field>
          <Field label="Daily limit (including follow-ups)"><input className="input" type="number" min="1" max="100" value={form.daily_limit} onChange={(e) => set('daily_limit', e.target.value)} /></Field>
          {draft ? (
            <Field label="Tone">
              <select className="input select" value={form.tone} onChange={(e) => set('tone', e.target.value)}>
                <option value="warm">Warm</option><option value="direct">Direct</option><option value="formal">Formal</option>
              </select>
            </Field>
          ) : null}
        </div>
        {draft ? (
          <>
            <div className="form-grid three">
              <Field label="Window starts"><input className="input" type="time" value={form.window_start} onChange={(e) => set('window_start', e.target.value)} /></Field>
              <Field label="Window ends"><input className="input" type="time" value={form.window_end} onChange={(e) => set('window_end', e.target.value)} /></Field>
              <Field label="Follow-up days"><input className="input" value={form.followupText} onChange={(e) => set('followupText', e.target.value)} placeholder="3, 7" /></Field>
            </div>
            <Field label="Timezone">
              <select className="input select" value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
                {[...new Set([form.timezone, localTimezone(), ...timezoneList()])].map((tz) => <option key={tz} value={tz}>{tz} ({timezoneLabel(tz)})</option>)}
              </select>
            </Field>
            <div className="field">
              <span className="field-label">Sending mode</span>
              <div className="radio-row">
                <label className={`radio-pill ${form.mode === 'dry' ? 'on' : ''}`}><input type="radio" name="cmode" checked={form.mode === 'dry'} onChange={() => set('mode', 'dry')} /><span><Eye size={14} /> Dry run</span></label>
                <label className={`radio-pill ${form.mode === 'live' ? 'on' : ''} ${!emailConnected ? 'disabled' : ''}`}><input type="radio" name="cmode" checked={form.mode === 'live'} disabled={!emailConnected} onChange={() => set('mode', 'live')} /><span><Send size={14} /> Live via Gmail</span></label>
              </div>
              {!emailConnected ? <span className="field-hint">Live mode needs a connected Gmail account.</span> : null}
            </div>
            <label className="check-inline"><input type="checkbox" checked={form.include_opt_out} onChange={(e) => set('include_opt_out', e.target.checked)} /><span>Include the polite opt-out line in emails</span></label>
            <label className="check-inline"><input type="checkbox" checked={form.include_inferred} onChange={(e) => set('include_inferred', e.target.checked)} /><span>Allow pattern-inferred email addresses (only matters for future drafts)</span></label>
          </>
        ) : null}
      </div>
    </Modal>
  );
}

function RescheduleModal({ open, onClose, campaign, onConfirm }) {
  const [days, setDays] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setDays(1); setError(''); } }, [open]);
  async function submit() {
    setBusy(true); setError('');
    try { await onConfirm(days); onClose(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Reschedule pending emails"
      subtitle="Shift every unsent email and pending follow-up forward, keeping the same spread."
      size="sm"
      footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button><Button onClick={submit} loading={busy} icon={CalendarClock}>Reschedule</Button></>}
    >
      {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}
      <Field label="Push everything back by" hint="Between 1 and 14 days.">
        <div className="stepper">
          <button type="button" onClick={() => setDays((d) => Math.max(1, Number(d) - 1))} aria-label="One day less">−</button>
          <input type="number" min="1" max="14" value={days} onChange={(e) => setDays(Math.max(1, Math.min(14, Number(e.target.value) || 1)))} aria-label="Days" />
          <button type="button" onClick={() => setDays((d) => Math.min(14, Number(d) + 1))} aria-label="One day more">+</button>
          <span>{Number(days) === 1 ? 'day' : 'days'}</span>
        </div>
      </Field>
    </Modal>
  );
}

function TestSendModal({ open, onClose, campaign }) {
  const toast = useToast();
  const [emailId, setEmailId] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (open && campaign) {
      setEmailId(String(campaign.emails[0]?.id || ''));
      setTo('');
      setError('');
    }
  }, [open, campaign]);
  if (!campaign) return null;
  async function send() {
    setBusy(true); setError('');
    try {
      const res = await api(`/api/campaigns/${campaign.id}/test-send`, { method: 'POST', body: { email_id: Number(emailId) || undefined, to: to.trim() || undefined } });
      toast(`Test email sent to ${res.to}. Check the inbox.`, 'success');
      onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Send yourself a test"
      subtitle="Sends one draft to your own inbox with a [Test] subject prefix. It does not affect campaign status."
      size="sm"
      footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button><Button onClick={send} loading={busy} icon={Send}>Send test</Button></>}
    >
      {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}
      <div className="form-stack">
        <Field label="Which draft?">
          <select className="input select" value={emailId} onChange={(e) => setEmailId(e.target.value)}>
            {campaign.emails.map((e) => <option key={e.id} value={e.id}>{e.contact_name} — {e.subject.slice(0, 44)}</option>)}
          </select>
        </Field>
        <Field label="Send to" hint="Leave blank to send to your connected Gmail address.">
          <input className="input" type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="you@example.com" />
        </Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Email card
// ---------------------------------------------------------------------------

function EmailCard({ email, campaign, expanded, onToggle, onUpdated }) {
  const toast = useToast();
  const editable = ['draft', 'paused'].includes(campaign.status) && !email.sent_at && !['replied', 'bounced', 'cancelled', 'skipped'].includes(email.status);
  const [subject, setSubject] = useState(email.subject);
  const [body, setBody] = useState(email.body);
  const [fSubject, setFSubject] = useState(email.followup_subject || '');
  const [fBody, setFBody] = useState(email.followup_body || '');
  const [showFollowup, setShowFollowup] = useState(false);
  const [saving, setSaving] = useState(false);
  const [regenBusy, setRegenBusy] = useState(false);
  const [regenTone, setRegenTone] = useState(campaign.tone || 'warm');
  const [variant, setVariant] = useState(0);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setSubject(email.subject);
    setBody(email.body);
    setFSubject(email.followup_subject || '');
    setFBody(email.followup_body || '');
    setError('');
  }, [email.id, email.subject, email.body, email.followup_subject, email.followup_body]);

  const words = clientWordCount(body);
  const dirty = subject !== email.subject || body !== email.body || fSubject !== (email.followup_subject || '') || fBody !== (email.followup_body || '');
  const meta = emailTypeMeta(email.email_type);

  async function save() {
    setSaving(true); setError('');
    try {
      const data = await api(`/api/campaigns/${campaign.id}/emails/${email.id}`, {
        method: 'PATCH',
        body: { subject, body, followup_subject: fSubject, followup_body: fBody },
      });
      onUpdated(data.email);
      toast(`Saved. Reply score: ${data.email.score}/10.`, 'success');
    } catch (e) {
      setError(e.message);
    } finally { setSaving(false); }
  }

  async function regenerate() {
    setRegenBusy(true); setError('');
    try {
      const data = await api(`/api/campaigns/${campaign.id}/emails/${email.id}/regenerate`, { method: 'POST', body: { tone: regenTone, variant } });
      setVariant((v) => v + 1);
      onUpdated(data.email);
      toast(`Fresh draft from the ${regenTone} angle. Score: ${data.email.score}/10.`, 'success');
    } catch (e) {
      setError(e.message);
    } finally { setRegenBusy(false); }
  }

  async function copyText() {
    try {
      await navigator.clipboard.writeText(`Subject: ${email.subject}\n\n${email.body}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      toast('Email copied to clipboard.', 'success');
    } catch { toast('Could not copy — select the text manually.', 'error'); }
  }

  function timing() {
    if (email.status === 'replied') return `Replied ${formatDateTime(email.replied_at)}`;
    if (email.sent_at) {
      const parts = [`Sent ${formatDateTime(email.sent_at)}`];
      if (email.followup_sent_at) parts.push(`last follow-up ${formatDateTime(email.followup_sent_at)}`);
      if (email.followup_due_at) parts.push(`next follow-up ${formatDateTime(email.followup_due_at)}`);
      return parts.join(' · ');
    }
    if (email.status === 'scheduled' && email.scheduled_for) return `Scheduled for ${formatDateTime(email.scheduled_for)} (${relativeTime(email.scheduled_for)})`;
    if (email.status === 'failed') return email.last_error || 'Sending failed';
    if (email.status === 'skipped' || email.status === 'cancelled') return email.last_error || statusLabel(email.status);
    return statusLabel(email.status);
  }

  return (
    <article className={`email-card status-border-${email.status} ${expanded ? 'expanded' : ''}`}>
      <div className="email-card-head">
        <Avatar name={email.contact_name} size="sm" />
        <div className="email-card-who">
          <div className="email-card-name">
            <strong>{email.contact_name || 'Hiring contact'}</strong>
            <span className={`badge badge-${meta.tone}`}>{meta.label}</span>
            {email.email_type === 'pattern' ? <span className="badge badge-amber"><AlertTriangle size={11} /> Verify before sending</span> : null}
          </div>
          <div className="email-card-sub">
            <span>{email.contact_title || 'Hiring contact'}{email.company ? ` · ${email.company}` : ''}</span>
            <span className="email-card-addr">{email.contact_email}</span>
          </div>
          <div className="email-card-job"><Zap size={12} /> {email.job_title}{email.company ? ` at ${email.company}` : ''}</div>
        </div>
        <div className="email-card-side">
          <span className={`status-pill status-${email.status}`}>{statusLabel(email.status)}</span>
          <ScoreBadge score={email.score} kind="reply" />
        </div>
      </div>

      {!expanded ? (
        <div className="email-card-collapsed" onClick={onToggle} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); } }}>
          <div className="email-collapsed-subject">{email.subject}</div>
          <p className="email-collapsed-preview">{email.body.replace(/\s+/g, ' ').slice(0, 170)}…</p>
        </div>
      ) : null}

      <div className="email-card-meta">
        <span className="email-timing"><Clock3 size={13} /> {timing()}</span>
        {email.followup_stage > 0 ? <span className="badge badge-sky"><RefreshCw size={11} /> {email.followup_stage} follow-up{email.followup_stage === 1 ? '' : 's'} sent</span> : null}
        {email.retry_count > 0 && email.status !== 'sent' ? <span className="badge badge-amber">{email.retry_count} retry attempt{email.retry_count === 1 ? '' : 's'}</span> : null}
        {email.last_error && !['skipped', 'cancelled'].includes(email.status) && email.status !== 'failed' ? <span className="email-error-inline"><AlertTriangle size={12} /> {email.last_error}</span> : null}
      </div>

      {expanded ? (
        <div className="email-card-body">
          {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}

          {editable ? (
            <>
              <div className="email-edit">
                <Field label="Subject">
                  <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
                </Field>
                <Field
                  label="Body"
                  hint={`${words} words · target 120 or fewer. Ground every claim in your real experience.`}
                >
                  <textarea className={`textarea email-textarea ${words > 120 ? 'over-limit' : ''}`} rows={12} value={body} onChange={(e) => setBody(e.target.value)} />
                </Field>

                <details className="followup-edit" open={showFollowup} onToggle={(e) => setShowFollowup(e.currentTarget.open)}>
                  <summary><RefreshCw size={14} /> Follow-up email (sent automatically if nobody replies) <ChevronDown size={14} /></summary>
                  <div className="followup-fields">
                    <Field label="Follow-up subject"><input className="input" value={fSubject} onChange={(e) => setFSubject(e.target.value)} /></Field>
                    <Field label="Follow-up body"><textarea className="textarea" rows={7} value={fBody} onChange={(e) => setFBody(e.target.value)} /></Field>
                  </div>
                </details>

                <div className="email-edit-actions">
                  <div className="email-edit-status">
                    {dirty ? <span className="dirty-tag"><i /> Unsaved changes</span> : <span className="saved-tag"><Check size={13} /> All changes saved</span>}
                  </div>
                  <div className="email-edit-buttons">
                    <Button variant="primary" icon={Save} onClick={save} loading={saving} disabled={!dirty}>Save changes</Button>
                  </div>
                </div>
              </div>

              <div className="email-regen">
                <div className="email-regen-head">
                  <Wand2 size={15} />
                  <span><strong>Not quite right?</strong> Ask Knock for another angle using your profile facts.</span>
                </div>
                <div className="email-regen-controls">
                  <select className="input select select-sm" value={regenTone} onChange={(e) => setRegenTone(e.target.value)} aria-label="Tone for regenerated email">
                    <option value="warm">Warm tone</option><option value="direct">Direct tone</option><option value="formal">Formal tone</option>
                  </select>
                  <Button variant="outline" icon={Sparkles} onClick={regenerate} loading={regenBusy} disabled={saving}>Regenerate draft</Button>
                </div>
                <small className="field-hint">Regenerating replaces your edits to this email.</small>
              </div>
            </>
          ) : (
            <div className="email-read">
              <div className="email-read-subject"><span>Subject</span><strong>{email.subject}</strong></div>
              <pre className="email-read-body">{email.body}</pre>
              {email.followup_body ? (
                <details className="followup-read">
                  <summary><RefreshCw size={14} /> Follow-up ({email.followup_subject || `Re: ${email.subject}`})</summary>
                  <pre className="email-read-body">{email.followup_body}</pre>
                </details>
              ) : null}
              <div className="email-read-actions">
                <Button variant="outline" size="sm" icon={copied ? Check : Copy} onClick={copyText}>{copied ? 'Copied' : 'Copy email'}</Button>
              </div>
            </div>
          )}

          <div className="email-score-box">
            <div className="email-score-head">
              <div className="email-score-title">
                <span className="email-score-eyebrow">Reply score</span>
                <div className="email-score-big">{email.score}<small>/10</small></div>
              </div>
              <div className="email-score-checks">
                <span className="score-chip"><Check size={12} /> {words} words</span>
                <span className={`score-chip ${email.email_type === 'pattern' ? 'score-chip-warn' : ''}`}>{email.email_type === 'pattern' ? 'Pattern-inferred address' : meta.label}</span>
                <span className="score-chip"><Sparkles size={12} /> {email.engine === 'local' ? 'Built-in writer' : email.engine}</span>
              </div>
            </div>
            {Array.isArray(email.fixes) && email.fixes.length ? (
              <div className="email-fixes">
                <strong>Fix these to raise the score</strong>
                <ul>{email.fixes.map((f, i) => <li key={i}><ArrowLeft size={12} style={{ transform: 'rotate(180deg)' }} /> {f}</li>)}</ul>
              </div>
            ) : (
              <p className="email-fixes-ok"><CheckCircle2 size={15} /> Clear, grounded and short. This one is ready to go.</p>
            )}
          </div>
        </div>
      ) : null}

      <button type="button" className="email-card-toggle" onClick={onToggle} aria-expanded={expanded}>
        {expanded ? <>Collapse <ChevronUp size={15} /></> : <>Review email <ChevronDown size={15} /></>}
      </button>
    </article>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function CampaignDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const [campaign, setCampaign] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [emailConnected, setEmailConnected] = useState(false);
  const [emailAddress, setEmailAddress] = useState('');
  const [expanded, setExpanded] = useState(() => new Set());
  const [modal, setModal] = useState(null); // launch | settings | reschedule | test | cancel | delete | regenerate
  const [controlBusy, setControlBusy] = useState('');
  const [skipped, setSkipped] = useState(() => Array.isArray(location.state?.skipped) ? location.state.skipped : []);
  const [regenTone, setRegenTone] = useState('warm');
  const [filter, setFilter] = useState('all');
  const firstLoad = useRef(true);

  const load = useCallback(async (silent = false) => {
    try {
      const data = await api(`/api/campaigns/${id}`);
      setCampaign(data.campaign);
      setError('');
      if (firstLoad.current && data.campaign.emails.length) {
        firstLoad.current = false;
        if (['draft', 'paused'].includes(data.campaign.status)) {
          setExpanded(new Set([data.campaign.emails[0].id]));
        }
      }
    } catch (e) {
      if (!silent) setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    firstLoad.current = true;
    setExpanded(new Set());
    setCampaign(null);
    setLoading(true);
    load();
    api('/api/dashboard').then((d) => { setEmailConnected(Boolean(d.email_connected)); setEmailAddress(d.email_address || ''); }).catch(() => {});
  }, [id, load]);

  useEffect(() => {
    if (!campaign || !['active', 'paused'].includes(campaign.status)) return undefined;
    const timer = setInterval(() => load(true), 8000);
    return () => clearInterval(timer);
  }, [campaign?.status, load]);

  useEffect(() => {
    if (campaign) setRegenTone(campaign.tone || 'warm');
  }, [campaign?.tone]);

  async function patchCampaign(patch) {
    const data = await api(`/api/campaigns/${id}`, { method: 'PATCH', body: patch });
    setCampaign(data.campaign);
  }

  async function action(name, fn, successMessage) {
    setControlBusy(name);
    try {
      const res = await fn();
      if (res?.campaign) setCampaign(res.campaign);
      if (successMessage) toast(typeof successMessage === 'function' ? successMessage(res) : successMessage, 'success');
      return res;
    } catch (e) {
      toast(e.message, 'error');
      throw e;
    } finally { setControlBusy(''); }
  }

  const launch = (mode) => action('launch', async () => {
    const res = await api(`/api/campaigns/${id}/launch`, { method: 'POST', body: { mode } });
    toast(mode === 'live' ? 'Campaign launched — live emails will go out inside your send window.' : 'Dry run launched. Knock will simulate sends and follow-ups on schedule.', 'success');
    return res;
  }).then((res) => { setExpanded((prev) => new Set(prev)); return res; });

  const pause = () => action('pause', async () => {
    const res = await api(`/api/campaigns/${id}/pause`, { method: 'POST' });
    toast('Campaign paused. Nothing will send until you resume.', 'info');
    return res;
  });

  const resume = async (mode) => {
    const res = await launch(mode || campaign.mode);
    return res;
  };

  const cancel = () => action('cancel', async () => {
    const res = await api(`/api/campaigns/${id}/cancel`, { method: 'POST' });
    toast('Campaign cancelled. Unsent emails and pending follow-ups were stopped.', 'info');
    setModal(null);
    return res;
  });

  const remove = async () => {
    setControlBusy('delete');
    try {
      await api(`/api/campaigns/${id}`, { method: 'DELETE' });
      toast('Campaign deleted.', 'success');
      navigate('/campaigns');
    } catch (e) { toast(e.message, 'error'); setControlBusy(''); }
  };

  const reschedule = (days) => action('reschedule', async () => {
    const res = await api(`/api/campaigns/${id}/reschedule`, { method: 'POST', body: { days } });
    toast(`Pending emails pushed back by ${days} day${days === 1 ? '' : 's'}.`, 'success');
    return res;
  });

  const tickNow = () => action('tick', async () => {
    const res = await api('/api/scheduler/tick', { method: 'POST' });
    const fresh = await api(`/api/campaigns/${id}`);
    toast(res.sent ? `Scheduler ran: ${res.sent} processed${res.simulated ? ` (${res.simulated} simulated dry-run sends)` : ''}.` : 'Nothing was due right now. Emails go out inside the send window.', res.sent ? 'success' : 'info');
    return fresh;
  });

  async function regenerateAll() {
    setControlBusy('regenAll');
    try {
      const res = await api(`/api/campaigns/${id}/regenerate`, { method: 'POST', body: { tone: regenTone } });
      setCampaign(res.campaign);
      setModal(null);
      toast(`Regenerated drafts with the ${regenTone} tone. Review before launching.`, 'success');
    } catch (e) { toast(e.message, 'error'); } finally { setControlBusy(''); }
  }

  const openEmail = (email) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(email.id)) next.delete(email.id); else next.add(email.id);
    return next;
  });

  const updateEmail = (updated) => {
    setCampaign((c) => ({ ...c, emails: c.emails.map((e) => (e.id === updated.id ? updated : e)) }));
  };

  const emailFilters = useMemo(() => {
    const emails = campaign?.emails || [];
    return [
      { id: 'all', label: 'All', count: emails.length },
      { id: 'pending', label: 'Pending', count: emails.filter((e) => ['queued', 'scheduled'].includes(e.status)).length },
      { id: 'sent', label: 'Sent', count: emails.filter((e) => e.sent_at).length },
      { id: 'replied', label: 'Replied', count: emails.filter((e) => e.status === 'replied').length },
      { id: 'attention', label: 'Needs attention', count: emails.filter((e) => ['bounced', 'failed'].includes(e.status)).length },
    ];
  }, [campaign]);

  const visibleEmails = useMemo(() => {
    const emails = campaign?.emails || [];
    if (filter === 'all') return emails;
    if (filter === 'pending') return emails.filter((e) => ['queued', 'scheduled'].includes(e.status));
    if (filter === 'sent') return emails.filter((e) => e.sent_at);
    if (filter === 'replied') return emails.filter((e) => e.status === 'replied');
    if (filter === 'attention') return emails.filter((e) => ['bounced', 'failed'].includes(e.status));
    return emails;
  }, [campaign, filter]);

  if (loading) return <div className="page"><Spinner label="Loading campaign…" /></div>;
  if (error || !campaign) {
    return <div className="page"><EmptyState icon={XCircle} title="Campaign not found" text={error || 'It may have been deleted.'} action={<Button onClick={() => navigate('/campaigns')}>All campaigns</Button>} /></div>;
  }

  const m = campaign.metrics;
  const isDraft = campaign.status === 'draft';
  const running = ['active', 'paused'].includes(campaign.status);
  const editableAll = ['draft', 'paused'].includes(campaign.status);
  const nonEmptyFilters = emailFilters;

  return (
    <div className={`page campaign-detail-page status-page-${campaign.status}`}>
      <div className="detail-top">
        <Link to="/campaigns" className="back-link"><ArrowLeft size={16} /> All campaigns</Link>
        <div className="detail-top-actions">
          {emailConnected ? (
            <Button variant="ghost" size="sm" icon={MailCheck} onClick={() => setModal('test')}>Send test email</Button>
          ) : null}
        </div>
      </div>

      {skipped.length ? (
        <div className="alert alert-warn alert-dismissible">
          <AlertTriangle size={17} />
          <div>
            <strong>{skipped.length} contact{skipped.length === 1 ? '' : 's'} were skipped when drafting:</strong>
            <ul className="error-list">{skipped.map((s, i) => <li key={i}>{s.name || `Contact #${s.id}`}: {s.reason}</li>)}</ul>
          </div>
          <button type="button" className="icon-btn" onClick={() => setSkipped([])} aria-label="Dismiss"><X size={16} /></button>
        </div>
      ) : null}

      <div className="campaign-head">
        <div className="campaign-head-copy">
          <div className="spotlight-tags">
            <span className={`status-pill status-${campaign.status}`}>{statusLabel(campaign.status)}</span>
            <span className={`mode-pill mode-${campaign.mode}`}>{campaign.mode === 'live' ? 'Live via Gmail' : 'Dry run — nothing is really sent'}</span>
            <span className="tone-pill">{campaign.tone} tone</span>
          </div>
          <h1>{campaign.name}</h1>
          <p>
            {isDraft && 'Review each draft and its reply score, then launch when it feels right.'}
            {campaign.status === 'active' && (m.next_activity_at ? `Running. Next activity ${formatDateTime(m.next_activity_at)} (${relativeTime(m.next_activity_at)}).` : 'Running. Waiting for the next send window.')}
            {campaign.status === 'paused' && 'Paused. Pending emails and follow-ups are on hold; you can still edit unsent drafts.'}
            {campaign.status === 'completed' && 'All emails and follow-ups for this campaign have been processed.'}
            {campaign.status === 'cancelled' && 'Cancelled. Unsent emails and pending follow-ups were stopped.'}
          </p>
        </div>
        <div className="campaign-head-actions">
          {isDraft ? (
            <>
              <Button variant="outline" icon={Pencil} onClick={() => setModal('settings')}>Settings</Button>
              <Button variant="primary" size="lg" icon={Play} onClick={() => setModal('launch')} disabled={!campaign.emails.some((e) => ['queued', 'scheduled'].includes(e.status))}>Launch campaign</Button>
            </>
          ) : null}
          {campaign.status === 'active' ? (
            <>
              <Button variant="outline" icon={RefreshCw} onClick={tickNow} loading={controlBusy === 'tick'}>Run tick now</Button>
              <Button variant="primary" icon={Pause} onClick={pause} loading={controlBusy === 'pause'}>Pause</Button>
            </>
          ) : null}
          {campaign.status === 'paused' ? (
            <>
              <Button variant="outline" icon={Settings2} onClick={() => setModal('settings')}>Settings</Button>
              <Button variant="primary" icon={Play} onClick={() => setModal('launch')}>Resume campaign</Button>
            </>
          ) : null}
          {campaign.status === 'cancelled' ? (
            <Button variant="danger" icon={Trash2} onClick={() => setModal('delete')} loading={controlBusy === 'delete'}>Delete campaign</Button>
          ) : null}
        </div>
      </div>

      {!emailConnected && campaign.mode === 'live' && isDraft ? (
        <div className="alert alert-warn"><AlertTriangle size={17} /><div><strong>Gmail is not connected.</strong><span>This campaign is set to live mode, so connect Gmail before launching or switch it to a dry run in settings.</span></div><Link to="/settings" className="btn btn-outline btn-sm">Open settings</Link></div>
      ) : null}

      <div className="cd-stats">
        <div className="cd-stat cd-stat-total"><span>Total</span><strong>{m.total}</strong><small>{m.total} contact{m.total === 1 ? '' : 's'}</small></div>
        <div className="cd-stat cd-stat-pending"><span>Pending</span><strong>{m.pending}</strong><small>{m.queued} queued · {m.scheduled} scheduled</small></div>
        <div className="cd-stat cd-stat-sent"><span>Sent</span><strong>{m.initial_sent}</strong><small>initial emails</small></div>
        <div className="cd-stat cd-stat-replied"><span>Replied</span><strong>{m.replied}</strong><small>{m.reply_rate}% reply rate</small></div>
        <div className="cd-stat cd-stat-follow"><span>Follow-ups</span><strong>{m.followed_up}</strong><small>sent so far</small></div>
        <div className="cd-stat cd-stat-bounce"><span>Bounced</span><strong>{m.bounced}</strong><small>{m.failed ? `${m.failed} failed` : 'delivery failures'}</small></div>
      </div>

      <div className="cd-grid">
        <div className="cd-main">
          <div className="section-title-row">
            <div>
              <h2>Emails ({campaign.emails.length})</h2>
              <p>Each person gets a personal note grounded in the same resume facts.</p>
            </div>
            <div className="cd-list-tools">
              {editableAll ? (
                <Button variant="outline" size="sm" icon={Sparkles} onClick={() => setModal('regenerate')}>Regenerate drafts</Button>
              ) : null}
              <button type="button" className="text-link" onClick={() => {
                const pendingIds = visibleEmails.map((e) => e.id);
                const allOpen = pendingIds.length > 0 && pendingIds.every((eid) => expanded.has(eid));
                setExpanded(allOpen ? new Set() : new Set(pendingIds));
              }}>
                {visibleEmails.length > 0 && visibleEmails.every((e) => expanded.has(e.id)) ? 'Collapse all' : 'Expand all'}
              </button>
            </div>
          </div>

          {campaign.emails.length > 0 ? (
            <div className="filter-tabs email-filter-tabs" role="tablist" aria-label="Email filters">
              {nonEmptyFilters.map((t) => (
                <button key={t.id} type="button" role="tab" aria-selected={filter === t.id} className={`filter-tab ${filter === t.id ? 'active' : ''}`} onClick={() => setFilter(t.id)}>
                  {t.label} <i>{t.count}</i>
                </button>
              ))}
            </div>
          ) : null}

          {visibleEmails.length === 0 ? (
            <Card><EmptyState icon={Mail} title={campaign.emails.length ? 'No emails in this view' : 'No emails in this campaign'} text={campaign.emails.length ? 'Pick another filter to see the rest.' : 'This campaign has no emails left.'} action={campaign.emails.length ? <Button variant="outline" onClick={() => setFilter('all')}>Show all emails</Button> : null} /></Card>
          ) : (
            <div className="email-list">
              {visibleEmails.map((email) => (
                <EmailCard
                  key={email.id}
                  email={email}
                  campaign={campaign}
                  expanded={expanded.has(email.id)}
                  onToggle={() => openEmail(email)}
                  onUpdated={updateEmail}
                />
              ))}
            </div>
          )}
        </div>

        <aside className="cd-side">
          <Card className="cd-schedule-card">
            <h3><CalendarClock size={17} /> Schedule & guardrails</h3>
            <dl className="cd-facts">
              <div><dt>Mode</dt><dd>{campaign.mode === 'live' ? `Live via Gmail${emailAddress ? ` (${emailAddress})` : ''}` : 'Dry run (simulated)'}</dd></div>
              <div><dt>Daily limit</dt><dd>{campaign.daily_limit} per day, follow-ups included</dd></div>
              <div><dt>Send window</dt><dd>{campaign.window_start}–{campaign.window_end} · {campaign.timezone} ({timezoneLabel(campaign.timezone)})</dd></div>
              <div><dt>Follow-ups</dt><dd>{campaign.followup_days.length ? `Day${campaign.followup_days.length === 1 ? '' : 's'} ${campaign.followup_days.join(', ')} after initial send` : 'None'}</dd></div>
              <div><dt>Tone</dt><dd style={{ textTransform: 'capitalize' }}>{campaign.tone}</dd></div>
              <div><dt>From name</dt><dd>{campaign.from_name || '—'}</dd></div>
              <div><dt>Opt-out line</dt><dd>{campaign.include_opt_out ? 'Included' : 'Not included'}</dd></div>
              <div><dt>Inferred emails</dt><dd>{campaign.confirm_inferred ? 'Allowed (you opted in)' : 'Excluded'}</dd></div>
              <div><dt>Next activity</dt><dd>{campaign.next_activity_at ? formatDateTime(campaign.next_activity_at) : '—'}</dd></div>
            </dl>
            <div className="cd-schedule-actions">
              {isDraft ? <Button variant="outline" size="sm" icon={Pencil} onClick={() => setModal('settings')}>Edit settings</Button> : null}
              {running ? (
                <>
                  <Button variant="outline" size="sm" icon={Settings2} onClick={() => setModal('settings')}>Edit limits</Button>
                  <Button variant="outline" size="sm" icon={CalendarClock} onClick={() => setModal('reschedule')}>Reschedule</Button>
                </>
              ) : null}
              {emailConnected ? (
                <Button variant="outline" size="sm" icon={Send} onClick={() => setModal('test')}>Send test</Button>
              ) : (
                <Link to="/settings" className="text-link"><MailCheck size={14} /> Connect Gmail for live sending</Link>
              )}
            </div>
          </Card>

          <Card className="cd-safety-card">
            <h3><ShieldCheck size={17} /> What happens automatically</h3>
            <ul className="check-list check-list-sm">
              <li><Check size={14} /><span>Emails go out only inside your send window, spread evenly up to the daily limit.</span></li>
              <li><Check size={14} /><span>Knock checks your Gmail inbox for replies and stops follow-ups to anyone who responds.</span></li>
              <li><Check size={14} /><span>Auto-replies (out of office) don’t count as real replies and don’t stop the sequence.</span></li>
              <li><Check size={14} /><span>Bounces and “no” / unsubscribe replies are added to your do-not-contact list.</span></li>
            </ul>
            <Link to="/inbox" className="text-link">Open inbox <ArrowLeft size={13} style={{ transform: 'rotate(180deg)' }} /></Link>
          </Card>

          {running ? (
            <Card className="cd-danger-card">
              <h3>Stop this campaign</h3>
              <p>Cancelling stops all unsent emails and pending follow-ups. Emails already sent stay as they are.</p>
              <Button variant="danger" size="sm" icon={Ban} onClick={() => setModal('cancel')}>Cancel campaign</Button>
            </Card>
          ) : null}
          {isDraft ? (
            <Card className="cd-danger-card">
              <h3>Delete draft</h3>
              <p>Removes this campaign and its {campaign.emails.length} draft email{campaign.emails.length === 1 ? '' : 's'} permanently.</p>
              <Button variant="danger" size="sm" icon={Trash2} onClick={() => setModal('delete')}>Delete campaign</Button>
            </Card>
          ) : null}
        </aside>
      </div>

      <LaunchModal open={modal === 'launch'} onClose={() => setModal(null)} campaign={campaign} emailConnected={emailConnected} emailAddress={emailAddress} onLaunch={launch} />
      <SettingsModal open={modal === 'settings'} onClose={() => setModal(null)} campaign={campaign} emailConnected={emailConnected} onSave={patchCampaign} />
      <RescheduleModal open={modal === 'reschedule'} onClose={() => setModal(null)} campaign={campaign} onConfirm={reschedule} />
      <TestSendModal open={modal === 'test'} onClose={() => setModal(null)} campaign={campaign} />
      <ConfirmDialog
        open={modal === 'cancel'}
        title={`Cancel “${campaign.name}”?`}
        text="Unsent emails and pending follow-ups stop immediately. This cannot be undone — you would need to create a new campaign to reach these people again."
        confirmLabel="Cancel campaign"
        danger
        loading={controlBusy === 'cancel'}
        onConfirm={cancel}
        onClose={() => setModal(null)}
      />
      <ConfirmDialog
        open={modal === 'delete'}
        title={`Delete “${campaign.name}”?`}
        text="This permanently removes the campaign and all of its drafts, schedule and history."
        confirmLabel="Delete campaign"
        danger
        loading={controlBusy === 'delete'}
        onConfirm={remove}
        onClose={() => setModal(null)}
      />
      <Modal
        open={modal === 'regenerate'}
        onClose={() => setModal(null)}
        title="Regenerate draft emails"
        subtitle="Rewrites every unsent email and its follow-up with a fresh angle. Your manual edits to those drafts will be replaced."
        size="sm"
        footer={<><Button variant="ghost" onClick={() => setModal(null)} disabled={controlBusy === 'regenAll'}>Cancel</Button><Button onClick={regenerateAll} loading={controlBusy === 'regenAll'} icon={Sparkles}>Regenerate drafts</Button></>}
      >
        <div className="form-stack">
          <div className="field">
            <span className="field-label">Tone for the new drafts</span>
            <div className="tone-grid">
              {[
                { id: 'warm', label: 'Warm', desc: 'Friendly and human.' },
                { id: 'direct', label: 'Direct', desc: 'Short and confident.' },
                { id: 'formal', label: 'Formal', desc: 'Traditional phrasing.' },
              ].map((t) => (
                <button key={t.id} type="button" className={`tone-card ${regenTone === t.id ? 'tone-card-on' : ''}`} onClick={() => setRegenTone(t.id)} aria-pressed={regenTone === t.id}>
                  <span className="tone-card-top"><Heart size={15} /><strong>{t.label}</strong>{regenTone === t.id ? <CheckCircle2 size={16} /> : null}</span>
                  <small>{t.desc}</small>
                </button>
              ))}
            </div>
          </div>
          <div className="info-tile"><Info size={17} /><p>Already sent, replied or bounced emails are left untouched.</p></div>
        </div>
      </Modal>
    </div>
  );
}
