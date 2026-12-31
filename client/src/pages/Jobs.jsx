import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight, Bookmark, BookmarkCheck, Briefcase, Building2, Check, CircleSlash, EyeOff, Globe,
  Link2, Loader2, MapPin, Plus, RefreshCw, Search, Sparkles, Undo2, Users, Wallet, X, XCircle,
} from 'lucide-react';
import { api, formatDate, relativeTime } from '../api.js';
import {
  Button, Card, EmptyState, Field, Modal, ScoreBadge, Spinner, useToast,
} from '../components/ui.jsx';

function AddJobModal({ open, onClose, onAdded }) {
  const toast = useToast();
  const [tab, setTab] = useState('url');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [url, setUrl] = useState('');
  const [form, setForm] = useState({ title: '', company: '', location: '', remote: false, url: '', salary: '', description: '', company_domain: '' });

  useEffect(() => {
    if (open) { setError(''); setTab('url'); setUrl(''); setForm({ title: '', company: '', location: '', remote: false, url: '', salary: '', description: '', company_domain: '' }); }
  }, [open]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  async function submitUrl() {
    if (!url.trim()) { setError('Paste a link to a job post first.'); return; }
    setBusy(true); setError('');
    try {
      const data = await api('/api/jobs/import-url', { method: 'POST', body: { url: url.trim() } });
      toast(`Imported “${data.job.title}”${data.partial ? ' — some details were guessed, check them' : ''}.`, 'success');
      onAdded(data.job);
    } catch (e) {
      setError(e.message);
    } finally { setBusy(false); }
  }

  async function submitManual() {
    if (!form.title.trim() || !form.company.trim()) { setError('Title and company are required.'); return; }
    setBusy(true); setError('');
    try {
      const data = await api('/api/jobs/import', { method: 'POST', body: form });
      toast(`Added “${data.job.title}” at ${data.job.company}.`, 'success');
      onAdded(data.job);
    } catch (e) {
      setError(e.message);
    } finally { setBusy(false); }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add a job"
      subtitle="Paste a link and Knock reads the posting, or enter the details yourself."
      size="md"
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          {tab === 'url'
            ? <Button onClick={submitUrl} loading={busy} icon={Link2}>Import from URL</Button>
            : <Button onClick={submitManual} loading={busy} icon={Plus}>Add job</Button>}
        </>
      )}
    >
      <div className="tab-row" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'url'} className={`tab ${tab === 'url' ? 'active' : ''}`} onClick={() => { setTab('url'); setError(''); }}>
          <Link2 size={15} /> Paste job URL
        </button>
        <button type="button" role="tab" aria-selected={tab === 'manual'} className={`tab ${tab === 'manual' ? 'active' : ''}`} onClick={() => { setTab('manual'); setError(''); }}>
          <Briefcase size={15} /> Enter manually
        </button>
      </div>

      {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}

      {tab === 'url' ? (
        <div className="form-stack">
          <Field label="Job posting URL" hint="Works with most public job pages, including Greenhouse, Lever and Ashby boards.">
            <input className="input" autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://company.com/careers/data-analyst" onKeyDown={(e) => { if (e.key === 'Enter') submitUrl(); }} />
          </Field>
          <div className="info-tile">
            <Sparkles size={17} />
            <p>Knock looks for structured job data (JSON-LD), page title and description. If a site blocks readers, switch to “Enter manually”.</p>
          </div>
        </div>
      ) : (
        <div className="form-stack">
          <div className="form-grid two">
            <Field label="Job title *"><input className="input" value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="Data Analyst" /></Field>
            <Field label="Company *"><input className="input" value={form.company} onChange={(e) => set('company', e.target.value)} placeholder="Northstar Labs" /></Field>
            <Field label="Location"><input className="input" value={form.location} onChange={(e) => set('location', e.target.value)} placeholder="Bengaluru, India" /></Field>
            <Field label="Company website"><input className="input" value={form.company_domain} onChange={(e) => set('company_domain', e.target.value)} placeholder="northstarlabs.com" /></Field>
            <Field label="Job URL"><input className="input" value={form.url} onChange={(e) => set('url', e.target.value)} placeholder="https://…" /></Field>
            <Field label="Salary"><input className="input" value={form.salary} onChange={(e) => set('salary', e.target.value)} placeholder="₹8–12 LPA" /></Field>
          </div>
          <label className="check-inline">
            <input type="checkbox" checked={form.remote} onChange={(e) => set('remote', e.target.checked)} />
            <span>This role is remote</span>
          </label>
          <Field label="Description" hint="Paste the posting text. More detail means better match scores and sharper emails.">
            <textarea className="textarea" rows={6} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="What the role involves, skills required…" />
          </Field>
        </div>
      )}
    </Modal>
  );
}

export default function Jobs() {
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [jobs, setJobs] = useState([]);
  const [sources, setSources] = useState([]);
  const [watchlist, setWatchlist] = useState([]);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const autoRan = useRef(false);
  const loadSeq = useRef(0);

  const load = useCallback(async (nextFilter = filter, nextSearch = search) => {
    const seq = ++loadSeq.current;
    try {
      const qs = new URLSearchParams();
      if (nextFilter !== 'all') qs.set('filter', nextFilter);
      if (nextSearch.trim()) qs.set('search', nextSearch.trim());
      const data = await api(`/api/jobs${qs.toString() ? `?${qs}` : ''}`);
      if (seq !== loadSeq.current) return;
      setJobs(data.jobs);
      setSources(data.sources || []);
      setWatchlist(data.watchlist || []);
      setError('');
    } catch (e) {
      if (seq === loadSeq.current) setError(e.message);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [filter, search]);

  useEffect(() => { load(filter, search); }, [filter, search, load]);

  async function refresh(silent = false) {
    setRefreshing(true);
    try {
      const data = await api('/api/jobs/refresh', { method: 'POST' });
      setJobs(data.jobs || []);
      toast(
        data.added || data.updated
          ? `Checked ${data.checked} listings: ${data.added} new, ${data.updated} updated.${data.errors?.length ? ` ${data.errors.length} source${data.errors.length === 1 ? '' : 's'} didn’t respond.` : ''}`
          : `Checked ${data.checked} listings — nothing new right now.${data.errors?.length ? ` ${data.errors.length} source${data.errors.length === 1 ? '' : 's'} didn’t respond.` : ''}`,
        data.added ? 'success' : 'info',
      );
    } catch (e) {
      if (!silent) toast(e.message, 'error');
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    if (autoRan.current) return;
    const fresh = searchParams.get('fresh') === '1';
    if (fresh) {
      autoRan.current = true;
      const next = new URLSearchParams(searchParams);
      next.delete('fresh');
      setSearchParams(next, { replace: true });
      refresh(true);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // If the profile is ready but there are no jobs yet, pull them in automatically once.
  useEffect(() => {
    if (loading || autoRan.current || jobs.length > 0 || filter !== 'all' || search.trim()) return;
    autoRan.current = true;
    refresh(true);
  }, [loading]); // eslint-disable-line react-hooks/exhaustive-deps

  async function patchJob(id, patch, successMessage) {
    try {
      await api(`/api/jobs/${id}`, { method: 'PATCH', body: patch });
      if (successMessage) toast(successMessage, 'success');
      await load(filter, search);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function toggleShortlist(job) {
    const next = job.status === 'shortlisted' ? 'new' : 'shortlisted';
    await patchJob(job.id, { status: next }, next === 'shortlisted' ? `Shortlisted ${job.title} at ${job.company}.` : 'Removed from shortlist.');
  }

  async function toggleSkip(job) {
    const next = job.status === 'skipped' ? 'new' : 'skipped';
    setBusyId(job.id);
    await patchJob(job.id, { status: next }, next === 'skipped' ? 'Job hidden from your main list.' : 'Job restored.');
    setBusyId(null);
  }

  async function discover(job) {
    setBusyId(job.id);
    try {
      const res = await api(`/api/jobs/${job.id}/find-contacts`, { method: 'POST', body: {} });
      toast(`Found ${res.contacts.length} contact${res.contacts.length === 1 ? '' : 's'} at ${job.company} (${res.inserted} new).`, res.inserted ? 'success' : 'info');
      navigate(`/jobs/${job.id}`);
    } catch (e) {
      toast(e.message, 'error');
      navigate(`/jobs/${job.id}`);
    } finally {
      setBusyId(null);
    }
  }

  const counts = useMemo(() => {
    const shortlisted = jobs.filter((j) => j.status === 'shortlisted').length;
    return { shortlisted };
  }, [jobs]);

  const filterTabs = [
    { id: 'all', label: 'Open roles' },
    { id: 'shortlisted', label: 'Shortlisted' },
    { id: 'skipped', label: 'Hidden' },
  ];

  return (
    <div className="page jobs-page">
      <div className="page-header">
        <div className="page-header-copy">
          <div className="eyebrow">Discover</div>
          <h1>Jobs worth a look</h1>
          <p>
            Live roles from free job APIs{watchlist.length ? ` and ${watchlist.length} watched company board${watchlist.length === 1 ? '' : 's'}` : ''}, scored against your targets.
            Each score comes with its reasons.
          </p>
        </div>
        <div className="page-header-actions">
          <Button variant="outline" icon={RefreshCw} onClick={() => refresh()} loading={refreshing}>Refresh jobs</Button>
          <Button variant="primary" icon={Plus} onClick={() => setAddOpen(true)}>Add job</Button>
        </div>
      </div>

      <div className="source-strip">
        <span className="source-strip-label"><Globe size={14} /> Free sources</span>
        {sources.map((s) => <span className="source-chip" key={s.id}>{s.label}</span>)}
        {watchlist.length ? (
          <>
            <span className="source-strip-label source-strip-label-gap"><Building2 size={14} /> Watching</span>
            {watchlist.slice(0, 6).map((w) => <span className="source-chip source-chip-watch" key={`${w.name}-${w.domain}`}>{w.name || w.domain || w.token}</span>)}
            {watchlist.length > 6 ? <span className="source-chip">+{watchlist.length - 6}</span> : null}
          </>
        ) : (
          <button type="button" className="text-link source-add-watch" onClick={() => navigate('/settings#watchlist')}>+ Watch a company’s job board</button>
        )}
      </div>

      {refreshing && jobs.length === 0 ? (
        <Card className="fetching-card">
          <Loader2 size={22} className="spin" />
          <div>
            <strong>Pulling fresh roles from the free job boards…</strong>
            <span>Remotive, Arbeitnow, Remote OK and Jobicy. This usually takes a few seconds.</span>
          </div>
        </Card>
      ) : null}

      <div className="toolbar">
        <div className="search-box">
          <Search size={17} />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, company, skill or location…"
            aria-label="Search jobs"
          />
          {search ? <button type="button" className="search-clear" onClick={() => setSearch('')} aria-label="Clear search"><X size={15} /></button> : null}
        </div>
        <div className="filter-tabs" role="tablist" aria-label="Job filters">
          {filterTabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={filter === t.id} className={`filter-tab ${filter === t.id ? 'active' : ''}`} onClick={() => setFilter(t.id)}>
              {t.label}
              {t.id === 'shortlisted' && counts.shortlisted > 0 ? <i>{counts.shortlisted}</i> : null}
            </button>
          ))}
        </div>
      </div>

      {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}

      {loading ? (
        <Spinner label="Loading jobs…" />
      ) : jobs.length === 0 ? (
        <Card>
          {filter === 'skipped' ? (
            <EmptyState icon={EyeOff} title="Nothing hidden" text="Jobs you skip will sit here so you can bring them back later." />
          ) : filter === 'shortlisted' ? (
            <EmptyState icon={Bookmark} title="No shortlisted jobs yet" text="Tap the bookmark on any role to keep it handy for outreach." action={<Button variant="outline" onClick={() => setFilter('all')}>Browse open roles</Button>} />
          ) : search.trim() ? (
            <EmptyState icon={Search} title={`No roles match “${search}”`} text="Try a broader word, or clear the search to see everything." action={<Button variant="outline" onClick={() => setSearch('')}>Clear search</Button>} />
          ) : (
            <EmptyState
              icon={Briefcase}
              title="No jobs yet"
              text="Refresh to pull live roles from free job boards, or paste a link to a specific posting you found."
              action={<div className="empty-actions-row"><Button icon={RefreshCw} onClick={() => refresh()} loading={refreshing}>Refresh jobs</Button><Button variant="outline" icon={Plus} onClick={() => setAddOpen(true)}>Add job</Button></div>}
            />
          )}
        </Card>
      ) : (
        <>
          <div className="result-count">{jobs.length} role{jobs.length === 1 ? '' : 's'}{search.trim() ? ` matching “${search.trim()}”` : ''} · sorted by fit</div>
          <div className="job-list">
            {jobs.map((job) => (
              <article key={job.id} className={`job-card ${job.status === 'shortlisted' ? 'job-shortlisted' : ''} ${job.status === 'skipped' ? 'job-skipped' : ''}`}>
                <div className="job-card-main">
                  <div className="job-card-top">
                    <ScoreBadge score={job.score} />
                    <div className="job-titles">
                      <button type="button" className="job-title-btn" onClick={() => navigate(`/jobs/${job.id}`)}>
                        <h3>{job.title}</h3>
                      </button>
                      <div className="job-meta">
                        <span><Building2 size={14} /> {job.company}</span>
                        {job.location ? <span><MapPin size={14} /> {job.location}</span> : null}
                        {job.remote ? <span className="meta-remote"><Globe size={13} /> Remote</span> : null}
                        {job.salary ? <span><Wallet size={14} /> {job.salary}</span> : null}
                      </div>
                    </div>
                    <div className="job-card-badges">
                      {job.status === 'shortlisted' ? <span className="badge badge-purple"><BookmarkCheck size={13} /> Shortlisted</span> : null}
                      {job.status === 'skipped' ? <span className="badge badge-muted"><EyeOff size={13} /> Hidden</span> : null}
                      <span className="badge badge-source">{job.source === 'watchlist' ? 'Company board' : job.source === 'import' ? 'Imported' : job.source === 'manual' ? 'Added by you' : `via ${job.source}`}</span>
                    </div>
                  </div>

                  {Array.isArray(job.reasons) && job.reasons.length ? (
                    <ul className="job-reasons">
                      {job.reasons.slice(0, 4).map((r, i) => (
                        <li key={i}><Check size={13} /> <span>{r}</span></li>
                      ))}
                    </ul>
                  ) : null}

                  {job.tags?.length ? (
                    <div className="tag-row">
                      {job.tags.slice(0, 9).map((tag) => <span className="tag" key={tag}>{tag}</span>)}
                      {job.tags.length > 9 ? <span className="tag tag-more">+{job.tags.length - 9}</span> : null}
                    </div>
                  ) : null}

                  <div className="job-foot">
                    <span className="job-posted">{job.posted_at ? `Posted ${formatDate(job.posted_at)}` : job.created_at ? `Added ${relativeTime(job.created_at) || formatDate(job.created_at)}` : ''}</span>
                    <span className={`job-contacts-count ${job.contacts_with_email ? 'has' : ''}`}>
                      <Users size={14} /> {job.contacts_count ? `${job.contacts_count} contact${job.contacts_count === 1 ? '' : 's'}${job.contacts_with_email ? ` · ${job.contacts_with_email} with email` : ''}` : 'No contacts yet'}
                    </span>
                  </div>
                </div>

                <div className="job-card-side">
                  <Button variant="primary" icon={job.contacts_count ? ArrowRight : Sparkles} onClick={() => (job.contacts_count ? navigate(`/jobs/${job.id}`) : discover(job))} loading={busyId === job.id}>
                    {job.contacts_count ? 'View job & contacts' : 'Find hiring contacts'}
                  </Button>
                  <div className="job-side-row">
                    <button type="button" className={`icon-text-btn ${job.status === 'shortlisted' ? 'on' : ''}`} onClick={() => toggleShortlist(job)}>
                      {job.status === 'shortlisted' ? <BookmarkCheck size={15} /> : <Bookmark size={15} />}
                      {job.status === 'shortlisted' ? 'Shortlisted' : 'Shortlist'}
                    </button>
                    <button type="button" className="icon-text-btn" onClick={() => toggleSkip(job)} disabled={busyId === job.id}>
                      {job.status === 'skipped' ? <Undo2 size={15} /> : <CircleSlash size={15} />}
                      {job.status === 'skipped' ? 'Restore' : 'Hide'}
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      <AddJobModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onAdded={(job) => {
          setAddOpen(false);
          if (job?.id) navigate(`/jobs/${job.id}`);
        }}
      />
    </div>
  );
}
