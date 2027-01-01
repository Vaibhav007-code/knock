# Knock

**Zero accounts. Zero credits. Zero paid APIs. Your resume, your Gmail, your machine.**

Knock is a local-first career outreach agent. It reads your resume, finds jobs that fit, finds the people who actually hire for those roles from public company pages, writes a short email grounded in your real work, sends it from your own Gmail, follows up politely, and stops the moment someone replies.

It is an original implementation of the outreach loop (find job → find hiring contact → write personal email → send from Gmail → follow up → stop on reply) built as a free, self-hosted alternative to paid credit-based tools. See [`docs/reverse-engineering.md`](docs/reverse-engineering.md) for the research notes that shaped it.

---

## What it does

| Stage | What Knock does |
| --- | --- |
| **1. Resume & preferences** | Upload a PDF, DOCX or TXT resume (or paste text / load the sample). Knock extracts skills, achievements, experience and links, then you set target role, location, minimum pay and tone. |
| **2. Job discovery** | Pulls jobs from keyless public feeds (Remotive, Arbeitnow, Remote OK, Jobicy), company ATS boards on your watchlist (Greenhouse, Lever, Ashby), any job URL with `JobPosting` structured data, or manual entry. Every job gets a 0–100 match score with plain-language reasons. Shortlist or skip. |
| **3. Contact discovery** | Crawls the company website (home, about, team, leadership, careers, contact — bounded, respecting `robots.txt`) for named people and their titles. Publishes an email only when it is actually on the page. Labels team inboxes (`careers@`, `hello@`). Infers an address pattern only when a public personal email exposes one — clearly marked *inferred* and never emailed unless you explicitly opt in. You can also add or edit contacts by hand. |
| **4. Grounded email writing** | A deterministic local writer builds one email per contact from your resume achievements + the job description + the contact's role. Three tones (warm, direct, formal), several subject variants, a follow-up email, a self-score with fixes, and a polite opt-out line. No AI key required. Optional: point it at a local Ollama or any OpenAI-compatible endpoint; it falls back to the local writer if the model fails. |
| **5. Review & launch** | Pick leads, adjust daily cap, send window, timezone and follow-up cadence. Edit or regenerate any subject/body. Launch in **dry-run** (simulated sends, default) or **live** through your Gmail (requires a connected account). |
| **6. Send, track & stop** | A background scheduler sends due emails inside the window (live or simulated), enforces caps, follows up on schedule and completes campaigns. IMAP polling detects replies, opt-outs, auto-replies and bounces — real replies and opt-outs stop follow-ups immediately, bounces/opt-outs are auto-suppressed. The Inbox shows everything; the Dashboard shows live numbers. |

---

## Zero-cost design

There are no subscriptions, no credit packs and no metered API calls anywhere in Knock.

| Piece | How Knock does it for free | Credentials needed |
| --- | --- | --- |
| Job feeds | Public, keyless JSON feeds + public ATS job boards + job-page URL import | None |
| Company / contact research | Direct HTTP fetches of public company pages, respect `robots.txt` | None |
| Email writing | Built-in deterministic writer; optional local Ollama model | None (Ollama is optional) |
| Sending | Your own Gmail via SMTP | Gmail address + 16-char App Password |
| Reply / bounce tracking | Your own Gmail via IMAP | Same App Password |
| Storage | Local SQLite file locally; free Turso (libSQL) database when deployed | None (Turso free plan, no card) |
| Hosting | Runs on your computer at `http://127.0.0.1:8787`; or free Vercel Hobby + GitHub Actions cron | None |

The only "cost" is your own Gmail account, which you already have. A public deployment is live at <https://knock-olive.vercel.app> (access-key gated).

---

## Quick start

**Requirements:** Node.js **24 or newer** (Knock uses the built-in `node:sqlite`), npm, and a modern browser. A Gmail account is needed only for live sending and reply tracking.

```bash
cd knock
npm install
npm run build
npm start
# open http://127.0.0.1:8787
```

The repository ships with a seeded demo workspace in `data/` (see [Demo data](#demo-data)) so the interface is populated on first launch. To start with a blank workspace instead:

```bash
# stop the server first, then:
rm -rf data
npm start
# → the app opens on the landing / onboarding flow
```

### Development

```bash
npm run dev      # Express API on :8787 + Vite dev server on :5173 (proxying /api)
npm run build    # production React build into client/dist
npm start        # serves the built client + API from a single port
```

### Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Serve API + built frontend at `http://127.0.0.1:8787` |
| `npm run dev` | API with watch mode + Vite dev server |
| `npm run build` | Build the React client |
| `npm test` | Unit/integration tests (resume, matching, writer, contacts, scheduler, SMTP/IMAP mailer, auth gate, cron, lazy automation); the optional remote Turso test is skipped unless env vars are set |
| `npm run smoke` | End-to-end API smoke test against a throwaway data dir with an in-process SMTP server |
| `npm run seed:demo` | **Wipes** the target database and recreates the demo workspace (stop the server first) |

### Deploy on Vercel (persistent, phone-usable)

The repo is Vercel-ready: `vercel.json` builds the Vite client into static files and routes `/api/*` to the Express app in `api/index.js`. Serverless functions cannot keep a SQLite file between invocations, so the deployed setup uses the **free tiers** of Vercel (Hobby) + Turso (libSQL) + GitHub Actions + your own Gmail. No credit card, no paid APIs. A live instance runs at <https://knock-olive.vercel.app> (function region `bom1` / Mumbai, Turso database in `aws-ap-south-1`).

Set these environment variables in the Vercel project (Production):

| Variable | Required | Purpose |
| --- | --- | --- |
| `TURSO_DATABASE_URL` | Yes | `libsql://…turso.io` URL of a free Turso database |
| `TURSO_AUTH_TOKEN` | Yes | Database token from `turso db tokens create <db>` |
| `KNOCK_SECRET_KEY` | Yes | Stable secret (e.g. `openssl rand -base64 32`); encrypts the Gmail App Password / AI key with AES-256-GCM. Must not change between deploys or stored secrets become unreadable |
| `KNOCK_ACCESS_KEY` | Yes | Passphrase that locks the deployed app. Login sets a signed, HttpOnly, SameSite=Lax cookie for 30 days; all `/api/*` routes except health, auth and the cron endpoint require it |
| `KNOCK_CRON_SECRET` | Recommended | Shared secret for `POST /api/cron/tick` (sent as `Authorization: Bearer …`). Also add it as the `KNOCK_CRON_SECRET` secret in the GitHub repo for the scheduled workflow |
| `KNOCK_LAZY_AUTOMATION` | No (default on) | Set `0` to disable the throttled scheduler/inbox tick triggered by authenticated API requests on Vercel |

How the deployed app behaves:

- **Persistent storage.** `api/index.js` opens Turso through `server/db-remote.js` — a synchronous facade over a worker thread running `@libsql/client/web`, so the existing synchronous query helpers work unchanged. The schema is created/migrated once on first use. A fresh remote database starts **clean** (no demo seed).
- **Access gate.** Without a valid session cookie every API call returns `401`; the client shows a branded unlock screen. Mutations also reject cross-origin `Origin` headers, and login attempts are rate-limited.
- **Automation without long-lived loops.** Authenticated API requests trigger a throttled background tick (scheduler if >20 s since last, inbox poll if >2 min and Gmail connected) held open with Vercel's `waitUntil`. In addition, `.github/workflows/cron.yml` calls `/api/cron/tick` every 5 minutes (GitHub Actions is free for public repos; scheduled runs can be delayed, and the lazy tick covers gaps). Both paths share timestamps in the database.
- **No duplicate sends or replies.** Each `campaign_emails` row is claimed atomically via `claimed_at` before sending (stale claims expire after 10 minutes), and `messages.message_id` has a unique index so concurrent inbox polls can't record the same reply twice.
- **Fallback.** If `TURSO_DATABASE_URL` is missing, the function falls back to an ephemeral `/tmp` SQLite database with no persistence.
- **Cron caveat.** GitHub may pause scheduled workflows after 60 days without repository activity; opening the app still triggers the lazy tick, and the workflow can be re-enabled from the Actions tab.

For purely local use, `npm start` still uses `./data/knock.sqlite` with no access key and no Turso account. See [Privacy & limitations](#privacy--limitations).

### Configuration

Copy `.env.example` to `.env` if you want to change defaults. Everything is optional:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | Server port |
| `HOST` | `127.0.0.1` | Bind address (keep local unless you know what you are doing) |
| `DATA_DIR` | `./data` | Where `knock.sqlite` and `secret.key` live |
| `SCHEDULER_INTERVAL_MS` | `20000` | How often the send scheduler ticks |
| `IMAP_POLL_INTERVAL_MS` | `120000` | How often the connected Gmail inbox is checked |
| `DISABLE_SCHEDULER` | `0` | Set `1` to disable background sending/polling |

---

## Connecting Gmail (for live sending)

Knock never asks for your Google password and never uses a paid relay. It uses Gmail's free SMTP (send) and IMAP (read replies) with a Google **App Password**.

1. Open **Settings → Gmail sending & reply tracking**.
2. In your Google Account, turn on **2-Step Verification**.
3. Visit <https://myaccount.google.com/apppasswords>, create an app password named "Knock", and copy the 16-character password.
4. Paste your Gmail address and the App Password into Knock and click **Connect & verify Gmail**.
   - Knock logs in to `smtp.gmail.com:465` (TLS) to verify before saving.
   - `imap.gmail.com:993` (TLS) is used to poll for replies, bounces and opt-outs.
5. Click **Send test email** and confirm it arrives.

How the App Password is stored: it is encrypted with AES-256-GCM before touching SQLite. Locally the key is a random key in `data/secret.key` (created with mode `0600`); on Vercel it comes from `KNOCK_SECRET_KEY` so it stays stable across cold starts. It is **never** returned by the settings API — only a `hasPassword` flag is exposed. **Disconnect Gmail** deletes the stored password. Campaigns and drafts stay.

> Dry-run campaigns work without Gmail connected. Live campaigns refuse to launch until the account is connected and verified.

### Deliverability and etiquette

Knock deliberately ships conservative defaults because this sends from your personal Gmail:

- **Start in dry-run.** Review every email before anything leaves your machine.
- **Send a test to yourself** first and read it on a phone.
- Keep the **account daily cap** low (default 40, a reasonable range for a personal Gmail is 20–40; the UI recommends this).
- Follow-ups default to 2 steps several days apart, and stop on any reply, opt-out or bounce.
- Only contact addresses that are published by the company or that you add yourself; inferred patterns are off unless you explicitly opt in, one campaign at a time.
- Personal Gmail has its own sending limits and spam filtering. Knock does not rotate inboxes, warm up accounts or bypass limits.
- Follow the rules that apply where you are — e.g. include a truthful identity, honour opt-outs promptly, and respect GDPR/DPDP/CAN-SPAM and the company's website terms.

---

## Built-in guardrails

- **Dry-run is the default** for every campaign. Live sending requires an explicitly connected + verified Gmail account and an explicit launch.
- **Per-campaign daily limit** (1–100) + **global account daily cap** (default 40, adjustable in Settings).
- **Send window + timezone** (e.g. 09:00–17:00 Asia/Kolkata). Sends are spread inside the window. A campaign can be paused, resumed, rescheduled by days, or cancelled; cancelling stops all pending sends.
- **Scheduling and ordering:** a scheduler tick handles due initial emails and due follow-ups, never sends more than the caps, and completes campaigns when nothing is left. Follow-ups are threaded with `In-Reply-To`/`References`.
- **Duplicate protection:** the same address cannot be added to two open/completed campaigns for the same role.
- **Suppression list:** opt-outs and hard bounces are added automatically; you can add/remove addresses manually. Suppressed addresses are skipped at campaign creation *and* re-checked at send time.
- **Stop on reply:** any genuine reply (including opt-out wording) marks the contact replied and clears follow-ups. Opt-out wording also suppresses the address. Auto-replies (out-of-office) are shown in the Inbox but do **not** stop the sequence.
- **Bounce handling:** delivery-failure notifications mark the matching sent email bounced, add the address to the suppression list, and log the event.
- **Honest contacts:** public addresses are only those published on the company site; generic inboxes are named as such; inferred patterns carry `email_type: pattern` and are excluded from sending unless you opt in. The writer adds a polite opt-out line by default.
- **Local privacy:** no analytics, no telemetry, no accounts. Network calls go only to job feeds, company pages you ask it to inspect, your optional AI endpoint, and Gmail.
- **Fetch safety:** outbound fetches block private/loopback/link-local addresses (SSRF protection), respect `robots.txt`, and enforce timeouts and size limits.

---

## Architecture

```
knock/
├── server/                 Express 5 API (ES modules)
│   ├── index.js            HTTP server + background scheduler / IMAP poll loops
│   ├── app.js              All /api routes, access gate, cron endpoint, static client, SPA fallback
│   ├── config.js           Env + paths (rootDir, dataDir, dbFile, keyFile, Turso/auth/cron vars…)
│   ├── db.js               SQLite schema (+ schema version), tiny query helpers, transactions
│   ├── db-remote.js        Sync facade over remote libSQL (worker + SharedArrayBuffer/Atomics.wait)
│   ├── db-worker.js        Worker thread: @libsql/client/web queries, exec/batch, interactive tx
│   ├── context.js          Wires config + local/remote db + encryption + settings + profile
│   └── services/
│       ├── crypto.js       AES-256-GCM secret box (env key on Vercel, file key locally)
│       ├── auth.js         Access-key login, signed session cookie, rate limiting
│       ├── automation.js   Throttled lazy tick + inbox poll for serverless
│       ├── settings.js     Defaults, validation-safe patch, public (secret-free) view
│       ├── events.js       Activity log
│       ├── http.js         Safe fetch, SSRF guard, robots.txt, domain helpers
│       ├── resume.js       PDF/DOCX/TXT extraction + resume parsing/normalising
│       ├── matching.js     Job ↔ profile scoring, fit labels, re-scoring
│       ├── jobs.js         Free feeds, watchlist ATS boards, URL/manual import
│       ├── contacts.js     Public contact discovery, title/name/email parsing, pattern inference, manual CRUD
│       ├── writer.js       Local grounded email writer + scoring + optional OpenAI-compatible provider
│       ├── mailer.js       SMTP send, IMAP polling, inbound classification (reply/opt-out/auto-reply/bounce)
│       ├── scheduler.js    Scheduling algorithm, send window/caps, lifecycle, follow-ups, metrics
│       ├── campaigns.js    Campaign CRUD, regenerate/test-send, inbox, suppressions, dashboard stats
│       └── demo.js         Reusable demo-workspace seeder (local seed + Vercel cold start)
├── api/
│   └── index.js            Vercel serverless entry: Turso DB + access gate + lazy ticks + Express handler
├── .github/workflows/
│   └── cron.yml            Scheduled call to /api/cron/tick (every 5 min)
├── client/                 React 19 + Vite + React Router + lucide-react
│   └── src/pages/          Landing, Login, Onboarding, Dashboard, Jobs, JobDetail, Leads,
│                           Campaigns, CampaignNew, CampaignDetail, Inbox, Settings
├── scripts/
│   ├── smoke.mjs           End-to-end API smoke test
│   └── seed-demo.mjs       Reset + seed the demo workspace
├── tests/                  node:test suites with shared helpers
├── docs/
│   └── reverse-engineering.md   Research notes on the tool that inspired Knock
├── vercel.json             Static client output + /api rewrites + function settings
├── data/                   Runtime data (gitignored): knock.sqlite, secret.key
└── .env.example
```

**Stack:** Node 24 · Express 5 · built-in `node:sqlite` (WAL) · Vite · React 19 · React Router 7 · lucide-react · `@fontsource-variable` fonts (Bricolage Grotesque + DM Sans) · nodemailer · imapflow · mailparser · cheerio · robots-parser · unpdf · mammoth · multer · luxon · tldts.

**Database (SQLite locally, libSQL/Turso when deployed):** `knock_meta` (schema version), `settings` (JSON sections incl. encrypted secrets and automation timestamps), `jobs`, `contacts`, `campaigns`, `campaign_emails` (incl. `claimed_at` send lease), `messages` (inbound replies/auto-replies/bounces; unique `message_id`), `suppressions`, `events`. The schema is created/migrated automatically on first use; there are no manual migrations to run.

**Background loops:** locally (`server/index.js`), scheduler tick every 20 s (overridable) and inbox poll every 2 min for connected accounts; both skip overlapping runs and are disabled with `DISABLE_SCHEDULER=1`. There is also `POST /api/scheduler/tick` (the UI's "Send due now") and `POST /api/inbox/poll`. On Vercel (`api/index.js`), authenticated requests kick off a throttled lazy tick via `waitUntil`, and the scheduled GitHub Actions workflow calls `POST /api/cron/tick` every 5 minutes. Email rows are claimed atomically before sending, so concurrent ticks on different warm instances cannot double-send.

**API surface (grouped):**

- Auth: `GET /api/auth/status`, `POST /api/auth/login`, `POST /api/auth/logout` (active when `KNOCK_ACCESS_KEY` is set)
- Cron: `POST|GET /api/cron/tick` (Bearer `KNOCK_CRON_SECRET`)
- Health/dashboard: `GET /api/health`, `GET /api/dashboard`
- Profile/resume: `GET|PUT /api/profile`, `POST /api/resume/upload|text|sample`
- Jobs: `GET /api/jobs`, `POST /api/jobs/refresh`, `POST /api/jobs/import-url`, `POST /api/jobs/import`, `GET|PATCH|DELETE /api/jobs/:id`, `POST /api/jobs/:id/find-contacts`, `POST /api/jobs/:id/contacts`
- Contacts/suppressions: `GET /api/contacts`, `PATCH|DELETE /api/contacts/:id`, `GET|POST /api/suppressions`, `DELETE /api/suppressions/:id`
- Campaigns: `GET|POST /api/campaigns`, `GET|PATCH|DELETE /api/campaigns/:id`, `POST /api/campaigns/:id/launch|pause|resume|cancel|reschedule|regenerate|test-send`, `PATCH /api/campaigns/:id/emails/:emailId`, `POST /api/campaigns/:id/emails/:emailId/regenerate`
- Inbox: `GET /api/inbox`, `POST /api/inbox/poll`
- Settings/email/AI: `GET|PATCH /api/settings`, `POST /api/ai/test`, `POST /api/email/connect|test|disconnect`, `POST /api/preview-email`, `POST /api/scheduler/tick`

---

## Testing & verification

```bash
npm test        # 76 tests, node:test — no network, no real email (1 optional remote test skipped)
npm run smoke   # boots the real server on a temp DATA_DIR + fake SMTP server

# Optional: exercise the remote libSQL adapter against a Turso test database
KNOCK_TEST_TURSO_URL=libsql://… KNOCK_TEST_TURSO_TOKEN=… npm test
```

- **`npm test`** covers resume parsing/normalising and PDF extraction; job scoring; the local writer, scoring rules, AI provider + fallback; contact parsing (JSON-LD, escaped HTML, testimonials, title heuristics), pattern inference, manual CRUD; scheduler windows, caps, follow-ups, suppression, lifecycle, claim leases and validation; SMTP send / inbound reply, opt-out, auto-reply, bounce, dedupe and inbox listing against a local `smtp-server` double; plus the access-key gate (cookie, tampering, origin check, logout), cron endpoint auth and lazy automation throttle. The remote adapter test runs only when `KNOCK_TEST_TURSO_URL`/`KNOCK_TEST_TURSO_TOKEN` are provided.
- **`npm run smoke`** spawns `server/index.js` with a throwaway data directory and free port, then walks the whole product: fresh dashboard → sample resume → profile targets → job import/score → manual contacts + inferred opt-in rules → email preview → campaign create/duplicate block → edit/regenerate → launch → pause/resume/reschedule/cancel/delete → suppression blocking → settings validation → SMTP connect (bad + good credentials) → test sends → live-mode launch → disconnect → dashboard totals → SPA serving. It uses a local SMTP double, so no credentials or real inbox are needed.
- Browser-level flows were verified with Playwright (desktop 1440 px and mobile 390 px): every route, the full campaign wizard, inbox kinds, no console errors and no horizontal overflow.

Real Gmail delivery is intentionally untested in this repo (it needs your credentials). Use **Send test email** in Settings to verify your own account in one click.

---

## Demo data

`knock/data/` ships with a seeded demo so every screen has something to look at. Everything in it is fictional and uses reserved `.example` domains.

- **Profile:** Maya Sharma (built-in sample resume), target role Data Analyst, Bengaluru, ₹8 LPA, warm tone.
- **Jobs (4):** Northstar Labs, Kestrel Commerce, Lumen Health, Tidepool Ventures.
- **Contacts (7):** six public/generic contacts plus one pattern-inferred address used to demonstrate the opt-in flow.
- **Campaigns (2, both active in dry-run mode):**
  1. *Data Analyst outreach — Bengaluru & remote* — 2/day cap, 3 contacts, 2 sent (both replied, one opted out), 1 still pending for the next day.
  2. *BI & analytics leads — with inferred opt-in* — 10/day cap, includes the inferred address, 3 sent (one replied, one auto-reply, one bounced).
  - Both use timezone **UTC, window 00:00–23:59** so simulated sends can happen at any hour for demo purposes.
- **Inbox (5):** reply, opt-out reply, auto-reply, bounce, and a second reply.
- **Suppressions (3):** one manual (`noreply@oldvendor.example`), plus the opt-out and the bounce address added automatically.
- **Dashboard totals:** 6 outreach emails · 5 sent · 1 pending · 3 replied (incl. opt-out) · 1 bounced · 1 auto-reply · 60% reply rate.

**Reseed the demo** (wipes the database and on-device key):

```bash
# stop the Knock server first
npm run seed:demo
npm start
```

**Start clean instead** (blank workspace, no demo data):

```bash
# stop the Knock server first
rm -rf data
npm start
```

Both scripts only ever touch the configured `DATA_DIR`; `data/` is gitignored.

---

## Accuracy — measured, not promised

Numbers below come from live public sources probed on 31 Dec 2026 with the built-in sample profile (Data Analyst, Bengaluru). Re-run the same probes any time with your own profile; treat them as a calibration, not a guarantee.

**Jobs**

- **Free feed discovery:** 259 live listings in 3–9 s from RemoteOK, Jobicy, Arbeitnow and Remotive, 0 fetch errors.
- **Fit scoring is strict on purpose.** In that sample batch none of the 259 listings cleared Stretch for a Data Analyst in Bengaluru — the batch was mostly software-engineering roles, US/EU-only remote roles and unrelated analyst titles. A listing only reaches Stretch/Good if its title shares words with your target and its location is open to you; region-restricted remote roles ("US Only", "Remote (United Kingdom)") are penalised like any other location mismatch.
- **ATS URL import:** Greenhouse, Lever and Ashby job URLs are imported through their public APIs with the real title, company, location and full description. Before this fix, a Greenhouse board URL fell back to scraping and returned the wrong role, company "job-boards" and no location; the same class of URL now returns e.g. "Data Scientist, Enterprise Analytics" at GitLab, "Remote, United Kingdom" with a clean 7.4k-character description.
- **Better supply comes from watchlists.** Add company career boards (Greenhouse/Lever/Ashby/Workable) for companies you actually want to work at; the open feeds are broad but shallow.

**Contacts**

Across six reachable company sites (Resend, Hostinger, Cal.com, Chargebee, BrowserStack, Helpshift) a full crawl found **30 named people**, all listed on team/company pages — **4 with a publicly listed personal email**, **2 pattern-inferred** (always labelled unverified and opt-in), and **24 with no email**. A seventh site (Freshworks) blocks automated requests and returns a clear `site_unreachable` message.

- **Who they are:** founders, C-suite, VPs and heads, plus a recruiter or two. Those are real, verifiable people, but public pages rarely name the specific hiring manager for a given req — expect a senior decision-maker or a same-function leader, not guaranteed "the" hiring manager.
- **Noise removed in this pass:** before tightening, customer testimonials and webinar/customer-story cards were being listed as staff (Chargebee returned 10 such names for 0 emails; BrowserStack returned 14, mostly customer-story authors). Testimonial blocks, customer-story links, webinar speaker arrays and CTA suffixes are now stripped; the same crawls return only staff (Chargebee 7 executives, BrowserStack 8 leaders) and Helpshift correctly returns nobody rather than a customer.
- **Coverage limits:** sites that render team pages client-side, hide them behind JS, or block bots yield fewer or zero contacts (Cal.com's team list was found via `/leadership`; Helpshift's was not reachable). Knock never invents people. It scans only public pages linked from the company site (home page, about/team/leadership/company and a few guessed paths) and follows `robots.txt`.
- **Emails are the bottleneck:** most companies publish no personal addresses. For the rest you get a named person without an email (use LinkedIn or the company contact form), or a public generic inbox, or — only if you explicitly opt in and the site shows a consistent pattern — a pattern-inferred address you should verify before sending.

## Privacy & limitations

- **Local by default; deployed mode uses free cloud storage.** Locally, profile, resume text, contacts, emails and campaigns live in `data/knock.sqlite` with secrets encrypted using `data/secret.key`. The Vercel deployment stores them in a free Turso database and encrypts secrets with `KNOCK_SECRET_KEY`; the app is protected by `KNOCK_ACCESS_KEY` (signed HttpOnly cookie). Nothing is sent anywhere except the specific requests above (feeds, company pages, optional AI endpoint, Gmail, Turso, and the scheduled cron ping).
- **Contact discovery is best-effort.** It reads public company web pages; it cannot see people who are not listed, and some sites render teams client-side or block bots. Check each contact before writing; add or edit manually when needed. Knock never fabricates a public email address or guesses one without labeling it as inferred.
- **No paid databases.** Coverage is narrower than paid people-data providers.
- **Deliverability is your Gmail's.** Knock spaces sends inside the window and enforces caps, but cannot guarantee inbox placement or replies.
- **No inbox warm-up, rotation, open tracking or link rewriting.**
- **Reply detection** relies on IMAP polling of messages to your sending address and matching recent sent rows, so replies from a different address or very old threads may not match.
- Requires Node 24+; developed and verified on Linux.

---

## Responsible use

Knock is for sending a small number of genuinely personal, relevant emails about real roles — the kind you would be happy to receive yourself. Do not use it for bulk spam, scraped lists, or ignoring opt-outs. You are responsible for complying with anti-spam, privacy and data-protection laws and with the terms of any site you ask Knock to read.

---

*Knock is an independent project. It is not affiliated with, endorsed by, or containing code/assets from Studojo. See [`docs/reverse-engineering.md`](docs/reverse-engineering.md).*
