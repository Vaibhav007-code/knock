import React, { useState } from 'react';
import { ArrowRight, Eye, EyeOff, KeyRound, Lock, ShieldCheck, XCircle } from 'lucide-react';
import { api } from '../api.js';

export default function Login({ onSuccess }) {
  const [key, setKey] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    if (!key.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/auth/login', { method: 'POST', body: { key: key.trim() } });
      onSuccess?.();
    } catch (err) {
      setError(err.message || 'Could not unlock Knock.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gate">
      <div className="gate-card">
        <div className="gate-top">
          <span className="landing-brand" aria-label="Knock">
            <span className="brand-mark">k</span>
            <span className="brand-word">knock<span className="brand-dot">.</span></span>
          </span>
          <span className="gate-lock"><Lock size={17} /></span>
        </div>
        <div className="eyebrow">Private workspace</div>
        <h1>Enter your access key</h1>
        <p className="gate-copy">
          This Knock workspace is locked so only you can see your resume, contacts, campaigns and inbox.
          Use the access key set for this deployment.
        </p>
        <form className="gate-form" onSubmit={submit}>
          {error ? (
            <div className="alert alert-error" role="alert">
              <XCircle size={16} /><span>{error}</span>
            </div>
          ) : null}
          <label className="field" htmlFor="knock-access-key">
            <span className="field-label">Access key</span>
            <span className="gate-input">
              <KeyRound size={17} aria-hidden="true" />
              <input
                id="knock-access-key"
                className="input"
                type={show ? 'text' : 'password'}
                name="access-key"
                autoComplete="current-password"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                value={key}
                onChange={(event) => setKey(event.target.value)}
                placeholder="Paste your Knock access key"
              />
              <button
                type="button"
                className="gate-reveal"
                onClick={() => setShow((value) => !value)}
                aria-label={show ? 'Hide access key' : 'Show access key'}
              >
                {show ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </span>
          </label>
          <button type="submit" className="btn btn-primary btn-lg gate-submit" disabled={busy || !key.trim()}>
            {busy ? 'Unlocking…' : 'Unlock Knock'}
            {busy ? null : <ArrowRight size={18} />}
          </button>
        </form>
        <div className="gate-note">
          <ShieldCheck size={16} />
          <span>Stays signed in on this device for 30 days in a signed, HttpOnly cookie. Your Gmail App Password is encrypted separately.</span>
        </div>
      </div>
    </div>
  );
}
