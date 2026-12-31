# Reverse-engineering notes: the Studojo outreach loop → Knock

Knock was built after studying how [Studojo](https://studojo.com/)'s outreach product works from the outside, using [REA — Reverse Engineer Anything](https://github.com/morluto/rea) (`rea-agents` 7.2.0) plus ordinary public-web inspection. This document records what was observed, how Knock reimplements the same user outcome with zero cost and no credits, and what was deliberately left out.

> **Scope and ethics.** Only public web pages, publicly served client-side JavaScript bundles and the product's own visible UI copy were inspected. No accounts were created, no private APIs were called, no paywalls were bypassed, and no proprietary backend, prompts, datasets or source code were accessed. Knock contains no Studojo code, assets, copy, branding, templates or visual design. The research was used solely to understand the workflow and design an original alternative.

---

## 1. Method

| Step | Tool | What it produced |
| --- | --- | --- |
| Read the public marketing + product pages | `curl`, Playwright (Chromium) | The promised workflow: talk to "Stu" → jobs → who's hiring → personal email from Gmail → reply stops sequence. Pricing and positioning. |
| Load `https://app.studojo.com/outreach` in a controlled browser | REA (`capture-web-screenshot`, page inspection) | Screenshot and page metadata of the outreach entry point. Public visitors see the marketing/landing page; the working app sits behind sign-in. |
| Capture and statically analyse the outreach page bundle | REA (`analyze-web-bundle`) | 36 scripts analysed; page-specific route chunks and API endpoints recovered from client code. This exposed the product's screen-by-screen flow without needing an account. |
| Targeted string searches of captured chunks | `grep` | Credit/billing field names and user-facing messages; two outreach-specific API paths. |
| Synthesise the workflow, then design an original architecture | — | Knock's six-stage loop and zero-cost stack. |

Raw evidence from the session (screenshots, REA bundle summary, captured chunks) was kept outside the project in a scratch directory and is not shipped; the findings needed to understand Knock are summarised here. Some public claims from the marketing pages are quoted below only to explain the contrast with Knock's zero-cost model.

---

## 2. What was observed

### 2.1 The user-facing promise

From the public landing page `studojo.com`:

- Four-step pitch: **Learns what you want → Finds jobs that fit you → Finds who's hiring → Reaches out for you**.
- Positioning: "Find jobs that fit you. Reach the person who's hiring." / "You skip the portal."
- The "Stu" onboarding is presented as a short chat that captures role, skills, city and minimum pay (example shown: "A business analyst role. I'm good with SQL." → "Bengaluru, or remote." → "What's the lowest pay you'd say yes to?").
- Automation promise: "Every day, Stu checks company career sites and job boards for new roles"; "Stu finds who's hiring — usually the hiring manager or a recruiter"; "Stu writes the email… sends from your own inbox, follows up, and stops when someone replies."

From the `/outreach` marketing page on `app.studojo.com`:

- Workflow summary: **"Upload your resume. We find who can actually hire you, write a personal email, and send it from your Gmail."**
- Three steps: upload resume → "we find the right person" (claims "sourced from 20,000+ databases") → "a personal email goes out… sent from your Gmail".
- Email principles shown in their example: addressed to a named person, references something specific about the company/team, connects real experience to the work, short enough to read in ~30 seconds.
- Pricing at the time of inspection: **"From ₹1,825 for 200 outreaches. One-time payment. No subscriptions."** and an FAQ item "What happens after I pay?" — i.e. the flow is gated by purchased outreach credits.

### 2.2 The app's screen-by-screen flow (from route chunks)

The production client for `/outreach` splits into route-level JavaScript chunks. Their names map directly to the product flow:

| Order | Chunk observed | Screen / step |
| --- | --- | --- |
| 1 | `outreach.onboarding.chat`, `onboarding.upload`, `onboarding.loading`, `onboarding.profile` | Conversational onboarding, resume upload, parsing/loading, extracted profile |
| 2 | `outreach.connect.gmail`, `connect.debrief` | Connect Gmail; a "debrief" step |
| 3 | `outreach.leads.discovery`, `leads.results` | Lead (job) discovery and ranked results |
| 4 | `outreach.enrichment` | Enrichment of the lead/company (finding the person) |
| 5 | `outreach.campaign.setup`, `campaign.templates`, `campaign.style-pick` | Campaign setup, choosing a template and writing style |
| 6 | `outreach.campaign.compose`, `campaign.launching` | Per-contact email composition / review, launch screen |
| 7 | `outreach.campaign.dashboard`, `campaign.inbox` | Campaign dashboard and unified reply inbox |

Supporting hints from the same bundles and pages:

- An `api/outreach/email-chat` endpoint is referenced in the outreach chunks (consistent with the "chat to draft/edit the email" composer), and `api/v1/outreach/candidate/upload` for resume upload.
- REA's bundle summary also surfaced the app's general endpoints such as `/api/chat` and `/api/user/accept-terms`, and hundreds of route strings from the wider platform (career coach, fellowships, auto-apply, admin, etc.) — most unrelated to outreach and not used as a model for Knock.
- Copy across the screens reinforces the loop: write → review → launch → send from your inbox → follow up → stop on reply.

### 2.3 The credits model

The outreach chunks show a credit-based backend contract rather than any zero-cost mechanism:

- Client reads `available_credits`.
- Campaign objects carry `credits_reserved`, `credits_released` and `credits_refunded`.
- Launching/reserving deducts credits per email to be sent; cancelling returns them — e.g. cancel confirmation copy: *"Campaign cancelled. {N} unused credits are back in your account."* and restart copy: *"Unsent emails will not go out, and their credits come back to you."*
- UI strings like "Holding N of your credits" and "Start a new campaign with your N credits" confirm credits are consumed per outreach email and campaigns only proceed while credits suffice.
- On the marketing site, credits are sold in bundles (e.g. 200 outreaches for a one-time fee).

**Implication for an alternative:** the expensive parts of this loop are (a) paid people-data/contact enrichment and (b) paid email-sending infrastructure. Both can be replaced with free mechanisms: public company pages + your own Gmail for sending/receiving, with a deterministic local writer instead of a metered LLM API. That is exactly Knock's design.

---

## 3. What Knock reimplements (and how it differs)

| Studojo-observed step | Knock implementation | Cost | Difference |
| --- | --- | --- | --- |
| Chat-style onboarding collecting role/city/pay | Guided onboarding page (`/onboarding`) + preferences form; extracts the same fields from resume and targets | ₹0 | No conversational AI required; deterministic form |
| Resume upload → parsed profile | PDF/DOCX/TXT extraction (`unpdf`, `mammoth`) + local parser → structured profile (skills, achievements, experience, education, links) | ₹0 | Local parsing, no server upload |
| Daily job checks → matched jobs | Keyless feeds (Remotive, Arbeitnow, Remote OK, Jobicy) + watchlist ATS boards (Greenhouse, Lever, Ashby) + URL import + manual entry; 0–100 match score with reasons | ₹0 | No proprietary index; public feeds only |
| "Finds who's hiring" (from 20k+ databases) | Bounded crawl of the company website (team/leadership/about/careers pages), respecting `robots.txt`; parses named people, titles, public emails, JSON-LD; scores contacts by relevance to the role's function | ₹0 | No paid people-data database; only what the company publishes. Team members often need manual adding when sites render client-side |
| Contact "enrichment" | Pattern inference **only** when a public personal email reveals a domain pattern; address is labelled inferred/medium-or-high confidence, excluded from sending unless the user opts in per campaign | ₹0 | Transparent and opt-in; never bubbles guessed addresses silently |
| Templates + style-pick + compose + `email-chat` | Deterministic grounded local writer (3 tones, subject variants, achievements + job keywords, follow-up, opt-out line, self-score with fixes). Optional OpenAI-compatible endpoint (Ollama by default) with automatic fallback | ₹0 | Default needs no LLM; optional local model only |
| Connect Gmail + launch campaign | Gmail SMTP with App Password (verified before saving, encrypted at rest) + IMAP reply polling. Dry-run mode simulates everything without sending | ₹0 | No paid sending relay; explicit dry-run default |
| Campaign dashboard + inbox | Dashboard spotlight, live funnel, campaign detail with filters, unified inbox classifying replies / opt-outs / auto-replies / bounces, suppression manager | ₹0 | Stop-on-reply, auto-suppress on opt-out/bounce, global + per-campaign daily caps, send windows/timezones |
| Credits reserve / refund | **Removed entirely.** No credits, no account, no billing | — | Guardrails instead: dry-run default, daily caps, send windows, suppressions, duplicate-block, opt-in inferred addresses, opt-out line |

### Guardrails Knock adds beyond the observed flow

- Global daily account cap across all campaigns (default 40) plus per-campaign cap.
- Send window in the campaign's timezone; scheduling spreads emails; reschedule shifts pending sends.
- Duplicate-outreach prevention for the same address + role across open campaigns.
- Suppression list re-checked at send time (opt-outs, hard bounces, manual).
- Auto-replies (out-of-office) do not stop the sequence; genuine replies and opt-outs do.
- Review/edit/regenerate any email; test-send to yourself; campaign-level test send.
- Local-only storage with encrypted secrets and SSRF/robots protections for outbound fetches.

---

## 4. Deliberately not copied

- **Branding, copy, visual design, fonts, illustrations, templates** — Knock has its own name, palette, typography (Bricolage Grotesque + DM Sans), layouts and all original text. No Studojo screenshots, assets or strings are included.
- **Code** — none of the Studojo bundles or any backend code were reused. The stack is different end to end (Node + Express + SQLite + React vs. the observed Next.js-style app).
- **Credits, payments, accounts, multi-tenant auth** — Knock is single-user and local.
- **Proprietary prompts, scoring models, contact databases and email research** — Knock uses transparent heuristics and public data; its writer is deterministic and explainable.
- **The wider Studojo platform features glimpsed in route strings** (auto-apply, fellowships, career coach, admin tools) — out of scope for the outreach loop.

---

## 5. Result

Knock delivers the same end-user loop — resume → matched jobs → hiring contacts → personal email grounded in real experience → send from your own Gmail → polite follow-ups → stop on reply — with no credits and no paid services. Where the studied product charges per outreach and relies on closed datasets, Knock trades coverage and polish for transparency, privacy and a recurring cost of zero.

Further product and setup details are in [`../README.md`](../README.md).
