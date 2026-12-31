import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle, ArrowRight, BadgeCheck, Briefcase, Check, Copy, Mail, MailX, Pencil, Plus,
  Search, ShieldBan, Sparkles, Trash2, UserPlus, Users, Wand2, X, XCircle,
} from 'lucide-react';
import { api, emailTypeMeta, formatDate } from '../api.js';
import {
  Avatar, Button, Card, ConfirmDialog, EmptyState, ScoreBadge, Spinner, useToast,
} from '../components/ui.jsx';
import ContactModal from '../components/ContactModal.jsx';

const TYPE_ICON = { public: BadgeCheck, pattern: Wand2, generic: Mail, manual: Pencil, none: MailX };

export default function Leads() {
  const navigate = useNavigate();
  const toast = useToast();
  const [contacts, setContacts] = useState([]);
  const [suppressions, setSuppressions] = useState([]);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [modal, setModal] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [supEmail, setSupEmail] = useState('');
  const [supBusy, setSupBusy] = useState(false);
  const [showSup, setShowSup] = useState(false);

  const load = useCallback(async (f = filter, s = search) => {
    try {
      const qs = new URLSearchParams();
      if (f !== 'all') qs.set('filter', f);
      if (s.trim()) qs.set('search', s.trim());
      const data = await api(`/api/contacts${qs.toString() ? `?${qs}` : ''}`);
      setContacts(data.contacts || []);
      setSuppressions(data.suppressions || []);
      setError('');
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [filter, search]);

  useEffect(() => { load(filter, search); }, [filter, search, load]);

  // Drop selections that no longer exist or are no longer visible.
  useEffect(() => {
    setSelected((prev) => {
      const visible = new Set(contacts.filter((c) => c.email).map((c) => c.id));
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [contacts]);

  const stats = useMemo(() => {
    const withEmail = contacts.filter((c) => c.email && c.email_type !== 'pattern').length;
    const inferred = contacts.filter((c) => c.email_type === 'pattern').length;
    const noEmail = contacts.filter((c) => !c.email).length;
    return { withEmail, inferred, noEmail };
  }, [contacts]);

  const tabs = [
    { id: 'all', label: 'All leads' },
    { id: 'sendable', label: 'Sendable' },
    { id: 'inferred', label: 'Inferred pattern' },
    { id: 'no_email', label: 'No email yet' },
  ];

  function toggle(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  const selectable = contacts.filter((c) => c.email);
  const selectedContacts = contacts.filter((c) => selected.has(c.id) && c.email);
  const inferredSelected = selectedContacts.filter((c) => c.email_type === 'pattern').length;

  function selectAll() {
    if (selectedContacts.length === selectable.length) setSelected(new Set());
    else setSelected(new Set(selectable.map((c) => c.id)));
  }

  async function copyEmail(email) {
    try {
      await navigator.clipboard.writeText(email);
      toast('Email copied.', 'success');
    } catch {
      toast('Could not copy — select the address manually.', 'error');
    }
  }

  async function removeContact() {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await api(`/api/contacts/${deleting.id}`, { method: 'DELETE' });
      toast(`Removed ${deleting.name}.`, 'success');
      setSelected((prev) => { const n = new Set(prev); n.delete(deleting.id); return n; });
      setDeleting(null);
      await load(filter, search);
    } catch (e) {
      toast(e.message, 'error');
    } finally { setDeleteBusy(false); }
  }

  async function addSuppression(e) {
    e.preventDefault();
    if (!supEmail.trim()) return;
    setSupBusy(true);
    try {
      const data = await api('/api/suppressions', { method: 'POST', body: { email: supEmail.trim(), reason: 'manual' } });
      setSuppressions(data.suppressions || []);
      setSupEmail('');
      toast('Added to your do-not-contact list.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally { setSupBusy(false); }
  }

  async function removeSuppression(id) {
    try {
      const data = await api(`/api/suppressions/${id}`, { method: 'DELETE' });
      setSuppressions(data.suppressions || []);
      toast('Removed from the do-not-contact list.', 'info');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function startCampaign() {
    if (!selectedContacts.length) return;
    navigate(`/campaigns/new?contacts=${selectedContacts.map((c) => c.id).join(',')}`);
  }

  return (
    <div className={`page leads-page ${selectedContacts.length ? 'has-selection-bar' : ''}`}>
      <div className="page-header">
        <div className="page-header-copy">
          <div className="eyebrow">Leads</div>
          <h1>People worth writing to</h1>
          <p>Every contact comes with where it was found and why they matter. Public and team emails are sendable; inferred patterns need your explicit opt-in.</p>
        </div>
        <div className="page-header-actions">
          <Button variant="outline" icon={Briefcase} onClick={() => navigate('/jobs')}>Find contacts from a job</Button>
          <Button variant="primary" icon={Sparkles} disabled={!selectedContacts.length} onClick={startCampaign}>
            Draft campaign{selectedContacts.length ? ` (${selectedContacts.length})` : ''}
          </Button>
        </div>
      </div>

      <div className="lead-stats">
        <div className="lead-stat"><span className="lead-stat-icon lead-stat-green"><Mail size={17} /></span><div><strong>{stats.withEmail}</strong><small>sendable public / team emails</small></div></div>
        <div className="lead-stat"><span className="lead-stat-icon lead-stat-amber"><Wand2 size={17} /></span><div><strong>{stats.inferred}</strong><small>inferred pattern addresses</small></div></div>
        <div className="lead-stat"><span className="lead-stat-icon lead-stat-muted"><MailX size={17} /></span><div><strong>{stats.noEmail}</strong><small>names without an email</small></div></div>
      </div>

      <div className="toolbar">
        <div className="search-box">
          <Search size={17} />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, company, role or email…" aria-label="Search leads" />
          {search ? <button type="button" className="search-clear" onClick={() => setSearch('')} aria-label="Clear search"><X size={15} /></button> : null}
        </div>
        <div className="filter-tabs" role="tablist" aria-label="Lead filters">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={filter === t.id} className={`filter-tab ${filter === t.id ? 'active' : ''}`} onClick={() => setFilter(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}

      {loading ? (
        <Spinner label="Loading leads…" />
      ) : contacts.length === 0 ? (
        <Card>
          {search.trim() || filter !== 'all' ? (
            <EmptyState icon={Users} title="No leads match" text="Try a different filter or clear your search." action={<Button variant="outline" onClick={() => { setSearch(''); setFilter('all'); }}>Show all leads</Button>} />
          ) : (
            <EmptyState
              icon={UserPlus}
              title="No leads yet"
              text="Open a job and ask Knock to find the hiring team on the company’s public pages. You can also add someone manually on the job page."
              action={<Button icon={Briefcase} onClick={() => navigate('/jobs')}>Go to jobs</Button>}
            />
          )}
        </Card>
      ) : (
        <Card className="leads-table-card">
          <div className="leads-table-head">
            <button type="button" className={`checkbox-btn ${selectable.length && selectedContacts.length === selectable.length ? 'checked' : ''}`} onClick={selectAll} aria-label="Select all leads with email" title="Select all leads with an email">
              {selectable.length && selectedContacts.length === selectable.length ? <Check size={14} /> : null}
            </button>
            <span>Contact</span>
            <span>Job</span>
            <span>Email</span>
            <span>Relevance</span>
            <span className="sr-only">Actions</span>
          </div>
          <div className="leads-list">
            {contacts.map((c) => {
              const meta = emailTypeMeta(c.email_type);
              const Icon = TYPE_ICON[c.email_type] || MailX;
              const on = selected.has(c.id);
              const can = Boolean(c.email);
              return (
                <div key={c.id} className={`lead-row ${on ? 'selected' : ''} ${!can ? 'no-email' : ''}`}>
                  <div className="lead-check">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      disabled={!can}
                      aria-label={can ? `Select ${c.name}` : `${c.name} has no email`}
                      title={can ? 'Select for campaign' : 'Add an email before selecting'}
                      className={`checkbox-btn ${on ? 'checked' : ''}`}
                      onClick={() => toggle(c.id)}
                    >
                      {on ? <Check size={14} /> : null}
                    </button>
                  </div>
                  <div className="lead-contact">
                    <Avatar name={c.name} size="sm" />
                    <div className="lead-contact-copy">
                      <strong>{c.name}{c.source === 'manual' ? <span className="badge badge-muted">Added by you</span> : null}</strong>
                      <small>{c.title || 'Hiring contact'}{c.company ? ` · ${c.company}` : ''}</small>
                      {c.rationale ? (
                        <details className="lead-why">
                          <summary>Why this person</summary>
                          <p>{c.rationale}{c.source_url ? <> · <a href={c.source_url} target="_blank" rel="noreferrer noopener">source</a></> : null}</p>
                        </details>
                      ) : null}
                    </div>
                  </div>
                  <div className="lead-job">
                    {c.job ? (
                      <>
                        <Link to={`/jobs/${c.job.id}`} className="lead-job-title">{c.job.title}</Link>
                        <small>{c.job.company}{c.job.location ? ` · ${c.job.location}` : ''}</small>
                      </>
                    ) : <small>Job removed</small>}
                  </div>
                  <div className="lead-email">
                    {c.email ? (
                      <>
                        <div className="lead-email-line">
                          <span className="contact-email">{c.email}</span>
                          <button type="button" className="icon-btn icon-btn-sm" onClick={() => copyEmail(c.email)} aria-label="Copy email" title="Copy email"><Copy size={13} /></button>
                        </div>
                        <span className={`badge badge-${meta.tone}`} title={meta.note}><Icon size={12} /> {meta.label}</span>
                        {c.email_type === 'pattern' ? <small className="lead-email-warn"><AlertTriangle size={12} /> Not published for this person — opt in to use</small> : null}
                      </>
                    ) : (
                      <span className="contact-no-email"><MailX size={14} /> No email yet</span>
                    )}
                  </div>
                  <div className="lead-score"><ScoreBadge score={c.score} kind="reply" /></div>
                  <div className="lead-actions">
                    <button type="button" className="icon-btn" onClick={() => setModal({ contact: c })} aria-label={`Edit ${c.name}`} title="Edit contact"><Pencil size={15} /></button>
                    <button type="button" className="icon-btn icon-btn-danger" onClick={() => setDeleting(c)} aria-label={`Remove ${c.name}`} title="Remove contact"><Trash2 size={15} /></button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <section className="suppression-section">
        <button type="button" className="suppression-toggle" onClick={() => setShowSup((v) => !v)} aria-expanded={showSup}>
          <span className="suppression-toggle-icon"><ShieldBan size={18} /></span>
          <span>
            <strong>Do-not-contact list</strong>
            <small>{suppressions.length ? `${suppressions.length} address${suppressions.length === 1 ? '' : 'es'} — replies with “no”, opt-outs and bounces are added automatically` : 'Nobody is suppressed. Unsubscribes, opt-outs and bounces are added here automatically.'}</small>
          </span>
          <span className="suppression-chevron">{showSup ? 'Hide' : 'Manage'}</span>
        </button>
        {showSup ? (
          <div className="suppression-body">
            <form className="suppression-form" onSubmit={addSuppression}>
              <input className="input" type="email" value={supEmail} onChange={(e) => setSupEmail(e.target.value)} placeholder="someone@company.com" aria-label="Email to suppress" />
              <Button type="submit" variant="outline" icon={Plus} loading={supBusy} disabled={!supEmail.trim()}>Add to list</Button>
            </form>
            {suppressions.length ? (
              <ul className="suppression-list">
                {suppressions.map((s) => (
                  <li key={s.id}>
                    <span className="suppression-email">{s.email}</span>
                    <span className={`badge ${s.reason === 'opt_out' ? 'badge-amber' : s.reason === 'bounce' ? 'badge-rose' : 'badge-muted'}`}>{s.reason === 'opt_out' ? 'Opted out' : s.reason === 'bounce' ? 'Bounced' : 'Added manually'}</span>
                    <small>{formatDate(s.created_at)}</small>
                    <button type="button" className="icon-text-btn icon-text-danger" onClick={() => removeSuppression(s.id)}><Trash2 size={13} /> Remove</button>
                  </li>
                ))}
              </ul>
            ) : <p className="muted-text">The list is empty.</p>}
          </div>
        ) : null}
      </section>

      {selectedContacts.length > 0 ? (
        <div className="selection-bar" role="region" aria-label="Selected leads">
          <div className="selection-bar-info">
            <span className="selection-count">{selectedContacts.length}</span>
            <div>
              <strong>{selectedContacts.length} lead{selectedContacts.length === 1 ? '' : 's'} selected</strong>
              <span>
                {inferredSelected > 0
                  ? `${inferredSelected} pattern-inferred address${inferredSelected === 1 ? '' : 'es'} included — you’ll confirm before drafting.`
                  : 'Knock will write one grounded email per person.'}
              </span>
            </div>
          </div>
          <div className="selection-bar-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>Clear</button>
            <Button variant="primary" icon={ArrowRight} onClick={startCampaign}>Draft campaign</Button>
          </div>
        </div>
      ) : null}

      <ContactModal
        open={Boolean(modal)}
        onClose={() => setModal(null)}
        contact={modal?.contact || null}
        onSaved={() => load(filter, search)}
      />
      <ConfirmDialog
        open={Boolean(deleting)}
        title={`Remove ${deleting?.name || 'contact'}?`}
        text="This deletes the contact. Campaigns already drafted or sent are not changed."
        confirmLabel="Remove contact"
        danger
        loading={deleteBusy}
        onConfirm={removeContact}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}
