import React, { useEffect, useState } from 'react';
import { BadgeCheck, Info, XCircle } from 'lucide-react';
import { api } from '../api.js';
import { Button, Field, Modal, useToast } from './ui.jsx';

const EMAIL_TYPES = [
  { id: 'manual', label: 'Manual — I verified this address', hint: 'Best when you found it yourself or know it is correct.' },
  { id: 'public', label: 'Public — found on the company site', hint: 'The address is published by the company.' },
  { id: 'generic', label: 'Team inbox — e.g. careers@ or hello@', hint: 'Not a named person, but a real public inbox.' },
  { id: 'pattern', label: 'Inferred pattern — guessed from the company’s email format', hint: 'Marked clearly and never sent unless you opt in.' },
];

const EMPTY = { name: '', title: '', email: '', email_type: 'manual', source_url: '', linkedin_url: '', evidence: '' };

export default function ContactModal({ open, onClose, contact, jobId, company = '', onSaved }) {
  const toast = useToast();
  const editing = Boolean(contact);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    if (contact) {
      setForm({
        name: contact.name || '',
        title: contact.title || '',
        email: contact.email || '',
        email_type: contact.email ? (contact.email_type === 'none' ? 'manual' : contact.email_type) : 'manual',
        source_url: contact.source_url || '',
        linkedin_url: contact.linkedin_url || '',
        evidence: contact.evidence || '',
      });
    } else {
      setForm(EMPTY);
    }
  }, [open, contact]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const typeChanged = editing && contact?.email && form.email.trim().toLowerCase() !== contact.email.toLowerCase();

  async function submit() {
    if (!form.name.trim()) { setError('Add the person’s name (or a team name like “Hiring Team”).'); return; }
    const email = form.email.trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setError('That email address doesn’t look valid.'); return; }
    setBusy(true); setError('');
    try {
      const payload = {
        name: form.name.trim(),
        title: form.title.trim(),
        email,
        email_type: email ? form.email_type : 'none',
        source_url: form.source_url.trim(),
        linkedin_url: form.linkedin_url.trim(),
      };
      let saved;
      if (editing) {
        const res = await api(`/api/contacts/${contact.id}`, { method: 'PATCH', body: payload });
        saved = res.contact;
        toast(`${saved.name} updated.`, 'success');
      } else {
        const res = await api(`/api/jobs/${jobId}/contacts`, { method: 'POST', body: payload });
        saved = res.contact;
        toast(`${saved.name} added to this job.`, 'success');
      }
      onSaved?.(saved);
      onClose?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${contact?.name || 'contact'}` : 'Add a hiring contact'}
      subtitle={editing ? 'Keep emails accurate — bad addresses hurt your sender reputation.' : `Someone you found for this role${company ? ` at ${company}` : ''}.`}
      size="md"
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={submit} loading={busy}>{editing ? 'Save contact' : 'Add contact'}</Button>
        </>
      )}
    >
      {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}
      <div className="form-stack">
        <div className="form-grid two">
          <Field label="Name *">
            <input className="input" autoFocus value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Priya Shah" />
          </Field>
          <Field label="Title / role">
            <input className="input" value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="Head of Analytics" />
          </Field>
        </div>
        <Field label="Email address" hint="Leave blank if you only have a name for now.">
          <input className="input" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="priya@company.com" />
        </Field>
        {form.email.trim() ? (
          <div className="field">
            <span className="field-label">How do you know this email?</span>
            <div className="radio-stack">
              {EMAIL_TYPES.map((t) => (
                <label key={t.id} className={`radio-card ${form.email_type === t.id ? 'on' : ''}`}>
                  <input type="radio" name="email_type" checked={form.email_type === t.id} onChange={() => set('email_type', t.id)} />
                  <span>
                    <strong>{t.label}</strong>
                    <small>{t.hint}</small>
                  </span>
                </label>
              ))}
            </div>
            {typeChanged || form.email_type === 'pattern' ? (
              <span className="field-hint field-hint-warn"><Info size={13} /> Pattern-inferred addresses are excluded from campaigns unless you explicitly opt in.</span>
            ) : null}
          </div>
        ) : null}
        <div className="form-grid two">
          <Field label="Source URL" hint="Where you found this person or address.">
            <input className="input" value={form.source_url} onChange={(e) => set('source_url', e.target.value)} placeholder="https://company.com/team" />
          </Field>
          <Field label="LinkedIn (optional)">
            <input className="input" value={form.linkedin_url} onChange={(e) => set('linkedin_url', e.target.value)} placeholder="https://linkedin.com/in/…" />
          </Field>
        </div>
        {editing && form.evidence ? (
          <div className="info-tile">
            <BadgeCheck size={17} />
            <p><strong>Current evidence:</strong> {form.evidence}</p>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
