import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Briefcase, Check, CheckCircle2, Clock3, Eye, Heart,
  Info, Mail, MailCheck, Send, ShieldCheck, Sparkles, Users, Wand2, X, XCircle, Zap,
} from 'lucide-react';
import {
  api, emailTypeMeta, localTimezone, statusLabel, timezoneLabel, timezoneList,
} from '../api.js';
import { Avatar, Button, Card, EmptyState, Field, Spinner, useToast } from '../components/ui.jsx';

const TONES = [
  { id: 'warm', label: 'Warm', desc: 'Friendly, human, lightly conversational.' },
  { id: 'direct', label: 'Direct', desc: 'Short and confident. Gets to the point.' },
  { id: 'formal', label: 'Formal', desc: 'Traditional phrasing for conservative teams.' },
];

function parseFollowupInput(value) {
  const nums = String(value || '').split(/[^0-9]+/).map((s) => Number.parseInt(s, 10)).filter((n) => Number.isFinite(n) && n >= 1 && n <= 30);
  return [...new Set(nums)].sort((a, b) => a - b).slice(0, 4);
}

export default function CampaignNew() {
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const paramIds = useMemo(() => {
    const raw = searchParams.get('contacts') || '';
    return [...new Set(raw.split(',').map((n) => Number.parseInt(n, 10)).filter((n) => Number.isFinite(n) && n > 0))];
  }, [searchParams]);

  const [contacts, setContacts] = useState(null);
  const [selectedIds, setSelectedIds] = useState(() => new Set(paramIds));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [profile, setProfile] = useState(null);
  const [emailConnected, setEmailConnected] = useState(false);
  const [emailAddress, setEmailAddress] = useState('');
  const [step, setStep] = useState(paramIds.length ? 'setup' : 'pick');
  const [leadFilter, setLeadFilter] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [skipped, setSkipped] = useState([]);

  const [form, setForm] = useState({
    name: '',
    tone: 'warm',
    daily_limit: 20,
    window_start: '09:00',
    window_end: '17:00',
    timezone: localTimezone(),
    followupText: '3, 7',
    include_opt_out: true,
    from_name: '',
    include_inferred: false,
    mode: 'dry',
  });


  useEffect(() => {
    let alive = true;
    Promise.all([
      api('/api/contacts?filter=all').then((d) => d.contacts || []),
      api('/api/profile').catch(() => ({ profile: null })),
      api('/api/dashboard').catch(() => null),
    ]).then(([cs, prof, dash]) => {
      if (!alive) return;
      setContacts(cs);
      const p = prof.profile || null;
      setProfile(p);
      setEmailConnected(Boolean(dash?.email_connected));
      setEmailAddress(dash?.email_address || '');
      const role = p?.targets?.role || 'Outreach';
      const d = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      setForm((f) => ({
        ...f,
        name: f.name || `${role} outreach — ${d}`,
        tone: ['warm', 'direct', 'formal'].includes(p?.targets?.tone) ? p.targets.tone : 'warm',
        from_name: p?.name || '',
      }));
    }).catch((e) => { if (alive) setError(e.message); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const selectedContacts = useMemo(() => (contacts || []).filter((c) => selectedIds.has(c.id) && c.email), [contacts, selectedIds]);
  const selectedInferred = selectedContacts.filter((c) => c.email_type === 'pattern');
  const sendableCount = (contacts || []).filter((c) => c.email).length;

  function toggleContact(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function goToSetup() {
    const ids = [...selectedIds].filter((id) => (contacts || []).some((c) => c.id === id && c.email));
    if (!ids.length) {
      toast('Select at least one lead with an email address.', 'error');
      return;
    }
    const next = new URLSearchParams(searchParams);
    next.set('contacts', ids.join(','));
    setSearchParams(next, { replace: true });
    setSubmitError('');
    setStep('setup');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function goToPick() {
    setSubmitError('');
    setSkipped([]);
    const next = new URLSearchParams(searchParams);
    next.delete('contacts');
    setSearchParams(next, { replace: true });
    setStep('pick');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function submit() {
    if (!selectedContacts.length) { setSubmitError('No eligible leads selected.'); return; }
    if (!form.name.trim()) { setSubmitError('Give the campaign a name.'); return; }
    const followup_days = parseFollowupInput(form.followupText);
    if (form.followupText.trim() && followup_days.length === 0) {
      setSubmitError('Follow-up days should be numbers between 1 and 30, for example “3, 7”. Leave the field empty for no follow-ups.');
      return;
    }
    if (form.window_end <= form.window_start) {
      setSubmitError('The send window’s end time must be after its start time.');
      return;
    }
    setSubmitting(true);
    setSubmitError('');
    try {
      const payload = {
        name: form.name.trim(),
        contact_ids: selectedContacts.map((c) => c.id),
        tone: form.tone,
        daily_limit: Number(form.daily_limit) || 20,
        window_start: form.window_start,
        window_end: form.window_end,
        timezone: form.timezone,
        followup_days,
        include_opt_out: form.include_opt_out,
        include_inferred: form.include_inferred,
        from_name: form.from_name,
        mode: form.mode,
      };
      const data = await api('/api/campaigns', { method: 'POST', body: payload });
      const c = data.campaign;
      const skippedList = data.skipped || [];
      toast(`Drafted ${c.emails.length} email${c.emails.length === 1 ? '' : 's'}${skippedList.length ? ` · ${skippedList.length} skipped` : ''}.`, skippedList.length ? 'info' : 'success');
      navigate(`/campaigns/${c.id}`, { state: { skipped: skippedList } });
    } catch (e) {
      setSubmitError(e.message);
      if (Array.isArray(e.details?.skipped)) setSkipped(e.details.skipped);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return <div className="page"><Spinner label="Preparing your campaign…" /></div>;
  }
  if (error) {
    return <div className="page"><EmptyState icon={XCircle} title="Couldn’t start a campaign" text={error} action={<Button onClick={() => navigate('/leads')}>Back to leads</Button>} /></div>;
  }
  if (!contacts || contacts.length === 0) {
    return (
      <div className="page">
        <div className="detail-top"><Link to="/campaigns" className="back-link"><ArrowLeft size={16} /> Campaigns</Link></div>
        <Card>
          <EmptyState
            icon={Users}
            title="You need a few leads first"
            text="Find hiring contacts on a job’s page, then come back to draft a campaign."
            action={<Button icon={Briefcase} onClick={() => navigate('/jobs')}>Find jobs & contacts</Button>}
          />
        </Card>
      </div>
    );
  }

  if (step === 'pick') {
    const q = leadFilter.trim().toLowerCase();
    const filtered = contacts.filter((c) => !q || `${c.name} ${c.title} ${c.company} ${c.email || ''} ${c.job?.title || ''} ${c.job?.company || ''}`.toLowerCase().includes(q));
    const validSelected = contacts.filter((c) => selectedIds.has(c.id) && c.email);
    return (
      <div className={`page campaign-new-page ${validSelected.length ? 'has-selection-bar' : ''}`}>
        <div className="detail-top"><Link to="/campaigns" className="back-link"><ArrowLeft size={16} /> Campaigns</Link></div>
        <div className="page-header">
          <div className="page-header-copy">
            <div className="eyebrow">New campaign · step 1 of 2</div>
            <h1>Which leads should we write to?</h1>
            <p>Pick the people you want to contact. Each gets their own email, grounded in their role and your resume.</p>
          </div>
        </div>

        <Card className="pick-card">
          <div className="pick-toolbar">
            <label className="search-box search-box-inline">
              <Users size={16} />
              <input type="search" value={leadFilter} onChange={(e) => setLeadFilter(e.target.value)} placeholder="Filter leads…" aria-label="Filter leads" />
            </label>
            <div className="pick-toolbar-actions">
              <button type="button" className="text-link" onClick={() => setSelectedIds(new Set(contacts.filter((c) => c.email && c.email_type !== 'pattern').map((c) => c.id)))}>Select all sendable</button>
              <button type="button" className="text-link" onClick={() => setSelectedIds(new Set())}>Clear</button>
            </div>
          </div>
          {filtered.length === 0 ? (
            <EmptyState icon={Users} title="No leads match that filter" text="Try a different word." />
          ) : (
            <div className="pick-list">
              {filtered.map((c) => {
                const meta = emailTypeMeta(c.email_type);
                const on = selectedIds.has(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    disabled={!c.email}
                    className={`pick-row ${on ? 'on' : ''} ${!c.email ? 'disabled' : ''}`}
                    onClick={() => toggleContact(c.id)}
                    aria-pressed={on}
                  >
                    <span className={`checkbox-btn ${on ? 'checked' : ''}`}>{on ? <Check size={14} /> : null}</span>
                    <Avatar name={c.name} size="sm" />
                    <span className="pick-main">
                      <strong>{c.name}</strong>
                      <small>{c.title}{c.company ? ` · ${c.company}` : ''}</small>
                    </span>
                    <span className="pick-job">
                      {c.job ? <><strong>{c.job.title}</strong><small>{c.job.company}</small></> : <small>Job removed</small>}
                    </span>
                    <span className="pick-email">
                      {c.email ? (
                        <>
                          <span className="contact-email">{c.email}</span>
                          <span className={`badge badge-${meta.tone}`}>{meta.label}</span>
                        </>
                      ) : <span className="contact-no-email"><Mail size={13} /> No email</span>}
                    </span>
                    <span className="pick-score"><strong>{c.score}</strong><small>rel.</small></span>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        {validSelected.length > 0 ? (
          <div className="selection-bar">
            <div className="selection-bar-info">
              <span className="selection-count">{validSelected.length}</span>
              <div>
                <strong>{validSelected.length} lead{validSelected.length === 1 ? '' : 's'} selected</strong>
                <span>{validSelected.filter((c) => c.email_type === 'pattern').length > 0 ? `${validSelected.filter((c) => c.email_type === 'pattern').length} inferred pattern address${validSelected.filter((c) => c.email_type === 'pattern').length === 1 ? '' : 'es'} — confirm in the next step.` : 'Next: campaign settings and tone.'}</span>
              </div>
            </div>
            <div className="selection-bar-actions">
              <Button variant="primary" icon={ArrowRight} onClick={goToSetup}>Continue to setup</Button>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  // step === 'setup'
  return (
    <div className="page campaign-new-page">
      <div className="detail-top">
        <Link to="/campaigns" className="back-link"><ArrowLeft size={16} /> Campaigns</Link>
      </div>
      <div className="page-header">
        <div className="page-header-copy">
          <div className="eyebrow">New campaign · step 2 of 2</div>
          <h1>Set the rhythm. Knock writes the notes.</h1>
          <p>These settings control how many emails go out, when, and how follow-ups behave. Nothing is sent until you review and launch.</p>
        </div>
      </div>

      <div className="campaign-new-grid">
        <div className="campaign-new-main">
          <Card className="form-card">
            <div className="card-section">
              <div className="card-section-head">
                <h2><Users size={17} /> Leads ({selectedContacts.length})</h2>
                <button type="button" className="text-link" onClick={goToPick}>Change leads</button>
              </div>
              <div className="selected-chips">
                {selectedContacts.map((c) => {
                  const meta = emailTypeMeta(c.email_type);
                  return (
                    <span key={c.id} className={`selected-chip ${c.email_type === 'pattern' ? 'selected-chip-inferred' : ''}`}>
                      <Avatar name={c.name} size="xs" />
                      <span>
                        <strong>{c.name}</strong>
                        <small>{c.email}</small>
                      </span>
                      <i className={`badge badge-${meta.tone}`}>{meta.label}</i>
                    </span>
                  );
                })}
              </div>
              {selectedInferred.length > 0 ? (
                <label className={`optin-box ${form.include_inferred ? 'on' : ''}`}>
                  <input type="checkbox" checked={form.include_inferred} onChange={(e) => set('include_inferred', e.target.checked)} />
                  <span>
                    <strong><Wand2 size={14} /> Include {selectedInferred.length} pattern-inferred address{selectedInferred.length === 1 ? '' : 'es'}</strong>
                    <small>
                      These addresses were not published for those people — they were inferred from the company’s public email pattern.
                      {form.include_inferred ? ' They will be included and clearly badged in the review.' : ' They will be skipped unless you tick this box.'}
                    </small>
                  </span>
                </label>
              ) : null}
            </div>

            <div className="card-section">
              <div className="card-section-head"><h2><Sparkles size={17} /> Voice</h2></div>
              <div className="form-grid two">
                <Field label="Campaign name">
                  <input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Data Analyst outreach" maxLength={80} />
                </Field>
                <Field label="Send from name" hint="Shown as the sender name in inboxes.">
                  <input className="input" value={form.from_name} onChange={(e) => set('from_name', e.target.value)} placeholder={profile?.name || 'Your name'} maxLength={80} />
                </Field>
              </div>
              <div className="field">
                <span className="field-label">Tone</span>
                <div className="tone-grid">
                  {TONES.map((t) => (
                    <button key={t.id} type="button" className={`tone-card ${form.tone === t.id ? 'tone-card-on' : ''}`} onClick={() => set('tone', t.id)} aria-pressed={form.tone === t.id}>
                      <span className="tone-card-top"><Heart size={16} /><strong>{t.label}</strong>{form.tone === t.id ? <CheckCircle2 size={17} /> : null}</span>
                      <small>{t.desc}</small>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="card-section">
              <div className="card-section-head"><h2><Clock3 size={17} /> Rhythm & limits</h2></div>
              <div className="form-grid three">
                <Field label="Daily limit" hint="Per day, including follow-ups.">
                  <input className="input" type="number" min="1" max="100" value={form.daily_limit} onChange={(e) => set('daily_limit', e.target.value)} />
                </Field>
                <Field label="Send window starts">
                  <input className="input" type="time" value={form.window_start} onChange={(e) => set('window_start', e.target.value)} />
                </Field>
                <Field label="Send window ends">
                  <input className="input" type="time" value={form.window_end} onChange={(e) => set('window_end', e.target.value)} />
                </Field>
              </div>
              <div className="form-grid two">
                <Field label="Timezone" hint="The window and follow-up days follow this timezone.">
                  <select className="input select" value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
                    {[...new Set([form.timezone, localTimezone(), ...timezoneList()])].map((tz) => (
                      <option key={tz} value={tz}>{tz} ({timezoneLabel(tz)})</option>
                    ))}
                  </select>
                </Field>
                <Field label="Follow-up days" hint="Days after the initial email. Up to 4 follow-ups. Leave empty for none.">
                  <input className="input" value={form.followupText} onChange={(e) => set('followupText', e.target.value)} placeholder="3, 7" />
                </Field>
              </div>
              <div className="schedule-hint">
                <Info size={15} />
                <span>
                  {selectedContacts.length} email{selectedContacts.length === 1 ? '' : 's'} will be spread across {Math.ceil(selectedContacts.length / Math.max(1, Number(form.daily_limit) || 20))} day{Math.ceil(selectedContacts.length / Math.max(1, Number(form.daily_limit) || 20)) === 1 ? '' : 's'} between {form.window_start} and {form.window_end} ({form.timezone}), up to {Math.max(1, Number(form.daily_limit) || 20)} per day.
                  {parseFollowupInput(form.followupText).length ? ` Follow-ups go out ${parseFollowupInput(form.followupText).join(' and ')} day${parseFollowupInput(form.followupText).length === 1 ? '' : 's'} after the initial email if there’s no reply.` : ' No follow-ups will be sent.'}
                </span>
              </div>
            </div>

            <div className="card-section">
              <div className="card-section-head"><h2><ShieldCheck size={17} /> Guardrails</h2></div>
              <label className="check-inline">
                <input type="checkbox" checked={form.include_opt_out} onChange={(e) => set('include_opt_out', e.target.checked)} />
                <span><strong>Include a polite opt-out line</strong> — “If you’d rather not hear from me, just reply ‘no’ and I’ll close the loop.”</span>
              </label>
              <p className="field-hint guardrail-note">Replies that say no, “unsubscribe”, or similar are suppressed automatically. Bounces are suppressed too. This happens regardless of the opt-out line.</p>
            </div>

            <div className="card-section">
              <div className="card-section-head"><h2><Send size={17} /> Sending mode</h2></div>
              <div className="mode-grid">
                <button type="button" className={`mode-card ${form.mode === 'dry' ? 'on' : ''}`} onClick={() => set('mode', 'dry')} aria-pressed={form.mode === 'dry'}>
                  <span className="mode-card-icon"><Eye size={19} /></span>
                  <strong>Dry run <span className="badge badge-muted">Recommended first</span></strong>
                  <small>Knock generates and schedules everything, and simulates each send. Nothing leaves your computer. Great for checking timing and drafts.</small>
                </button>
                <button
                  type="button"
                  className={`mode-card ${form.mode === 'live' ? 'on' : ''} ${!emailConnected ? 'disabled' : ''}`}
                  onClick={() => emailConnected && set('mode', 'live')}
                  aria-pressed={form.mode === 'live'}
                  disabled={!emailConnected}
                >
                  <span className="mode-card-icon"><MailCheck size={19} /></span>
                  <strong>Live via Gmail {!emailConnected ? <span className="badge badge-amber">Connect first</span> : <span className="badge badge-green">Connected</span>}</strong>
                  <small>
                    {emailConnected
                      ? `Sends from ${emailAddress || 'your connected Gmail'} via SMTP and checks replies over IMAP. Nothing sends until you launch.`
                      : 'Connect and verify your Gmail App Password in Settings to enable live sending. Until then, use dry run.'}
                  </small>
                </button>
              </div>
              {!emailConnected ? (
                <button type="button" className="text-link" onClick={() => navigate('/settings')}>Open email settings <ArrowRight size={14} /></button>
              ) : null}
            </div>

            {submitError ? (
              <div className="alert alert-error" role="alert">
                <XCircle size={17} />
                <div>
                  <strong>{submitError}</strong>
                  {skipped.length ? (
                    <ul className="error-list">{skipped.slice(0, 6).map((s, i) => <li key={i}>{s.name || `Contact #${s.id}`}: {s.reason}</li>)}</ul>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="form-actions">
              <button type="button" className="btn btn-ghost" onClick={goToPick} disabled={submitting}><ArrowLeft size={16} /> Back to leads</button>
              <div className="form-actions-right">
                <button type="button" className="btn btn-primary btn-lg" onClick={submit} disabled={submitting || !selectedContacts.length}>
                  {submitting ? <><span className="spin-ring" /> Writing {selectedContacts.filter((c) => form.include_inferred || c.email_type !== 'pattern').length || selectedContacts.length} email{(selectedContacts.length) === 1 ? '' : 's'}…</> : <><Sparkles size={18} /> Generate draft emails</>}
                </button>
              </div>
            </div>
            <p className="form-footnote">Nothing sends yet. You’ll review every draft, its reply score and schedule on the next screen before launching.</p>
          </Card>
        </div>

        <aside className="campaign-new-side">
          <Card className="rules-card">
            <h3><Sparkles size={17} /> What Knock writes</h3>
            <ul className="check-list">
              <li><Check size={15} /><span><strong>Under 120 words</strong> including greeting and sign-off.</span></li>
              <li><Check size={15} /><span><strong>Opens with why</strong> this company and role stood out.</span></li>
              <li><Check size={15} /><span><strong>One or two real results</strong> pulled only from your resume.</span></li>
              <li><Check size={15} /><span><strong>One easy ask</strong> — a 15-minute chat, or a pointer to the right person.</span></li>
              <li><Check size={15} /><span><strong>Scored out of 10</strong> with concrete fixes for anything weak.</span></li>
            </ul>
            <div className="rules-engine">
              {profile?.name ? <span><Zap size={14} /> Grounded in {profile.name}’s profile</span> : <span><Zap size={14} /> Tip: finish your profile first</span>}
              <span><ShieldCheck size={14} /> No invented employers, numbers or degrees</span>
            </div>
          </Card>
          {!profile?.name ? (
            <div className="alert alert-info">
              <AlertTriangle size={17} />
              <div>
                <strong>Your profile is incomplete.</strong>
                <span>Knock needs your name and achievements to ground the emails.</span>
                <Link to="/profile" className="text-link">Complete profile <ArrowRight size={13} /></Link>
              </div>
            </div>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
