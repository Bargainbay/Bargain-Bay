import { suite, test, assert, equal } from './_harness.mjs';
import { MODULES, RX_ACTIONS, runRx } from '../lib/rx-registry.js';

suite('receptionist: the skill registry');
test('no two modules claim the same action, and none shadows a built-in one', async () => {
  const names = MODULES.flatMap((m) => Object.keys(m.ACTIONS));
  equal(new Set(names).size, names.length);
  const builtIn = ['search_inventory', 'check_unit', 'store_info', 'pickup_slots', 'delivery_quote', 'services', 'matching_items', 'condition_help', 'arrival_alert', 'visit_request', 'hold_request', 'delivery_status', 'reschedule', 'resend_invoice', 'warranty_status', 'ask_photos', 'text_summary', 'note_gap', 'capture_lead', 'sales_lead', 'delivery_request', 'call_summary', 'order_status', 'open_case', 'send_link', 'policy', 'customer_service', 'request_human', 'take_message'];
  equal(names.filter((n) => builtIn.includes(n)), []);
  assert(names.every((n) => typeof RX_ACTIONS[n].handler === 'function' && RX_ACTIONS[n].use));
  equal(await runRx('toString', {}), null);
});
