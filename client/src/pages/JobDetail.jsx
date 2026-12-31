import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, ArrowRight, BadgeCheck, Bookmark, BookmarkCheck, Building2, Check,
  CircleSlash, Copy, ExternalLink, EyeOff, Globe, HelpCircle, Info, Link2, Mail, MailX, MapPin,
  Pencil, Plus, RefreshCw, Search, Sparkles, Trash2, Undo2, UserPlus, Users, Wallet, Wand2, X, XCircle,
} from 'lucide-react';
import { api, emailTypeMeta, formatDate, relativeTime } from '../api.js';
import {
  Avatar, Button, Card, ConfirmDialog, EmptyState, Field, Modal, ScoreBadge, Spinner, useToast,
} from '../components/ui.jsx';
import ContactModal from '../components/ContactModal.jsx';

const TYPE_ICON = { public: BadgeCheck, pattern: Wand2, generic: Mail, manual: Pencil, none: MailX };

function EditJobModal({ open, onClose, job, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (open && job) {
      setForm({
        title: job.title || '', company: job.company || '', company_domain: job.company_domain || '',
        location: job.location || '', remote: Boolean(job.remote), salary: job.salary || '',
        url: job.url || '', description: job.description || '',
      });
      setError('');
    }
  }, [open, job]);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    if (!form.title.trim() || !form.company.trim()) { setError('Title and company are required.'); return; }
    setBusy(true); setError('');
    try {
      const data = await api(`/api/jobs/${job.id}`, { method: 'PATCH', body: form });
      toast('Job details updated and re-scored.', 'success');
      onSaved(data.job);
      onClose();
    } catch (e) {
      setError(e.message);
    } finally { setBusy(false); }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Edit job details"
      subtitle="Fixing the company website helps Knock find the right team pages."
      size="md"
      footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button><Button onClick={save} loading={busy}>Save changes</Button></>}
    >
      {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}
      <div className="form-stack">
        <div className="form-grid two">
          <Field label="Job title *"><input className="input" value={form.title} onChange={(e) => set('title', e.target.value)} /></Field>
          <Field label="Company *"><input className="input" value={form.company} onChange={(e) => set('company', e.target.value)} /></Field>
          <Field label="Company website" hint="e.g. northstarlabs.com — used for contact discovery."><input className="input" value={form.company_domain} onChange={(e) => set('company_domain', e.target.value)} placeholder="company.com" /></Field>
          <Field label="Location"><input className="input" value={form.location} onChange={(e) => set('location', e.target.value)} /></Field>
          <Field label="Salary"><input className="input" value={form.salary} onChange={(e) => set('salary', e.target.value)} /></Field>
          <Field label="Job URL"><input className="input" value={form.url} onChange={(e) => set('url', e.target.value)} /></Field>
        </div>
        <label className="check-inline"><input type="checkbox" checked={form.remote} onChange={(e) => set('remote', e.target.checked)} /><span>Remote role</span></label>
        <Field label="Description"><textarea className="textarea" rows={6} value={form.description} onChange={(e) => set('description', e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function ContactCard({ contact, job, selected, onToggle, onEdit, onDelete }) {
  const navigate = useNavigate();
  const toast = useToast();
  const meta = emailTypeMeta(contact.email_type);
  const Icon = TYPE_ICON[contact.email_type] || MailX;
  const canSelect = Boolean(contact.email);

  async function copyEmail() {
    try {
      await navigator.clipboard.writeText(contact.email);
      toast('Email copied.', 'success');
    } catch {
      toast('Could not copy automatically — select the address manually.', 'error');
    }
  }

  return (
    <article className={`contact-card ${selected ? 'selected' : ''} ${!canSelect ? 'no-email' : ''}`}>
      <div className="contact-select">
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={canSelect ? `Select ${contact.name} for a campaign` : `${contact.name} has no email address`}
          disabled={!canSelect}
          className={`checkbox-btn ${selected ? 'checked' : ''}`}
          onClick={() => onToggle(contact.id)}
          title={canSelect ? 'Select for a campaign' : 'Add an email before selecting'}
        >
          {selected ? <Check size={14} /> : null}
        </button>
      </div>
      <div className="contact-body">
        <div className="contact-head">
          <Avatar name={contact.name} />
          <div className="contact-identity">
            <div className="contact-name-row">
              <h3>{contact.name}</h3>
              {contact.source === 'manual' ? <span className="badge badge-muted">Added by you</span> : null}
              {contact.email_confirmed && contact.email && contact.email_type !== 'pattern' ? <span className="badge badge-green"><BadgeCheck size={12} /> Confirmed</span> : null}
            </div>
            <p className="contact-title">{contact.title || 'Hiring contact'}{contact.company ? ` · ${contact.company}` : ''}</p>
          </div>
          <div className="contact-score" title="How likely this person is to own or influence hiring for this role">
            <strong>{contact.score}</strong>
            <span>relevance</span>
          </div>
        </div>

        <div className="contact-email-row">
          {contact.email ? (
            <>
              <span className="contact-email">{contact.email}</span>
              <button type="button" className="icon-btn icon-btn-sm" onClick={copyEmail} aria-label="Copy email address" title="Copy email"><Copy size={14} /></button>
              <span className={`badge badge-${meta.tone}`} title={meta.note}><Icon size={12} /> {meta.label}</span>
            </>
          ) : (
            <span className="contact-no-email"><MailX size={14} /> No email yet — add one manually if you find it on a public page.</span>
          )}
        </div>

        {contact.email_type === 'pattern' && contact.email ? (
          <div className="contact-warning">
            <AlertTriangle size={14} />
            <span><strong>Not published for this person.</strong> Inferred from a pattern seen on the company’s public pages. Verify before using; excluded from campaigns unless you opt in.</span>
          </div>
        ) : null}

        {contact.rationale ? (
          <div className="contact-why">
            <span className="contact-why-label"><Sparkles size={13} /> Why this person</span>
            <p>{contact.rationale}</p>
          </div>
        ) : null}

        {contact.evidence ? (
          <div className="contact-evidence">
            <span className="contact-why-label">Evidence</span>
            <p>{contact.evidence}</p>
          </div>
        ) : null}

        <div className="contact-foot">
          <div className="contact-links">
            {contact.source_url ? (
              <a href={contact.source_url} target="_blank" rel="noreferrer noopener" className="text-link">
                <Link2 size={14} /> Source page <ExternalLink size={12} />
              </a>
            ) : null}
            <a href={contact.linkedin_search_url} target="_blank" rel="noreferrer noopener" className="text-link">
              <Search size={14} /> Find on LinkedIn <ExternalLink size={12} />
            </a>
          </div>
          <div className="contact-actions">
            <button type="button" className="icon-text-btn" onClick={() => onEdit(contact)}><Pencil size={14} /> Edit</button>
            <button type="button" className="icon-text-btn icon-text-danger" onClick={() => onDelete(contact)}><Trash2 size={14} /> Remove</button>
          </div>
        </div>
      </div>
    </article>
  );
}

export default function JobDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [job, setJob] = useState(null);
  const [contacts, setContacts] = useState([]);
  const [diagnostics, setDiagnostics] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [editJobOpen, setEditJobOpen] = useState(false);
  const [contactModal, setContactModal] = useState(null); // { contact } | { contact: null }
  const [deleting, setDeleting] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api(`/api/jobs/${id}`);
      setJob(data.job);
      setContacts(data.contacts || []);
      setError('');
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  async function discover(force = false) {
    setDiscovering(true);
    setDiscoverError('');
    try {
      const data = await api(`/api/jobs/${id}/find-contacts`, { method: 'POST', body: { force } });
      setJob(data.job);
      setContacts(data.contacts || []);
      setDiagnostics(data.diagnostics || null);
      const withEmail = (data.contacts || []).filter((c) => c.email).length;
      toast(`Checked ${data.diagnostics?.pagesChecked?.length || 0} public pages: ${data.contacts?.length || 0} contact${(data.contacts?.length || 0) === 1 ? '' : 's'}, ${withEmail} with an email.`, 'success');
    } catch (e) {
      setDiscoverError(e.message);
      toast(e.message, 'error');
    } finally {
      setDiscovering(false);
    }
  }

  async function toggleStatus() {
    if (!job) return;
    const next = job.status === 'shortlisted' ? 'new' : 'shortlisted';
    setBusy(true);
    try {
      const data = await api(`/api/jobs/${job.id}`, { method: 'PATCH', body: { status: next } });
      setJob(data.job);
      setContacts(data.contacts || []);
      toast(next === 'shortlisted' ? 'Shortlisted.' : 'Removed from shortlist.', 'success');
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  }

  async function toggleSkip() {
    if (!job) return;
    const next = job.status === 'skipped' ? 'new' : 'skipped';
    setBusy(true);
    try {
      const data = await api(`/api/jobs/${job.id}`, { method: 'PATCH', body: { status: next } });
      setJob(data.job);
      if (next === 'skipped') {
        toast('Job hidden. You can restore it from the Hidden filter on the Jobs page.', 'info');
        navigate('/jobs');
      } else {
        toast('Job restored.', 'success');
      }
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  }

  async function removeContact() {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      const data = await api(`/api/contacts/${deleting.id}`, { method: 'DELETE' });
      setContacts(data.contacts || []);
      setSelected((prev) => { const n = new Set(prev); n.delete(deleting.id); return n; });
      toast(`Removed ${deleting.name}.`, 'success');
      setDeleting(null);
    } catch (e) { toast(e.message, 'error'); } finally { setDeleteBusy(false); }
  }

  function toggleSelect(contactId) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(contactId)) next.delete(contactId); else next.add(contactId);
      return next;
    });
  }

  const selectedContacts = useMemo(() => contacts.filter((c) => selected.has(c.id) && c.email), [contacts, selected]);
  const selectedInferred = selectedContacts.filter((c) => c.email_type === 'pattern').length;
  const emailContacts = contacts.filter((c) => c.email).length;

  function startCampaign() {
    if (!selectedContacts.length) return;
    const ids = selectedContacts.map((c) => c.id).join(',');
    navigate(`/campaigns/new?contacts=${ids}`);
  }

  if (loading) return <div className="page"><Spinner label="Loading job…" /></div>;
  if (error || !job) {
    return (
      <div className="page">
        <EmptyState icon={XCircle} title="Job not found" text={error || 'This job may have been removed.'} action={<Button onClick={() => navigate('/jobs')}>Back to jobs</Button>} />
      </div>
    );
  }

  return (
    <div className={`page job-detail-page ${selectedContacts.length ? 'has-selection-bar' : ''}`}>
      <div className="detail-top">
        <Link to="/jobs" className="back-link"><ArrowLeft size={16} /> All jobs</Link>
        <div className="detail-top-actions">
          <Button variant="outline" size="sm" icon={Pencil} onClick={() => setEditJobOpen(true)}>Edit job</Button>
          <Button variant="outline" size="sm" icon={job.status === 'shortlisted' ? BookmarkCheck : Bookmark} onClick={toggleStatus} loading={busy}>
            {job.status === 'shortlisted' ? 'Shortlisted' : 'Shortlist'}
          </Button>
          <Button variant="ghost" size="sm" icon={job.status === 'skipped' ? Undo2 : EyeOff} onClick={toggleSkip} disabled={busy}>
            {job.status === 'skipped' ? 'Restore' : 'Hide job'}
          </Button>
        </div>
      </div>

      <div className="job-detail-grid">
        <div className="job-detail-main">
          <Card className="job-hero-card">
            <div className="job-hero-top">
              <div>
                <div className="eyebrow">{job.source === 'manual' ? 'Added by you' : job.source === 'import' ? 'Imported job' : job.source === 'watchlist' ? 'Company job board' : `Found via ${job.source}`}</div>
                <h1>{job.title}</h1>
                <div className="job-meta job-meta-lg">
                  <span><Building2 size={15} /> {job.company}</span>
                  {job.location ? <span><MapPin size={15} /> {job.location}</span> : null}
                  {job.remote ? <span className="meta-remote"><Globe size={14} /> Remote</span> : null}
                  {job.salary ? <span><Wallet size={15} /> {job.salary}</span> : null}
                </div>
              </div>
              <ScoreBadge score={job.score} />
            </div>
            {Array.isArray(job.reasons) && job.reasons.length ? (
              <div className="job-hero-why">
                <span className="contact-why-label"><Sparkles size={13} /> Why it scored {job.score}</span>
                <ul className="job-reasons">
                  {job.reasons.map((r, i) => <li key={i}><Check size={13} /><span>{r}</span></li>)}
                </ul>
              </div>
            ) : null}
            {job.tags?.length ? (
              <div className="tag-row">
                {job.tags.map((tag) => <span className="tag" key={tag}>{tag}</span>)}
              </div>
            ) : null}
            <div className="job-hero-foot">
              <span>{job.posted_at ? `Posted ${formatDate(job.posted_at)}` : ''}{job.created_at ? ` · Added ${relativeTime(job.created_at) || formatDate(job.created_at)}` : ''}</span>
              {job.url ? <a href={job.url} target="_blank" rel="noreferrer noopener" className="text-link">Open original posting <ExternalLink size={13} /></a> : null}
            </div>
          </Card>

          <Card className="job-desc-card">
            <h2>About the role</h2>
            {job.description ? (
              <div className="job-desc-text">{job.description}</div>
            ) : (
              <p className="muted-text">No description was included for this job. Adding one helps Knock tailor the match score and email opener. <button type="button" className="text-link" onClick={() => setEditJobOpen(true)}>Add a description</button></p>
            )}
          </Card>
        </div>

        <div className="job-detail-side">
          <Card className="contacts-panel">
            <div className="contacts-panel-head">
              <div>
                <h2>Hiring contacts</h2>
                <p>People found on {job.company}’s public pages, ranked by how likely they are to own this hire.</p>
              </div>
              <Button variant={contacts.length ? 'outline' : 'primary'} size="sm" icon={contacts.length ? RefreshCw : Sparkles} onClick={() => discover(contacts.length > 0)} loading={discovering}>
                {contacts.length ? 'Search again' : 'Find hiring contacts'}
              </Button>
            </div>

            {discoverError ? (
              <div className="alert alert-error"><AlertTriangle size={16} /><span>{discoverError}</span></div>
            ) : null}

            {discovering ? (
              <div className="discovering-box">
                <div className="discovering-spinner"><Search size={20} className="pulse" /></div>
                <div>
                  <strong>Reading {job.company}’s public team pages…</strong>
                  <span>Checking the site, about and team pages politely (robots.txt respected). This can take up to 30 seconds.</span>
                </div>
              </div>
            ) : null}

            {!discovering && contacts.length === 0 ? (
              <EmptyState
                icon={Users}
                title="No contacts yet"
                text={`Ask Knock to read ${job.company}’s public website for people who own hiring — or add someone you already know.`}
                action={(
                  <div className="empty-actions-row">
                    <Button icon={Sparkles} onClick={() => discover(false)}>Find contacts</Button>
                    <Button variant="outline" icon={UserPlus} onClick={() => setContactModal({ contact: null })}>Add manually</Button>
                  </div>
                )}
              />
            ) : null}

            {contacts.length > 0 ? (
              <>
                <div className="contacts-summary">
                  <span><Users size={14} /> <strong>{contacts.length}</strong> contact{contacts.length === 1 ? '' : 's'}</span>
                  <span><Mail size={14} /> <strong>{emailContacts}</strong> with email</span>
                  {contacts.some((c) => c.email_type === 'pattern') ? <span className="summary-warn"><Wand2 size={14} /> {contacts.filter((c) => c.email_type === 'pattern').length} inferred pattern</span> : null}
                </div>

                {diagnostics ? (
                  <details className="diagnostics">
                    <summary><Info size={14} /> Discovery details ({diagnostics.pagesChecked?.length || 0} pages checked)</summary>
                    <ul>
                      {(diagnostics.pagesChecked || []).map((u) => <li key={u}><a href={u} target="_blank" rel="noreferrer noopener">{u} <ExternalLink size={11} /></a></li>)}
                      {diagnostics.pattern ? (
                        <li>Public email pattern: <code>{diagnostics.pattern.pattern}</code> (seen {diagnostics.pattern.examples} time{diagnostics.pattern.examples === 1 ? '' : 's'}, {diagnostics.pattern.confidence} confidence)</li>
                      ) : (
                        <li>No consistent public email pattern was found, so no addresses were guessed.</li>
                      )}
                    </ul>
                  </details>
                ) : null}

                <div className="contact-list">
                  {contacts.map((contact) => (
                    <ContactCard
                      key={contact.id}
                      contact={contact}
                      job={job}
                      selected={selected.has(contact.id)}
                      onToggle={toggleSelect}
                      onEdit={(c) => setContactModal({ contact: c })}
                      onDelete={(c) => setDeleting(c)}
                    />
                  ))}
                </div>

                <div className="contacts-panel-foot">
                  <Button variant="outline" size="sm" icon={UserPlus} onClick={() => setContactModal({ contact: null })}>Add a contact manually</Button>
                </div>
              </>
            ) : null}
          </Card>
        </div>
      </div>

      {selectedContacts.length > 0 ? (
        <div className="selection-bar" role="region" aria-label="Selected contacts">
          <div className="selection-bar-info">
            <span className="selection-count">{selectedContacts.length}</span>
            <div>
              <strong>{selectedContacts.length} contact{selectedContacts.length === 1 ? '' : 's'} selected</strong>
              <span>
                {selectedInferred > 0
                  ? `${selectedInferred} pattern-inferred address${selectedInferred === 1 ? '' : 'es'} included — you’ll confirm before drafting.`
                  : 'Knock will draft a grounded email for each one.'}
              </span>
            </div>
          </div>
          <div className="selection-bar-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>Clear</button>
            <Button variant="primary" icon={ArrowRight} onClick={startCampaign}>Draft campaign</Button>
          </div>
        </div>
      ) : null}

      <EditJobModal open={editJobOpen} onClose={() => setEditJobOpen(false)} job={job} onSaved={(j) => { setJob(j); }} />
      <ContactModal
        open={Boolean(contactModal)}
        onClose={() => setContactModal(null)}
        contact={contactModal?.contact || null}
        jobId={job.id}
        company={job.company}
        onSaved={(saved) => {
          setContacts((prev) => {
            const exists = prev.some((c) => c.id === saved.id);
            const next = exists ? prev.map((c) => (c.id === saved.id ? saved : c)) : [...prev, saved];
            return next.sort((a, b) => (b.score - a.score) || (a.id - b.id));
          });
          if (contactModal && !contactModal.contact) setDiagnostics(null);
        }}
      />
      <ConfirmDialog
        open={Boolean(deleting)}
        title={`Remove ${deleting?.name || 'contact'}?`}
        text="This deletes the contact from this job. Campaigns that already include them are not changed."
        confirmLabel="Remove contact"
        danger
        loading={deleteBusy}
        onConfirm={removeContact}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}
