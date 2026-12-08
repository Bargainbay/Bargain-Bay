// The Manager and the repair workshop. No network: fetch is stubbed.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query, __useTestDatabase } from '../lib/db.js';
import { ensureConsentSchema, withdrawConsent } from '../lib/consent.js';
import { TOOLS_HW, NAMES_HW, GATED_HW, JOBS_HW, PLANS_HW, runToolHW, readBackHW, precheckHW } from '../lib/manager-next40-workshop.js';

suite('manager — repair workshop');

const mails = [];
const at = (d) => new Date(`${d}T15:00:00Z`);
const owner = (day = '2026-12-08', extra = {}) => ({ caller: 'Owner', now: at(day), callId: 1, dept: 'gm', ...extra });
const staff = (day) => owner(day, { caller: 'Ravi' });
const ask = (report, input = {}, ctx = owner()) => runToolHW('workshop', { report, ...input }, ctx);
const act = (action, input = {}, ctx = owner()) => runToolHW('workshop_do', { action, ...input }, ctx);
const count = async (t, where = 'true') => Number((await query(`SELECT count(*)::int AS n FROM ${t} WHERE ${where}`)).rows[0].n);
const ok = (r) => { assert(!r.error, r.error); return r; };
const refused = (r, re) => assert(re.test(r.error || ''), `expected ${re}, got ${JSON.stringify(r)}`);

const ENV = { RESEND_API_KEY: 'k', STAGING_EMAIL_TO: 'stage@example.com' };
async function db(fn) {
  const realFetch = globalThis.fetch;
  const keep = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
  Object.assign(process.env, ENV);
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('api.resend.com')) mails.push(JSON.parse(opts.body));
    return new Response('{"id":"x"}', { status: 200 });
  };
  const { done } = await withTestDb();
  try { await ensureConsentSchema(); mails.length = 0; await fn(); } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    done();
  }
}
const add = async (name, cls = 'january') => ok(await act('student_add', { name, email: `${name.split(' ')[0].toLowerCase()}@x.ca`, class: cls }));

test('shape: one read tool, one gated write tool, jobs off and to the office', () => {
  equal(TOOLS_HW.length, 2);
  equal([...NAMES_HW], ['workshop', 'workshop_do']);
  equal([...GATED_HW], ['workshop_do']);
  equal(Object.keys(JOBS_HW).sort(), Object.keys(PLANS_HW).sort());
  for (const j of Object.values(JOBS_HW)) assert(j.defaultOn === false && j.audience === 'office');
  for (const t of TOOLS_HW) assert(t.description.length < 260, `${t.name} ${t.description.length}`);
});

test('an empty system, and no database, give no jobs', async () => {
  __useTestDatabase(null);
  const was = process.env.POSTGRES_URL; delete process.env.POSTGRES_URL;
  try { for (const p of Object.values(PLANS_HW)) equal(await p(owner()), []); }
  finally { if (was !== undefined) process.env.POSTGRES_URL = was; }
  await db(async () => { for (const p of Object.values(PLANS_HW)) equal(await p(owner()), []); });
});

test('facts are the documented course, with no seat count; a reply goes only for the owner', async () => db(async () => {
  const f = ok(await ask('facts'));
  const all = JSON.stringify(f);
  assert(/January 16, 2027/.test(all) && /\$1,999/.test(all) && /2,258\.87/.test(all), all);
  const d = ok(await ask('reply'));
  assert(!/12 seats/.test(d.draft) && !/accredit/i.test(d.draft), d.draft);
  refused(await act('reply_send', { email: 'q@x.ca' }, staff()), /Only the owner/);
  refused(await act('reply_send', { email: 'q@x.ca', message: 'We are fully accredited.' }), /accreditation/);
  ok(await act('reply_send', { email: 'q@x.ca' }, owner('2026-12-08', { dry: true })));
  equal(mails.length, 0);
  ok(await act('reply_send', { email: 'q@x.ca' }));
  equal(mails.length, 1);
}));

test('dry writes nothing', async () => db(async () => {
  const r = ok(await act('student_add', { name: 'Dee Dry', email: 'dee@x.ca' }, owner('2026-12-08', { dry: true })));
  assert(r.said.startsWith('I would'));
  equal(await precheckHW('workshop_do', { action: 'student_add', name: 'Dee Dry', email: 'dee@x.ca' }, owner()), null);
  equal(await count('manager_hw_students'), 0);
}));

test('unpaid seats: owner only, one reminder in five days, not to the unsubscribed', async () => db(async () => {
  await add('Ann Lee'); await add('Bo Chan');
  refused(await ask('unpaid', {}, staff()), /Only the owner/);
  refused(await act('payment', { who: 'Ann', amount: 500 }, staff()), /Only the owner/);
  ok(await act('payment', { who: 'Ann', amount: 500, method: 'cash' }));
  refused(await act('payment', { who: 'Ann', amount: 500 }), /already recorded/);
  assert(/\$4,017\.74/.test(ok(await ask('unpaid')).headline));
  assert(/1,758\.87/.test(await readBackHW('workshop_do', { action: 'remind_send', kind: 'chase', who: 'Ann' })));
  equal(mails.length, 0);
  ok(await act('remind_send', { kind: 'chase', who: 'Ann' }));
  refused(await act('remind_send', { kind: 'chase', who: 'Ann' }, owner('2026-12-10')), /had a reminder/);
  refused(await act('remind_send', { kind: 'joining', who: 'Ann' }, owner('2026-12-10')), /had a reminder/);
  ok(await act('remind_send', { kind: 'chase', who: 'Ann' }, owner('2026-12-14')));
  await withdrawConsent({ channel: 'email', email: 'bo@x.ca', source: 'unsubscribe_link' });
  refused(await act('remind_send', { kind: 'chase', who: 'Bo' }), /unsubscribed/);
  equal(mails.length, 2);
  const job = await PLANS_HW.hw_unpaid(owner());
  equal(job.length, 1);
}));

test('joining details need a payment, and can go to everyone who paid', async () => db(async () => {
  await add('Ann Lee'); await add('Bo Chan');
  refused(await act('remind_send', { kind: 'joining', who: 'Bo' }), /no payment/);
  ok(await act('payment', { who: 'Ann', amount: 2258.87 }));
  equal((await PLANS_HW.hw_class_soon(owner('2027-01-14'))).length, 1);
  const r = ok(await act('remind_send', { kind: 'joining', all: true }, owner('2027-01-14')));
  assert(/Ann Lee/.test(r.said), r.said);
  equal(mails.length, 1);
  assert(/photo ID/.test(mails[0].html));
  equal(await PLANS_HW.hw_class_soon(owner('2027-01-14')), []);
}));

test('a certificate only for recorded attendance, on a finished course', async () => db(async () => {
  await add('Ann Lee', 'november');
  const days = ['2026-11-21', '2026-11-22', '2026-11-28', '2026-11-29', '2026-12-05', '2026-12-06', '2026-12-12', '2026-12-13', '2026-12-19', '2026-12-20', '2026-12-27'];
  refused(await act('certificate_send', { who: 'Ann' }, owner('2026-12-28')), /no attendance/);
  refused(await act('attendance', { who: 'Ann', date: '2026-12-12' }, owner('2026-12-08')), /not happened/);
  ok(await act('attendance', { names: ['Ann'], date: days[0], class: 'november' }, staff()));
  refused(await act('certificate_send', { who: 'Ann' }, owner('2026-12-08')), /not over/);
  refused(await act('certificate_send', { who: 'Ann' }, owner('2026-12-28')), /1 of 11/);
  for (const d of days.slice(1)) ok(await act('attendance', { who: 'Ann', date: d, class: 'november' }, owner('2026-12-28')));
  equal((await PLANS_HW.hw_certificates(owner('2026-12-28'))).length, 1);
  refused(await act('certificate_send', { who: 'Ann' }, staff('2026-12-28')), /Only the owner/);
  ok(await act('certificate_send', { who: 'Ann' }, owner('2026-12-28')));
  assert(/11 of 11/.test(mails[0].html) && !/accredit/i.test(mails[0].html));
  refused(await act('certificate_send', { who: 'Ann' }, owner('2026-12-29')), /already has/);

  // 5. graduate follow-up: a basis, a link for reviews, once each.
  refused(await act('followup_send', { kind: 'hiring', who: 'Ann' }, owner('2027-01-05')), /no basis/);
  ok(await act('payment', { who: 'Ann', amount: 2258.87, date: '2026-11-20' }));
  ok(await act('followup_send', { kind: 'hiring', who: 'Ann' }, owner('2027-01-05')));
  refused(await act('followup_send', { kind: 'review', who: 'Ann' }, owner('2027-01-15')), /review link/);
  ok(await act('followup_send', { kind: 'review', who: 'Ann', link: 'https://example.com/r' }, owner('2027-01-15')));
  refused(await act('followup_send', { kind: 'hiring', who: 'Ann' }, owner('2027-02-15')), /already had/);
  ok(await act('hiring_answer', { who: 'Ann', answer: 'yes' }));
  assert(/1 interested/.test(ok(await ask('graduates', {}, owner('2027-01-15'))).headline));
}));

test('what a class made: recorded money only, and what is missing is named', async () => db(async () => {
  refused(await ask('money', {}, staff()), /Only the owner/);
  assert(/cannot say/.test(ok(await ask('money')).headline));
  await add('Ann Lee', 'november');
  ok(await act('payment', { who: 'Ann', amount: 2258.87 }));
  ok(await act('cost', { class: 'november', cost_kind: 'instructor', amount: 500 }));
  const r = ok(await ask('money', { class: 'november' }));
  assert(/At most \$1,499/.test(r.headline), r.headline);
  assert(/advertising/.test(r.missing.join(' ')) && /kits and books/.test(r.missing.join(' ')), r.missing.join(' '));
}));

test('the owner can record a new course; nothing is invented for it', async () => db(async () => {
  refused(await act('class_set', { id_new: 'apr-2027', days: ['2027-04-03'] }, staff()), /Only the owner/);
  ok(await act('class_set', { id_new: 'apr-2027', days: ['2027-04-03', '2027-04-04'] }));
  const f = ok(await ask('facts', { class: 'april' }));
  assert(/no price recorded/.test(f.headline) && !/Refunds/.test(JSON.stringify(f)), JSON.stringify(f));
}));
