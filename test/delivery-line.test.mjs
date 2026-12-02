// Every delivery invoice carries a delivery line; pickups do not.
import { suite, test, equal, assert } from './_harness.mjs';
import { deliveryLineProblem, withDeliveryLine, withoutAutoDeliveryLine } from '../lib/delivery-line.js';
import { freeDeliveryLabel } from '../lib/free-delivery.js';

const unit = { kind: 'unit', description: 'Fridge', amount: 900 };
const line = (description, amount) => ({ kind: 'service', description, amount });

suite('delivery line on invoices');

test('a delivery with no priced delivery line is refused; a pickup is not', () => {
  assert(/needs a Delivery line/.test(deliveryLineProblem([unit], 'delivery')));
  assert(deliveryLineProblem([unit, line('Delivery', 0)], 'delivery'), 'a blank price is not a charge');
  assert(deliveryLineProblem([unit, line('Installation', 100)], 'delivery'));
  equal(deliveryLineProblem([unit], 'pickup'), '');
});

test('a priced delivery line or the automatic free one passes', () => {
  equal(deliveryLineProblem([unit, line('Delivery – Zone B', 140)], 'delivery'), '');
  equal(deliveryLineProblem([unit, line(freeDeliveryLabel(5000), 0)], 'delivery'), '');
});

test('sales dated before the rule stay editable', () => {
  equal(deliveryLineProblem([unit], 'delivery', { date: '2026-11-29' }), '');
  assert(deliveryLineProblem([unit], 'delivery', { date: '2026-11-30' }));
});

test('picking Delivery adds the $95 line once; Pickup takes back only an untouched one', () => {
  const rows = withDeliveryLine([unit]);
  equal(rows.length, 2); equal(rows[1].amount, '94.99'); equal(withDeliveryLine(rows).length, 2);
  equal(withoutAutoDeliveryLine(rows).length, 1);
  equal(withoutAutoDeliveryLine([unit, { ...rows[1], amount: '140' }]).length, 2);
});
