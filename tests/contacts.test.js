import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePageForContacts, contactsFromPageData, isRoleTitle, isGenericEmail, looksLikePersonName,
  tidyPersonName, detectFunction, scoreContactForJob, addManualContact, updateContact,
  listAllContacts, listContactsForJob, deleteContact,
} from '../server/services/contacts.js';
import { freshCtx, seedProfile, addJob, addContact } from './helpers.js';
import { one, run } from '../server/db.js';

const TEAM_HTML = `<!doctype html><html><body>
<main>
  <section class="team">
    <div class="member"><h3>Ananya Rao</h3><p>Head of Analytics</p><a href="mailto:ananya.rao@northstarlabs.io">ananya.rao@northstarlabs.io</a></div>
    <div class="member"><h3>Rohan Mehta</h3><p>Talent Partner</p><a href="mailto:rohan.mehta@northstarlabs.io">Email Rohan</a></div>
    <div class="member"><h3>Vikram Nair</h3><p>Recruiter</p></div>
    <div class="member"><h3>Meera Joshi</h3><p>Founder &amp; CEO</p></div>
  </section>
  <p>For press enquiries contact <a href="mailto:press@northstarlabs.io">press@northstarlabs.io</a> or security@northstarlabs.io.</p>
  <a href="mailto:careers@northstarlabs.io">careers@northstarlabs.io</a>
  <p>Say hello at hello@northstarlabs.io.</p>
  <div class="testimonial"><p>Jane Doe, VP of Product at Alibaba</p></div>
  <p>Former advisor to Acme Corp</p>
  <p>Our logo lives at https://cdn.northstarlabs.io/logo.png — do not email logo@northstarlabs.io.</p>
</main>
</body></html>`;

const JOB = { id: 1, title: 'Data Analyst', company: 'Northstar Labs', description: 'SQL, Python and Power BI dashboards.' };

test('isRoleTitle accepts real titles and rejects prose, seniority leftovers and testimonials', () => {
  for (const good of ['Head of Analytics', 'Talent Partner', 'Director of Marketing', 'Recruiter', 'Cofounder', 'VP of Engineering', 'Chief Data Officer', 'Product Manager', 'VP of Product', 'President of Sales', 'Co-Founder & COO', 'Founder & CEO', 'Manager, Data Analytics', 'Director, Trust & Safety', 'Head of Design, India', 'Sr. Recruiter, GTM']) {
    assert.equal(isRoleTitle(good), true, `expected role title: ${good}`);
  }
  for (const bad of ['VP', 'Head of', 'Director of', 'Former advisor', 'Ex-Advisor', 'Director at Alibaba', 'VP of Product at Cursor', 'Founder at Y Combinator', 'Partner at Y Combinator', 'Founder & CEO of Raycast', 'CTO and Co-Founder of Inngest', 'CEO, Vercel', 'CEO, Theatre.JS', 'Founder, Acme Corp', 'Player Support Lead, SYBO', 'Vice President Marketing, Ludia', 'Head of Player Services, Huuuge', 'Advisor', 'Board member', 'Alumni', '', 'A short sentence about the company and its mission to help teams']) {
    assert.equal(isRoleTitle(bad), false, `should not be a role title: ${bad}`);
  }
});

test('isGenericEmail separates team inboxes from named personal addresses', () => {
  for (const generic of ['careers@acme.io', 'jobs@acme.io', 'hello@acme.io', 'info@acme.io', 'talent@acme.io', 'peoples@acme.io', 'noreply@acme.io', 'no-reply@acme.io', 'press@acme.io', 'support@acme.io', 'hr@acme.io', 'founders@acme.io']) {
    assert.equal(isGenericEmail(generic), true, generic);
  }
  for (const personal of ['ananya.rao@acme.io', 'rohan@acme.io', 'meera.joshi+jobs@acme.io', 'vikram.nair@acme.io']) {
    assert.equal(isGenericEmail(personal), false, personal);
  }
});

test('looksLikePersonName and tidyPersonName normalise real names and reject junk', () => {
  assert.equal(looksLikePersonName('Ananya Rao'), true);
  assert.equal(looksLikePersonName('Dr. Farah Khan'), false, 'honorific with period is handled by tidyPersonName pipelines, raw "Dr." ends with a period');
  assert.equal(looksLikePersonName('Jane Doe, PhD'), true);
  assert.equal(looksLikePersonName('JANE DOE'), true);
  assert.equal(looksLikePersonName('Email Rohan'), false);
  assert.equal(looksLikePersonName('Meet the Team'), false);
  assert.equal(looksLikePersonName('Our Leadership'), false);
  assert.equal(looksLikePersonName('Ananya'), false, 'single names are ambiguous');
  assert.equal(looksLikePersonName('ananya.rao@northstarlabs.io'), false);
  assert.equal(looksLikePersonName('Head of Analytics'), false);
  assert.equal(looksLikePersonName('12345'), false);
  assert.equal(looksLikePersonName('Sentiment Intelligence'), false, 'product/solution names are not people');
  assert.equal(looksLikePersonName('Customer Analytics'), false);

  assert.equal(tidyPersonName('ANANYA RAO'), 'Ananya Rao');
  assert.equal(tidyPersonName('  rohan   mehta '), 'Rohan Mehta');
  assert.equal(tidyPersonName('Meera Joshi, PhD'), 'Meera Joshi');
  assert.equal(tidyPersonName('Jane Doe Jr.'), 'Jane Doe');
});

test('detectFunction maps job titles to the owning function', () => {
  assert.equal(detectFunction('Data Analyst').key, 'data');
  assert.match(detectFunction('Data Analyst').titleRe.source, /business intelligence/i);
  assert.equal(detectFunction('Frontend Engineer').key, 'engineering');
  assert.equal(detectFunction('Product Designer').key, 'design');
  assert.equal(detectFunction('Product Manager').key, 'product');
  assert.equal(detectFunction('Growth Marketing Manager').key, 'marketing');
  assert.equal(detectFunction('Sales Development Representative').key, 'sales');
  assert.equal(detectFunction('Customer Success Manager').key, 'customer');
  assert.equal(detectFunction('Finance Analyst').key, 'finance');
  assert.equal(detectFunction('Technical Recruiter').key, 'people');
  assert.equal(detectFunction('Astronaut'), null);
});

test('parsePageForContacts extracts named people, public emails and ignores false positives', () => {
  const parsed = parsePageForContacts(TEAM_HTML, 'https://www.northstarlabs.io/team');
  const names = parsed.people.map((p) => p.name).sort();
  assert.deepEqual(names, ['Ananya Rao', 'Meera Joshi', 'Rohan Mehta', 'Vikram Nair']);
  const byName = Object.fromEntries(parsed.people.map((p) => [p.name, p]));
  assert.equal(byName['Ananya Rao'].title, 'Head of Analytics');
  assert.equal(byName['Rohan Mehta'].title, 'Talent Partner', 'trailing "Email Rohan" CTA is stripped from the title');
  assert.equal(byName['Meera Joshi'].title, 'Founder & CEO');
  assert.equal(byName['Vikram Nair'].title, 'Recruiter');
  assert.ok(!names.includes('Jane Doe'), 'testimonial from another company is not staff');
  assert.ok(!names.includes('Email Rohan'), 'link text is not a person');

  // Public emails are cleaned and scoped to the company's site.
  assert.ok(parsed.emails.includes('ananya.rao@northstarlabs.io'));
  assert.ok(parsed.emails.includes('rohan.mehta@northstarlabs.io'));
  assert.ok(parsed.emails.includes('careers@northstarlabs.io'));
  assert.ok(parsed.emails.includes('hello@northstarlabs.io'));
  assert.ok(parsed.emails.includes('press@northstarlabs.io'));
  assert.ok(!parsed.emails.some((e) => e.startsWith('analyticsananya')), 'adjacent text must not fuse into a fake address');
  assert.ok(!parsed.emails.some((e) => e.includes('logo')), 'asset-like addresses are rejected');
  assert.ok(!parsed.emails.some((e) => /@gmail\.com$/.test(e)), 'freemail and vendor addresses are excluded');
  for (const email of parsed.emails) assert.match(email, /@northstarlabs\.io$/);
});

test('parsePageForContacts reads JSON-LD Person records', () => {
  const html = `<html><head><script type="application/ld+json">
    {"@context":"https://schema.org","@graph":[
      {"@type":"Person","name":"Sneha Iyer","jobTitle":"Director of Business Intelligence","sameAs":["https://www.linkedin.com/in/snehaiyer"]},
      {"@type":"Person","name":"Rohan Mehta","jobTitle":"Talent Partner"}
    ]}
  </script></head><body><p>Team</p></body></html>`;
  const parsed = parsePageForContacts(html, 'https://kestrelcommerce.io/about');
  const sneha = parsed.people.find((p) => p.name === 'Sneha Iyer');
  assert.ok(sneha, 'JSON-LD person extracted');
  assert.equal(sneha.title, 'Director of Business Intelligence');
  assert.equal(sneha.linkedin_url, 'https://www.linkedin.com/in/snehaiyer');
  assert.ok(parsed.people.some((p) => p.name === 'Rohan Mehta' && p.title === 'Talent Partner'));
});

test('contactsFromPageData marks published emails public and infers others only from a visible pattern', () => {
  const parsed = parsePageForContacts(TEAM_HTML, 'https://www.northstarlabs.io/team');
  const { contacts, diagnostics } = contactsFromPageData(JOB, [{
    url: 'https://www.northstarlabs.io/team',
    people: parsed.people,
    emails: parsed.emails,
  }], 'northstarlabs.io');

  const byName = Object.fromEntries(contacts.filter((c) => c.email_type !== 'generic').map((c) => [c.name, c]));
  assert.equal(byName['Ananya Rao'].email, 'ananya.rao@northstarlabs.io');
  assert.equal(byName['Ananya Rao'].email_type, 'public');
  assert.equal(byName['Ananya Rao'].email_confirmed, 1);
  assert.match(byName['Ananya Rao'].evidence, /Public email ananya\.rao@northstarlabs\.io listed on/);
  assert.equal(byName['Rohan Mehta'].email_type, 'public');

  // Meera and Vikram have no published address: inferred from the two observed first.last addresses.
  for (const name of ['Meera Joshi', 'Vikram Nair']) {
    const c = byName[name];
    assert.ok(c, `${name} should be present`);
    assert.equal(c.email_type, 'pattern', `${name} must be clearly labelled as inferred`);
    assert.equal(c.email_confirmed, 0, 'inferred addresses are never confirmed');
    assert.match(c.email, /^(meera\.joshi|vikram\.nair)@northstarlabs\.io$/);
    assert.match(c.evidence, /INFERRED from the “first\.last” pattern/);
    assert.match(c.evidence, /not been verified/);
  }
  assert.equal(byName['Meera Joshi'].email, 'meera.joshi@northstarlabs.io');
  assert.equal(byName['Vikram Nair'].email, 'vikram.nair@northstarlabs.io');
  assert.equal(byName['Meera Joshi'].email_confidence, 'high');

  // Team inboxes are separated and labelled as non-person contacts.
  const generic = contacts.filter((c) => c.email_type === 'generic');
  const team = Object.fromEntries(generic.map((c) => [c.email, c]));
  assert.ok(team['careers@northstarlabs.io'], 'careers inbox surfaced');
  assert.equal(team['careers@northstarlabs.io'].name, 'Hiring Team');
  assert.equal(team['careers@northstarlabs.io'].title, 'Recruiting team');
  assert.match(team['careers@northstarlabs.io'].evidence, /Public team inbox/);
  assert.match(team['careers@northstarlabs.io'].rationale, /back-up|Public recruiting inbox/i);
  assert.ok(team['hello@northstarlabs.io'], 'hello inbox surfaced as a last resort');
  assert.equal(team['hello@northstarlabs.io'].name, 'Company Team');
  assert.ok(!team['press@northstarlabs.io'], 'press inboxes are not treated as hiring contacts');
  assert.ok(!contacts.some((c) => c.email === 'security@northstarlabs.io'));

  // Scores: public named contacts beat inferred addresses, which beat generic inboxes.
  assert.ok(byName['Ananya Rao'].score > byName['Meera Joshi'].score);
  assert.ok(byName['Meera Joshi'].score > team['careers@northstarlabs.io'].score);
  assert.ok(byName['Ananya Rao'].rationale.length > 0);

  assert.deepEqual(diagnostics.pattern, { pattern: 'first.last', examples: 2, confidence: 'high' });
  assert.equal(diagnostics.peopleFound, 4);
  // Contacts are returned sorted by score descending.
  const scores = contacts.map((c) => c.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
});

test('a single public address yields only medium-confidence inferred addresses for colleagues', () => {
  const pagesData = [{
    url: 'https://acme-analytics.io/team',
    people: [
      { name: 'Priya Nair', title: 'Head of Data' },
      { name: 'Arjun Sethi', title: 'Data Analyst' },
    ],
    emails: ['priya.nair@acme-analytics.io', 'careers@acme-analytics.io'],
  }];
  const { contacts, diagnostics } = contactsFromPageData({ title: 'Data Analyst', company: 'Acme Analytics' }, pagesData, 'acme-analytics.io');
  const priya = contacts.find((c) => c.name === 'Priya Nair');
  const arjun = contacts.find((c) => c.name === 'Arjun Sethi');
  assert.equal(priya.email_type, 'public');
  assert.equal(arjun.email_type, 'pattern');
  assert.equal(arjun.email, 'arjun.sethi@acme-analytics.io');
  assert.equal(arjun.email_confidence, 'medium');
  assert.match(arjun.evidence, /INFERRED/);
  assert.equal(diagnostics.pattern.pattern, 'first.last');
  assert.equal(diagnostics.pattern.examples, 1);
  assert.equal(diagnostics.pattern.confidence, 'medium');
});

test('without a public personal address no pattern is invented and only generic inboxes remain', () => {
  const pagesData = [{
    url: 'https://acme-analytics.io/team',
    people: [
      { name: 'Priya Nair', title: 'Head of Data' },
      { name: 'Arjun Sethi', title: 'Data Analyst' },
    ],
    emails: ['careers@acme-analytics.io', 'privacy@acme-analytics.io', 'noreply@acme-analytics.io'],
  }];
  const { contacts, diagnostics } = contactsFromPageData({ title: 'Data Analyst', company: 'Acme Analytics' }, pagesData, 'acme-analytics.io');
  const named = contacts.filter((c) => c.email_type !== 'generic');
  assert.equal(named.length, 2);
  for (const c of named) {
    assert.equal(c.email, null, 'no email is fabricated without a published pattern');
    assert.equal(c.email_type, 'none');
    assert.equal(c.email_confirmed, 0);
    assert.match(c.evidence, /No public email address found/);
  }
  assert.equal(diagnostics.pattern, null);
  assert.deepEqual(contacts.filter((c) => c.email_type === 'generic').map((c) => c.email), ['careers@acme-analytics.io']);
});

test('contactsFromPageData dedupes people across pages and prefers the richer title', () => {
  const pagesData = [
    { url: 'https://acme-analytics.io/about', people: [{ name: 'Priya Nair', title: 'Head of Data' }], emails: [] },
    { url: 'https://acme-analytics.io/team', people: [{ name: 'Priya Nair', title: 'Head of Data and Analytics', linkedin_url: 'https://linkedin.com/in/priyanair' }], emails: [] },
  ];
  const { contacts } = contactsFromPageData({ title: 'Data Analyst', company: 'Acme Analytics' }, pagesData, 'acme-analytics.io');
  const matches = contacts.filter((c) => c.name === 'Priya Nair');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].title, 'Head of Data and Analytics');
  assert.equal(matches[0].linkedin_url, 'https://linkedin.com/in/priyanair');
});

test('scoreContactForJob ranks same-function leaders above generic inboxes', () => {
  const dataLead = scoreContactForJob(JOB, { name: 'Ananya Rao', title: 'Head of Analytics' }, { email: 'ananya@acme.io', email_type: 'public', email_confirmed: 1 });
  const recruiter = scoreContactForJob(JOB, { name: 'Rohan Mehta', title: 'Talent Partner' }, { email: 'rohan@acme.io', email_type: 'public', email_confirmed: 1 });
  const inferred = scoreContactForJob(JOB, { name: 'Meera Joshi', title: 'Founder & CEO' }, { email: 'meera@acme.io', email_type: 'pattern', email_confirmed: 0 });
  const generic = scoreContactForJob(JOB, { name: 'Hiring Team', title: 'Recruiting team' }, { email: 'careers@acme.io', email_type: 'generic', email_confirmed: 1 });
  assert.ok(dataLead.score > recruiter.score);
  assert.ok(recruiter.score > generic.score);
  assert.ok(generic.score > 0);
  assert.match(dataLead.rationale, /data & analytics/i);
  assert.match(dataLead.rationale, /publicly listed/i);
  assert.match(inferred.rationale, /inferred/i);
  assert.match(inferred.rationale, /verify before sending/i);
  assert.match(generic.rationale, /hiring/i);
  assert.ok(generic.score > 0);
});

test('manual contact CRUD classifies team inboxes and keeps only valid data', () => {
  const ctx = freshCtx();
  try {
    seedProfile(ctx);
    const job = addJob(ctx);
    const ananya = addContact(ctx, job);
    assert.equal(ananya.email_type, 'manual');
    assert.equal(ananya.email_confirmed, true);

    const team = addManualContact(ctx, job, { name: 'Hiring Team', title: 'Recruiting team', email: 'careers@northstarlabs.example' });
    assert.equal(team.email_type, 'generic', 'team inboxes entered manually are still labelled generic');

    assert.throws(() => addManualContact(ctx, job, { name: '', email: 'x@y.com' }), /name is required/i);
    assert.throws(() => addManualContact(ctx, job, { name: 'Bad Email', email: 'not-an-email' }), /does not look valid/i);

    const patternContact = addManualContact(ctx, job, { name: 'Kunal Verma', title: 'VP Engineering', email: 'kunal.verma@northstarlabs.example', email_type: 'pattern', email_confirmed: false, email_confidence: 'medium' });
    assert.equal(patternContact.email_type, 'pattern');
    assert.equal(patternContact.email_confirmed, false, 'explicitly unconfirmed pattern addresses stay unconfirmed');
    assert.equal(patternContact.email_confidence, 'medium');
    assert.equal(listAllContacts(ctx.db, { filter: 'inferred' }).length, 1);
    assert.equal(listAllContacts(ctx.db, { filter: 'sendable' }).length, 2, 'unconfirmed pattern addresses are not counted as sendable');

    // Manual edits convert the address to a user-confirmed manual one.
    const edited = updateContact(ctx, patternContact.id, { email: 'kunal@northstarlabs.example' });
    assert.equal(edited.email, 'kunal@northstarlabs.example');
    assert.equal(edited.email_type, 'manual');
    assert.equal(edited.email_confirmed, true);
    assert.throws(() => updateContact(ctx, 9999, { name: 'Ghost' }), /not found/i);

    assert.equal(listContactsForJob(ctx.db, job.id).length, 3);
    assert.equal(listAllContacts(ctx.db, { filter: 'inferred' }).length, 0);
    assert.equal(listAllContacts(ctx.db, { filter: 'sendable' }).length, 3, 'confirmed manual/generic addresses are sendable');
    assert.equal(listAllContacts(ctx.db, { search: 'kunal' }).length, 1);
    assert.equal(listAllContacts(ctx.db, { search: 'analytics' }).length, 1, 'search matches contact titles');
    assert.equal(listAllContacts(ctx.db, { search: 'analytics' })[0].name, 'Ananya Rao');
    assert.equal(listAllContacts(ctx.db, { search: 'quantum' }).length, 0);
    assert.equal(listAllContacts(ctx.db, { search: 'Ananya' })[0].job.title, 'Data Analyst');
    assert.equal(listAllContacts(ctx.db, { search: 'northstar' }).length, 3, 'search matches job company');

    deleteContact(ctx.db, team.id);
    assert.equal(one(ctx.db, 'SELECT COUNT(*) AS c FROM contacts WHERE job_id = ?', job.id).c, 2);
  } finally {
    ctx.close();
  }
});

test('pattern contacts added from a crawl are stored but never counted as public', () => {
  const ctx = freshCtx();
  try {
    seedProfile(ctx);
    const job = addJob(ctx);
    run(
      ctx.db,
      `INSERT INTO contacts (job_id, name, title, company, email, email_type, email_confidence, email_confirmed, evidence, score, created_at, updated_at)
       VALUES (?, 'Kunal Verma', 'VP Engineering', 'Northstar Labs', 'kunal.verma@northstarlabs.example', 'pattern', 'medium', 0, 'INFERRED', 64, datetime('now'), datetime('now'))`,
      job.id,
    );
    assert.equal(listAllContacts(ctx.db, { filter: 'inferred' }).length, 1);
    assert.equal(listAllContacts(ctx.db, { filter: 'inferred' })[0].email_confirmed, false);
    assert.equal(listAllContacts(ctx.db, { filter: 'sendable' }).length, 0);
  } finally {
    ctx.close();
  }
});

test('testimonial authors naming other companies are not extracted as staff', () => {
  const html = `<html><body>
    <section class="testimonials">
      <blockquote><p>“Game changer for our team.”</p><p>R T Thomas Mann, Founder &amp; CEO of Raycast</p></blockquote>
      <blockquote><p>“Shipping faster than ever.”</p><p>Dan Farrelly, CTO and Co-Founder of Inngest</p></blockquote>
      <blockquote><p>“Best scheduling tool.”</p><p>Aria Minaei, CEO, Theatre.JS</p></blockquote>
      <blockquote><p>“Reliable at scale.”</p><p>Sentiment Intelligence</p></blockquote>
      <blockquote><p>“Support that cares.”</p><p>Vlad Oboronko, Player Support Lead, SYBO</p></blockquote>
    </section>
    <section class="team">
      <div class="member"><h3>Zeno Rocha</h3><p>Founder &amp; CEO</p><a href="mailto:zeno@resend.com">Email</a></div>
      <div class="member"><h3>Jonni Lundy</h3><p>Co-Founder &amp; COO</p><a href="mailto:jonni@resend.com">Email</a></div>
    </section>
  </body></html>`;
  const parsed = parsePageForContacts(html, 'https://resend.com/about');
  assert.deepEqual(parsed.people.map((p) => p.name).sort(), ['Jonni Lundy', 'Zeno Rocha']);
  const { contacts, diagnostics } = contactsFromPageData(JOB, [{ url: 'https://resend.com/about', people: parsed.people, emails: parsed.emails }], 'resend.com');
  assert.equal(diagnostics.peopleFound, 2);
  assert.deepEqual(contacts.map((c) => c.email).sort(), ['jonni@resend.com', 'zeno@resend.com']);
  assert.equal(contacts.every((c) => c.email_type === 'public'), true);
});

test('customer stories, case-study cards and review widgets are not treated as staff', () => {
  const html = `<html><body>
    <section class="rc-casestudy__list">
      <div class="rc-casestudy__item"><div class="rc-casestudy__title">Rafael Soriano</div><div class="rc-casestudy__desc">Head of Data</div><a href="/customers/sesame/">Read story</a></div>
    </section>
    <div class="cs-tabs-content"><div class="cs-tabs-content__customer-info__right"><span>Gregg Ward</span><span>Principal Quality Assurance Manager, Currys</span></div><a href="/case-study/currys">Read their story</a></div>
    <a href="/customers/huuuge-care-ai/"><div><div>Konrad Jakubowski</div><div>Head of Player Services</div></div></a>
    <div class="elementor-testimonial"><cite><span class="elementor-testimonial__name">Priya Customer</span><span class="elementor-testimonial__title">VP of Support, Acme</span></cite></div>
    <div class="story-card"><h3>Marcus Buyer</h3><p>Director of Operations</p><button>Watch video</button></div>
    <section class="team">
      <div class="member"><h3>Ananya Rao</h3><p>Head of Analytics</p></div>
      <div class="member"><h3>Rohan Mehta</h3><p>Talent Partner</p></div>
    </section>
  </body></html>`;
  const parsed = parsePageForContacts(html, 'https://northstarlabs.io/');
  assert.deepEqual(parsed.people.map((p) => p.name).sort(), ['Ananya Rao', 'Rohan Mehta']);
  assert.equal(parsed.people.find((p) => p.name === 'Ananya Rao').title, 'Head of Analytics');
});

test('title-first team cards are paired correctly and SVP titles are recognised', () => {
  const html = `<html><body>
    <div class="card-b-4__block">
      <div class="card-b-4__designation">Co-founder &amp; CEO</div>
      <div class="card-b-4__name">Ritesh Arora</div>
    </div>
    <div class="card-b-4__block">
      <div class="card-b-4__designation">SVP, BizOps &amp; Strategy</div>
      <div class="card-b-4__name">Niranjan Chavan</div>
      <a href="https://www.linkedin.com/in/niranjan-chavan-6a746a2/">LinkedIn</a>
    </div>
    <div class="card-b-4__block">
      <div class="card-b-4__designation">SVP, People</div>
      <div class="card-b-4__name">Rohit Munjal</div>
    </div>
    <section class="team">
      <div class="member"><h3>Ananya Rao</h3><p>Head of Analytics</p></div>
      <div class="member"><h3>Rohan Mehta</h3><p>Talent Partner</p></div>
    </section>
  </body></html>`;
  const parsed = parsePageForContacts(html, 'https://www.browserstack.com/company', 'browserstack.com');
  const byName = Object.fromEntries(parsed.people.map((p) => [p.name, p.title]));
  assert.equal(byName['Ritesh Arora'], 'Co-founder & CEO');
  assert.equal(byName['Niranjan Chavan'], 'SVP, BizOps & Strategy');
  assert.equal(byName['Rohit Munjal'], 'SVP, People');
  assert.equal(byName['Ananya Rao'], 'Head of Analytics');
  assert.equal(byName['Rohan Mehta'], 'Talent Partner');
  assert.ok(!parsed.people.some((p) => /Strategy/i.test(p.name)), 'title words must not leak into a name');
  assert.equal(isRoleTitle('SVP, Finance'), true);
  assert.equal(isRoleTitle('VP, Controllership'), true);
  assert.equal(isRoleTitle('CEO, Vercel'), false, 'company suffix is still rejected');
});

test('webinar speakers and customer-story arrays in embedded JSON are not treated as staff', () => {
  const html = `<html><body>
    <script type="application/json" data-hrm-config>{"v":1,"events":[{"heading":"Webinar","speakers":[
      {"name":"Ludovico Besana","title":"QA Lead","company":"Doctolib"},
      {"name":"Suneet Malhotra","title":"Senior Manager, Engineering","company":"Motorola Solutions"}
    ]}]}</script>
    <script>window.__DATA__ = {"testimonials":[{"name":"Priya Customer","title":"VP of Support","company":"Acme"}]};</script>
    <script type="application/json">{"team":[{"name":"Zeno Rocha","title":"Founder & CEO"}]}</script>
  </body></html>`;
  const parsed = parsePageForContacts(html, 'https://www.browserstack.com/company', 'browserstack.com');
  assert.deepEqual(parsed.people.map((p) => p.name), ['Zeno Rocha']);
});

test('unicode-escaped embedded emails are decoded cleanly and press-only inboxes are not surfaced', () => {
  const html = `<html><body><script>window.__DATA__ = "{\\u003e\\u003ca href=\\u0022mailto:careers@cal.com\\u0022\\u003e\\u003c/a\\u003e\\u003e\\u003csupport@cal.com\\u003e"}";</script></body></html>`;
  // Use a raw literal with real \u escapes as they appear in fetched HTML sources.
  const rawHtml = '<html><body><script>window.__DATA__ = "\\u003esupport@cal.com, \\u003ca href=\\u0022mailto:careers@cal.com\\u0022\\u003eCareers\\u003c/a\\u003e";</script></body></html>';
  assert.ok(html.length > 0);
  const parsed = parsePageForContacts(rawHtml, 'https://cal.com/');
  assert.deepEqual(parsed.emails.sort(), ['careers@cal.com', 'support@cal.com']);
  assert.equal(parsed.emails.some((e) => e.includes('u003')), false);

  // A site whose only generic inbox is press@ yields no generic contact (and no fabricated pattern).
  const { contacts, diagnostics } = contactsFromPageData(
    { title: 'Data Analyst', company: 'Hostinger' },
    [{ url: 'https://www.hostinger.com/about', people: [{ name: 'Giedrius Zakaitis', title: 'CEO' }], emails: ['press@hostinger.com'] }],
    'hostinger.com',
  );
  assert.equal(diagnostics.pattern, null);
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].name, 'Giedrius Zakaitis');
  assert.equal(contacts[0].email, null);
  assert.equal(contacts.some((c) => c.email === 'press@hostinger.com'), false);
});
