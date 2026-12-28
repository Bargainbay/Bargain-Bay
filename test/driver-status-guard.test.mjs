import { suite, test, equal } from './_harness.mjs';
import { sharedCheckoutDb } from './shared-checkout-db.mjs';
import { __setTestCookies } from './stubs/next-headers.mjs';
import { createSessionToken, SESSION_COOKIE } from '../lib/auth.js';
import { ensureJobSchema } from '../lib/jobs.js';

suite('a driver phone can only make the driver app’s own status taps');

test('cancel, unschedule and done-without-proof are refused; on the way works', async () => {
  const { client } = await sharedCheckoutDb();
  await ensureJobSchema();
  const u = (await client.query(
    `INSERT INTO users (email, password_hash, name, is_driver) VALUES ('guard@drivers.test','x','Guard',true) RETURNING id`)).rows[0];
  const j = (await client.query(
    `INSERT INTO jobs (job_number, type, status, customer_name, job_date, driver_id) VALUES ('RS-GUARD','delivery','scheduled','C','2026-10-19',$1) RETURNING id`, [u.id])).rows[0];
  const { PATCH } = await import('../app/api/driver/jobs/route.js');
  const tap = (status) => PATCH(new Request('http://x/api/driver/jobs', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'status', jobId: j.id, status })
  }));
  __setTestCookies({ [SESSION_COOKIE]: await createSessionToken({ id: u.id, email: 'guard@drivers.test', name: 'Guard', token_version: 0 }) });
  try {
    for (const s of ['cancelled', 'unscheduled', 'done']) equal((await tap(s)).status, 403, s);
    equal((await tap('on_the_way')).status, 200);
    equal((await client.query('SELECT status FROM jobs WHERE id = $1', [j.id])).rows[0].status, 'on_the_way');
  } finally { __setTestCookies(null); }
});
