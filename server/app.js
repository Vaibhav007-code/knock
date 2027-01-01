import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { one, run, nowIso, parseJson } from './db.js';
import { addEvent } from './services/events.js';
import { normalizeDomain, FetchError } from './services/http.js';
import { extractResumeText, parseResumeText, normalizeProfile, sampleResumeText, MAX_RESUME_BYTES } from './services/resume.js';
import { scoreJob, updateJobScores } from './services/matching.js';
import {
  FREE_SOURCES, refreshAllJobs, importJobFromUrl, importManualJob, listJobs, getJob, rowToJob,
} from './services/jobs.js';
import {
  discoverContacts, listContactsForJob, listAllContacts, addManualContact, updateContact, deleteContact,
} from './services/contacts.js';
import {
  createCampaign, getCampaign, listCampaigns, updateCampaign, deleteCampaign, updateCampaignEmail,
  regenerateCampaignEmail, regenerateCampaign, sendCampaignTest, listInbox, listSuppressions,
  addSuppression, removeSuppression, dashboardStats,
} from './services/campaigns.js';
import {
  schedulerTick, launchCampaign, pauseCampaign, cancelCampaign, rescheduleCampaign, resolveZone,
} from './services/scheduler.js';
import {
  verifyEmailAccount, sendTestEmail, pollInbox,
} from './services/mailer.js';
import { generateEmail, callAi } from './services/writer.js';
import { createAuth, safeEqual } from './services/auth.js';

const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function intParam(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : 0;
}

export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const auth = createAuth({ accessKey: ctx.config.accessKey, sessionKey: ctx.config.secretKey || '' });

  // -------------------------------------------------------------------------
  // Access gate (active when KNOCK_ACCESS_KEY is configured — i.e. deployed)
  // -------------------------------------------------------------------------

  app.get('/api/auth/status', (req, res) => {
    res.json({ required: auth.required, authenticated: auth.isAuthenticated(req) });
  });

  app.post('/api/auth/login', (req, res) => {
    if (!auth.required) {
      res.json({ ok: true });
      return;
    }
    const wait = auth.retryAfter(req);
    if (wait > 0) {
      res.setHeader('Retry-After', String(wait));
      res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.', code: 'rate_limited' });
      return;
    }
    const input = req.body?.key ?? req.body?.accessKey ?? '';
    if (!auth.checkKey(input)) {
      auth.recordFailure(req);
      res.status(401).json({ error: 'That access key does not match.', code: 'invalid_access_key' });
      return;
    }
    auth.clearFailures(req);
    auth.setSession(req, res);
    res.json({ ok: true });
  });

  app.post('/api/auth/logout', (req, res) => {
    auth.clearSession(req, res);
    res.json({ ok: true });
  });

  // Cron entry for scheduled ticks (GitHub Actions, Vercel Cron, etc.). Uses
  // its own shared secret so it works without a browser session cookie.
  app.all('/api/cron/tick', ah(async (req, res) => {
    const secret = ctx.config.cronSecret;
    if (!secret) {
      res.status(503).json({ error: 'Cron is not configured for this deployment.', code: 'cron_not_configured' });
      return;
    }
    const header = String(req.headers.authorization || '');
    const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
    const provided = bearer || String(req.headers['x-cron-secret'] || '');
    if (!provided || !safeEqual(provided, secret)) {
      res.status(401).json({ error: 'Invalid cron secret.', code: 'unauthorized' });
      return;
    }
    const startedAt = Date.now();
    const tick = await schedulerTick(ctx, { budgetMs: 25000 });
    let inbox = null;
    let polled = false;
    if (ctx.settings.getPublic().email.connected && Date.now() - startedAt < 35000) {
      inbox = await pollInbox(ctx);
      polled = true;
    }
    const autoPatch = { lastTickAt: new Date(startedAt).toISOString() };
    if (polled) autoPatch.lastPollAt = new Date().toISOString();
    try {
      ctx.settings.patch({ automation: autoPatch });
    } catch (error) {
      console.error('[cron] could not save automation timestamps:', error.message);
    }
    res.json({ ok: true, tick, inbox, elapsedMs: Date.now() - startedAt });
  }));

  app.use((req, res, next) => {
    if (!req.path.startsWith('/api/')) return next();
    if (req.path === '/api/health') return next();
    if (req.path.startsWith('/api/auth/')) return next();
    if (req.path === '/api/cron/tick') return next();
    if (auth.required) {
      // Same-origin check for mutations (defence in depth alongside SameSite=Lax).
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const origin = req.headers.origin;
        if (origin) {
          let originHost = '';
          try {
            originHost = new URL(origin).host;
          } catch {
            originHost = '';
          }
          const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
          if (!originHost || originHost !== host) {
            res.status(403).json({ error: 'Cross-origin request blocked.', code: 'bad_origin' });
            return;
          }
        }
      }
      if (!auth.isAuthenticated(req)) {
        res.status(401).json({ error: 'Enter your Knock access key to continue.', code: 'unauthorized' });
        return;
      }
    }
    if (ctx.config.lazyAutomation && typeof ctx.triggerAutoTick === 'function') {
      try {
        ctx.triggerAutoTick(req);
      } catch (error) {
        console.error('[automation] trigger failed:', error.message);
      }
    }
    next();
  });

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_RESUME_BYTES, files: 1 } });
  const uploadResume = (req, res, next) => {
    upload.single('resume')(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') return next(new FetchError('That file is over 10MB. Upload a smaller PDF, DOCX or TXT resume.', 'file_too_large', 413));
      return next(new FetchError(err.message || 'The upload failed.', 'upload_failed', 400));
    });
  };

  // -------------------------------------------------------------------------
  // Health & dashboard
  // -------------------------------------------------------------------------

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, name: 'Knock', version: ctx.config.version, zero_cost: true, node: process.version });
  });

  app.get('/api/dashboard', (req, res) => {
    res.json(dashboardStats(ctx));
  });

  // -------------------------------------------------------------------------
  // Profile & resume
  // -------------------------------------------------------------------------

  function saveParsedProfile(parsed, { filename = '', source = 'resume' } = {}) {
    const existing = ctx.getProfile();
    const keepTargets = existing?.targets?.role ? { ...parsed.targets, ...existing.targets } : parsed.targets;
    const profile = normalizeProfile({
      ...parsed,
      targets: keepTargets,
      onboardingComplete: existing?.onboardingComplete || false,
      resumeUpdatedAt: new Date().toISOString(),
    }, existing);
    ctx.setProfile(profile);
    updateJobScores(ctx.db, profile);
    addEvent(ctx.db, 'resume_parsed', `Resume parsed for ${profile.name || 'you'}`, `${profile.skills.length} skills · ${profile.achievements.length} results found${filename ? ` · ${filename}` : ''}${source === 'sample' ? ' · sample resume' : ''}`);
    return profile;
  }

  app.get('/api/profile', (req, res) => {
    const profile = ctx.getProfile();
    res.json({ profile, complete: Boolean(profile && profile.onboardingComplete && profile.targets?.role) });
  });

  app.put('/api/profile', (req, res) => {
    const existing = ctx.getProfile();
    const body = req.body && typeof req.body === 'object' ? (req.body.profile || req.body) : {};
    const profile = normalizeProfile(body, existing);
    ctx.setProfile(profile);
    updateJobScores(ctx.db, profile);
    if (profile.targets?.role) addEvent(ctx.db, 'profile_updated', `Target role set to ${profile.targets.role}`, `${profile.skills.length} skills · ${profile.targets.remoteOnly ? 'remote only' : profile.targets.location || 'open to locations'}`);
    res.json({ profile });
  });

  app.post('/api/resume/upload', uploadResume, ah(async (req, res) => {
    if (!req.file) throw new FetchError('Choose a PDF, DOCX or TXT resume to upload.', 'no_file', 400);
    const text = await extractResumeText({ buffer: req.file.buffer, filename: req.file.originalname, mimetype: req.file.mimetype });
    const parsed = parseResumeText(text);
    const profile = saveParsedProfile(parsed, { filename: req.file.originalname });
    res.json({ profile, extracted_chars: text.length, filename: req.file.originalname });
  }));

  app.post('/api/resume/text', ah(async (req, res) => {
    const text = String(req.body?.text || '');
    const parsed = parseResumeText(text);
    const profile = saveParsedProfile(parsed, { filename: 'pasted resume text', source: 'text' });
    res.json({ profile, extracted_chars: text.length });
  }));

  app.post('/api/resume/sample', (req, res) => {
    const parsed = parseResumeText(sampleResumeText);
    const profile = saveParsedProfile(parsed, { filename: 'sample resume', source: 'sample' });
    res.json({ profile });
  });

  // -------------------------------------------------------------------------
  // Jobs
  // -------------------------------------------------------------------------

  app.get('/api/jobs', (req, res) => {
    const filter = ['all', 'shortlisted', 'skipped'].includes(req.query.filter) ? req.query.filter : 'all';
    const jobs = listJobs(ctx.db, { filter, search: String(req.query.search || '') });
    res.json({ jobs, sources: FREE_SOURCES, watchlist: ctx.settings.get().watchlist || [] });
  });

  app.post('/api/jobs/refresh', ah(async (req, res) => {
    const result = await refreshAllJobs(ctx);
    res.json({ ...result, jobs: listJobs(ctx.db, { filter: 'all' }) });
  }));

  app.post('/api/jobs/import-url', ah(async (req, res) => {
    const url = String(req.body?.url || '').trim();
    if (!url) throw new FetchError('Paste a job posting URL first.', 'invalid_request', 400);
    const imported = await importJobFromUrl(ctx, url);
    res.status(201).json(imported);
  }));

  app.post('/api/jobs/import', (req, res) => {
    const imported = importManualJob(ctx, req.body || {});
    res.status(201).json(imported);
  });

  app.get('/api/jobs/:id', (req, res) => {
    const id = intParam(req.params.id);
    const job = getJob(ctx.db, id);
    if (!job) throw new FetchError('Job not found.', 'not_found', 404);
    res.json({ job, contacts: listContactsForJob(ctx.db, id) });
  });

  app.patch('/api/jobs/:id', (req, res) => {
    const id = intParam(req.params.id);
    const existing = one(ctx.db, 'SELECT * FROM jobs WHERE id = ?', id);
    if (!existing) throw new FetchError('Job not found.', 'not_found', 404);
    const body = req.body || {};
    const updates = {};
    if (body.status !== undefined) {
      if (!['new', 'shortlisted', 'skipped'].includes(body.status)) throw new FetchError('Invalid job status.', 'invalid_request', 400);
      updates.status = body.status;
    }
    if (body.company_domain !== undefined) updates.company_domain = normalizeDomain(body.company_domain);
    for (const field of ['title', 'company', 'location', 'salary', 'url', 'description']) {
      if (body[field] !== undefined) {
        const clean = String(body[field] || '').trim();
        if ((field === 'title' || field === 'company') && !clean) throw new FetchError(`${field === 'title' ? 'Title' : 'Company'} cannot be empty.`, 'invalid_request', 400);
        updates[field] = field === 'description' ? clean.slice(0, 12000) : clean.slice(0, field === 'url' ? 1000 : 200);
      }
    }
    if (body.remote !== undefined) updates.remote = body.remote ? 1 : 0;
    if (Object.keys(updates).length) {
      run(ctx.db, `UPDATE jobs SET ${Object.keys(updates).map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...Object.values(updates), nowIso(), id);
      const row = one(ctx.db, 'SELECT * FROM jobs WHERE id = ?', id);
      const profile = ctx.getProfile();
      if (profile) {
        const job = { ...row, tags: parseJson(row.tags, []) };
        const scored = scoreJob(profile, job);
        run(ctx.db, 'UPDATE jobs SET score = ?, reasons = ?, updated_at = ? WHERE id = ?', scored.score, JSON.stringify(scored.reasons), nowIso(), id);
      }
    }
    res.json({ job: getJob(ctx.db, id), contacts: listContactsForJob(ctx.db, id) });
  });

  app.delete('/api/jobs/:id', (req, res) => {
    const id = intParam(req.params.id);
    const existing = one(ctx.db, 'SELECT id FROM jobs WHERE id = ?', id);
    if (!existing) throw new FetchError('Job not found.', 'not_found', 404);
    run(ctx.db, 'DELETE FROM jobs WHERE id = ?', id);
    res.json({ deleted: true });
  });

  app.post('/api/jobs/:id/find-contacts', ah(async (req, res) => {
    const id = intParam(req.params.id);
    const job = getJob(ctx.db, id);
    if (!job) throw new FetchError('Job not found.', 'not_found', 404);
    const result = await discoverContacts(ctx, job, { force: Boolean(req.body?.force) });
    const refreshed = getJob(ctx.db, id);
    res.json({ job: refreshed, contacts: result.contacts, inserted: result.inserted, diagnostics: result.diagnostics });
  }));

  app.post('/api/jobs/:id/contacts', (req, res) => {
    const id = intParam(req.params.id);
    const job = getJob(ctx.db, id);
    if (!job) throw new FetchError('Job not found.', 'not_found', 404);
    const contact = addManualContact(ctx, job, req.body || {});
    res.status(201).json({ contact, contacts: listContactsForJob(ctx.db, id) });
  });

  // -------------------------------------------------------------------------
  // Contacts
  // -------------------------------------------------------------------------

  app.get('/api/contacts', (req, res) => {
    const allowed = ['all', 'with_email', 'inferred', 'sendable', 'no_email'];
    const filter = allowed.includes(req.query.filter) ? req.query.filter : 'all';
    res.json({
      contacts: listAllContacts(ctx.db, { job_id: req.query.job_id ? intParam(req.query.job_id) : null, filter, search: String(req.query.search || '') }),
      suppressions: listSuppressions(ctx.db),
    });
  });

  app.patch('/api/contacts/:id', (req, res) => {
    const contact = updateContact(ctx, intParam(req.params.id), req.body || {});
    res.json({ contact, contacts: listContactsForJob(ctx.db, contact.job_id) });
  });

  app.delete('/api/contacts/:id', (req, res) => {
    const id = intParam(req.params.id);
    const existing = one(ctx.db, 'SELECT job_id FROM contacts WHERE id = ?', id);
    deleteContact(ctx.db, id);
    res.json({ deleted: true, contacts: existing ? listContactsForJob(ctx.db, existing.job_id) : [] });
  });

  app.get('/api/suppressions', (req, res) => {
    res.json({ suppressions: listSuppressions(ctx.db) });
  });

  app.post('/api/suppressions', (req, res) => {
    const suppression = addSuppression(ctx.db, req.body?.email, req.body?.reason || 'manual');
    res.status(201).json({ suppression, suppressions: listSuppressions(ctx.db) });
  });

  app.delete('/api/suppressions/:id', (req, res) => {
    removeSuppression(ctx.db, intParam(req.params.id));
    res.json({ deleted: true, suppressions: listSuppressions(ctx.db) });
  });

  // -------------------------------------------------------------------------
  // Campaigns
  // -------------------------------------------------------------------------

  app.get('/api/campaigns', (req, res) => {
    res.json({ campaigns: listCampaigns(ctx) });
  });

  app.post('/api/campaigns', ah(async (req, res) => {
    const campaign = await createCampaign(ctx, req.body || {});
    res.status(201).json({ campaign, skipped: campaign.skipped || [] });
  }));

  app.get('/api/campaigns/:id', (req, res) => {
    res.json({ campaign: getCampaign(ctx, intParam(req.params.id)) });
  });

  app.patch('/api/campaigns/:id', (req, res) => {
    const campaign = updateCampaign(ctx, intParam(req.params.id), req.body || {});
    res.json({ campaign });
  });

  app.delete('/api/campaigns/:id', (req, res) => {
    res.json(deleteCampaign(ctx, intParam(req.params.id)));
  });

  app.post('/api/campaigns/:id/launch', (req, res) => {
    const id = intParam(req.params.id);
    const body = req.body || {};
    const mode = body.mode === 'dry' || body.mode === 'live' ? body.mode : undefined;
    const result = launchCampaign(ctx, id, { mode });
    res.json({ campaign: getCampaign(ctx, id), scheduled: result.scheduled });
  });

  app.post('/api/campaigns/:id/pause', (req, res) => {
    const id = intParam(req.params.id);
    pauseCampaign(ctx, id);
    res.json({ campaign: getCampaign(ctx, id) });
  });

  app.post('/api/campaigns/:id/resume', (req, res) => {
    const id = intParam(req.params.id);
    const result = launchCampaign(ctx, id, {});
    res.json({ campaign: getCampaign(ctx, id), scheduled: result.scheduled });
  });

  app.post('/api/campaigns/:id/cancel', (req, res) => {
    const id = intParam(req.params.id);
    cancelCampaign(ctx, id);
    res.json({ campaign: getCampaign(ctx, id) });
  });

  app.post('/api/campaigns/:id/reschedule', (req, res) => {
    const id = intParam(req.params.id);
    rescheduleCampaign(ctx, id, { days: req.body?.days });
    res.json({ campaign: getCampaign(ctx, id) });
  });

  app.post('/api/campaigns/:id/regenerate', ah(async (req, res) => {
    const id = intParam(req.params.id);
    const body = req.body || {};
    const campaign = await regenerateCampaign(ctx, id, { tone: body.tone, email_ids: body.email_ids, variant_offset: body.variant_offset });
    res.json({ campaign });
  }));

  app.post('/api/campaigns/:id/test-send', ah(async (req, res) => {
    const result = await sendCampaignTest(ctx, intParam(req.params.id), { to: req.body?.to, email_id: req.body?.email_id ? intParam(req.body.email_id) : undefined });
    res.json({ ok: true, ...result });
  }));

  app.patch('/api/campaigns/:id/emails/:emailId', (req, res) => {
    const email = updateCampaignEmail(ctx, intParam(req.params.id), intParam(req.params.emailId), req.body || {});
    res.json({ email });
  });

  app.post('/api/campaigns/:id/emails/:emailId/regenerate', ah(async (req, res) => {
    const campaignId = intParam(req.params.id);
    const emailId = intParam(req.params.emailId);
    const email = await regenerateCampaignEmail(ctx, campaignId, emailId, { tone: req.body?.tone, variant: req.body?.variant ?? 0 });
    res.json({ email });
  }));

  // -------------------------------------------------------------------------
  // Inbox
  // -------------------------------------------------------------------------

  app.get('/api/inbox', (req, res) => {
    res.json({
      messages: listInbox(ctx, { campaign_id: req.query.campaign_id ? intParam(req.query.campaign_id) : null }),
      suppressions: listSuppressions(ctx.db),
      email_connected: Boolean(ctx.settings.getPublic().email.connected),
    });
  });

  app.post('/api/inbox/poll', ah(async (req, res) => {
    const result = await pollInbox(ctx);
    if (result.skipped) throw new FetchError(result.reason || 'Connect Gmail to check replies.', 'email_not_connected', 400);
    res.json({ ...result, messages: listInbox(ctx) });
  }));

  // -------------------------------------------------------------------------
  // Settings & email connection
  // -------------------------------------------------------------------------

  app.get('/api/settings', (req, res) => {
    const pub = ctx.settings.getPublic();
    res.json({ settings: pub, profileName: ctx.getProfile()?.name || '' });
  });

  app.patch('/api/settings', (req, res) => {
    const body = req.body || {};
    const patch = {};
    if (body.ai && typeof body.ai === 'object') {
      const ai = {};
      if (body.ai.provider !== undefined) {
        if (!['local', 'ollama', 'openai'].includes(body.ai.provider)) throw new FetchError('Unknown AI provider.', 'invalid_request', 400);
        ai.provider = body.ai.provider;
      }
      if (body.ai.baseUrl !== undefined) {
        const base = String(body.ai.baseUrl || '').trim().replace(/\/+$/, '');
        if (base) {
          try {
            const u = new URL(base);
            if (!['http:', 'https:'].includes(u.protocol)) throw new Error('protocol');
          } catch {
            throw new FetchError('AI base URL must be a valid http(s) URL, for example http://127.0.0.1:11434/v1.', 'invalid_request', 400);
          }
        }
        ai.baseUrl = base;
      }
      if (body.ai.model !== undefined) ai.model = String(body.ai.model || '').trim().slice(0, 120);
      if (typeof body.ai.apiKey === 'string' && body.ai.apiKey.trim() !== '') ai.apiKey = body.ai.apiKey.trim().slice(0, 500);
      if (body.ai.clearApiKey) ai.apiKey = '';
      if (Object.keys(ai).length) patch.ai = ai;
    }
    if (body.sending && body.sending.accountDailyCap !== undefined) {
      const n = Number.parseInt(body.sending.accountDailyCap, 10);
      if (!Number.isFinite(n) || n < 1 || n > 500) throw new FetchError('Account daily cap must be between 1 and 500.', 'invalid_request', 400);
      patch.sending = { accountDailyCap: n };
    }
    if (body.watchlist !== undefined) {
      if (!Array.isArray(body.watchlist)) throw new FetchError('Watchlist must be a list of companies.', 'invalid_request', 400);
      const seen = new Set();
      const list = [];
      for (const entry of body.watchlist.slice(0, 40)) {
        if (!entry || typeof entry !== 'object') continue;
        const domain = normalizeDomain(entry.domain || entry.url || '');
        const provider = ['auto', 'greenhouse', 'lever', 'ashby'].includes(entry.provider) ? entry.provider : 'auto';
        const token = String(entry.token || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 80);
        if (!domain && !token) continue;
        const name = String(entry.name || domain || token || '').trim().slice(0, 80);
        const key = `${domain}|${provider}|${token}`;
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({ name, domain, provider, token });
      }
      patch.watchlist = list;
    }
    if (body.workspace && typeof body.workspace === 'object') {
      patch.workspace = { activeCampaignId: body.workspace.activeCampaignId ?? null };
    }
    const pub = ctx.settings.patch(patch);
    res.json({ settings: pub });
  });

  app.post('/api/ai/test', ah(async (req, res) => {
    const ai = ctx.settings.getAiConfig();
    if (ai.provider === 'local') {
      res.json({ ok: true, reply: 'The built-in writer works offline with no setup.' });
      return;
    }
    try {
      const reply = await callAi(ai, [
        { role: 'system', content: 'You are a connectivity check. Reply with exactly: OK' },
        { role: 'user', content: 'Say OK.' },
      ], { fetchImpl: ctx.config.fetchImpl, timeoutMs: 25000 });
      res.json({ ok: true, reply: String(reply).trim().slice(0, 120) });
    } catch (error) {
      throw new FetchError(error.message || 'The AI provider could not be reached.', 'ai_failed', 400);
    }
  }));

  app.post('/api/email/connect', ah(async (req, res) => {
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase();
    const appPassword = String(body.appPassword || '').replace(/\s+/g, '');
    const fromName = String(body.fromName ?? ctx.getProfile()?.name ?? '').trim().slice(0, 80);
    const smtpHost = String(body.smtpHost || 'smtp.gmail.com').trim().slice(0, 120) || 'smtp.gmail.com';
    const smtpPort = Number.parseInt(body.smtpPort, 10) || 465;
    const imapHost = String(body.imapHost || 'imap.gmail.com').trim().slice(0, 120) || 'imap.gmail.com';
    const imapPort = Number.parseInt(body.imapPort, 10) || 993;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new FetchError('Enter the full Gmail address you want to send from.', 'invalid_request', 400);
    if (!appPassword || appPassword.length < 8) throw new FetchError('Paste the 16-character Google App Password (not your normal Gmail password).', 'invalid_request', 400);
    if (!Number.isFinite(smtpPort) || smtpPort < 1 || smtpPort > 65535 || !Number.isFinite(imapPort) || imapPort < 1 || imapPort > 65535) throw new FetchError('SMTP/IMAP ports are invalid.', 'invalid_request', 400);
    const account = { email, appPassword, fromName, smtpHost, smtpPort, imapHost, imapPort };
    try {
      await verifyEmailAccount(account);
    } catch (error) {
      const detail = String(error.message || '').replace(/\s+/g, ' ').slice(0, 180);
      throw new FetchError(`The mail server did not accept that login. Check the address and App Password (not your regular password), and make sure 2-Step Verification is on.${detail ? ` (${detail})` : ''}`, 'smtp_auth_failed', 400);
    }
    const previous = ctx.settings.get().email || {};
    const sameAccount = previous.email && String(previous.email).toLowerCase() === email;
    ctx.settings.patch({
      email: {
        email, appPassword, fromName, smtpHost, smtpPort, imapHost, imapPort,
        connected: true, lastVerifiedAt: nowIso(), lastPollAt: sameAccount ? previous.lastPollAt || null : null,
      },
    });
    addEvent(ctx.db, 'email_connected', `Connected ${email}`, 'SMTP login verified. Replies and bounces will be checked over IMAP.');
    const pub = ctx.settings.getPublic();
    res.json({ settings: pub, email: { email, fromName, smtpHost, smtpPort, imapHost, imapPort, connected: true } });
  }));

  app.post('/api/email/test', ah(async (req, res) => {
    const account = ctx.settings.getEmailAccount();
    if (!account || !account.connected) throw new FetchError('Connect and verify your Gmail account first.', 'email_not_connected', 400);
    try {
      const result = await sendTestEmail(account, { to: req.body?.to, fromName: account.fromName });
      addEvent(ctx.db, 'test_email_sent', `Sent a test email to ${req.body?.to || account.email}`, 'Check your inbox to confirm delivery.');
      res.json({ ok: true, to: req.body?.to || account.email, messageId: result.messageId });
    } catch (error) {
      throw new FetchError(`The test email could not be sent: ${String(error.message || '').slice(0, 200)}`, 'send_failed', 400);
    }
  }));

  app.post('/api/email/disconnect', (req, res) => {
    const email = ctx.settings.get().email || {};
    ctx.settings.patch({ email: { ...email, connected: false, appPassword: '', lastVerifiedAt: null } });
    addEvent(ctx.db, 'email_disconnected', 'Disconnected email account', 'The stored App Password was removed.');
    res.json({ settings: ctx.settings.getPublic() });
  });

  // Manual scheduler tick (useful for demos / debugging; the background loop does this automatically).
  app.post('/api/scheduler/tick', ah(async (req, res) => {
    res.json(await schedulerTick(ctx));
  }));

  // -------------------------------------------------------------------------
  // Preview generation (useful for tests / trying a tone without a campaign)
  // -------------------------------------------------------------------------

  app.post('/api/preview-email', ah(async (req, res) => {
    const profile = ctx.getProfile();
    const job = req.body?.job_id ? getJob(ctx.db, intParam(req.body.job_id)) : req.body?.job;
    const contact = req.body?.contact || { name: 'Hiring Manager', title: 'Hiring team', company: job?.company || '' };
    if (!job) throw new FetchError('Provide a job_id or job details to preview an email.', 'invalid_request', 400);
    const email = await generateEmail({
      profile: profile || { name: 'Your name', headline: '', skills: [], achievements: [] },
      job,
      contact,
      tone: ['warm', 'direct', 'formal'].includes(req.body?.tone) ? req.body.tone : 'warm',
      variant: Number.parseInt(req.body?.variant, 10) || 0,
      includeOptOut: req.body?.include_opt_out !== false,
      aiConfig: ctx.settings.getAiConfig(),
      fetchImpl: ctx.config.fetchImpl,
    });
    res.json({ email });
  }));

  // API 404 (JSON) — must be before the SPA fallback.
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  // Client build
  const dist = ctx.config.clientDist;
  if (fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      res.sendFile(path.join(dist, 'index.html'));
    });
  } else {
    app.use((req, res) => {
      res.status(503).type('text/plain').send('Knock API is running, but the frontend has not been built yet. Run "npm run build" in the project root, then reload.');
    });
  }

  // Error handler
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    let status = Number(err.status || err.statusCode) || 500;
    if (err.type === 'entity.parse.failed') {
      status = 400;
      err.message = 'Request body must be valid JSON.';
    }
    if (err.type === 'entity.too.large') {
      status = 413;
      err.message = 'Request body is too large.';
    }
    if (status >= 500) console.error('[knock] Unhandled error:', err);
    const payload = { error: err.message || 'Something went wrong.' };
    if (err.code) payload.code = err.code;
    if (err.details) payload.details = err.details;
    res.status(status).json(payload);
  });

  return app;
}
