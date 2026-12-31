import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Activity, ArrowRight, ArrowUpRight, BadgeCheck, Briefcase, Check, CheckCircle2, Circle, Clock3,
  FileText, Inbox, Mail, MailCheck, PenLine, Plus, RefreshCw, Send, Sparkles, Target, Users, XCircle, Zap,
} from 'lucide-react';
import { api, formatDateTime, relativeTime, statusLabel } from '../api.js';
import { Button, Card, EmptyState, ScoreBadge, Spinner, useToast } from '../components/ui.jsx';

const EVENT_ICON = {
  resume_parsed: FileText,
  profile_updated: Target,
  jobs_refreshed: Briefcase,
  contacts_discovered: Users,
  contact_added: Users,
  campaign_created: PenLine,
  campaign_launched: Send,
  emails_regenerated: PenLine,
  email_sent: Mail,
  email_bounced: XCircle,
  email_failed: XCircle,
  followup_sent: RefreshCw,
  followup_failed: XCircle,
  reply: Inbox,
  opt_out: XCircle,
  auto_reply: Inbox,
  campaign_paused: Clock3,
  campaign_cancelled: XCircle,
  campaign_completed: CheckCircle2,
  campaign_rescheduled: Clock3,
  email_connected: MailCheck,
  email_disconnected: Mail,
  test_email_sent: Mail,
};

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

function FlowStep({ done, active, icon: Icon, step, title, text, to, cta }) {
  return (
    <div className={`flow-step ${done ? 'done' : ''} ${active ? 'active' : ''}`}>
      <div className="flow-step-top">
        <span className="flow-step-icon">{done ? <Check size={18} /> : <Icon size={18} />}</span>
        <span className="flow-step-num">Step {step}</span>
        {done ? <span className="flow-done-tag">Done</span> : active ? <span className="flow-now-tag">Up next</span> : null}
      </div>
      <h3>{title}</h3>
      <p>{text}</p>
      <Link to={to} className={`flow-link ${active ? 'flow-link-strong' : ''}`}>
        {done ? 'Revisit' : cta} <ArrowRight size={15} />
      </Link>
    </div>
  );
}

export default function Dashboard() {
  const navigate = useNavigate();
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [ticking, setTicking] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api('/api/dashboard');
      setData(d);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 20000);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, [load]);

  async function runTick() {
    setTicking(true);
    try {
      const res = await api('/api/scheduler/tick', { method: 'POST' });
      toast(res.sent ? `Scheduler ran: ${res.sent} email${res.sent === 1 ? '' : 's'} processed${res.simulated ? ` (${res.simulated} simulated)` : ''}.` : 'Scheduler checked — nothing was due right now.', res.sent ? 'success' : 'info');
      await load();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setTicking(false);
    }
  }

  if (error && !data) {
    return (
      <div className="page">
        <EmptyState icon={XCircle} title="Couldn’t load your dashboard" text={error} action={<Button onClick={load}>Try again</Button>} />
      </div>
    );
  }
  if (!data) {
    return <div className="page"><Spinner label="Loading your workspace…" /></div>;
  }

  const profileDone = Boolean(data.profile?.onboardingComplete);
  const hasJobs = data.jobs.total > 0;
  const hasContacts = data.contacts.total > 0;
  const hasCampaign = data.campaigns.total > 0;
  const hasSent = data.outreach.initial_sent > 0;
  const stepsDone = [profileDone, hasJobs, hasContacts, hasCampaign, hasSent].filter(Boolean).length;
  const allSetup = stepsDone === 5;
  const nextStep = !profileDone ? 1 : !hasJobs ? 2 : !hasContacts ? 3 : !hasCampaign ? 4 : !hasSent ? 5 : 0;
  const firstName = (data.profile?.name || 'there').split(/\s+/)[0];

  return (
    <div className="page dashboard-page">
      <div className="page-header">
        <div className="page-header-copy">
          <div className="eyebrow">{new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</div>
          <h1>{greeting()}, {firstName}.</h1>
          <p>
            {allSetup
              ? 'Your outreach engine is running. Here’s what’s moving today.'
              : 'Here’s your workspace. Follow the five steps below and Knock will take it from there.'}
          </p>
        </div>
        <div className="page-header-actions">
          <Button variant="outline" icon={RefreshCw} onClick={runTick} loading={ticking} title="Run the scheduler once right now, for example after changing your send window">Run scheduler tick</Button>
          <Button variant="primary" icon={Plus} onClick={() => navigate('/campaigns/new')}>New campaign</Button>
        </div>
      </div>

      {!profileDone ? (
        <div className="alert alert-info dash-alert">
          <Sparkles size={18} />
          <div>
            <strong>First, tell Knock who you are.</strong>
            <span>Upload a resume and set a target role — it takes about two minutes.</span>
          </div>
          <Button size="sm" onClick={() => navigate('/onboarding')}>Start setup</Button>
        </div>
      ) : null}

      <div className="stat-grid">
        <button type="button" className="stat-card stat-lilac" onClick={() => navigate('/jobs')}>
          <div className="stat-card-top"><span className="stat-icon"><Briefcase size={19} /></span><ArrowUpRight size={17} className="stat-arrow" /></div>
          <div className="stat-num">{data.jobs.total}</div>
          <div className="stat-label">Jobs ranked</div>
          <div className="stat-sub"><strong>{data.jobs.strong}</strong> strong fits · {data.watchlist_count} watched {data.watchlist_count === 1 ? 'company' : 'companies'}</div>
        </button>
        <button type="button" className="stat-card stat-mint" onClick={() => navigate('/leads')}>
          <div className="stat-card-top"><span className="stat-icon"><Users size={19} /></span><ArrowUpRight size={17} className="stat-arrow" /></div>
          <div className="stat-num">{data.contacts.total}</div>
          <div className="stat-label">Hiring contacts</div>
          <div className="stat-sub"><strong>{data.contacts.with_email}</strong> with public email · {data.contacts.inferred} inferred</div>
        </button>
        <button type="button" className="stat-card stat-peach" onClick={() => navigate('/campaigns')}>
          <div className="stat-card-top"><span className="stat-icon"><Send size={19} /></span><ArrowUpRight size={17} className="stat-arrow" /></div>
          <div className="stat-num">{data.outreach.initial_sent}</div>
          <div className="stat-label">Emails sent</div>
          <div className="stat-sub"><strong>{data.outreach.followed_up}</strong> follow-ups · {data.outreach.pending} pending</div>
        </button>
        <button type="button" className="stat-card stat-sky" onClick={() => navigate('/inbox')}>
          <div className="stat-card-top"><span className="stat-icon"><Inbox size={19} /></span><ArrowUpRight size={17} className="stat-arrow" /></div>
          <div className="stat-num">{data.outreach.replied}</div>
          <div className="stat-label">Replies</div>
          <div className="stat-sub"><strong>{data.outreach.reply_rate}%</strong> reply rate · {data.outreach.bounced} bounced</div>
        </button>
      </div>

      {!allSetup ? (
        <section className="section-block">
          <div className="section-title-row">
            <div>
              <h2>Your path to the first reply</h2>
              <p>Five small steps. You can jump ahead at any point.</p>
            </div>
            <span className="progress-pill">{stepsDone} of 5 done</span>
          </div>
          <div className="flow-grid">
            <FlowStep
              step={1} icon={FileText} title="Build your profile" text="Resume, proof points and target role."
              to="/profile" cta="Open profile" done={profileDone} active={nextStep === 1}
            />
            <FlowStep
              step={2} icon={Briefcase} title="Pull in jobs" text="Ranked roles from free boards and company sites."
              to="/jobs" cta="Find jobs" done={hasJobs} active={nextStep === 2}
            />
            <FlowStep
              step={3} icon={Users} title="Find the hiring human" text="Public team pages, titles and evidence."
              to="/jobs" cta="Pick a job" done={hasContacts} active={nextStep === 3}
            />
            <FlowStep
              step={4} icon={PenLine} title="Draft a campaign" text="Short, grounded emails with a reply score."
              to={hasContacts ? '/leads' : '/jobs'} cta="Choose leads" done={hasCampaign} active={nextStep === 4}
            />
            <FlowStep
              step={5} icon={Send} title="Send & follow up" text="Start in dry-run, then switch on Gmail when ready."
              to="/campaigns" cta="Review campaigns" done={hasSent} active={nextStep === 5}
            />
          </div>
        </section>
      ) : null}

      <div className="dash-columns">
        <section className="dash-main">
          <div className="section-title-row">
            <div>
              <h2>Campaign spotlight</h2>
              <p>Live numbers refresh automatically every 20 seconds.</p>
            </div>
            <Link to="/campaigns" className="text-link">All campaigns <ArrowRight size={14} /></Link>
          </div>
          {data.latest_campaign ? (
            <Card className="campaign-spotlight">
              <div className="spotlight-head">
                <div>
                  <div className="spotlight-tags">
                    <span className={`status-pill status-${data.latest_campaign.status}`}>{statusLabel(data.latest_campaign.status)}</span>
                    <span className={`mode-pill mode-${data.latest_campaign.mode}`}>{data.latest_campaign.mode === 'live' ? 'Live via Gmail' : 'Dry run'}</span>
                  </div>
                  <h3>{data.latest_campaign.name}</h3>
                  <p>
                    {data.latest_campaign.tone} tone · up to {data.latest_campaign.daily_limit}/day · window {data.latest_campaign.window_start}–{data.latest_campaign.window_end}
                  </p>
                </div>
                <Button onClick={() => navigate(`/campaigns/${data.latest_campaign.id}`)}>Open campaign <ArrowRight size={15} /></Button>
              </div>
              <div className="spotlight-metrics">
                {[
                  ['Total', data.latest_campaign.metrics.total],
                  ['Pending', data.latest_campaign.metrics.pending],
                  ['Sent', data.latest_campaign.metrics.initial_sent],
                  ['Replied', data.latest_campaign.metrics.replied],
                  ['Follow-ups', data.latest_campaign.metrics.followed_up],
                  ['Bounced', data.latest_campaign.metrics.bounced],
                ].map(([label, value]) => (
                  <div className="spot-metric" key={label}>
                    <strong>{value}</strong>
                    <span>{label}</span>
                  </div>
                ))}
              </div>
              <div className="progress-bar" aria-hidden="true">
                <i className="seg seg-sent" style={{ width: `${data.latest_campaign.metrics.total ? (data.latest_campaign.metrics.initial_sent / data.latest_campaign.metrics.total) * 100 : 0}%` }} />
                <i className="seg seg-replied" style={{ width: `${data.latest_campaign.metrics.total ? (data.latest_campaign.metrics.replied / data.latest_campaign.metrics.total) * 100 : 0}%` }} />
              </div>
              <div className="spotlight-foot">
                <span><Clock3 size={14} /> {data.latest_campaign.next_activity_at ? `Next activity ${formatDateTime(data.latest_campaign.next_activity_at)}` : data.latest_campaign.status === 'draft' ? 'Not launched yet' : 'No further activity scheduled'}</span>
                {data.latest_campaign.status === 'draft' ? (
                  <button type="button" className="text-link" onClick={() => navigate(`/campaigns/${data.latest_campaign.id}`)}>Review & launch <ArrowRight size={14} /></button>
                ) : null}
              </div>
            </Card>
          ) : (
            <Card className="dash-empty">
              <EmptyState
                icon={Send}
                title="No campaigns yet"
                text="Once you have a few leads with emails, Knock writes the drafts and schedules them politely."
                action={<Button variant="primary" onClick={() => navigate(hasContacts ? '/leads' : '/jobs')}>{hasContacts ? 'Choose leads' : 'Start with jobs'}</Button>}
              />
            </Card>
          )}

          {data.latest_campaign?.emails?.length && data.latest_campaign.status !== 'draft' ? (
            <div className="mini-queue">
              {data.latest_campaign.emails.slice(0, 4).map((e) => (
                <button type="button" key={e.id} className="mini-queue-row" onClick={() => navigate(`/campaigns/${data.latest_campaign.id}`)}>
                  <span className={`queue-dot queue-${e.status}`} />
                  <span className="mini-queue-main">
                    <strong>{e.contact_name}</strong>
                    <small>{e.company} · {e.job_title}</small>
                  </span>
                  <span className={`status-pill status-${e.status}`}>{statusLabel(e.status)}</span>
                  <ScoreBadge score={e.score} kind="reply" />
                </button>
              ))}
            </div>
          ) : null}
        </section>

        <aside className="dash-side">
          <div className="section-title-row">
            <div>
              <h2>Activity</h2>
              <p>What Knock has done recently.</p>
            </div>
          </div>
          <Card className="activity-card">
            {data.events.length ? (
              <ol className="activity-list">
                {data.events.map((ev) => {
                  const Icon = EVENT_ICON[ev.type] || Activity;
                  return (
                    <li key={ev.id} className={`activity-item activity-${ev.type}`}>
                      <span className="activity-icon"><Icon size={15} /></span>
                      <div>
                        <strong>{ev.title}</strong>
                        {ev.detail ? <p>{ev.detail}</p> : null}
                        <small title={formatDateTime(ev.created_at)}>{relativeTime(ev.created_at) || formatDateTime(ev.created_at)}</small>
                      </div>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <EmptyState icon={Activity} title="Nothing yet" text="Your activity will show up here as you go." />
            )}
          </Card>

          <Card className="tip-card">
            <div className="tip-head"><Zap size={17} /><strong>Zero-cost tip</strong></div>
            <p>Connect Gmail only when your drafts look right. Until then, campaigns run in dry-run mode — Knock simulates every send so you can check timing and follow-ups for free.</p>
            <Link to="/settings" className="text-link">{data.email_connected ? 'Email settings' : 'Connect Gmail'} <ArrowRight size={14} /></Link>
          </Card>
        </aside>
      </div>
    </div>
  );
}
