// Optional integration test for the remote libSQL/Turso adapter.
// Skipped unless KNOCK_TEST_TURSO_URL and KNOCK_TEST_TURSO_TOKEN are set.
//
//   KNOCK_TEST_TURSO_URL=libsql://... KNOCK_TEST_TURSO_TOKEN=... npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createContext } from '../server/context.js';
import { parseResumeText, sampleResumeText, normalizeProfile } from '../server/services/resume.js';
import { importManualJob, listJobs } from '../server/services/jobs.js';
import { addManualContact, listContactsForJob } from '../server/services/contacts.js';
import { one, many, run, tx } from '../server/db.js';

const url = process.env.KNOCK_TEST_TURSO_URL || '';
const authToken = process.env.KNOCK_TEST_TURSO_TOKEN || '';

test(
  'remote libSQL adapter: schema migration, CRUD, interactive transactions and rollback',
  { skip: url ? false : 'set KNOCK_TEST_TURSO_URL and KNOCK_TEST_TURSO_TOKEN to run' },
  async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knock-remote-test-'));
    const ctx = createContext({
      dataDir,
      tursoUrl: url,
      tursoAuthToken: authToken,
      secretKey: 'remote-test-key',
      disableScheduler: true,
      skipMxCheck: true,
    });
    try {
      assert.equal(ctx.db.remote, true);
      const marker = `remote-test-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

      const parsed = parseResumeText(sampleResumeText);
      ctx.setProfile(normalizeProfile({ ...parsed, onboardingComplete: true }));
      assert.equal(ctx.getProfile().email, 'maya.sharma@example.com');

      const { job } = importManualJob(ctx, {
        title: 'Data Analyst',
        company: `Remote Test ${marker}`,
        company_domain: 'remote.example',
        location: 'Bengaluru, India',
        employment_type: 'Full-time',
        url: `https://remote.example/jobs/${marker}`,
        description: 'SQL, Python and dashboards.',
        external_id: marker,
      });
      const contact = addManualContact(ctx, job, {
        name: 'Remote Tester',
        title: 'Analytics Lead',
        email: `tester.${marker}@remote.example`,
      });

      const inserted = tx(ctx.db, () => run(
        ctx.db,
        "INSERT INTO suppressions (email, reason, created_at) VALUES (?, 'manual', ?)",
        `${marker}@remote.example`,
        new Date().toISOString(),
      ));
      assert.ok(inserted.lastInsertRowid > 0);
      assert.ok(one(ctx.db, 'SELECT id FROM suppressions WHERE email = ?', `${marker}@remote.example`));

      assert.throws(() => tx(ctx.db, () => {
        run(
          ctx.db,
          "INSERT INTO suppressions (email, reason, created_at) VALUES (?, 'manual', ?)",
          `${marker}-rollback@remote.example`,
          new Date().toISOString(),
        );
        throw new Error('rollback-me');
      }), /rollback-me/);
      assert.equal(one(ctx.db, 'SELECT id FROM suppressions WHERE email = ?', `${marker}-rollback@remote.example`), undefined);

      const jobs = listJobs(ctx.db, { filter: 'all', search: marker });
      assert.equal(jobs.length, 1);
      assert.equal(listContactsForJob(ctx.db, job.id).length, 1);
      assert.ok(many(ctx.db, 'SELECT key FROM knock_meta').length >= 1);

      // Tidy up rows created by this run so the test database can be reused.
      run(ctx.db, 'DELETE FROM contacts WHERE id = ?', contact.id);
      run(ctx.db, 'DELETE FROM jobs WHERE id = ?', job.id);
      run(ctx.db, 'DELETE FROM suppressions WHERE email = ?', `${marker}@remote.example`);
    } finally {
      ctx.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  },
);
