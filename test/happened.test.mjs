import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { whatHappened, closeSettled } from '../lib/happened.js';
import { upsertCustomer } from '../lib/customers.js';
import { addTask } from '../lib/crm.js';
import { overview } from '../lib/twelve-days.js';

suite('what already happened — nobody is chased for something done');

test('an Instagram reply and a pickup are seen; a paid invoice closes its reminder', async () => {
  const db = await withTestDb();
  try {
    await overview();
    await query(`INSERT INTO ig_threads (igsid, username) VALUES ('1','mariegrace')`);
    await query(`INSERT INTO ig_messages (mid, igsid, source, body) VALUES ('m1','1','customer','yes it is 31')`);
    await query(`INSERT INTO orders (order_number, email, name, phone, address, status, delivery_method, subtotal, hst, total, delivered_at)
                 VALUES ('BB-1600','m@x.ca','Marie Grace','4165550133','','delivered','pickup',0,0,0, now())`);
    const r = await whatHappened('@mariegrace', { ready: () => false });
    assert(/yes it is 31/.test(r.instagram.join()), JSON.stringify(r));
    const o = await whatHappened('Marie Grace', { ready: () => false });
    assert(/handed over/.test(o.orders.join()), o.orders.join());

    const c = await upsertCustomer({ email: 'p@x.ca', name: 'Pete' });
    await query(`INSERT INTO invoices (number, email, name, status, subtotal, hst, total) VALUES ('INV-9001','p@x.ca','Pete','paid',0,0,0)`);
    await addTask({ customerId: c, title: 'Collect INV-9001 ($10) — 3 days past due', createdBy: 'manager@bargainbay.ca' });
    equal((await closeSettled()).closed, 1);
  } finally { db.done(); }
});
