import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight, BadgeCheck, Briefcase, CalendarClock, Check, CircleDollarSign, Clock3, FileText,
  Inbox, Lock, Mail, PenLine, Search, Send, ShieldCheck, Sparkles, Target, Users, Wand2,
} from 'lucide-react';
import { api } from '../api.js';

const STEPS = [
  {
    icon: FileText,
    title: 'Drop in your resume',
    text: 'Upload a PDF, DOCX or plain text. Knock pulls out your skills, real results and links locally — no account needed.',
  },
  {
    icon: Search,
    title: 'Find roles that fit',
    text: 'Pull live openings from free job boards and company career pages, ranked against your goals with a plain-English “why”.',
  },
  {
    icon: Users,
    title: 'Meet the hiring human',
    text: 'Knock reads public team pages for the people who actually own the role, with the source link and public evidence attached.',
  },
  {
    icon: PenLine,
    title: 'Draft a grounded note',
    text: 'A short email in your voice: why this company, one or two real results from your resume, one easy ask. Scored out of 10.',
  },
  {
    icon: Send,
    title: 'Send, follow up, stop on reply',
    text: 'Goes out from your own Gmail on a polite schedule. Follow-ups pause the moment someone replies, bounces or opts out.',
  },
];

const FEATURES = [
  {
    icon: Target,
    title: 'Match scores you can argue with',
    text: 'Every role gets a 0–100 fit score with reasons — skills, role, location, work type — so you know why it is at the top.',
    tone: 'lilac',
  },
  {
    icon: Users,
    title: 'Contacts with receipts',
    text: 'Each person carries their title, a relevance score, a rationale and a link back to where the info was published.',
    tone: 'mint',
  },
  {
    icon: Wand2,
    title: 'Emails that stay honest',
    text: 'Under 120 words, grounded only in your resume. No invented numbers, no “I hope this finds you well”. A reply score tells you what to fix.',
    tone: 'peach',
  },
  {
    icon: CalendarClock,
    title: 'A calm sending rhythm',
    text: 'Default 20 emails a day spread across your working hours, follow-ups at day 3 and 7, all inside your timezone.',
    tone: 'sky',
  },
  {
    icon: Inbox,
    title: 'Replies and bounces sorted',
    text: 'Knock checks your inbox, logs real replies, ignores out-of-office auto-replies, and suppresses bounces and opt-outs automatically.',
    tone: 'lemon',
  },
  {
    icon: Lock,
    title: 'Yours, on your machine',
    text: 'Jobs, contacts, campaigns and credentials live in a local database on this computer. Your App Password is encrypted at rest.',
    tone: 'rose',
  },
];

const FREE_STACK = [
  ['Job feeds', 'Remotive, Arbeitnow, RemoteOK, Jobicy — free public APIs, no keys.'],
  ['Company boards', 'Greenhouse, Lever and Ashby career pages for companies you follow.'],
  ['Resume parsing', 'Local PDF, DOCX and text extraction. Nothing uploaded to a server.'],
  ['Email drafting', 'Built-in deterministic writer, optional local Ollama model, zero paid tokens.'],
  ['Sending', 'Your own Gmail through an App Password. No sending fee, no per-email markup.'],
  ['Storage', 'One SQLite file on your disk. No metered database, no seat licence.'],
];

function Brand() {
  return (
    <Link to="/" className="landing-brand" aria-label="Knock home">
      <span className="brand-mark">k</span>
      <span className="brand-word">knock<span className="brand-dot">.</span></span>
    </Link>
  );
}

function HeroMock() {
  return (
    <div className="hero-mock" aria-hidden="true">
      <div className="mock-window">
        <div className="mock-titlebar">
          <span className="mock-dots"><i /><i /><i /></span>
          <span className="mock-url">knock · local</span>
          <span className="mock-live"><span /> running</span>
        </div>
        <div className="mock-body">
          <div className="mock-job">
            <div>
              <span className="mock-kicker">Strong fit · 91</span>
              <strong>Data Analyst</strong>
              <small>Northstar Labs · Remote (India) · ₹8–12 LPA</small>
            </div>
            <span className="mock-chip">SQL · Python</span>
          </div>
          <div className="mock-contact">
            <div className="mock-avatar">PS</div>
            <div className="mock-contact-copy">
              <strong>Priya Shah</strong>
              <small>Head of Analytics · owns hiring for this role</small>
              <span className="mock-badge public"><BadgeCheck size={11} /> Public email on team page</span>
            </div>
          </div>
          <div className="mock-mail">
            <div className="mock-mail-head">
              <span>To: priya@northstarlabs.example</span>
              <span className="mock-score">9<span>/10</span></span>
            </div>
            <div className="mock-subject">Data Analyst at Northstar Labs — quick question</div>
            <div className="mock-lines">
              <p>Hi Priya,</p>
              <p>I saw Northstar Labs is hiring a Data Analyst, and the SQL and Python focus stood out to me.</p>
              <p>I built a SQL and Power BI dashboard used by 600 students weekly, cutting manual reporting from 6 hours to 45 minutes.</p>
              <p className="mock-faded">Would you be open to a 15-minute chat this week…</p>
            </div>
          </div>
        </div>
      </div>
      <div className="mock-float mock-float-a">
        <Clock3 size={15} />
        <div><strong>Next send · 10:42</strong><small>2 of 20 today · 9:00–17:00 IST</small></div>
      </div>
      <div className="mock-float mock-float-b">
        <Inbox size={15} />
        <div><strong>Reply detected</strong><small>Sequence stopped for Priya</small></div>
        <Check size={15} className="mock-check" />
      </div>
    </div>
  );
}

export default function Landing() {
  const navigate = useNavigate();
  const [dashboard, setDashboard] = useState(null);
  useEffect(() => {
    let alive = true;
    api('/api/dashboard').then((d) => { if (alive) setDashboard(d); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const hasProfile = Boolean(dashboard?.profile?.onboardingComplete);
  return (
    <div className="landing">
      <header className="landing-nav">
        <Brand />
        <nav className="landing-links" aria-label="Landing">
          <a href="#how">How it works</a>
          <a href="#features">What you get</a>
          <a href="#free">Why it’s free</a>
          <a href="#ethics">Ground rules</a>
        </nav>
        <div className="landing-nav-cta">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate(hasProfile ? '/dashboard' : '/onboarding')}>
            {hasProfile ? 'Open dashboard' : 'Set up profile'}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => navigate('/onboarding')}>
            Start free <ArrowRight size={15} />
          </button>
        </div>
      </header>

      <main>
        <section className="hero">
          <div className="hero-copy">
            <div className="hero-eyebrow">
              <Sparkles size={14} /> Zero-cost outreach agent · runs on your machine
            </div>
            <h1>
              Find the job.<br />
              Find the <span className="hero-mark">human.</span><br />
              Send the note.
            </h1>
            <p className="hero-sub">
              Knock is your local career wingman. It turns your resume into a shortlist of real jobs,
              finds the people who actually own the hiring, writes a grounded email under 120 words,
              and follows up from your own Gmail — without credits, subscriptions or paid APIs.
            </p>
            <div className="hero-actions">
              <button type="button" className="btn btn-primary btn-lg" onClick={() => navigate(hasProfile ? '/dashboard' : '/onboarding')}>
                {hasProfile ? 'Back to dashboard' : 'Build my outreach engine'} <ArrowRight size={18} />
              </button>
              <a href="#how" className="btn btn-outline btn-lg">See the loop</a>
            </div>
            <ul className="hero-trust">
              <li><Check size={15} /> No sign-up</li>
              <li><Check size={15} /> No credits or tokens</li>
              <li><Check size={15} /> Your Gmail, your data</li>
            </ul>
          </div>
          <HeroMock />
        </section>

        <section className="landing-strip" aria-label="The loop">
          <div className="strip-track">
            {['Resume in', 'Jobs ranked', 'Hiring humans found', 'Grounded drafts', 'Gmail send', 'Replies tracked', 'Follow-ups stop on reply'].map((item, i) => (
              <React.Fragment key={item}>
                <span>{item}</span>
                {i < 6 ? <i>✦</i> : null}
              </React.Fragment>
            ))}
          </div>
        </section>

        <section className="landing-section" id="how">
          <div className="section-head">
            <div className="eyebrow">The loop</div>
            <h2>Five steps. Then it quietly does the boring part.</h2>
            <p>Same rhythm as a great recruiter working on your side: research first, personal note second, polite persistence third.</p>
          </div>
          <ol className="steps-grid">
            {STEPS.map(({ icon: Icon, title, text }, index) => (
              <li key={title} className="step-card">
                <div className="step-top">
                  <span className="step-num">0{index + 1}</span>
                  <span className="step-icon"><Icon size={21} /></span>
                </div>
                <h3>{title}</h3>
                <p>{text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="landing-section landing-section-alt" id="features">
          <div className="section-head">
            <div className="eyebrow">What you get</div>
            <h2>Everything you need to run outreach properly.</h2>
            <p>Not a lead list sold to ten other people. A working pipeline from “I’m looking” to “let’s talk”.</p>
          </div>
          <div className="feature-grid">
            {FEATURES.map(({ icon: Icon, title, text, tone }) => (
              <article key={title} className={`feature-card feature-${tone}`}>
                <span className="feature-icon"><Icon size={22} /></span>
                <h3>{title}</h3>
                <p>{text}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="landing-section" id="free">
          <div className="free-wrap">
            <div className="free-copy">
              <div className="eyebrow">Why it’s actually free</div>
              <h2>No credits. No per-email tax. No trial that expires.</h2>
              <p>
                Most outreach tools charge per contact or per credit because they rent data and sending infrastructure.
                Knock flips that: it uses free public job APIs, reads public company pages politely, writes with a
                built-in local writer, and sends through the Gmail account you already have.
              </p>
              <div className="free-callout">
                <CircleDollarSign size={22} />
                <div>
                  <strong>Total software cost: ₹0 / $0</strong>
                  <span>The only thing it spends is a little time between sends — and your good judgement on the drafts.</span>
                </div>
              </div>
              <button type="button" className="btn btn-ink btn-md" onClick={() => navigate('/onboarding')}>
                Start with your resume <ArrowRight size={16} />
              </button>
            </div>
            <div className="free-list">
              {FREE_STACK.map(([label, text], i) => (
                <div className="free-row" key={label}>
                  <span className="free-num">{String(i + 1).padStart(2, '0')}</span>
                  <div>
                    <strong>{label}</strong>
                    <p>{text}</p>
                  </div>
                  <span className="free-tag">free</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="landing-section landing-section-alt" id="ethics">
          <div className="section-head">
            <div className="eyebrow">Ground rules</div>
            <h2>Outreach that you’d be happy to receive.</h2>
            <p>Knock is deliberately small and polite. A human reading your email should never feel spammed.</p>
          </div>
          <div className="ethics-grid">
            <div className="ethic-card">
              <span className="ethic-icon ethic-green"><ShieldCheck size={22} /></span>
              <h3>Public sources only</h3>
              <p>Contact details come from pages a company publishes — team pages, about pages, press releases. Every contact keeps its source link.</p>
            </div>
            <div className="ethic-card">
              <span className="ethic-icon ethic-amber"><BadgeCheck size={22} /></span>
              <h3>Inferred emails are labelled</h3>
              <p>If a work email can only be inferred from a company’s public pattern, it is badged “Inferred pattern” and excluded unless you explicitly opt in.</p>
            </div>
            <div className="ethic-card">
              <span className="ethic-icon ethic-purple"><Mail size={22} /></span>
              <h3>One polite follow-up schedule</h3>
              <p>Two follow-ups at most by default. A reply, bounce, or opt-out stops the sequence immediately and adds the address to your do-not-contact list.</p>
            </div>
          </div>
        </section>

        <section className="cta-band">
          <div className="cta-band-copy">
            <h2>Your next role probably starts with one short email.</h2>
            <p>Upload your resume, set what you’re looking for, and see your first ranked matches in a couple of minutes.</p>
          </div>
          <div className="cta-band-actions">
            <button type="button" className="btn btn-accent btn-lg" onClick={() => navigate('/onboarding')}>
              Open Knock <ArrowRight size={18} />
            </button>
            <span><Lock size={13} /> Everything stays on this computer</span>
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="footer-brand">
          <Brand />
          <p>An original, local-first outreach agent. Built as a functional alternative in the zero-cost category — not affiliated with any other service.</p>
        </div>
        <div className="footer-cols">
          <div>
            <strong>Product</strong>
            <button type="button" onClick={() => navigate('/onboarding')}>Onboarding</button>
            <button type="button" onClick={() => navigate('/jobs')}>Jobs</button>
            <button type="button" onClick={() => navigate('/campaigns')}>Campaigns</button>
          </div>
          <div>
            <strong>Workspace</strong>
            <button type="button" onClick={() => navigate('/dashboard')}>Dashboard</button>
            <button type="button" onClick={() => navigate('/inbox')}>Inbox</button>
            <button type="button" onClick={() => navigate('/settings')}>Settings</button>
          </div>
          <div>
            <strong>Promises</strong>
            <span>No credits</span>
            <span>No paid APIs</span>
            <span>No guessed test sends</span>
          </div>
        </div>
        <div className="footer-base">
          <span>© {new Date().getFullYear()} Knock</span>
          <span>Made to run locally with Node, SQLite and your own Gmail.</span>
        </div>
      </footer>
    </div>
  );
}
