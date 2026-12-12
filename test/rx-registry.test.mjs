import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { MODULES, RX_ACTIONS, runRx, rxCronTick, rxReportSections } from '../lib/rx-registry.js';

suite('receptionist: the skill registry');
test('no two modules claim the same action, and none shadows a built-in one', async () => {
  const names = MODULES.flatMap((m) => Object.keys(m.ACTIONS));
  equal(new Set(names).size, names.length);
  const builtIn = ['search_inventory', 'check_unit', 'store_info', 'pickup_slots', 'delivery_quote', 'services', 'matching_items', 'condition_help', 'arrival_alert', 'visit_request', 'hold_request', 'delivery_status', 'reschedule', 'resend_invoice', 'warranty_status', 'ask_photos', 'text_summary', 'note_gap', 'capture_lead', 'sales_lead', 'delivery_request', 'call_summary', 'order_status', 'open_case', 'send_link', 'policy', 'customer_service', 'request_human', 'take_message'];
  equal(names.filter((n) => builtIn.includes(n)), []);
  assert(names.every((n) => typeof RX_ACTIONS[n].handler === 'function' && RX_ACTIONS[n].use));
  equal(await runRx('toString', {}), null);
});

test('every scheduled job and report section runs on a fresh database without one error', async () => {
  const db = await withTestDb();
  try {
    const seen = [], real = console.error;
    console.error = (...a) => seen.push(a.join(' '));
    try {
      for (const now of [new Date('2026-12-13T07:15:00Z'), new Date('2026-12-13T15:00:00Z'), new Date('2027-01-01T02:00:00Z')]) {
        await rxCronTick({ now });
        await rxReportSections({ now, days: 7 });
      }
    } finally { console.error = real; }
    equal(seen, []);
  } finally { db.done(); }
});
