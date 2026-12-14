// The 12 Days of Giveaways checklist and draw.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { addEntrant, setRule, draw, resolveDraw, overview, removeEntrant } from '../lib/twelve-days.js';
import { qualified, ticketsOn, normHandle } from '../lib/twelve-days-rules.js';
import { query } from '../lib/db.js';

const rejects = async (fn) => { try { await fn(); } catch { return true; } return false; };
const RealDate = Date;
const at = (iso) => { global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [iso])); } static now() { return new RealDate(iso).getTime(); } }; };
const restore = () => { global.Date = RealDate; };

suite('12 days giveaway');

test('only all three rules by the draw day count; bonuses add one each', async () => {
  const e = { followed_on: '2026-12-10', shared_on: '2026-12-10', tagged_on: '2026-12-15', fb_on: '2026-12-14', yt_on: null };
  assert(!qualified(e, '2026-12-14')); equal(ticketsOn(e, '2026-12-14'), 0);
  equal(ticketsOn(e, '2026-12-15'), 2);
  equal(normHandle('https://www.instagram.com/Some.One/?hl=en'), 'some.one');
  equal(normHandle('not a handle'), null);
});

test('a draw waits for the day to end, picks only completed people, and nobody wins twice', async () => {
  const { done } = await withTestDb();
  try {
    at('2026-12-15T17:00:00Z');
    await addEntrant('@Full', 'a@x.ca'); await addEntrant('half', 'a@x.ca');
    assert(await rejects(() => addEntrant('full', 'a@x.ca')), 'a handle is listed once');
    const o = await overview(); const id = Object.fromEntries(o.entrants.map((e) => [e.handle, e.id]));
    for (const f of ['followed_on', 'shared_on', 'tagged_on']) await setRule(id.full, f, '2026-12-12', 'a@x.ca');
    await setRule(id.half, 'followed_on', '2026-12-12', 'a@x.ca');
    assert(await rejects(() => setRule(id.full, 'handle', '2026-12-12', 'a')), 'only rule columns can be written');
    assert(await rejects(() => draw('2026-12-15', 'a@x.ca')), 'today is not over');
    const r = await draw('2026-12-13', 'a@x.ca');
    equal(r.handle, 'full');
    assert(await rejects(() => draw('2026-12-13', 'a@x.ca')), 'one name per day');
    assert(await rejects(() => draw('2026-12-14', 'a@x.ca')), 'already selected, and nobody else qualifies');
    assert(await rejects(() => removeEntrant(id.full)), 'a drawn person stays on record');
    const { rows } = await query('SELECT id FROM twelve_days_draws');
    await resolveDraw(rows[0].id, 'forfeited', 'a@x.ca');
    assert(await rejects(() => draw('2026-12-13', 'a@x.ca')), 'a forfeited name is not drawn again');
    for (const f of ['shared_on', 'tagged_on']) await setRule(id.half, f, '2026-12-13', 'a@x.ca');
    equal((await draw('2026-12-13', 'a@x.ca')).handle, 'half');
    equal((await overview()).entrants.find((e) => e.handle === 'half').tagged_on, '2026-12-13');
  } finally { restore(); await done(); }
});

test('a buyer entered by name has one entry from the day they bought', async () => {
  const { qualified, ticketsOn, missing } = await import('../lib/twelve-days-rules.js');
  const b = { handle: 'Jane Doe', note: 'bought:2026-12-12' };
  equal(qualified(b, '2026-12-11'), false);
  equal(ticketsOn(b, '2026-12-13'), 1);
  assert.deepEqual(missing(b), []);
});
