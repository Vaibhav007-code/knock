import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight, CalendarClock, Clock3, Mail, MailCheck, Pause, Plus, Reply, Send, Sparkles,
  Trash2, Users, XCircle, Zap,
} from 'lucide-react';
import { api, formatDateTime, relativeTime, statusLabel } from '../api.js';
import { Button, Card, ConfirmDialog, EmptyState, Spinner, useToast } from '../components/ui.jsx';

const TONE_LABEL = { warm: 'Warm tone', direct: 'Direct tone', formal: 'Formal tone' };

function CampaignCard({ campaign, onOpen, onDelete }) {
  const m = campaign.metrics || {};
  const pct = (n) => (m.total ? Math.min(100, Math.round((n / m.total) * 100)) : 0);
  const canDelete = ['draft', 'cancelled'].includes(campaign.status);
  return (
    <Card className="campaign-card">
      <div className="campaign-card-head">
        <div>
          <div className="spotlight-tags">
            <span className={`status-pill status-${campaign.status}`}>{statusLabel(campaign.status)}</span>
            <span className={`mode-pill mode-${campaign.mode}`}>{campaign.mode === 'live' ? 'Live via Gmail' : 'Dry run'}</span>
            <span className="tone-pill">{TONE_LABEL[campaign.tone] || campaign.tone}</span>
          </div>
          <button type="button" className="campaign-name-btn" onClick={onOpen}><h3>{campaign.name}</h3></button>
          <p className="campaign-sub">
            <Clock3 size={13} /> Up to {campaign.daily_limit}/day · {campaign.window_start}–{campaign.window_end} ({campaign.timezone})
            {campaign.next_activity_at ? <> · next activity {formatDateTime(campaign.next_activity_at)}</> : campaign.status === 'draft' ? ' · not launched yet' : ''}
          </p>
        </div>
        <div className="campaign-card-actions">
          <Button variant="primary" size="sm" onClick={onOpen}>Open <ArrowRight size={14} /></Button>
          {canDelete ? (
            <button type="button" className="icon-btn icon-btn-danger" onClick={onDelete} aria-label={`Delete ${campaign.name}`} title="Delete campaign"><Trash2 size={16} /></button>
          ) : null}
        </div>
      </div>

      <div className="campaign-metrics-row">
        <div className="cm-item"><strong>{m.total || 0}</strong><span>Total</span></div>
        <div className="cm-item"><strong>{m.pending || 0}</strong><span>Pending</span></div>
        <div className="cm-item"><strong>{m.initial_sent || 0}</strong><span>Sent</span></div>
        <div className="cm-item"><strong>{m.replied || 0}</strong><span>Replied</span></div>
        <div className="cm-item"><strong>{m.followed_up || 0}</strong><span>Follow-ups</span></div>
        <div className="cm-item"><strong>{m.bounced || 0}</strong><span>Bounced</span></div>
        <div className="cm-item cm-rate"><strong>{m.reply_rate || 0}%</strong><span>Reply rate</span></div>
      </div>

      <div className="progress-bar progress-bar-lg" aria-hidden="true">
        <i className="seg seg-sent" style={{ width: `${pct(m.initial_sent || 0)}%` }} />
        <i className="seg seg-replied" style={{ width: `${pct(m.replied || 0)}%` }} />
      </div>
      <div className="campaign-card-foot">
        <span>Created {formatDateTime(campaign.created_at)}{campaign.launched_at ? ` · launched ${relativeTime(campaign.launched_at) || formatDateTime(campaign.launched_at)}` : ''}</span>
        <div className="campaign-foot-icons">
          <span><Users size={13} /> {m.total || 0} contacts</span>
          {m.failed ? <span className="text-danger"><XCircle size={13} /> {m.failed} failed</span> : null}
        </div>
      </div>
    </Card>
  );
}

export default function Campaigns() {
  const navigate = useNavigate();
  const toast = useToast();
  const [campaigns, setCampaigns] = useState(null);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [filter, setFilter] = useState('all');

  const load = useCallback(async () => {
    try {
      const data = await api('/api/campaigns');
      setCampaigns(data.campaigns || []);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, [load]);

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await api(`/api/campaigns/${deleting.id}`, { method: 'DELETE' });
      toast(`Deleted “${deleting.name}”.`, 'success');
      setDeleting(null);
      await load();
    } catch (e) {
      toast(e.message, 'error');
    } finally { setDeleteBusy(false); }
  }

  if (!campaigns && !error) return <div className="page"><Spinner label="Loading campaigns…" /></div>;

  const all = campaigns || [];
  const tabs = [
    { id: 'all', label: 'All', count: all.length },
    { id: 'draft', label: 'Drafts', count: all.filter((c) => c.status === 'draft').length },
    { id: 'active', label: 'Active', count: all.filter((c) => c.status === 'active').length },
    { id: 'paused', label: 'Paused', count: all.filter((c) => c.status === 'paused').length },
    { id: 'completed', label: 'Completed', count: all.filter((c) => c.status === 'completed').length },
  ];
  const visible = filter === 'all' ? all : all.filter((c) => c.status === filter);

  return (
    <div className="page campaigns-page">
      <div className="page-header">
        <div className="page-header-copy">
          <div className="eyebrow">Campaigns</div>
          <h1>Outreach in motion</h1>
          <p>Draft, review and launch grounded email sequences. Every campaign pauses the moment someone replies, and respects your daily limit and send window.</p>
        </div>
        <div className="page-header-actions">
          <Button variant="primary" icon={Plus} onClick={() => navigate('/campaigns/new')}>New campaign</Button>
        </div>
      </div>

      {error ? <div className="alert alert-error"><XCircle size={16} /><span>{error}</span></div> : null}

      {all.length > 0 ? (
        <>
          <div className="filter-tabs campaigns-tabs" role="tablist" aria-label="Campaign filters">
            {tabs.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={filter === t.id} className={`filter-tab ${filter === t.id ? 'active' : ''}`} onClick={() => setFilter(t.id)}>
                {t.label} <i>{t.count}</i>
              </button>
            ))}
          </div>
          {visible.length === 0 ? (
            <Card><EmptyState icon={Send} title="Nothing in this lane" text="Try another filter to see your other campaigns." action={<Button variant="outline" onClick={() => setFilter('all')}>Show all</Button>} /></Card>
          ) : (
            <div className="campaign-grid">
              {visible.map((c) => (
                <CampaignCard key={c.id} campaign={c} onOpen={() => navigate(`/campaigns/${c.id}`)} onDelete={() => setDeleting(c)} />
              ))}
            </div>
          )}
        </>
      ) : (
        <Card>
          <EmptyState
            icon={Send}
            title="No campaigns yet"
            text="Pick a few leads, choose a tone and let Knock write the first drafts. Nothing sends until you launch — and dry-run mode lets you rehearse for free."
            action={<Button icon={Plus} onClick={() => navigate('/campaigns/new')}>Start a campaign</Button>}
          />
        </Card>
      )}

      <div className="campaigns-help">
        <Sparkles size={18} />
        <div>
          <strong>How a campaign works</strong>
          <p>Draft <ArrowRight size={12} /> review each email and its reply score <ArrowRight size={12} /> launch in dry-run or live <ArrowRight size={12} /> Knock spaces sends across your window, follows up on schedule, and stops on reply, bounce or opt-out.</p>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(deleting)}
        title={`Delete “${deleting?.name || ''}”?`}
        text="This removes the campaign and its email drafts permanently. Sent campaigns can’t be deleted, only cancelled."
        confirmLabel="Delete campaign"
        danger
        loading={deleteBusy}
        onConfirm={confirmDelete}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}
