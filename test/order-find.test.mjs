import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { findOrder, verifiedOrder } from '../lib/receptionist.js';
import { sameName, sameAddress, factsFor, enough } from '../lib/order-find.js';

const order = { name: 'Azhar Ali Khan', phone: '4165550123', email: 'a@x.ca', address: '45 Maple Crescent, Ajax', items: ['LG French Door Refrigerator'] };

suite('receptionist — finding an order without its number');

test('a name needs first and last; an address needs the number and the street', () => {
  assert(sameName('Azhar Khan', order.name));
  assert(!sameName('Azhar', order.name));
  assert(sameAddress('45 maple cres', order.address));
  assert(!sameAddress('45 Oak Crescent', order.address), 'another street');
  assert(!sameAddress('Maple Crescent', order.address), 'no number');
});

test('two details, one of them not guessable', () => {
  equal(factsFor({ name: 'Azhar Khan', address: '45 Maple' }, order), ['name', 'address']);
  assert(enough(factsFor({ name: 'Azhar Khan', address: '45 Maple' }, order)));
  assert(!enough(factsFor({ name: 'Azhar Khan' }, order)), 'name alone');
  assert(!enough(factsFor({ name: 'Azhar Khan', item: 'fridge' }, order)), 'name and a fridge is not proof');
  assert(enough(factsFor({ address: '45 Maple Cres', item: 'fridge' }, order)));
  assert(enough(factsFor({ name: 'Azhar Khan', caller_phone: '+14165550123' }, order)));
});

test('found by name and address: status only, and that caller alone may then ask about it', async () => {
  const db = await withTestDb();
  try {
    await query(`INSERT INTO orders (order_number, email, name, phone, address, status, delivery_method, subtotal, hst, total)
                 VALUES ('BB-1575','a@x.ca','Azhar Ali Khan','4165550123','45 Maple Crescent, Ajax','confirmed','delivery',100,13,113)`);
    const miss = await findOrder({ name: 'Azhar Khan', caller_phone: '+14165550999' });
    assert(!miss.ok && !/1575|confirmed/.test(JSON.stringify(miss)), 'nothing revealed on one detail');
    const hit = await findOrder({ name: 'Azhar Khan', address: '45 Maple Cres', caller_phone: '+14165550999' });
    assert(hit.ok && /BB-1575/.test(hit.say), hit.say);
    assert(!/113|Maple/.test(hit.say), 'no money or address read back');
    assert((await verifiedOrder('BB-1575', '+14165550999', { grant: true })).ok, 'reading is allowed');
    assert(!(await verifiedOrder('BB-1575', '+14165550999')).ok, 'sending or changing is not');
    assert(!(await verifiedOrder('BB-1575', '+14165550888', { grant: true })).ok, 'nobody else');
  } finally { db.done(); }
});
