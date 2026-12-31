import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft, ArrowRight, Briefcase, Check, CheckCircle2, FileText, Heart, Loader2, MapPin,
  Sparkles, Target, Upload, UserRound, X,
} from 'lucide-react';
import { api } from '../api.js';
import { useToast } from '../components/ui.jsx';

const EMPLOYMENT_TYPES = ['Full-time', 'Part-time', 'Contract', 'Internship', 'Freelance'];
const TONES = [
  { id: 'warm', label: 'Warm', desc: 'Friendly and human. Good default for most teams.' },
  { id: 'direct', label: 'Direct', desc: 'Short, confident, gets to the point fast.' },
  { id: 'formal', label: 'Formal', desc: 'Traditional phrasing for conservative industries.' },
];

function splitList(value, sep = /[\n,]/) {
  return String(value || '').split(sep).map((s) => s.trim()).filter(Boolean);
}

function profileToForm(profile) {
  const p = profile || {};
  const t = p.targets || {};
  return {
    name: p.name || '',
    email: p.email || '',
    phone: p.phone || '',
    location: p.location || '',
    headline: p.headline || '',
    summary: p.summary || '',
    skillsText: (p.skills || []).join(', '),
    achievementsText: (p.achievements || []).join('\n'),
    experienceText: (p.experience || []).join('\n'),
    linkedin: p.links?.linkedin || '',
    github: p.links?.github || '',
    portfolio: p.links?.portfolio || '',
    yearsExperience: p.yearsExperience ?? '',
    role: t.role || '',
    targetLocation: t.location || '',
    remoteOnly: Boolean(t.remoteOnly),
    minPay: t.minPay || '',
    employmentTypes: Array.isArray(t.employmentTypes) ? t.employmentTypes : [],
    tone: t.tone || 'warm',
    avoidText: (t.avoidCompanies || []).join(', '),
  };
}

function formToProfile(form, existing, complete) {
  const p = existing || {};
  return {
    ...p,
    name: form.name.trim(),
    email: form.email.trim(),
    phone: form.phone.trim(),
    location: form.location.trim(),
    headline: form.headline.trim(),
    summary: form.summary.trim(),
    yearsExperience: Number(form.yearsExperience) || 0,
    skills: splitList(form.skillsText),
    achievements: splitList(form.achievementsText, /\n/),
    experience: splitList(form.experienceText, /\n/),
    links: { linkedin: form.linkedin.trim(), github: form.github.trim(), portfolio: form.portfolio.trim() },
    targets: {
      role: form.role.trim(),
      location: form.targetLocation.trim(),
      remoteOnly: form.remoteOnly,
      minPay: form.minPay.trim(),
      employmentTypes: form.employmentTypes,
      tone: form.tone,
      avoidCompanies: splitList(form.avoidText),
    },
    onboardingComplete: complete ?? Boolean(p.onboardingComplete),
  };
}

function StepDots({ step, goTo, maxReached }) {
  const items = [
    { n: 1, label: 'Resume', icon: FileText },
    { n: 2, label: 'About you', icon: UserRound },
    { n: 3, label: 'What you want', icon: Target },
  ];
  return (
    <ol className="step-dots" aria-label="Onboarding progress">
      {items.map(({ n, label, icon: Icon }) => {
        const state = step === n ? 'current' : step > n ? 'done' : 'todo';
        return (
          <li key={n} className={`step-dot step-dot-${state}`}>
            <button type="button" onClick={() => n <= maxReached && goTo(n)} disabled={n > maxReached} aria-current={step === n ? 'step' : undefined}>
              <span className="step-dot-num">{step > n ? <Check size={15} /> : <Icon size={15} />}</span>
              <span className="step-dot-label">{label}</span>
            </button>
            {n < 3 ? <i className="step-dot-line" /> : null}
          </li>
        );
      })}
    </ol>
  );
}

export default function Onboarding({ editMode = false }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [existing, setExisting] = useState(null);
  const [form, setForm] = useState(() => profileToForm(null));
  const [step, setStep] = useState(1);
  const [maxStep, setMaxStep] = useState(1);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef(null);

  useEffect(() => {
    let alive = true;
    api('/api/profile').then(({ profile }) => {
      if (!alive) return;
      if (profile) {
        setExisting(profile);
        setForm(profileToForm(profile));
        const hasContent = Boolean(profile.name || (profile.skills || []).length);
        if (editMode && hasContent) {
          setStep(2);
          setMaxStep(3);
        } else if (hasContent) {
          setStep(2);
          setMaxStep(profile.targets?.role ? 3 : 2);
        }
      }
    }).catch((e) => { if (alive) setError(e.message); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [editMode]);

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const parsedCount = useMemo(() => ({
    skills: splitList(form.skillsText).length,
    achievements: splitList(form.achievementsText, /\n/).length,
  }), [form.skillsText, form.achievementsText]);

  async function applyResumeResult(data, message) {
    const profile = data.profile;
    setExisting(profile);
    const next = profileToForm(profile);
    setForm((f) => ({
      ...next,
      // Keep anything the user already typed in targets if the resume had none.
      role: next.role || f.role,
      targetLocation: next.targetLocation || f.targetLocation,
      remoteOnly: next.remoteOnly || f.remoteOnly,
      tone: next.tone || f.tone,
    }));
    toast(message, 'success');
    setStep(2);
    setMaxStep((m) => Math.max(m, 2));
  }

  async function handleFile(file) {
    if (!file) return;
    setError('');
    setBusy('upload');
    try {
      const fd = new FormData();
      fd.append('resume', file);
      const data = await api('/api/resume/upload', { method: 'POST', formData: fd });
      await applyResumeResult(data, `Parsed ${file.name} — found ${data.profile.skills.length} skills and ${data.profile.achievements.length} results.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  async function handlePaste() {
    if (pasteText.trim().length < 40) {
      setError('Paste a bit more of your resume — at least a few lines.');
      return;
    }
    setError('');
    setBusy('paste');
    try {
      const data = await api('/api/resume/text', { method: 'POST', body: { text: pasteText } });
      await applyResumeResult(data, 'Resume text parsed. Give the details a quick look.');
      setPasteText('');
      setShowPaste(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  async function handleSample() {
    setError('');
    setBusy('sample');
    try {
      const data = await api('/api/resume/sample', { method: 'POST' });
      await applyResumeResult(data, 'Sample resume loaded. Edit anything you like.');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  async function saveDetails() {
    if (!form.name.trim()) {
      setError('Add your full name so emails can be signed properly.');
      return false;
    }
    setError('');
    setBusy('details');
    try {
      const payload = formToProfile(form, existing, existing?.onboardingComplete || false);
      const data = await api('/api/profile', { method: 'PUT', body: payload });
      setExisting(data.profile);
      setMaxStep((m) => Math.max(m, 3));
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy('');
    }
  }

  async function nextFromDetails() {
    const ok = await saveDetails();
    if (ok) {
      setStep(3);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  async function goToStep3() {
    setError('');
    setStep(3);
  }

  async function finish() {
    if (!form.role.trim()) {
      setError('Tell Knock what role you’re targeting — for example “Data Analyst”.');
      return;
    }
    setError('');
    setBusy('finish');
    try {
      const payload = formToProfile(form, existing, true);
      const data = await api('/api/profile', { method: 'PUT', body: payload });
      setExisting(data.profile);
      toast('Profile saved. Let’s find your matches.', 'success');
      navigate('/jobs?fresh=1');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  async function saveFromEdit() {
    if (!form.name.trim()) { setError('Name is required.'); return; }
    if (!form.role.trim()) { setError('Target role is required.'); return; }
    setBusy('finish');
    setError('');
    try {
      const payload = formToProfile(form, existing, true);
      const data = await api('/api/profile', { method: 'PUT', body: payload });
      setExisting(data.profile);
      toast('Profile updated.', 'success');
      navigate('/dashboard');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  if (loading) {
    return (
      <div className={editMode ? 'page' : 'onboard-standalone'}>
        <div className="loading-row"><Loader2 className="spin" size={20} /> Loading your profile…</div>
      </div>
    );
  }

  const body = (
    <>
      <div className="onboard-head">
        <div>
          <div className="eyebrow">{editMode ? 'Profile' : 'Set up · about 2 minutes'}</div>
          <h1>{editMode ? 'Your profile & preferences' : step === 1 ? 'Start with your resume.' : step === 2 ? 'Check what Knock understood.' : 'What should we go after?'}</h1>
          <p>
            {editMode
              ? 'Update your resume details, proof points and target role. Resume upload parses fresh text; the fields below feed every new campaign.'
              : step === 1
                ? 'Upload a resume and Knock pulls out your skills, results and links locally. No account, nothing sent to a third party.'
                : step === 2
                  ? 'Everything here feeds your emails. Fix anything that looks off, and add real numbers wherever you can.'
                  : 'This shapes which jobs get ranked highest and how your emails sound.'}
          </p>
        </div>
        {!editMode ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate('/')}>
            <X size={15} /> Exit setup
          </button>
        ) : null}
      </div>

      {!editMode ? <StepDots step={step} goTo={setStep} maxReached={maxStep} /> : null}

      {error ? (
        <div className="alert alert-error" role="alert"><X size={17} /><span>{error}</span></div>
      ) : null}

      {step === 1 ? (
        <div className="onboard-grid">
          <div className="card onboard-card">
            <div
              className={`dropzone ${dragging ? 'dragging' : ''} ${busy === 'upload' ? 'busy' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); handleFile(e.dataTransfer.files?.[0]); }}
            >
              <div className="dropzone-icon">{busy === 'upload' ? <Loader2 className="spin" size={28} /> : <Upload size={28} />}</div>
              <h3>{busy === 'upload' ? 'Reading your resume…' : 'Drop your resume here'}</h3>
              <p>PDF, DOCX or TXT · up to 10MB</p>
              <div className="dropzone-actions">
                <button type="button" className="btn btn-primary btn-md" disabled={Boolean(busy)} onClick={() => fileRef.current?.click()}>
                  Choose file
                </button>
                <button type="button" className="btn btn-outline btn-md" disabled={Boolean(busy)} onClick={() => setShowPaste((v) => !v)}>
                  Paste text instead
                </button>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".pdf,.docx,.txt,.md,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                hidden
                onChange={(e) => { handleFile(e.target.files?.[0]); e.target.value = ''; }}
              />
            </div>

            {showPaste ? (
              <div className="paste-box">
                <textarea
                  className="textarea"
                  rows={8}
                  placeholder="Paste your resume text here…"
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                />
                <div className="paste-actions">
                  <button type="button" className="btn btn-primary btn-md" onClick={handlePaste} loading={busy === 'paste'} disabled={Boolean(busy)}>
                    Parse pasted text
                  </button>
                  <span className="field-hint">{pasteText.trim().length} characters</span>
                </div>
              </div>
            ) : null}

            <div className="onboard-divider"><span>or try it first</span></div>
            <button type="button" className="sample-btn" onClick={handleSample} disabled={Boolean(busy)}>
              <span className="sample-avatar"><Sparkles size={18} /></span>
              <span>
                <strong>Load a sample resume</strong>
                <small>See the whole flow with Maya, a final-year student targeting Data Analyst roles.</small>
              </span>
              {busy === 'sample' ? <Loader2 size={18} className="spin" /> : <ArrowRight size={18} />}
            </button>
          </div>

          <aside className="onboard-aside">
            <h3>What Knock reads from your resume</h3>
            <ul className="check-list">
              <li><Check size={16} /><span><strong>Real results</strong> — the bullets with numbers and outcomes, which become your email proof.</span></li>
              <li><Check size={16} /><span><strong>Skills</strong> — used to rank jobs and explain why a role fits.</span></li>
              <li><Check size={16} /><span><strong>Links</strong> — portfolio, LinkedIn and GitHub for your signature.</span></li>
            </ul>
            <div className="aside-note">
              <FileText size={17} />
              <p>Your resume file is processed on this machine and is not stored on disk. Only the parsed profile is saved.</p>
            </div>
          </aside>
        </div>
      ) : null}

      {step === 2 || (editMode && step !== 1) ? (
        <div className="onboard-panel">
          <div className="card form-card">
            <div className="form-grid two">
              <label className="field">
                <span className="field-label">Full name *</span>
                <input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Maya Sharma" />
              </label>
              <label className="field">
                <span className="field-label">Headline</span>
                <input className="input" value={form.headline} onChange={(e) => set('headline', e.target.value)} placeholder="Data Analyst · SQL & Python" />
              </label>
              <label className="field">
                <span className="field-label">Email</span>
                <input className="input" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="you@example.com" />
              </label>
              <label className="field">
                <span className="field-label">Phone</span>
                <input className="input" value={form.phone} onChange={(e) => set('phone', e.target.value)} placeholder="+91 98765 43210" />
              </label>
              <label className="field">
                <span className="field-label">Location</span>
                <input className="input" value={form.location} onChange={(e) => set('location', e.target.value)} placeholder="Bengaluru, India" />
              </label>
              <label className="field">
                <span className="field-label">Years of experience</span>
                <input className="input" type="number" min="0" max="50" step="0.5" value={form.yearsExperience} onChange={(e) => set('yearsExperience', e.target.value)} placeholder="1" />
              </label>
            </div>

            <label className="field">
              <span className="field-label">Short summary</span>
              <textarea className="textarea" rows={3} value={form.summary} onChange={(e) => set('summary', e.target.value)} placeholder="One or two sentences on what you do and what you’re good at." />
            </label>

            <label className="field">
              <span className="field-label">Skills <small>{parsedCount.skills} found</small></span>
              <input className="input" value={form.skillsText} onChange={(e) => set('skillsText', e.target.value)} placeholder="SQL, Python, Power BI, Excel" />
              <span className="field-hint">Comma-separated. Keep the ones you’d be happy to be asked about.</span>
            </label>

            <div className="field">
              <span className="field-label">Proof: results from your resume <small>{parsedCount.achievements} added</small></span>
              <textarea
                className="textarea"
                rows={6}
                value={form.achievementsText}
                onChange={(e) => set('achievementsText', e.target.value)}
                placeholder={'One per line, with numbers where possible.\nBuilt a dashboard used by 600 students weekly, cutting reporting time from 6 hours to 45 minutes.'}
              />
              <span className="field-hint">These are the only results Knock will ever put in an email — one per line. Specific numbers make the biggest difference.</span>
            </div>

            <label className="field">
              <span className="field-label">Experience <small>optional, one per line</small></span>
              <textarea className="textarea" rows={3} value={form.experienceText} onChange={(e) => set('experienceText', e.target.value)} placeholder="Data Analyst Intern — Canteenly (Jun 2026 – Sep 2026)" />
            </label>

            <div className="form-grid three">
              <label className="field">
                <span className="field-label">LinkedIn</span>
                <input className="input" value={form.linkedin} onChange={(e) => set('linkedin', e.target.value)} placeholder="linkedin.com/in/you" />
              </label>
              <label className="field">
                <span className="field-label">Portfolio</span>
                <input className="input" value={form.portfolio} onChange={(e) => set('portfolio', e.target.value)} placeholder="yourname.com" />
              </label>
              <label className="field">
                <span className="field-label">GitHub</span>
                <input className="input" value={form.github} onChange={(e) => set('github', e.target.value)} placeholder="github.com/you" />
              </label>
            </div>

            <div className="form-actions">
              {!editMode ? (
                <button type="button" className="btn btn-ghost" onClick={() => setStep(1)}><ArrowLeft size={16} /> Back</button>
              ) : (
                <button type="button" className="btn btn-ghost" onClick={() => navigate(-1)}><ArrowLeft size={16} /> Cancel</button>
              )}
              <div className="form-actions-right">
                {editMode ? (
                  <button type="button" className="btn btn-primary" onClick={saveFromEdit} loading={busy === 'finish'}>
                    Save changes
                  </button>
                ) : (
                  <>
                    <button type="button" className="btn btn-outline" onClick={async () => { const ok = await saveDetails(); if (ok) toast('Details saved.', 'success'); }} loading={busy === 'details'}>
                      Save
                    </button>
                    <button type="button" className="btn btn-primary" onClick={nextFromDetails} loading={busy === 'details'}>
                      Next: what you want <ArrowRight size={16} />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {step === 3 || (editMode && step !== 1) ? (
        <div className="onboard-panel">
          <div className="card form-card">
            <div className="form-grid two">
              <label className="field">
                <span className="field-label">Target role *</span>
                <input className="input" value={form.role} onChange={(e) => set('role', e.target.value)} placeholder="Data Analyst" />
                <span className="field-hint">Used to rank jobs and open your emails.</span>
              </label>
              <label className="field">
                <span className="field-label">Preferred location</span>
                <input className="input" value={form.targetLocation} onChange={(e) => set('targetLocation', e.target.value)} placeholder="Bengaluru, India" />
              </label>
            </div>

            <div className="toggle-row">
              <label className="check-toggle">
                <input type="checkbox" checked={form.remoteOnly} onChange={(e) => set('remoteOnly', e.target.checked)} />
                <span className="check-toggle-box"><Check size={14} /></span>
                <span>
                  <strong>Remote roles only</strong>
                  <small>Skip on-site and hybrid jobs in other cities.</small>
                </span>
              </label>
            </div>

            <div className="field">
              <span className="field-label">Employment types <small>optional — leave empty for all</small></span>
              <div className="chip-row">
                {EMPLOYMENT_TYPES.map((type) => {
                  const on = form.employmentTypes.includes(type);
                  return (
                    <button
                      key={type}
                      type="button"
                      className={`chip ${on ? 'chip-on' : ''}`}
                      onClick={() => set('employmentTypes', on ? form.employmentTypes.filter((x) => x !== type) : [...form.employmentTypes, type])}
                    >
                      {on ? <Check size={13} /> : null} {type}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="field">
              <span className="field-label">Minimum pay <small>optional</small></span>
              <input className="input" value={form.minPay} onChange={(e) => set('minPay', e.target.value)} placeholder="e.g. ₹6 LPA or $60k" />
              <span className="field-hint">Shown as a preference; Knock only knows pay when a job post includes it.</span>
            </label>

            <div className="field">
              <span className="field-label">Default email tone</span>
              <div className="tone-grid">
                {TONES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`tone-card ${form.tone === t.id ? 'tone-card-on' : ''}`}
                    onClick={() => set('tone', t.id)}
                    aria-pressed={form.tone === t.id}
                  >
                    <span className="tone-card-top">
                      <Heart size={16} />
                      <strong>{t.label}</strong>
                      {form.tone === t.id ? <CheckCircle2 size={17} /> : null}
                    </span>
                    <small>{t.desc}</small>
                  </button>
                ))}
              </div>
            </div>

            <label className="field">
              <span className="field-label">Companies to avoid <small>optional</small></span>
              <input className="input" value={form.avoidText} onChange={(e) => set('avoidText', e.target.value)} placeholder="Current employer, agencies you’ve worked with" />
              <span className="field-hint">Comma-separated. These get down-ranked and flagged in job lists.</span>
            </label>

            <div className="form-actions">
              {!editMode ? (
                <button type="button" className="btn btn-ghost" onClick={() => setStep(2)}><ArrowLeft size={16} /> Back</button>
              ) : (
                <button type="button" className="btn btn-ghost" onClick={() => navigate(-1)}><ArrowLeft size={16} /> Cancel</button>
              )}
              <div className="form-actions-right">
                {editMode ? (
                  <button type="button" className="btn btn-primary" onClick={saveFromEdit} loading={busy === 'finish'}>
                    Save changes
                  </button>
                ) : (
                  <>
                    <button type="button" className="btn btn-outline" onClick={async () => { const ok = await saveDetails(); if (ok) toast('Preferences saved.', 'success'); }} loading={busy === 'details'}>
                      Save preferences
                    </button>
                    <button type="button" className="btn btn-primary" onClick={finish} loading={busy === 'finish'}>
                      <Briefcase size={16} /> Find my matches
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {!editMode ? (
            <div className="onboard-footnote">
              <MapPin size={15} />
              <span>Next: Knock pulls live roles from free job boards and ranks them against “{form.role.trim() || 'your target role'}”. You can add company job boards afterwards.</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );

  if (editMode) {
    return (
      <div className="page onboarding-page">
        {body}
      </div>
    );
  }

  return (
    <div className="onboard-standalone">
      <header className="onboard-top">
        <Link to="/" className="landing-brand">
          <span className="brand-mark">k</span>
          <span className="brand-word">knock<span className="brand-dot">.</span></span>
        </Link>
        <span className="onboard-top-note">Setup · zero cost, no credits</span>
      </header>
      <div className="onboard-wrap">{body}</div>
    </div>
  );
}
