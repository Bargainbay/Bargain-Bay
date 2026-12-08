// What it may do alone while he is away. Off, zero and held are the defaults.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { runToolVM, judge, decideAlone, allowedTo, report, precheckVM, mandatePromptVM, activeMandate } from '../lib/manager-mandate.js';

suite('manager — vacation mandate');

const now = new Date('2026-12-20T15:00:00Z');
const owner = { caller: 'Owner', now };
const start = (extra = {}, ctx = owner) => runToolVM('vacation_set', { action: 'start', from: '2026-12-20', to: '2026-12-27', ...extra }, ctx);
async function db(fn) { const { done } = await withTestDb(); try { await fn(); } finally { done(); } }
const count = async () => (await query('SELECT count(*)::int AS n FROM manager_alone')).rows[0].n;

test('off by default: nothing is allowed and nothing is written', () => db(async () => {
  equal((await judge('discount', 10, { now })).ok, false);
  equal((await decideAlone({ area: 'discount', amount: 10, subject: 'x', ref: 'a', now })).status, 'off');
  equal(await allowedTo('chase_invoices', now), false);
  equal(await mandatePromptVM(now), '');
}));

test('only the owner can start it, practice writes nothing, and limits start at zero', () => db(async () => {
  assert((await start({}, { caller: 'Ravi', now })).error);
  assert((await precheckVM('vacation_set', { action: 'start', to: '2026-12-27' }, { caller: 'Ravi', now })).error);
  assert((await start({}, { ...owner, dry: true })).ok);
  equal(await activeMandate(now), null);
  assert((await start()).ok);
  const v = await judge('refund', 1, { now });
  equal([v.ok, !!v.mandate], [false, true]);
  equal(await allowedTo('tell_customers', now), false);
}));

test('within the limit it acts once; over it, or over the day, it holds', () => db(async () => {
  await start({ discount: 100, daily_total: 150, chase_invoices: true });
  equal(await allowedTo('chase_invoices', now), true);
  let ran = 0;
  const go = (ref, amount) => decideAlone({ area: 'discount', amount, subject: ref, ref, run: async () => { ran += 1; }, now });
  equal((await go('one', 90)).status, 'done');
  equal((await go('one', 90)).status, 'already');
  equal((await go('big', 101)).status, 'held');
  equal((await go('second', 90)).status, 'held');
  equal((await go('small', 60)).status, 'done');
  equal([ran, await count()], [2, 4]);
  const held = await report({ report: 'held' }, { now });
  equal(held.rows.length, 2);
}));

test('a failed action is held, never reported as done', () => db(async () => {
  await start({ goodwill: 50, daily_total: 50 });
  const r = await decideAlone({ area: 'goodwill', amount: 20, subject: 'credit', ref: 'g', run: async () => { throw new Error('no'); }, now });
  equal(r.status, 'held');
  equal((await judge('goodwill', 50, { now })).ok, true);
}));

test('no daily total means nothing is given away; ending it stops everything', () => db(async () => {
  await start({ refund: 500 });
  equal((await judge('refund', 20, { now })).ok, false);
  assert((await runToolVM('vacation_set', { action: 'change', daily_total: 100 }, owner)).ok);
  equal((await judge('refund', 20, { now })).ok, true);
  equal((await judge('refund', 20, { now: new Date('2027-01-05T15:00:00Z') })).ok, false);
  assert((await runToolVM('vacation_set', { action: 'end' }, owner)).ok);
  equal((await judge('refund', 20, { now })).ok, false);
}));
