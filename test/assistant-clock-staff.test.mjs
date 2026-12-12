// Clock-in staff get the warehouse tools; ending them takes it away.
import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { personFromSession } from '../lib/assistant/people.js';

suite('assistant — clock-in staff');

test('an active employee gets the warehouse team, a stranger and an ended one get nothing', async () => {
  const { done } = await withTestDb();
  try {
    await query(`INSERT INTO employees (email, name) VALUES ('crew@example.com','Crew Person')`);
    const session = { userId: 4242, email: 'Crew@Example.com', name: 'Crew Person' };
    equal((await personFromSession(session)).teams, ['warehouse']);
    equal(await personFromSession({ userId: 4243, email: 'shopper@example.com' }), null);
    await query(`UPDATE employees SET active = false`);
    equal(await personFromSession(session), null);
  } finally { done(); }
});
