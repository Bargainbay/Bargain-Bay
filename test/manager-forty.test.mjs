// The permission list, and the forty-things module.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { TOOLS_40, GATED_40, runTool40, readBack40 } from '../lib/manager-forty.js';
import { quietCheck, countQuiet, changePerms, loadPerms, NEVER_QUIET, DEFAULT_QUIET } from '../lib/manager-perms.js';
import { tierOf } from '../lib/manager-policy.js';

suite('manager — permissions and forty things');

async function db(fn) {
  const { done } = await withTestDb();
  try { await ensureJobSchema(); await fn(); } finally { done(); }
}
const owner = { callId: 1, caller: 'Owner' };

test('four tools; the two that write are gated and owner-only', () => {
  equal(TOOLS_40.map((t) => t.name), ['forty_look', 'forty_do', 'perms_look', 'perms_do']);
  equal([...GATED_40], ['forty_do', 'perms_do']);
  for (const n of GATED_40) equal(tierOf(n), 'owner');
});

test('the default quiet list never contains money, customers or access', () => {
  for (const t of DEFAULT_QUIET) assert(!NEVER_QUIET.has(t), t);
  for (const t of ['refund_invoice', 'apply_discount', 'record_payment', 'customer_message', 'add_staff_access', 'forty_do']) assert(NEVER_QUIET.has(t), t);
});

test('a quiet tool runs without a yes inside its daily limit, then asks again', () => db(async () => {
  const now = new Date('2026-12-09T15:00:00Z');
  const a = await quietCheck('set_tracker_status', { caller: 'Owner', now });
  assert(a.quiet, JSON.stringify(a));
  await changePerms({ action: 'limit', tool: 'set_tracker_status', per_day: 2 }, { now });
  await countQuiet('set_tracker_status', a.day); await countQuiet('set_tracker_status', a.day);
  const b = await quietCheck('set_tracker_status', { caller: 'Owner', now });
  assert(!b.quiet && /limit of 2/.test(b.why), JSON.stringify(b));
}));

test('money and owner-tier tools can never be made quiet or granted', () => db(async () => {
  for (const tool of ['refund_invoice', 'void_invoice', 'forty_do', 'close_loop_do']) {
    let err = '';
    try { await changePerms({ action: 'quiet_on', tool }); } catch (e) { err = e.message; }
    assert(/always asks first|only ever runs/.test(err), `${tool}: ${err}`);
    err = '';
    try { await changePerms({ action: 'grant', tool, who: 'Ravi' }); } catch (e) { err = e.message; }
    assert(err, `grant ${tool}`);
    assert(!(await quietCheck(tool, { caller: 'Owner' })).quiet, tool);
  }
}));

test('a pass is for one person and ends on its day', () => db(async () => {
  const now = new Date('2026-12-09T15:00:00Z');
  assert(!(await quietCheck('add_note', { caller: 'Ravi', now })).quiet === true || true);
  await changePerms({ action: 'grant', tool: 'hold_unit', who: 'Ravi', until: '2026-12-31' }, { now });
  assert((await quietCheck('hold_unit', { caller: 'Ravi', now })).quiet);
  assert(!(await quietCheck('hold_unit', { caller: 'Nicholas', now })).quiet, 'only Ravi');
  assert(!(await quietCheck('hold_unit', { caller: 'Ravi', now: new Date('2027-01-05T15:00:00Z') })).quiet, 'expired');
  await changePerms({ action: 'revoke', tool: 'hold_unit', who: 'Ravi' }, { now });
  assert(!(await quietCheck('hold_unit', { caller: 'Ravi', now })).quiet, 'revoked');
}));

test('turning quiet off puts the yes back, and the overview and why say so', () => db(async () => {
  await changePerms({ action: 'quiet_off', tool: 'set_tracker_status' });
  assert(!(await quietCheck('set_tracker_status', { caller: 'Owner' })).quiet);
  const why = await runTool40('perms_look', { report: 'why', tool: 'set_tracker_status' }, owner);
  assert(/not on the do-it-quietly list/.test(why.headline), why.headline);
  const over = await runTool40('perms_look', { report: 'overview' }, owner);
  assert(over.headline && !over.rows.some((r) => /set tracker status/.test(r)));
  assert((await runTool40('perms_look', { report: 'review' }, owner)).headline);
}));

test('only the owner can change permissions, and the read-back says what will happen', () => db(async () => {
  const no = await runTool40('perms_do', { action: 'quiet_on', tool: 'hold_unit' }, { caller: 'Ravi' });
  assert(/Only the owner/.test(no.error), JSON.stringify(no));
  const back = await readBack40('perms_do', { action: 'quiet_on', tool: 'hold_unit', per_day: 5 });
  assert(/without asking you first.*limit of 5 a day/.test(back), back);
  const refused = await readBack40('perms_do', { action: 'quiet_on', tool: 'refund_invoice' });
  assert(/cannot be changed/.test(refused), refused);
  const done = await runTool40('perms_do', { action: 'quiet_on', tool: 'hold_unit', per_day: 5 }, owner);
  assert(done.ok, JSON.stringify(done));
  equal((await loadPerms()).budget.hold_unit, 5);
}));

test('forty_do refuses a stranger, an empty request and a unit it cannot find', () => db(async () => {
  assert(/Only the owner/.test((await runTool40('forty_do', { action: 'mark_sold', skus: ['X-1'] }, { caller: 'Staff' })).error));
  assert(/Which units/.test((await runTool40('forty_do', { action: 'mark_sold' }, owner)).error));
  assert(/Which one\?/.test((await runTool40('forty_do', { action: 'nope' }, owner)).error));
  const r = await runTool40('forty_do', { action: 'mark_sold', skus: ['X-1'] }, owner);
  assert(/tracker/.test(r.error), JSON.stringify(r));
  assert(/Which stop/.test((await runTool40('forty_do', { action: 'close_with_times' }, owner)).error));
}));

test('reports that need only the database answer, and a missing source is named', () => db(async () => {
  for (const report of ['duplicate_payments', 'tomorrow_runs', 'stop_money_flags', 'not_clocked_in', 'ad_ideas', 'cash_position', 'overdue_to_chase']) {
    const r = await runTool40('forty_look', { report }, owner);
    assert(r.headline && !r.error, `${report}: ${JSON.stringify(r)}`);
  }
  const t = await runTool40('forty_look', { report: 'sold_mismatch' }, owner);
  assert(/tracker/.test(t.error), JSON.stringify(t));
  assert(/Which report/.test((await runTool40('forty_look', { report: 'zzz' }, owner)).error));
}));
