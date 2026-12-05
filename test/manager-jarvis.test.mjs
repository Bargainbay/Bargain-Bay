import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { digitRuns, setPin, takePin, needsPin, pinFresh } from '../lib/manager-pin.js';
import { fallbackText } from '../lib/manager-rules.js';
import { ensureManagerSchema, runTool, recentLog, callsToday } from '../lib/manager-call.js';
import { claimText, answerText, textIfCallMissed } from '../lib/manager-text.js';
import { assignTask, openTasks, staffDoneReply } from '../lib/manager-chase.js';
import { addPosts, listPosts, decidePost, marketingReport } from '../lib/manager-marketing.js';

const OWNER = '+16476433035';
const newCall = async (trigger = 'inbound') => (await query(
  `INSERT INTO manager_calls (to_number, trigger, status, caller) VALUES ($1,$2,'answered','Owner') RETURNING id`, [OWNER, trigger])).rows[0].id;

suite('manager PIN');
test('digits are heard as words or numbers', () => {
  equal(digitRuns('yes one two three nine').map((r) => r.digits), ['1239']);
  equal(digitRuns('pay 500 yes double five 12').map((r) => r.digits), ['500', '5512']);
});
test('only money actions need it', () => {
  assert(needsPin('refund_invoice'));
  assert(needsPin('resolve_invoice', { outcome: 'paid' }));
  assert(!needsPin('resolve_invoice', { outcome: 'still_owing' }));
  assert(!needsPin('decide_marketing_post'));
});
test('right PIN is blanked, wrong ones lock, a price is not an attempt', async () => {
  const { done } = await withTestDb();
  try {
    let easy = false; try { await setPin('1111'); } catch { easy = true; }
    assert(easy);
    await setPin('4821');
    const ok = await takePin('yes four eight two one', { wanted: true });
    equal(ok.result, 'ok'); assert(!ok.text.includes('four'));
    equal((await takePin('make it 1200 dollars instead', { wanted: true })).result, null);
    for (let i = 0; i < 4; i++) equal((await takePin('9999', { wanted: true })).result, 'wrong');
    equal((await takePin('9999', { wanted: true })).result, 'locked');
    equal((await takePin('4821', { wanted: true })).result, 'locked');
    assert(!pinFresh(new Date(Date.now() - 11 * 60_000)));
  } finally { done(); }
});
test('money waits for yes on a later turn AND the PIN', async () => {
  const { done } = await withTestDb();
  try {
    await ensureManagerSchema(); await setPin('4821');
    const id = await newCall();
    const args = { number: 'INV-1', amount: 10 };
    const first = await runTool(id, 'record_payment', args, { turn: 1 });
    assert(first.needs_confirmation && first.pin_needed, 'first ' + JSON.stringify(first));
    const second = await runTool(id, 'record_payment', args, { turn: 2 });
    assert(second.needs_pin, 'second ' + JSON.stringify(second));
    await query('UPDATE manager_calls SET pin_ok_at = now() WHERE id = $1', [id]);
    const third = await runTool(id, 'record_payment', args, { turn: 3 });
    assert(!third.needs_pin && !third.needs_confirmation, 'third ' + JSON.stringify(third));
  } finally { done(); }
});

suite('manager texting');
test('only a caller is answered, each text once, and a text is not a call', async () => {
  const { done } = await withTestDb();
  try {
    assert(await claimText('SM1')); assert(!(await claimText('SM1')));
    const sent = [];
    const send = async (m) => { sent.push(m); return { ok: true }; };
    const turn = async () => ({ say: 'Here.' });
    equal((await answerText({ from: '+14165550000', body: 'hi', send, turn })).ok, false);
    await answerText({ from: OWNER, body: 'how are we', send, turn });
    await answerText({ from: OWNER, body: 'and today', send, turn });
    equal(sent.length, 2);
    equal((await query(`SELECT count(*)::int AS n FROM manager_calls WHERE trigger = 'text'`)).rows[0].n, 1);
    equal((await callsToday()).length, 0);
  } finally { done(); }
});
test('a call nobody spoke on becomes one text a day', async () => {
  const { done } = await withTestDb();
  try {
    await ensureManagerSchema();
    const sent = [];
    const send = async (m) => { sent.push(m); return { ok: true }; };
    assert((await textIfCallMissed(await newCall('cron'), { send })).sent);
    assert(!(await textIfCallMissed(await newCall('cron'), { send })).sent);
    assert(!(await textIfCallMissed(await newCall('inbound'), { send })).sent);
    equal(sent.length, 1);
    await query(`DELETE FROM settings WHERE key = 'manager_missed_text'`);
    const short = await newCall('cron');
    await query('UPDATE manager_calls SET turns = 1 WHERE id = $1', [short]);
    assert(!(await textIfCallMissed(short, { send, seconds: 180 })).sent);
    assert((await textIfCallMissed(short, { send, seconds: '35' })).sent);
  } finally { done(); }
});
test('the text carries the decisions', () => {
  const t = fallbackText({ review: { verdict: 'Down.', judgement: { ok: true, decisions: [{ decision: 'Repair', recommend: 'Book Ravi' }] } } });
  assert(t.includes('1. Repair: Book Ravi'));
});
test('the log is never cut between a tool call and its result', () => {
  const m = [{ role: 'user', content: 'a' }, { role: 'assistant', content: [] }, { role: 'user', content: [] }, { role: 'user', content: 'b' }];
  equal(recentLog(m, 2)[0].content, 'b');
});

suite('chased tasks and posts');
test('a task is closed only by its own owner texting DONE', async () => {
  const { done } = await withTestDb();
  try {
    await query(`INSERT INTO employees (name, email, phone, active) VALUES ('Sam Lee','sam@x.ca','416-555-0101',true)`);
    const r = await assignTask({ who: 'Sam', title: 'Photograph the seven units' });
    assert(r.ok);
    equal(await staffDoneReply('+14165559999', `done ${r.id}`), null);
    assert((await staffDoneReply('+14165550101', `DONE ${r.id}`)).includes('closed'));
    equal((await openTasks()).length, 0);
  } finally { done(); }
});
test('posts are added once and a decision sticks', async () => {
  const { done } = await withTestDb();
  try {
    const item = { ref: 'bb-1', brand: 'Bargain Bay', channel: 'Instagram', title: 'Gift guide' };
    equal((await addPosts([item])).added, 1);
    const [p] = await listPosts();
    assert((await decidePost(p.id, { decision: 'approve', by: 'Owner' })).ok);
    equal((await addPosts([item])).added, 0);
    equal((await listPosts())[0].status, 'approved');
    equal((await marketingReport({})).notRead, []);
  } finally { done(); }
});
