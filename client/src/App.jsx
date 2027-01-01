import React, { useEffect, useState } from 'react';
import { NavLink, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  Briefcase, Inbox, LayoutDashboard, LogOut, MailCheck, Send, Settings, UserRound, Users, Zap,
} from 'lucide-react';
import { api } from './api.js';
import { AuthContext, useAuth } from './auth-context.js';
import { ToastProvider } from './components/ui.jsx';
import Login from './pages/Login.jsx';
import Landing from './pages/Landing.jsx';
import Onboarding from './pages/Onboarding.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Jobs from './pages/Jobs.jsx';
import JobDetail from './pages/JobDetail.jsx';
import Leads from './pages/Leads.jsx';
import Campaigns from './pages/Campaigns.jsx';
import CampaignNew from './pages/CampaignNew.jsx';
import CampaignDetail from './pages/CampaignDetail.jsx';
import InboxPage from './pages/Inbox.jsx';
import SettingsPage from './pages/Settings.jsx';

const NAV = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/jobs', label: 'Jobs', icon: Briefcase },
  { to: '/leads', label: 'Leads', icon: Users },
  { to: '/campaigns', label: 'Campaigns', icon: Send },
  { to: '/inbox', label: 'Inbox', icon: Inbox },
];

function Brand({ compact = false }) {
  return (
    <span className={`brand ${compact ? 'brand-compact' : ''}`}>
      <span className="brand-mark">k</span>
      <span className="brand-word">knock<span className="brand-dot">.</span></span>
    </span>
  );
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [pathname]);
  return null;
}

function AppLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const auth = useAuth();
  const [summary, setSummary] = useState(null);
  useEffect(() => {
    let alive = true;
    api('/api/dashboard').then((data) => { if (alive) setSummary(data); }).catch(() => {});
    return () => { alive = false; };
  }, [location.pathname]);

  const inboxCount = summary?.outreach?.replied || 0;
  const activeCount = summary?.campaigns?.active || 0;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button type="button" className="sidebar-brand" onClick={() => navigate('/dashboard')} aria-label="Knock dashboard">
          <Brand />
        </button>
        <nav className="side-nav" aria-label="Main">
          <div className="side-label">Workspace</div>
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}>
              <Icon size={18} />
              <span>{label}</span>
              {to === '/inbox' && inboxCount > 0 ? <span className="side-count">{inboxCount}</span> : null}
              {to === '/campaigns' && activeCount > 0 ? <span className="side-count side-count-live">{activeCount}</span> : null}
            </NavLink>
          ))}
          <div className="side-label side-label-gap">Setup</div>
          <NavLink to="/profile" className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}>
            <UserRound size={18} /><span>Profile</span>
          </NavLink>
          <NavLink to="/settings" className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}>
            <Settings size={18} /><span>Settings</span>
          </NavLink>
        </nav>

        <div className="sidebar-foot">
          {summary?.profile?.name ? (
            <div className="side-profile">
              <div className="side-profile-avatar">{summary.profile.name.slice(0, 1).toUpperCase()}</div>
              <div>
                <strong>{summary.profile.name}</strong>
                <span>{summary.profile.targetRole || 'Set a target role'}</span>
              </div>
            </div>
          ) : (
            <button type="button" className="side-cta" onClick={() => navigate('/onboarding')}>
              <Zap size={16} /><span>Set up your profile</span>
            </button>
          )}
          <button type="button" className={`connect-chip ${summary?.email_connected ? 'on' : ''}`} onClick={() => navigate('/settings')}>
            <MailCheck size={15} />
            <span>{summary?.email_connected ? 'Gmail connected' : summary === null ? 'Checking…' : 'Gmail not connected'}</span>
            <i />
          </button>
          {auth.required ? (
            <button type="button" className="side-lock" onClick={auth.logout}>
              <LogOut size={15} /><span>Sign out</span>
            </button>
          ) : null}
        </div>
      </aside>

      <header className="mobile-top">
        <button type="button" className="mobile-brand" onClick={() => navigate('/dashboard')} aria-label="Knock dashboard"><Brand compact /></button>
        <div className="mobile-top-actions">
          <NavLink to="/profile" className="icon-btn" aria-label="Profile"><UserRound size={19} /></NavLink>
          <NavLink to="/settings" className="icon-btn" aria-label="Settings"><Settings size={19} /></NavLink>
          {auth.required ? (
            <button type="button" className="icon-btn" onClick={auth.logout} aria-label="Sign out"><LogOut size={18} /></button>
          ) : null}
        </div>
      </header>

      <main className="app-main">
        <Outlet />
      </main>

      <nav className="bottom-nav" aria-label="Mobile navigation">
        {NAV.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} className={({ isActive }) => `bottom-link ${isActive ? 'active' : ''}`}>
            <span className="bottom-icon-wrap">
              <Icon size={20} />
              {to === '/inbox' && inboxCount > 0 ? <i className="bottom-dot" /> : null}
            </span>
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

function NotFound() {
  const navigate = useNavigate();
  return (
    <div className="notfound">
      <div className="notfound-card">
        <div className="eyebrow">404</div>
        <h1>This page took a different job.</h1>
        <p>We couldn’t find that page. Head back to your dashboard and keep the outreach moving.</p>
        <button type="button" className="btn btn-primary" onClick={() => navigate('/dashboard')}>Back to dashboard</button>
      </div>
    </div>
  );
}

export default function App() {
  const [auth, setAuth] = useState({ loading: true, required: false, authenticated: true });

  useEffect(() => {
    let alive = true;
    api('/api/auth/status')
      .then((status) => {
        if (!alive) return;
        setAuth({ loading: false, required: Boolean(status.required), authenticated: Boolean(status.authenticated) });
      })
      .catch(() => {
        if (alive) setAuth({ loading: false, required: false, authenticated: true });
      });
    const onUnauthorized = () => setAuth({ loading: false, required: true, authenticated: false });
    window.addEventListener('knock-unauthorized', onUnauthorized);
    return () => {
      alive = false;
      window.removeEventListener('knock-unauthorized', onUnauthorized);
    };
  }, []);

  const logout = async () => {
    try {
      await api('/api/auth/logout', { method: 'POST', body: {} });
    } catch {
      /* the cookie is cleared server-side when reachable; show the gate regardless */
    }
    setAuth({ loading: false, required: true, authenticated: false });
  };

  if (auth.loading) {
    return (
      <div className="gate">
        <div className="gate-loading"><span className="spin" aria-hidden="true" /> Opening Knock…</div>
      </div>
    );
  }

  if (auth.required && !auth.authenticated) {
    return <Login onSuccess={() => setAuth({ loading: false, required: true, authenticated: true })} />;
  }

  return (
    <AuthContext.Provider value={{ required: auth.required, logout }}>
      <ToastProvider>
        <ScrollToTop />
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/onboarding" element={<Onboarding />} />
          <Route element={<AppLayout />}>
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/jobs" element={<Jobs />} />
            <Route path="/jobs/:id" element={<JobDetail />} />
            <Route path="/leads" element={<Leads />} />
            <Route path="/profile" element={<Onboarding editMode />} />
            <Route path="/campaigns" element={<Campaigns />} />
            <Route path="/campaigns/new" element={<CampaignNew />} />
            <Route path="/campaigns/:id" element={<CampaignDetail />} />
            <Route path="/inbox" element={<InboxPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </ToastProvider>
    </AuthContext.Provider>
  );
}
