import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle, ArrowRight, BadgeCheck, Building2, Check, CheckCircle2, CircleDollarSign, Clock3,
  Eye, EyeOff, Globe, HelpCircle, Inbox, KeyRound, Link2, Lock, Mail, MailCheck, Minus, Plus,
  RefreshCw, Save, Send, Server, ShieldCheck, Sparkles, Trash2, Unplug, Wand2, XCircle, Zap,
} from 'lucide-react';
import { api } from '../api.js';
import { Button, Card, ConfirmDialog, Field, Spinner, useToast } from '../components/ui.jsx';

const PROVIDER_LABEL = { auto: 'Auto-detect', greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby' };

export default function SettingsPage() {
  const toast = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const [settings, setSettings] = useState(null);
  const [profileName, setProfileName] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [emailForm, setEmailForm] = useState({ email: '', appPassword: '', fromName: '', smtpHost: 'smtp.gmail.com', smtpPort: 465, imapHost: 'imap.gmail.com', imapPort: 993 });
  const [emailBusy, setEmailBusy] = useState('');
  const [emailError, setEmailError] = useState('');
  const [testTo, setTestTo] = useState('');
  const [testResult, setTestResult] = useState(null);
  const [aiForm, setAiForm] = useState({ provider: 'local', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', apiKey: '' });
  const [aiBusy, setAiBusy] = useState('');
  const [aiError, setAiError] = useState('');
  const [aiTestResult, setAiTestResult] = useState(null);
  const [cap, setCap] = useState(40);
  const [capBusy, setCapBusy] = useState(false);
  const [watchlist, setWatchlist] = useState([]);
  const [watchDirty, setWatchDirty] = useState(false);
  const [watchBusy, setWatchBusy] = useState(false);
  const [newWatch, setNewWatch] = useState({ name: '', domain: '', provider: 'auto', token: '' });
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [inboxBusy, setInboxBusy] = useState(false);
  const watchRef = useRef(null);

  function applySettings(s) {
    setSettings(s);
    setAiForm((f) => ({ ...f, provider: s.ai.provider || 'local', baseUrl: s.ai.baseUrl || 'http://127.0.0.1:11434/v1', model: s.ai.model || 'llama3.2', apiKey: '' }));
    setCap(s.sending?.accountDailyCap || 40);
    setWatchlist(Array.isArray(s.watchlist) ? s.watchlist : []);
    setWatchDirty(false);
    setEmailForm((f) => ({
      ...f,
      email: s.email.email || '',
      fromName: s.email.fromName || profileName || '',
      smtpHost: s.email.smtpHost || 'smtp.gmail.com',
      smtpPort: s.email.smtpPort || 465,
      imapHost: s.email.imapHost || 'imap.gmail.com',
      imapPort: s.email.imapPort || 993,
      appPassword: '',
    }));
  }

  useEffect(() => {
    let alive = true;
    api('/api/settings').then((data) => {
      if (!alive) return;
      setProfileName(data.profileName || '');
      applySettings(data.settings);
      if (data.profileName && !data.settings.email.fromName) setEmailForm((f) => ({ ...f, fromName: data.profileName }));
    }).catch((e) => { if (alive) setError(e.message); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!loading && location.hash === '#watchlist' && watchRef.current) {
      watchRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [loading, location.hash]);

  async function patchSettings(body, successMessage) {
    const data = await api('/api/settings', { method: 'PATCH', body });
    applySettings(data.settings);
    if (successMessage) toast(successMessage, 'success');
    return data.settings;
  }

  // ----- Email connection -------------------------------------------------

  async function connectEmail() {
    setEmailError('');
    const email = emailForm.email.trim().toLowerCase();
    const appPassword = emailForm.appPassword.replace(/\s+/g, '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setEmailError('Enter your full Gmail address.'); return; }
    if (!appPassword) { setEmailError('Paste the 16-character Google App Password — not your normal Gmail password.'); return; }
    setEmailBusy('connect');
    try {
      await api('/api/email/connect', {
        method: 'POST',
        body: {
          email, appPassword,
          fromName: emailForm.fromName.trim(),
          smtpHost: emailForm.smtpHost.trim() || 'smtp.gmail.com', smtpPort: Number(emailForm.smtpPort) || 465,
          imapHost: emailForm.imapHost.trim() || 'imap.gmail.com', imapPort: Number(emailForm.imapPort) || 993,
        },
      });
      const fresh = await api('/api/settings');
      applySettings(fresh.settings);
      setTestTo(email);
      setEmailError('');
      toast('Gmail connected and SMTP login verified.', 'success');
    } catch (e) {
      setEmailError(e.message);
    } finally { setEmailBusy(''); }
  }

  async function sendTest() {
    setEmailBusy('test'); setTestResult(null); setEmailError('');
    try {
      const res = await api('/api/email/test', { method: 'POST', body: { to: testTo.trim() || undefined } });
      setTestResult({ ok: true, to: res.to });
      toast(`Test email sent to ${res.to}.`, 'success');
    } catch (e) {
      setEmailError(e.message);
    } finally { setEmailBusy(''); }
  }

  async function pollInbox() {
    setEmailBusy('poll');
    try {
      const res = await api('/api/inbox/poll', { method: 'POST' });
      toast(`Inbox checked: ${res.scanned || 0} scanned, ${res.replies || 0} new repl${res.replies === 1 ? 'y' : 'ies'}, ${res.bounces || 0} bounce${res.bounces === 1 ? '' : 's'}.`, 'info');
      const fresh = await api('/api/settings');
      applySettings(fresh.settings);
    } catch (e) {
      toast(e.message, 'error');
    } finally { setEmailBusy(''); }
  }

  async function disconnectEmail() {
    setEmailBusy('disconnect');
    try {
      await api('/api/email/disconnect', { method: 'POST' });
      const fresh = await api('/api/settings');
      applySettings(fresh.settings);
      setDisconnectOpen(false);
      setTestResult(null);
      toast('Gmail disconnected and the stored App Password was removed.', 'info');
    } catch (e) {
      toast(e.message, 'error');
    } finally { setEmailBusy(''); }
  }

  // ----- AI writer --------------------------------------------------------

  async function saveAi(clearKey = false) {
    setAiBusy('save'); setAiError(''); setAiTestResult(null);
    try {
      const body = { ai: { provider: aiForm.provider, baseUrl: aiForm.baseUrl.trim(), model: aiForm.model.trim() } };
      if (aiForm.apiKey.trim()) body.ai.apiKey = aiForm.apiKey.trim();
      if (clearKey) body.ai.clearApiKey = true;
      await patchSettings(body, 'Writer settings saved.');
      setAiForm((f) => ({ ...f, apiKey: '' }));
    } catch (e) {
      setAiError(e.message);
    } finally { setAiBusy(''); }
  }

  async function testAi() {
    setAiBusy('test'); setAiError(''); setAiTestResult(null);
    try {
      if (aiForm.provider !== 'local') {
        // Save first so the test uses what is on screen.
        const body = { ai: { provider: aiForm.provider, baseUrl: aiForm.baseUrl.trim(), model: aiForm.model.trim() } };
        if (aiForm.apiKey.trim()) body.ai.apiKey = aiForm.apiKey.trim();
        await patchSettings(body);
      }
      const res = await api('/api/ai/test', { method: 'POST' });
      setAiTestResult({ ok: true, reply: res.reply });
      toast(aiForm.provider === 'local' ? 'Built-in writer is ready — no setup needed.' : 'AI provider responded.', 'success');
    } catch (e) {
      setAiTestResult({ ok: false, reply: e.message });
    } finally { setAiBusy(''); }
  }

  async function saveCap() {
    setCapBusy(true);
    try {
      await patchSettings({ sending: { accountDailyCap: Number(cap) || 40 } }, 'Account daily cap saved.');
    } catch (e) { toast(e.message, 'error'); } finally { setCapBusy(false); }
  }

  // ----- Watchlist --------------------------------------------------------

  function addWatchEntry() {
    const domain = newWatch.domain.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
    const token = newWatch.token.trim();
    if (!domain && !token) { toast('Add a company website or a job-board token.', 'error'); return; }
    if (watchlist.length >= 40) { toast('You can watch up to 40 companies.', 'error'); return; }
    const entry = {
      name: newWatch.name.trim() || domain || token,
      domain,
      provider: ['auto', 'greenhouse', 'lever', 'ashby'].includes(newWatch.provider) ? newWatch.provider : 'auto',
      token: token.toLowerCase().replace(/[^a-z0-9_-]/g, ''),
    };
    if (watchlist.some((w) => w.domain === entry.domain && w.token === entry.token)) { toast('That company is already on your watchlist.', 'info'); return; }
    setWatchlist((prev) => [...prev, entry]);
    setWatchDirty(true);
    setNewWatch({ name: '', domain: '', provider: 'auto', token: '' });
  }

  function removeWatchEntry(index) {
    setWatchlist((prev) => prev.filter((_, i) => i !== index));
    setWatchDirty(true);
  }

  async function saveWatchlist() {
    setWatchBusy(true);
    try {
      await patchSettings({ watchlist }, 'Watchlist saved. Refresh jobs to pull new roles from these companies.');
      setWatchDirty(false);
    } catch (e) { toast(e.message, 'error'); } finally { setWatchBusy(false); }
  }

  if (loading) return <div className="page"><Spinner label="Loading settings…" /></div>;
  if (error || !settings) {
    return <div className="page"><div className="alert alert-error"><XCircle size={16} /><span>{error || 'Could not load settings.'}</span></div></div>;
  }

  const connected = Boolean(settings.email.connected);
  const savedEmail = settings.email.email || '';
  const ai = settings.ai || {};
  const isLocalAi = aiForm.provider === 'local';

  return (
    <div className="page settings-page">
      <div className="page-header">
        <div className="page-header-copy">
          <div className="eyebrow">Settings</div>
          <h1>Your account, your rules</h1>
          <p>Connect your own Gmail, choose how emails get written, and decide which company job boards Knock keeps an eye on. Everything is stored locally.</p>
        </div>
      </div>

      <div className="settings-grid">
        <div className="settings-main">
          {/* Gmail */}
          <Card className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon settings-icon-purple"><Mail size={20} /></span>
              <div>
                <h2>Gmail sending & reply tracking</h2>
                <p>Sends go out through Gmail SMTP with your App Password. Knock reads your inbox over IMAP to spot replies, bounces and opt-outs.</p>
              </div>
              {connected ? <span className="status-pill status-active"><i className="live-dot" /> Connected</span> : <span className="status-pill status-draft">Not connected</span>}
            </div>

            {emailError ? <div className="alert alert-error"><XCircle size={16} /><span>{emailError}</span></div> : null}

            {connected ? (
              <>
                <div className="email-account-box">
                  <div className="email-account-avatar">{savedEmail.slice(0, 1).toUpperCase()}</div>
                  <div className="email-account-main">
                    <strong>{settings.email.fromName || profileName || 'You'} <span>&lt;{savedEmail}&gt;</span></strong>
                    <small>
                      SMTP {settings.email.smtpHost}:{settings.email.smtpPort} · IMAP {settings.email.imapHost}:{settings.email.imapPort}
                    </small>
                    <div className="email-account-meta">
                      <span><CheckCircle2 size={13} /> Verified {settings.email.lastVerifiedAt ? new Date(settings.email.lastVerifiedAt).toLocaleString() : '—'}</span>
                      <span><Clock3 size={13} /> Inbox last checked {settings.email.lastPollAt ? new Date(settings.email.lastPollAt).toLocaleString() : 'not yet'}</span>
                      <span><Lock size={13} /> App Password encrypted on disk</span>
                    </div>
                  </div>
                </div>

                <div className="test-email-row">
                  <div className="field test-email-field">
                    <span className="field-label">Send a test email to</span>
                    <input className="input" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder={savedEmail} />
                  </div>
                  <Button variant="primary" icon={Send} onClick={sendTest} loading={emailBusy === 'test'}>Send test</Button>
                  <Button variant="outline" icon={Inbox} onClick={pollInbox} loading={emailBusy === 'poll'}>Check inbox now</Button>
                </div>
                {testResult?.ok ? <p className="settings-ok"><CheckCircle2 size={15} /> Test message sent to {testResult.to}. Check that inbox (and spam) to confirm delivery.</p> : null}

                <div className="settings-card-foot">
                  <Button variant="ghost" icon={Unplug} onClick={() => setDisconnectOpen(true)}>Disconnect Gmail</Button>
                  <Link to="/inbox" className="text-link">Open inbox <ArrowRight size={14} /></Link>
                </div>
              </>
            ) : (
              <div className="connect-grid">
                <div className="connect-form">
                  <div className="form-grid two">
                    <Field label="Gmail address *">
                      <input className="input" type="email" value={emailForm.email} onChange={(e) => setEmailForm((f) => ({ ...f, email: e.target.value }))} placeholder="you@gmail.com" autoComplete="email" />
                    </Field>
                    <Field label="Sender name">
                      <input className="input" value={emailForm.fromName} onChange={(e) => setEmailForm((f) => ({ ...f, fromName: e.target.value }))} placeholder={profileName || 'Your name'} />
                    </Field>
                  </div>
                  <Field label="Google App Password *" hint="16 characters, shown in groups of four. Not your normal Gmail password.">
                    <div className="password-wrap">
                      <input
                        className="input"
                        type={showPassword ? 'text' : 'password'}
                        value={emailForm.appPassword}
                        onChange={(e) => setEmailForm((f) => ({ ...f, appPassword: e.target.value }))}
                        placeholder="abcd efgh ijkl mnop"
                        autoComplete="new-password"
                        spellCheck="false"
                      />
                      <button type="button" className="password-eye" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? 'Hide App Password' : 'Show App Password'}>
                        {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                      </button>
                    </div>
                  </Field>
                  <button type="button" className="text-link text-link-quiet" onClick={() => setShowAdvanced((v) => !v)}>
                    {showAdvanced ? 'Hide' : 'Show'} custom SMTP / IMAP settings
                  </button>
                  {showAdvanced ? (
                    <div className="form-grid four">
                      <Field label="SMTP host"><input className="input" value={emailForm.smtpHost} onChange={(e) => setEmailForm((f) => ({ ...f, smtpHost: e.target.value }))} /></Field>
                      <Field label="SMTP port"><input className="input" type="number" value={emailForm.smtpPort} onChange={(e) => setEmailForm((f) => ({ ...f, smtpPort: e.target.value }))} /></Field>
                      <Field label="IMAP host"><input className="input" value={emailForm.imapHost} onChange={(e) => setEmailForm((f) => ({ ...f, imapHost: e.target.value }))} /></Field>
                      <Field label="IMAP port"><input className="input" type="number" value={emailForm.imapPort} onChange={(e) => setEmailForm((f) => ({ ...f, imapPort: e.target.value }))} /></Field>
                    </div>
                  ) : null}
                  <div className="connect-actions">
                    <Button variant="primary" size="lg" icon={MailCheck} onClick={connectEmail} loading={emailBusy === 'connect'}>Connect & verify Gmail</Button>
                    <span className="connect-note"><Lock size={13} /> Knock tests the login before saving. Your password is encrypted at rest and never leaves this computer except to Google.</span>
                  </div>
                </div>

                <aside className="connect-help">
                  <h3><HelpCircle size={16} /> Get a Google App Password</h3>
                  <ol>
                    <li><span>1</span><p>Turn on <strong>2-Step Verification</strong> for your Google Account.</p></li>
                    <li><span>2</span><p>Open <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer noopener" className="text-link">myaccount.google.com/apppasswords <ArrowRight size={12} /></a> and create an app password named “Knock”.</p></li>
                    <li><span>3</span><p>Copy the 16-character password and paste it here. Keep it secret.</p></li>
                  </ol>
                  <div className="connect-free-note"><CircleDollarSign size={16} /><span>Sending through your own Gmail costs nothing extra — no credits, no per-email fee.</span></div>
                </aside>
              </div>
            )}
          </Card>

          {/* AI writer */}
          <Card className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon settings-icon-lemon"><Wand2 size={20} /></span>
              <div>
                <h2>Email writer</h2>
                <p>The built-in writer works offline with zero setup. You can optionally point Knock at a local model (Ollama, LM Studio) or any OpenAI-compatible endpoint you already run.</p>
              </div>
            </div>

            {aiError ? <div className="alert alert-error"><XCircle size={16} /><span>{aiError}</span></div> : null}

            <div className="ai-provider-grid">
              <button type="button" className={`ai-provider ${aiForm.provider === 'local' ? 'on' : ''}`} onClick={() => { setAiForm((f) => ({ ...f, provider: 'local' })); setAiTestResult(null); }} aria-pressed={aiForm.provider === 'local'}>
                <span className="ai-provider-top"><span className="ai-provider-icon"><Sparkles size={18} /></span>{aiForm.provider === 'local' ? <CheckCircle2 size={18} /> : null}</span>
                <strong>Built-in local writer <i className="badge badge-green">Free</i></strong>
                <small>Deterministic, private and instant. Writes from your resume facts and scores every draft. No model, no key, no internet.</small>
              </button>
              <button type="button" className={`ai-provider ${aiForm.provider === 'ollama' ? 'on' : ''}`} onClick={() => { setAiForm((f) => ({ ...f, provider: 'ollama', baseUrl: f.baseUrl || 'http://127.0.0.1:11434/v1', model: f.model || 'llama3.2' })); setAiTestResult(null); }} aria-pressed={aiForm.provider === 'ollama'}>
                <span className="ai-provider-top"><span className="ai-provider-icon"><Zap size={18} /></span>{aiForm.provider === 'ollama' ? <CheckCircle2 size={18} /> : null}</span>
                <strong>Local Ollama model <i className="badge badge-green">Free</i></strong>
                <small>Use a model running on your own machine. Still zero cost, still private. Falls back to the built-in writer if the model is unreachable.</small>
              </button>
              <button type="button" className={`ai-provider ${aiForm.provider === 'openai' ? 'on' : ''}`} onClick={() => { setAiForm((f) => ({ ...f, provider: 'openai', baseUrl: f.baseUrl.startsWith('http://127.0.0.1') ? '' : f.baseUrl })); setAiTestResult(null); }} aria-pressed={aiForm.provider === 'openai'}>
                <span className="ai-provider-top"><span className="ai-provider-icon"><Server size={18} /></span>{aiForm.provider === 'openai' ? <CheckCircle2 size={18} /> : null}</span>
                <strong>OpenAI-compatible endpoint</strong>
                <small>For a self-hosted gateway (vLLM, LiteLLM, LM Studio). Optional — any endpoint that may charge is your choice, not required by Knock.</small>
              </button>
            </div>

            {!isLocalAi ? (
              <div className="ai-config-box">
                <div className="form-grid two">
                  <Field label="Base URL" hint={aiForm.provider === 'ollama' ? 'Default: http://127.0.0.1:11434/v1' : 'e.g. http://localhost:8000/v1'}>
                    <input className="input" value={aiForm.baseUrl} onChange={(e) => setAiForm((f) => ({ ...f, baseUrl: e.target.value }))} placeholder="http://127.0.0.1:11434/v1" />
                  </Field>
                  <Field label="Model" hint="Exact model name the endpoint expects.">
                    <input className="input" value={aiForm.model} onChange={(e) => setAiForm((f) => ({ ...f, model: e.target.value }))} placeholder={aiForm.provider === 'ollama' ? 'llama3.2' : 'your-model-name'} />
                  </Field>
                </div>
                <Field label="API key (optional)" hint={ai.hasApiKey ? 'A key is already stored. Leave blank to keep it.' : 'Not needed for local Ollama. Stored encrypted if provided.'}>
                  <input className="input" type="password" value={aiForm.apiKey} onChange={(e) => setAiForm((f) => ({ ...f, apiKey: e.target.value }))} placeholder={ai.hasApiKey ? '•••••••• stored — leave blank to keep' : 'Leave blank for local models'} autoComplete="new-password" />
                </Field>
                {ai.hasApiKey ? (
                  <button type="button" className="text-link text-link-danger" onClick={() => saveAi(true)} disabled={aiBusy !== ''}>Remove stored API key</button>
                ) : null}
              </div>
            ) : (
              <div className="info-tile">
                <Sparkles size={17} />
                <p>The built-in writer needs nothing. It opens with why the company caught your eye, adds one or two quantified results from your resume, ends with a single easy ask, and keeps every email under 120 words.</p>
              </div>
            )}

            {aiTestResult ? (
              <div className={`alert ${aiTestResult.ok ? 'alert-success' : 'alert-error'}`}>
                {aiTestResult.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
                <span>{aiTestResult.ok ? `Writer check passed: “${aiTestResult.reply}”` : aiTestResult.reply}</span>
              </div>
            ) : null}

            <div className="settings-card-foot">
              <Button variant="outline" icon={aiBusy === 'test' ? undefined : RefreshCw} onClick={testAi} loading={aiBusy === 'test'}>Test writer</Button>
              <Button variant="primary" icon={Save} onClick={() => saveAi(false)} loading={aiBusy === 'save'}>Save writer settings</Button>
            </div>
          </Card>

          {/* Sending cap */}
          <Card className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon settings-icon-mint"><ShieldCheck size={20} /></span>
              <div>
                <h2>Account safety cap</h2>
                <p>A hard ceiling on how many emails Knock can send from your Gmail in one day across all campaigns (including follow-ups). Each campaign also has its own daily limit.</p>
              </div>
            </div>
            <div className="cap-row">
              <div className="stepper">
                <button type="button" onClick={() => setCap((c) => Math.max(1, Number(c) - 5))} aria-label="Decrease by five">−</button>
                <input type="number" min="1" max="500" value={cap} onChange={(e) => setCap(Math.max(1, Math.min(500, Number(e.target.value) || 1)))} aria-label="Account daily cap" />
                <button type="button" onClick={() => setCap((c) => Math.min(500, Number(c) + 5))} aria-label="Increase by five">+</button>
                <span>emails / day</span>
              </div>
              <Button variant="primary" icon={Save} onClick={saveCap} loading={capBusy}>Save cap</Button>
            </div>
            <p className="field-hint">A calm default for a personal Gmail is 20–40 a day. Lower is safer for deliverability.</p>
          </Card>

          {/* Watchlist */}
          <Card className="settings-card" ref={watchRef} id="watchlist">
            <div className="settings-card-head">
              <span className="settings-card-icon settings-icon-sky"><Building2 size={20} /></span>
              <div>
                <h2>Company job-board watchlist</h2>
                <p>Add companies you’d love to work for. On each refresh Knock checks their public Greenhouse, Lever or Ashby job board — no keys needed — and ranks new roles against your profile.</p>
              </div>
              <span className="count-pill">{watchlist.length} / 40</span>
            </div>

            {watchlist.length ? (
              <ul className="watch-list">
                {watchlist.map((w, i) => (
                  <li key={`${w.domain}-${w.token}-${i}`} className="watch-row">
                    <span className="watch-icon"><Building2 size={16} /></span>
                    <div className="watch-main">
                      <strong>{w.name || w.domain || w.token}</strong>
                      <small>
                        {w.domain ? <><Globe size={12} /> {w.domain}</> : null}
                        {w.token ? <> · token <code>{w.token}</code></> : null}
                        {' '}· {PROVIDER_LABEL[w.provider] || 'Auto-detect'}
                      </small>
                    </div>
                    <button type="button" className="icon-btn icon-btn-danger" onClick={() => removeWatchEntry(i)} aria-label={`Remove ${w.name || w.domain}`}><Trash2 size={15} /></button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted-text watch-empty">No companies watched yet. Add one below — for example <code>acme.com</code> or a Greenhouse token like <code>acme</code>.</p>
            )}

            <div className="watch-add">
              <div className="form-grid four">
                <Field label="Company name"><input className="input" value={newWatch.name} onChange={(e) => setNewWatch((w) => ({ ...w, name: e.target.value }))} placeholder="Acme" /></Field>
                <Field label="Website"><input className="input" value={newWatch.domain} onChange={(e) => setNewWatch((w) => ({ ...w, domain: e.target.value }))} placeholder="acme.com" /></Field>
                <Field label="Job board">
                  <select className="input select" value={newWatch.provider} onChange={(e) => setNewWatch((w) => ({ ...w, provider: e.target.value }))}>
                    <option value="auto">Auto-detect</option>
                    <option value="greenhouse">Greenhouse</option>
                    <option value="lever">Lever</option>
                    <option value="ashby">Ashby</option>
                  </select>
                </Field>
                <Field label="Board token (optional)"><input className="input" value={newWatch.token} onChange={(e) => setNewWatch((w) => ({ ...w, token: e.target.value }))} placeholder="acme" /></Field>
              </div>
              <Button variant="outline" icon={Plus} onClick={addWatchEntry}>Add to watchlist</Button>
            </div>

            <div className="settings-card-foot">
              {watchDirty ? <span className="dirty-tag"><i /> Unsaved watchlist changes</span> : <span className="saved-tag"><Check size={13} /> Watchlist is saved</span>}
              <Button variant="primary" icon={Save} onClick={saveWatchlist} loading={watchBusy} disabled={!watchDirty}>Save watchlist</Button>
            </div>
          </Card>
        </div>

        <aside className="settings-side">
          <Card className="zero-cost-card">
            <div className="zero-cost-head"><CircleDollarSign size={20} /><h3>Why this stays free</h3></div>
            <ul className="zero-list">
              <li><BadgeCheck size={15} /><div><strong>Job data</strong><span>Remotive, Arbeitnow, RemoteOK, Jobicy and company boards publish public feeds — no paid key.</span></div></li>
              <li><BadgeCheck size={15} /><div><strong>Contracts & people</strong><span>Knock reads public company pages, respecting robots.txt, with the source saved for every contact.</span></div></li>
              <li><BadgeCheck size={15} /><div><strong>Email writing</strong><span>Built-in local writer by default. Optional local models are free; no paid API is ever required.</span></div></li>
              <li><BadgeCheck size={15} /><div><strong>Sending</strong><span>Your existing Gmail over SMTP/IMAP. No per-email credits or markups.</span></div></li>
              <li><BadgeCheck size={15} /><div><strong>Storage</strong><span>Local SQLite database, encrypted credentials, no cloud bill.</span></div></li>
            </ul>
          </Card>

          <Card className="privacy-card">
            <div className="zero-cost-head"><Lock size={20} /><h3>Privacy & safety</h3></div>
            <p>Your resume, profile, contacts, campaigns and tokens never leave this computer except for the requests Knock must make: job feeds, public company pages, your optional AI endpoint, and Gmail.</p>
            <p>App Password and API keys are encrypted with a local key file before being written to the database. Disconnecting Gmail deletes the stored App Password.</p>
            <p className="privacy-small">Data lives in the <code>knock/data</code> folder. Back it up or delete it like any other file.</p>
          </Card>

          <Card className="settings-links-card">
            <h3>Quick links</h3>
            <Link to="/profile" className="settings-link"><span><Sparkles size={16} /> Profile & proof points</span><ArrowRight size={15} /></Link>
            <Link to="/leads" className="settings-link"><span><ShieldCheck size={16} /> Leads & do-not-contact list</span><ArrowRight size={15} /></Link>
            <Link to="/inbox" className="settings-link"><span><Inbox size={16} /> Reply inbox</span><ArrowRight size={15} /></Link>
          </Card>
        </aside>
      </div>

      <ConfirmDialog
        open={disconnectOpen}
        title="Disconnect Gmail?"
        text="The stored App Password is deleted and live campaigns will not send or check replies until you reconnect. Your campaigns and drafts stay intact."
        confirmLabel="Disconnect"
        danger
        loading={emailBusy === 'disconnect'}
        onConfirm={disconnectEmail}
        onClose={() => setDisconnectOpen(false)}
      />
    </div>
  );
}
