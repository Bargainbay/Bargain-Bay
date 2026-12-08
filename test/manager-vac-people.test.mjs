// The huddle on the board, private notes, applicants and interviews, a first
// week, and scheduling disputes by his rules.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureTaskSchema } from '../lib/manager-chase.js';
import { torontoToday } from '../lib/constants.js';
import { TOOLS_VP, NAMES_VP, GATED_VP, runToolVP, readBackVP, precheckVP, ensureVacPeopleSchema } from '../lib/manager-vac-people.js';

suite('manager — standing in with the people');

const today = torontoToday();
const day = (d) => new Date(Date.parse(`${today}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const log = [];
const mails = [];
const said = async (...a) => { log.push(a); };
const mail = async (m) => { mails.push(m); return { ok: true }; };
const ctx = (extra = {}) => ({ callId: 1, caller: 'Owner', mail, ...extra });
const read = (report, input = {}, extra = {}) => runToolVP('people_cover', { report, ...input }, ctx(extra), said);
const act = (action, input = {}, extra = {}) => runToolVP('people_cover_act', { action, ...input }, ctx(extra), said);
const one = async (sql, p) => (await query(sql, p)).rows[0];
const count = async (t) => (await one(`SELECT count(*)::int AS n FROM ${t}`)).n;
const TABLES = ['manager_vp_staff_notes', 'manager_vp_applicants', 'manager_vp_criteria', 'manager_vp_training', 'manager_vp_rules', 'manager_vp_disputes', 'team_messages'];

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureTaskSchema();
    await ensureVacPeopleSchema();
    for (const [name, email] of [['Ana', 'ana@staff.test'], ['Bo', 'bo@staff.test']]) {
      await query('INSERT INTO employees (name, email) VALUES ($1,$2)', [name, email]);
    }
    log.length = 0; mails.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    done();
  }
}

test('two tools, one gated, no clash and short descriptions', () => {
  equal([...NAMES_VP], ['people_cover', 'people_cover_act']);
  equal([...GATED_VP], ['people_cover_act']);
  for (const t of TOOLS_VP) assert(t.description.length < 300, `${t.name} ${t.description.length}`);
});

test('only the owner, on either tool', () => db(async () => {
  for (const caller of ['staff:ana@staff.test', 'Ravi', '']) {
    assert((await read('staff_file', {}, { caller })).error);
    assert((await act('record_warning', { who: 'Ana', note: 'late' }, { caller })).error);
    assert((await precheckVP('people_cover_act', { action: 'record_warning', who: 'Ana', note: 'late' }, { caller })).error);
  }
  equal(await count('manager_vp_staff_notes'), 0);
}));

test('practice writes and sends nothing', () => db(async () => {
  const asks = [
    ['post_huddle', {}], ['record_warning', { who: 'Ana', note: 'late' }], ['add_applicant', { who: 'Cy' }],
    ['set_criteria', { role: 'driver', licence: 'G' }], ['start_training', { who: 'Ana', role: 'sales' }],
    ['set_rule', { topic: 'weekend', method: 'take_turns' }], ['settle_dispute', { topic: 'weekend', about: 'Saturday', claims: [{ who: 'Ana' }, { who: 'Bo' }] }]
  ];
  for (const [a, i] of asks) assert((await act(a, i, { dry: true })).said.startsWith('practice only'), a);
  for (const t of TABLES) equal(await count(t), 0, t);
  equal(log.length, 0);
}));

test('the huddle posts once, with no money in it', () => db(async () => {
  assert((await readBackVP('people_cover_act', { action: 'post_huddle' })).includes('General team board'));
  assert((await act('post_huddle', { note: 'Wear boots.' })).ok);
  const p = await one('SELECT channel, kind, body FROM team_messages');
  equal([p.channel, p.kind], ['general', 'post']);
  assert(p.body.includes('Wear boots.') && !p.body.includes('$'));
  assert((await act('post_huddle')).error);
}));

test('a warning is private, awaits review, and is not named in the action log', () => db(async () => {
  const r = await act('record_warning', { who: 'Ana', note: 'Missed the opening twice.' });
  assert(r.said.includes('Not sent'));
  equal(log[0][3], 'saved a private note');
  equal(mails.length, 0);
  assert((await read('staff_file')).rows[0].includes('awaiting your review'));
  const { id } = await one('SELECT id FROM manager_vp_staff_notes');
  assert((await act('review_warning', { id, verdict: 'set_aside' })).ok);
  assert((await read('staff_file', { who: 'Ana' })).rows[0].includes('set it aside'));
  assert((await act('review_warning', { id, verdict: 'keep' })).error);
  assert((await act('record_feedback', { who: 'Bo', note: 'Too old for this.' })).error);
  assert((await act('record_feedback', { who: 'Nobody', note: 'x' })).error);
}));

test('screening is on job criteria only and nobody is turned down', () => db(async () => {
  assert((await act('add_applicant', { who: 'Cy', note: 'She is pregnant' })).error);
  assert((await act('set_criteria', { role: 'driver', certificates: ['Canadian experience'] })).error);
  assert((await act('add_applicant', { who: 'Cy Day', role: 'driver', licence: 'dz', days: ['Saturday'], email: 'cy@mail.test' })).ok);
  assert((await read('screen')).rows[0].includes('no criteria set'));
  assert((await act('set_criteria', { role: 'driver', licence: 'G', experience_years: 2, days: ['sat', 'sun'] })).ok);
  const row = (await read('screen', { who: 'Cy' })).rows[0];
  assert(row.includes('meets G licence'), row);
  assert(row.includes('does not meet works sat sun'), row);
  assert(row.includes('not known 2 years'), row);
}));

test('an interview is booked and drafted; the invite goes once, only when asked', () => db(async () => {
  await act('add_applicant', { who: 'Cy', role: 'sales', email: 'cy@mail.test' });
  await act('add_applicant', { who: 'Di' });
  assert((await act('book_interview', { who: 'Cy', day: day(-1), time: '10:00' })).error);
  assert((await act('book_interview', { who: 'Cy', day: day(2), time: '10:00' })).ok);
  equal(mails.length, 0);
  assert((await act('book_interview', { who: 'Di', day: day(2), time: '10:30' })).error);
  assert((await read('interviews')).rows[0].includes('NOT sent'));
  assert((await act('send_invite', { who: 'Cy' }, { dry: true })).ok);
  equal(mails.length, 0);
  assert((await act('send_invite', { who: 'Cy' }, { mail: async () => ({ ok: false, reason: 'down' }) })).error);
  assert((await act('send_invite', { who: 'Cy' })).ok);
  equal(mails.map((m) => m.to), ['cy@mail.test']);
  assert((await act('send_invite', { who: 'Cy' })).error);
}));

test('a first week is started from the documented plan and ticked off', () => db(async () => {
  assert((await act('start_training', { who: 'Ana', role: 'warehouse' })).said.includes('Day 1'));
  assert((await act('start_training', { who: 'Ana', role: 'warehouse' })).error);
  assert((await act('tick_day', { who: 'Ana' })).ok);
  assert((await act('tick_day', { who: 'Ana', number: 1 })).error);
  assert((await act('tick_day', { who: 'Ana', number: 9 })).error);
  assert((await read('training', { who: 'Ana' })).headline.includes('1 of 5'));
}));

test('no rule means held; his rule decides; a tie is held', () => db(async () => {
  const claims = [{ who: 'Ana', asked_on: day(-3) }, { who: 'Bo', asked_on: day(-5) }];
  assert((await act('settle_dispute', { topic: 'time_off', about: 'Dec 24', claims })).said.includes('no rule'));
  const held = await one(`SELECT id FROM manager_vp_disputes WHERE status = 'held'`);
  assert((await act('close_dispute', { id: held.id, who: 'Ana' })).said.startsWith('Ana'));
  await act('set_rule', { topic: 'time_off', method: 'first_asked' });
  assert((await act('settle_dispute', { topic: 'time_off', about: 'Dec 31', claims })).said.startsWith('Bo gets'));
  assert((await act('settle_dispute', { topic: 'time_off', about: 'Jan 2', claims: [{ who: 'Ana' }, { who: 'Bo' }] })).said.startsWith('hold'));
  await act('set_rule', { topic: 'weekend', method: 'priority_order', order: ['Bo', 'Ana'] });
  assert((await act('settle_dispute', { topic: 'weekend', about: 'Saturday', claims })).said.startsWith('Bo gets'));
  await act('set_rule', { topic: 'shift', method: 'take_turns' });
  assert((await act('settle_dispute', { topic: 'shift', about: 'early', claims })).said.startsWith('hold'));
  assert((await read('scheduling')).headline.includes('waiting'));
}));
