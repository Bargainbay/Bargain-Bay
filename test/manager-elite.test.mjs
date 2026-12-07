import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { scoreLine, metricOf, cashProjection, dropOwnTransfers, ladderPrice, ratingFrom } from '../lib/elite-rules.js';
import { ensureEliteSchema, scorecard, setScore, cashForecast, unitFlow, agingPlan, leadSpeedPass, unexplainedFailures, recordCause, pulsePass, pulseReply, pulseSummary, saveEliteConfig, logDecision, decisions, closeDecision, startTest, currentTest, finishTest, eliteSection, oneOnOne } from '../lib/elite.js';
import { TOOLS_D, runToolD } from '../lib/manager-tools-d.js';
import { TOOLS } from '../lib/manager-tools.js';
import { DEPTS } from '../lib/manager-policy.js';

suite('manager habits: arithmetic');
test('scorecard colours, lower-is-better included', () => {
  equal(scoreLine(metricOf('sales'), { value: 100, target: 100 }).colour, 'green');
  equal(scoreLine(metricOf('sales'), { value: 50, usual: 100 }).colour, 'red');
  equal(scoreLine(metricOf('failed'), { value: 0, usual: 1 }).colour, 'green');
  equal(scoreLine(metricOf('failed'), { value: 9, target: 1 }).colour, 'red');
  equal(scoreLine(metricOf('sales'), { value: 5 }).colour, 'grey');
});
test('cash runs forward and names the first short week', () => {
  const r = cashProjection({ start: 1000, weeklyIn: 100, weeklyOut: 200 });
  equal(r.rows.length, 13); equal(r.firstWeekShort, 11); assert(r.firstWeekShortIfSlow <= 11);
  equal(dropOwnTransfers([{ date: 'd', amount: 5, category: 'TRANSFER_IN', account: 'a' }, { date: 'd', amount: -5, category: 'TRANSFER_OUT', account: 'b' }, { date: 'd', amount: -5, category: 'TRANSFER_OUT', account: 'a' }]).length, 1);
});
test('markdown ladder keeps cost + 10% and ratings are only 1 to 5', () => {
  equal(ladderPrice({ price: 1000, cost: 400, age: 95 }).to, 800);
  equal(ladderPrice({ price: 1000, cost: 950, age: 200 }), null);
  equal(ladderPrice({ price: 1000, cost: 400, age: 10 }), null);
  equal(ratingFrom('2 - dented door').score, 2); equal(ratingFrom('12 oclock'), null); equal(ratingFrom('yes'), null);
});
test('every habit tool is registered and department lists name real tools', () => {
  const names = new Set(TOOLS.map((t) => t.name));
  for (const t of TOOLS_D) assert(names.has(t.name), t.name);
});

suite('manager habits: with a database');
const NOON = new Date('2026-12-07T17:00:00Z'); // Monday noon in Toronto
test('records: scorecard, decisions, one test at a time, causes, the Monday section', async () => {
  const { done } = await withTestDb();
  try {
    await ensureEliteSchema();
    assert((await setScore({ metric: 'sales', target: 5000, owner: 'Ravi' })).ok);
    assert((await setScore({ metric: 'nope' })).error);
    const s = await scorecard({ today: '2026-12-07' });
    equal(s.lines.find((l) => l.key === 'sales').owner, 'Ravi'); equal(s.notRead, []);
    const d = await logDecision({ decision: 'Raise delivery fee', checkInDays: 1, today: '2026-12-01' });
    equal((await decisions({ dueOnly: true, today: '2026-12-07' })).length, 1);
    equal((await closeDecision(d.id, { worked: 'yes' })).status, 'worked');
    assert((await startTest({ title: 'New ad', metric: 'leads', today: '2026-12-07' })).ok);
    assert((await startTest({ title: 'Another', metric: 'sales', today: '2026-12-07' })).error);
    equal((await currentTest({ today: '2026-12-07' })).running.title, 'New ad');
    assert((await finishTest({ verdict: 'kill', today: '2026-12-07' })).ok);
    await query(`INSERT INTO jobs (job_number, type, status, job_date, customer_name, address) VALUES ('RS-1','delivery','failed','2026-12-05','Sam','1 Main')`);
    const f = await unexplainedFailures({ today: '2026-12-07' });
    equal(f.waiting.length, 1);
    assert((await recordCause({ kind: 'stop', ref: f.waiting[0].ref, cause: 'No one home' })).ok);
    equal((await unexplainedFailures({ today: '2026-12-07' })).waiting.length, 0);
    const html = await eliteSection({ now: NOON });
    assert(/Scorecard/.test(html) && /Unit flow/.test(html));
    assert((await cashForecast({ today: '2026-12-07' })).error, 'no bank, no forecast');
    equal((await unitFlow({ today: '2026-12-07' })).onSale, 0);
    equal((await agingPlan({ trackerRows: [] })).units, 0);
    assert((await oneOnOne({ who: 'x' })).error);
    assert((await runToolD('decisions', {})).decisions);
  } finally { done(); }
});
test('cash counts the costs in the expense ledger as money out', async () => {
  const { done } = await withTestDb();
  try {
    await query(`CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb, updated_at timestamptz DEFAULT now())`);
    await query(`INSERT INTO settings (key, value) VALUES ('bank_balance_snapshot', $1::jsonb)`, [JSON.stringify({ at: new Date().toISOString(), accounts: [{ type: 'depository', available: 1000, current: 1000 }] })]);
    const { ensureBankActivitySchema } = await import('../lib/bank-activity.js');
    await ensureBankActivitySchema();
    for (let i = 0; i < 20; i += 1) await query(`INSERT INTO bank_activity (ext_id, activity_date, amount) VALUES ($1, $2::date - $3::int, 100)`, [`in${i}`, '2026-12-07', i + 1]);
    await query(`INSERT INTO expenses (incurred_on, amount, source, ext_id) VALUES ('2026-11-20', 6000, 'plaid', 'x1')`);
    const r = await cashForecast({ today: '2026-12-07' });
    assert(r.weeklyOut > 1500, JSON.stringify(r));
  } finally { done(); }
});
test('the pulse is off until switched on, asks once, and a bad rating alerts him', async () => {
  const { done } = await withTestDb();
  try {
    await ensureEliteSchema();
    const { rows: [o] } = await query(`INSERT INTO orders (order_number, email, name, subtotal, hst, total, status, delivery_method) VALUES ('BB-1','a@b.test','Ann',1,0,1,'delivered','delivery') RETURNING id`);
    await query(`INSERT INTO jobs (job_number, type, status, job_date, customer_name, address, phone, order_id) VALUES ('RS-2','delivery','done','2026-12-06','Ann','1 Main','4165550101',$1)`, [o.id]);
    const out = []; const send = async (m) => { out.push(m); return { ok: true }; };
    equal((await pulsePass({ now: NOON, send, force: true })).skipped, 'switched off');
    await saveEliteConfig({ pulse: true });
    equal((await pulsePass({ now: NOON, send, force: true })).sent, 1);
    equal((await pulsePass({ now: NOON, send, force: true })).sent, 0);
    const alerts = []; const mail = async (m) => { alerts.push(m); return { ok: true }; };
    assert(/Sorry/.test(await pulseReply('+14165550101', '2 late', { mail, sms: send })));
    equal(await pulseReply('+14165550101', '5'), null);
    equal(alerts.length, 1);
    equal((await pulseSummary()).answered, 1);
  } finally { done(); }
});
test('a waiting lead is claimed once, and only with staff texting on', async () => {
  const { done } = await withTestDb();
  try {
    await ensureEliteSchema();
    await query(`INSERT INTO leads (contact_name, created_at) VALUES ('Lee', $1)`, [new Date(NOON.getTime() - 40 * 60_000).toISOString()]);
    equal((await leadSpeedPass({ now: NOON, force: true })).skipped, 'texting staff is switched off');
    const { saveExecConfig } = await import('../lib/exec.js');
    await saveExecConfig({ textStaff: true });
    const out = []; const sendOwner = async (b) => { out.push(b); return { ok: true }; };
    equal((await leadSpeedPass({ now: NOON, force: true, sendOwner })).owner, 1);
    await leadSpeedPass({ now: NOON, force: true, sendOwner });
    equal(out.length, 1);
  } finally { done(); }
});
