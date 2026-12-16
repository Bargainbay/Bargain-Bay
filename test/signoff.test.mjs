import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { signoffStatements, signoffFingerprint } from '../lib/signoff-rules.js';
import { createAndSendInvoice, getInvoiceByNumber, listInvoices } from '../lib/invoices.js';
import { recordSignoff, signoffFor, signedInvoiceIds } from '../lib/signoff.js';
import { scopeForOrders } from '../lib/door-scope.js';

suite('in-store signature');

const base = { total: 1017, hst: 117, delivery_method: 'delivery', items: [
  { kind: 'unit', description: 'LG washer', amount: 850 }, { kind: 'service', description: 'Delivery', amount: 50 }] };
const text = (inv, key) => signoffStatements(inv).find((s) => s.key === key).text;

test('a delivery fee is stated and the extras are NOT included', () => {
  assert(text(base, 'delivery').includes('$50.00'));
  assert(text(base, 'delivery').includes('not free'));
  for (const k of ['install', 'haul', 'door']) assert(text(base, k).endsWith('NOT included.'));
});

test('a paid extra reads as included, a pickup says delivery is not', () => {
  const inv = { ...base, delivery_method: 'pickup', items: [...base.items, { kind: 'service', description: 'Installation', amount: 80 }] };
  assert(text(inv, 'install').includes('INCLUDED ($80.00'));
  assert(text(inv, 'delivery').includes('NOT included'));
});

test('a changed line or total changes the fingerprint', () => {
  assert(signoffFingerprint(base) !== signoffFingerprint({ ...base, total: 1018 }));
  equal(signoffFingerprint(base), signoffFingerprint({ ...base, items: [...base.items].reverse() }));
});

test('signing needs every box, and is saved against the invoice', async () => {
  const db = await withTestDb();
  try {
    const made = await createAndSendInvoice({ name: 'Test Buyer', email: 'buyer@example.test', sendEmail: false, addHst: true,
      deliveryMethod: 'delivery', address: '1 Test St', city: 'Ajax',
      items: [{ description: 'Test washer', amount: 850, kind: 'service' }, { description: 'Delivery', amount: 50, kind: 'service' }] });
    const inv = await getInvoiceByNumber(made.number);
    const req = { number: inv.number, name: 'Test Buyer', fingerprint: signoffFingerprint(inv),
      signature: 'data:image/png;base64,' + 'A'.repeat(2000), ticks: signoffStatements(inv).map((s) => s.key) };
    for (const bad of [{ ticks: req.ticks.slice(1) }, { signature: '' }, { fingerprint: 'old' }, { name: '' }]) {
      let failed = false;
      await recordSignoff({ ...req, ...bad }, null).catch(() => { failed = true; });
      assert(failed);
    }
    equal(await signoffFor(inv), null);
    await recordSignoff(req, { email: 'rep@example.test', name: 'Rep' });
    const s = await signoffFor(inv);
    equal(s.signed_name, 'Test Buyer');
    equal(s.stale, false);
    equal((await signoffFor({ ...inv, total: Number(inv.total) + 1 })).stale, true);
    equal((await signedInvoiceIds([inv.id])).get(inv.id), 'Test Buyer');
    assert((await listInvoices({ limit: 5 })).invoices.some((i) => i.id === inv.id));
  } finally { db.done(); }
});

test('the crew sees what was paid for, what was not, and the signature', async () => {
  const db = await withTestDb();
  try {
    const made = await createAndSendInvoice({ name: 'Crew Buyer', email: 'crew@example.test', sendEmail: false, addHst: true,
      deliveryMethod: 'delivery', address: '1 Test St', city: 'Ajax',
      items: [{ description: 'Test washer', amount: 850, kind: 'service' }, { description: 'Haul away', amount: 30, kind: 'service' }] });
    const inv = await getInvoiceByNumber(made.number);
    const orderId = inv.order_id;
    assert(orderId);
    let s = (await scopeForOrders([orderId])).get(orderId);
    equal(s.included.join(), 'Haul-away');
    equal(s.excluded.join(), 'Installation,Door / handrail removal');
    equal(s.signedName, null);
    await recordSignoff({ number: inv.number, name: 'Crew Buyer', fingerprint: signoffFingerprint(inv),
      signature: 'data:image/png;base64,' + 'A'.repeat(2000), ticks: signoffStatements(inv).map((x) => x.key) }, null);
    s = (await scopeForOrders([orderId])).get(orderId);
    equal(s.signedName, 'Crew Buyer');
    equal(s.stale, false);
  } finally { db.done(); }
});
