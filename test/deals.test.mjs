// lib/deals-config + lib/giveaway: the promotion calendar and the entry rules.
//
// What matters here: the calendar is read in TORONTO time (the server is UTC),
// a deal held back until a time stays hidden until then, and one inbox is one
// ticket however it is spelled.
import { suite, test, assert, equal } from './_harness.mjs';
import {
  DEALS, DROPS, GIVEAWAY, GIVEAWAYS, isRunning, isUpcoming, dropFor, giveawayOpen,
  describeCoupon, bannerFor, heroFor, christmasOn, torontoParts, ticketsOf, BONUS, MAX_TICKETS, GIVEAWAY_EMAIL_TEXT
} from '../lib/deals-config.js';
import { bfGroups } from '../lib/bf-hero.js';
import {
  entryKey, postalPrefix, checkEntryInput, normalizeInstagram, pickWeighted, entryParam, entryIdFromParam,
  entryStatus, setInstagram, registerVideo, reviewVideo, videoPrefix, entriesCsv
} from '../lib/giveaway.js';

const at = (iso) => new Date(iso);
const deal = (id) => DEALS.find((d) => d.id === id);

suite('lib/deals-config: the calendar is Toronto time');

test('a deal ending Monday is still on at 9pm Monday Toronto, which is Tuesday UTC', () => {
  // 2026-10-13T01:00Z is 9pm on Oct 12 in Toronto (EDT, UTC-4).
  assert(isRunning(deal('hosting'), at('2026-10-13T01:00:00Z')));
  assert(!isRunning(deal('hosting'), at('2026-10-13T05:00:00Z')), 'gone by midnight Toronto');
});

test('the Halloween flash is hidden until 5pm Toronto on its first day', () => {
  const h = deal('halloween');
  assert(!isRunning(h, at('2026-10-30T20:59:00Z')), '4:59pm EDT');
  assert(isRunning(h, at('2026-10-30T21:00:00Z')), '5:00pm EDT');
  assert(isRunning(h, at('2026-10-31T15:00:00Z')));
});

test('a held-back deal is not announced as upcoming on its own day', () => {
  // It is meant to be a surprise; before the day it may be listed, on the day it may not.
  const h = deal('halloween');
  assert(!isUpcoming(h, at('2026-10-20T16:00:00Z')), 'not teased three weeks out');
  assert(isUpcoming(h, at('2026-10-29T16:00:00Z')));
  assert(!isUpcoming(h, at('2026-10-30T16:00:00Z')));
});

test('there is never a gap or a double booking in the weekly drops', () => {
  for (let i = 1; i < DROPS.length; i++) {
    const prev = new Date(DROPS[i - 1].to + 'T00:00:00Z');
    const next = new Date(DROPS[i].from + 'T00:00:00Z');
    equal((next - prev) / 86400000, 1, `drop ${i} starts the day after drop ${i - 1} ends`);
  }
  equal(dropFor(at('2026-10-14T16:00:00Z')).sku, 'RS-0608-046');
});

test('the giveaway window and its draw date agree', () => {
  assert(giveawayOpen(at('2026-10-20T14:00:00Z')), 'opened Oct 20');
  assert(!giveawayOpen(at('2026-10-19T14:00:00Z')), 'closed the day before');
  assert(giveawayOpen(at('2026-11-01T01:00:00Z')), '9pm Oct 31 Toronto is still open');
  assert(!giveawayOpen(at('2026-11-01T05:00:00Z')));
  assert(GIVEAWAY.drawDate > GIVEAWAY.to);
  assert(GIVEAWAY.costumeJudgeDate > GIVEAWAY.to && GIVEAWAY.costumeJudgeDate <= GIVEAWAY.drawDate, 'the costume is judged after entries close and before the draw');
});

test('the earlier giveaway is kept, closed, and cannot overlap the live one', () => {
  const t = GIVEAWAYS['thanksgiving-2026'];
  assert(t && t.to < GIVEAWAY.from);
  assert(!giveawayOpen(at('2026-10-21T14:00:00Z'), t));
  assert(giveawayOpen(at('2026-10-06T14:00:00Z'), t));
});

test('torontoParts reports the Toronto clock', () => {
  equal(torontoParts(at('2026-10-30T21:00:00Z')), { date: '2026-10-30', time: '17:00' });
});

suite('lib/deals-config: the words come from the coupon');

test('describes a dollar code with a minimum', () => {
  equal(describeCoupon({ kind: 'amount', value: 75, minSubtotal: 750 }), '$75 off orders of $750 or more');
});
test('describes a percent code with no minimum', () => {
  equal(describeCoupon({ kind: 'percent', value: 15, minSubtotal: 0 }), '15% off your order');
});

test('the banner leads with the soonest-ending deal and adds the giveaway as a second link', () => {
  const snap = {
    active: [{ title: 'Laundry Week', coupon: { code: 'LAUNDRY100', kind: 'amount', value: 100, minSubtotal: 1000 } }],
    giveaway: true
  };
  const b = bannerFor(snap);
  assert(b.text.includes('LAUNDRY100') && b.text.includes('$100 off'));
  equal(b.href, '/deals');
  equal(b.extra.href, '/giveaway');
});
test('no deal and no giveaway means no banner (the header falls back to its own line)', () => {
  equal(bannerFor({ active: [], giveaway: false }), null);
});

suite('lib/deals-config: the homepage hero');

test('an open giveaway takes the hero over a running deal', () => {
  const h = heroFor({ giveaway: true, active: [{ title: 'Laundry Week', hero: { headline: 'x', sub: 'y' }, to: '2026-10-19' }] });
  equal(h.cta, { label: 'Enter now', href: '/giveaway' });
});
test('the 31-hour flash takes the hero from an open giveaway, and keeps the giveaway one click away', () => {
  const flash = DEALS.find((d) => d.id === 'halloween');
  const h = heroFor({ giveaway: true, active: [{ ...flash, coupon: { code: 'BOO31', kind: 'amount', value: 31, minSubtotal: 500, endsAt: '2026-10-31' } }] });
  equal(h.headline, '31 hours. $31 off.');
  equal(h.code.code, 'BOO31');
  equal(h.secondary, { label: 'Enter the giveaway', href: '/giveaway' });
  assert(h.bg && h.bg.includes('halloween'), 'shares the giveaway backdrop');
  equal(h.ends, '2026-10-31');
});
test('with the flash running but no giveaway open, its second button is the ordinary one', () => {
  const flash = DEALS.find((d) => d.id === 'halloween');
  const h = heroFor({ giveaway: false, active: [{ ...flash, coupon: { code: 'BOO31', kind: 'amount', value: 31, minSubtotal: 500, endsAt: '2026-10-31' } }] });
  equal(h.secondary, { label: 'Shop all appliances', href: '/shop' });
});
test('an ordinary deal still does NOT take the hero from an open giveaway', () => {
  const h = heroFor({ giveaway: true, active: [{ title: 'Laundry Week', hero: { headline: 'x', sub: 'y' }, to: '2026-10-19' }] });
  equal(h.cta, { label: 'Enter now', href: '/giveaway' });
});
test('with no giveaway the soonest deal shows, with its live code', () => {
  const h = heroFor({ giveaway: false, active: [{ title: 'Laundry Week', to: '2026-10-19', hero: { headline: 'Laundry Week.', sub: 's' },
    coupon: { code: 'LAUNDRY100', kind: 'amount', value: 100, minSubtotal: 1000, endsAt: '2026-10-19' } }] });
  equal(h.code.code, 'LAUNDRY100');
  equal(h.ends, '2026-10-19');
});
test('nothing running means no promo hero, so the page shows the ordinary one', () => {
  equal(heroFor({ giveaway: false, active: [] }), null);
  equal(heroFor(null), null);
});

suite('lib/deals-config: Christmas 2026');

test('the Christmas look switches itself on and off on Toronto days', () => {
  assert(!christmasOn(at('2026-12-03T17:00:00Z')));
  assert(christmasOn(at('2026-12-04T17:00:00Z')));
  assert(christmasOn(at('2027-01-02T04:30:00Z')), '11:30pm Jan 1 Toronto');
  assert(!christmasOn(at('2027-01-02T05:30:00Z')));
});
test('while new arrivals runs, the 12 Days rides along as the banner second link', () => {
  const snap = { active: [DEALS.find((d) => d.id === 'new-arrivals'), DEALS.find((d) => d.id === 'twelve-days')], giveaway: false };
  equal(heroFor(snap).scene, 'arrivals');
  equal(bannerFor(snap).extra.href, '/giveaway');
});
test('from Dec 9 the 12 Days has the hero and the banner', () => {
  const d = deal('twelve-days');
  assert(isRunning(d, at('2026-12-09T17:00:00Z')) && isRunning(d, at('2026-12-24T17:00:00Z')) && !isRunning(d, at('2026-12-25T17:00:00Z')));
  const snap = { active: [{ ...d, coupon: null }], giveaway: false };
  equal(heroFor(snap).scene, 'xmas');
  equal(heroFor(snap).secondary.href, '/clearance');
  equal(bannerFor(snap).href, '/giveaway');
});

suite('lib/giveaway: one inbox, one ticket');

test('plus-tags and case collapse to one key', () => {
  equal(entryKey('Me+twenty@Example.com'), 'me@example.com');
  equal(entryKey(' me@example.com '), 'me@example.com');
});
test('gmail dots are NOT collapsed (other providers treat them as different people)', () => {
  assert(entryKey('a.b@x.com') !== entryKey('ab@x.com'));
});
test('garbage has no key', () => {
  equal(entryKey('not-an-email'), null);
  equal(entryKey(''), null);
  equal(entryKey('+tag@x.com'), null);
});
test('only Ontario postal prefixes pass, so Quebec stays out', () => {
  equal(postalPrefix('l1w 3t9'), 'L1W');
  equal(postalPrefix('M1B 2K3'), 'M1B');
  equal(postalPrefix('H2X 1Y4'), null, 'Montreal');
  equal(postalPrefix('V6B 1A1'), null, 'Vancouver');
  equal(postalPrefix(''), null);
});

suite('lib/giveaway: entering and drawing, against a real Postgres');

import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { enterGiveaway, drawWinner, resolveWinner, giveawayOverview } from '../lib/giveaway.js';
const G = 'test-giveaway';
const person = (n, o = {}) => ({ name: `P${n}`, email: `p${n}@example.com`, postal: 'L1W 3T9', eligible: true, ...o });

test('one entry per inbox; the repeat is told it is already in, not refused', async () => {
  const { done } = await withTestDb();
  try {
    equal((await enterGiveaway(G, person(1))).entered, true);
    const again = await enterGiveaway(G, person(1, { email: 'P1+second@Example.com' }));
    equal(again.ok, true);
    equal(again.entered, false);
    equal((await giveawayOverview(G)).total, 1);
  } finally { done(); }
});

test('refuses non-Ontario postal codes, a missing eligibility tick, and a bad email', async () => {
  const { done } = await withTestDb();
  try {
    assert(!(await enterGiveaway(G, person(1, { postal: 'H2X 1Y4' }))).ok);
    assert(!(await enterGiveaway(G, person(2, { eligible: false }))).ok);
    assert(!(await enterGiveaway(G, person(3, { email: 'nope' }))).ok);
    equal((await giveawayOverview(G)).total, 0);
  } finally { done(); }
});

test('the same connection cannot flood the draw', async () => {
  const { done } = await withTestDb();
  try {
    for (let i = 0; i < 5; i++) assert((await enterGiveaway(G, person(i), { ip: '1.2.3.4' })).ok);
    const sixth = await enterGiveaway(G, person(9), { ip: '1.2.3.4' });
    assert(!sixth.ok, 'sixth entry from one IP in an hour is refused');
  } finally { done(); }
});

test('a draw picks an entrant, and will not pick a second winner while one is waiting', async () => {
  const { done } = await withTestDb();
  try {
    for (let i = 0; i < 4; i++) await enterGiveaway(G, person(i));
    const { winner } = await drawWinner(G, 'admin@x.ca');
    assert(/^P\d$/.test(winner.name));
    let msg = '';
    try { await drawWinner(G, 'admin@x.ca'); } catch (e) { msg = e.message; }
    assert(msg.includes('already a winner'), 'double-click must not make two winners');
  } finally { done(); }
});

test('a forfeited winner is never drawn again, and the redraw comes from who is left', async () => {
  const { done } = await withTestDb();
  try {
    for (let i = 0; i < 3; i++) await enterGiveaway(G, person(i));
    const seen = new Set();
    for (let round = 0; round < 3; round++) {
      const { winner } = await drawWinner(G, 'a');
      assert(!seen.has(winner.id), 'nobody is drawn twice');
      seen.add(winner.id);
      await resolveWinner(G, winner.id, 'forfeited', 'no answer', 'a');
    }
    let msg = '';
    try { await drawWinner(G, 'a'); } catch (e) { msg = e.message; }
    assert(msg.includes('no eligible entries'), 'the pot is empty once everyone has forfeited');
  } finally { done(); }
});

test('only a current winner can be resolved', async () => {
  const { done } = await withTestDb();
  try {
    await enterGiveaway(G, person(1));
    const { rows } = await query('SELECT id FROM giveaway_entries');
    let msg = '';
    try { await resolveWinner(G, rows[0].id, 'claimed', '', 'a'); } catch (e) { msg = e.message; }
    assert(msg.includes('not a current winner'));
  } finally { done(); }
});

suite('giveaway: bonus entries are derived, never stored');

test('only Instagram and the best costume earn bonus entries', () => {
  equal(ticketsOf({}), 1);
  // An account and the email subscription are REQUIRED to enter, so they are not bonuses.
  equal(ticketsOf({ has_account: true, newsletter: true }), 1);
  equal(ticketsOf({ instagram_handle: 'x' }), 2);
  equal(ticketsOf({ costume_status: 'pending' }), 1, 'a costume photo by itself is not a ticket');
  equal(ticketsOf({ costume_status: 'approved' }), 1, 'approved is not best');
  equal(ticketsOf({ costume_best: true }), 1 + BONUS.costume);
  equal(ticketsOf({ instagram_handle: 'x', costume_best: true }), MAX_TICKETS);
  equal(MAX_TICKETS, 1 + BONUS.instagram + BONUS.costume);
  equal(MAX_TICKETS, 7);
  // The earlier giveaway's video bonus still counts for the entries that earned it.
  equal(ticketsOf({ video_status: 'approved' }), 1 + BONUS.video);
});

test('entry input is checked before anything is created', () => {
  const ok = { name: 'Sam', email: 'sam@example.com', postal: 'L1W 3T9', eligible: true };
  equal(checkEntryInput(ok), null);
  assert(checkEntryInput({ ...ok, name: ' ' }));
  assert(checkEntryInput({ ...ok, email: 'nope' }));
  assert(checkEntryInput({ ...ok, postal: 'H2X 1Y4' }), 'Quebec is refused');
  assert(checkEntryInput({ ...ok, eligible: false }));
});

test('the required-subscription wording names the sender, the frequency and how to stop', () => {
  assert(/Bargain Bay/.test(GIVEAWAY_EMAIL_TEXT));
  assert(/once a week/.test(GIVEAWAY_EMAIL_TEXT));
  assert(/unsubscribe/i.test(GIVEAWAY_EMAIL_TEXT));
  assert(/entry stays valid/.test(GIVEAWAY_EMAIL_TEXT), 'unsubscribing must not cost them the entry');
});

test('Instagram handles are cleaned up from however they were typed', () => {
  equal(normalizeInstagram('@Bargain.Bay'), 'bargain.bay');
  equal(normalizeInstagram('https://www.instagram.com/some_one/?hl=en'), 'some_one');
  equal(normalizeInstagram('has space'), null);
  equal(normalizeInstagram(''), null);
});

test('the weighted pick follows the tickets exactly', () => {
  const items = [{ id: 'a', tickets: 1 }, { id: 'b', tickets: 3 }, { id: 'c', tickets: 2 }];
  // rand(6) in [0,6): 0 -> a, 1..3 -> b, 4..5 -> c
  equal([0, 1, 2, 3, 4, 5].map((r) => pickWeighted(items, () => r).id), ['a', 'b', 'b', 'b', 'c', 'c']);
  equal(pickWeighted([], () => 0), null);
});

test('an entry link verifies, and a tampered one does not', () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'test-secret';
  const p = entryParam(42);
  equal(entryIdFromParam(p), 42);
  equal(entryIdFromParam(p.replace('42.', '43.')), null, 'the id cannot be swapped');
  equal(entryIdFromParam('42.deadbeef'), null);
  equal(entryIdFromParam(''), null);
});

test('Instagram and an approved video add entries, from the real tables; account and newsletter do not', async () => {
  const { done } = await withTestDb();
  try {
    const { ensureConsentSchema, grantConsent, withdrawConsent } = await import('../lib/consent.js');
    await ensureConsentSchema();
    const id = (await enterGiveaway(G, person(1))).id;
    equal((await entryStatus(id)).tickets, 1);

    await query(`INSERT INTO users (email, name, password_hash) VALUES ('P1@Example.com','P1','x')`);
    await grantConsent({ channel: 'email', email: 'p1@example.com', source: 'giveaway', evidence: GIVEAWAY_EMAIL_TEXT });
    const s1 = await entryStatus(id);
    equal(s1.has_account, true, 'the account is still recorded, for the admin to see');
    equal(s1.newsletter, true);
    equal(s1.tickets, 1, 'but neither earns an extra entry');

    // Unsubscribing later costs nothing: the entry keeps its tickets.
    await withdrawConsent({ channel: 'email', email: 'p1@example.com', source: 'unsubscribe_link' });
    equal((await entryStatus(id)).tickets, 1);

    await setInstagram(id, '@p1');
    equal((await entryStatus(id)).tickets, 2);

    await registerVideo(G, id, `${videoPrefix(G, id)}abc.mp4`, true);
    equal((await entryStatus(id)).tickets, 2, 'pending does not count');
    await reviewVideo(G, id, 'approved', 'admin');
    equal((await entryStatus(id)).tickets, 5);
  } finally { done(); }
});

test('a video must carry this entry\'s prefix and the release', async () => {
  const { done } = await withTestDb();
  try {
    const a = (await enterGiveaway(G, person(1))).id;
    const b = (await enterGiveaway(G, person(2))).id;
    let m1 = '', m2 = '';
    try { await registerVideo(G, a, `${videoPrefix(G, b)}x.mp4`, true); } catch (e) { m1 = e.message; }
    try { await registerVideo(G, a, `${videoPrefix(G, a)}x.mp4`, false); } catch (e) { m2 = e.message; }
    assert(m1.includes('does not belong'), 'cannot attach somebody else\'s upload');
    assert(m2.includes('share your video'), 'the release must be ticked');
  } finally { done(); }
});

suite('giveaway: the costume contest');

import { registerCostume, reviewCostume, setBestCostume, clearBestCostume, costumePrefix } from '../lib/giveaway.js';

test('a costume photo must carry this entry\'s prefix and the release', async () => {
  const { done } = await withTestDb();
  try {
    const a = (await enterGiveaway(G, person(1))).id;
    const b = (await enterGiveaway(G, person(2))).id;
    let m1 = '', m2 = '';
    try { await registerCostume(G, a, `${costumePrefix(G, b)}x.jpg`, true); } catch (e) { m1 = e.message; }
    try { await registerCostume(G, a, `${costumePrefix(G, a)}x.jpg`, false); } catch (e) { m2 = e.message; }
    assert(m1.includes('does not belong'), 'cannot attach somebody else\'s upload');
    assert(m2.includes('share your photo'), 'the release must be ticked');
  } finally { done(); }
});

test('only the ONE best costume earns +5, and naming a new one takes it off the old', async () => {
  const { done } = await withTestDb();
  try {
    const a = (await enterGiveaway(G, person(1))).id;
    const b = (await enterGiveaway(G, person(2))).id;
    const c = (await enterGiveaway(G, person(3))).id;
    await registerCostume(G, a, `${costumePrefix(G, a)}1.jpg`, true);
    await registerCostume(G, b, `${costumePrefix(G, b)}1.jpg`, true);
    equal((await entryStatus(a)).tickets, 1, 'a pending photo is not a ticket');

    let m = '';
    try { await setBestCostume(G, a, 'admin'); } catch (e) { m = e.message; }
    assert(m.includes('approved'), 'cannot name a photo nobody has approved');
    try { await setBestCostume(G, c, 'admin'); m = ''; } catch (e) { m = e.message; }
    assert(m, 'cannot name an entry with no photo');

    await reviewCostume(G, a, 'approved', 'admin');
    await reviewCostume(G, b, 'approved', 'admin');
    equal((await entryStatus(a)).tickets, 1, 'approved is not best');
    await setBestCostume(G, a, 'admin');
    equal((await entryStatus(a)).tickets, 1 + BONUS.costume);
    await setBestCostume(G, b, 'admin');
    equal((await entryStatus(a)).tickets, 1, 'the old best loses it');
    equal((await entryStatus(b)).tickets, 1 + BONUS.costume);

    // Rejecting the best costume takes the title away with it.
    await reviewCostume(G, b, 'rejected', 'admin');
    equal((await entryStatus(b)).tickets, 1);
    await setBestCostume(G, a, 'admin');
    await clearBestCostume(G);
    equal((await entryStatus(a)).tickets, 1);
  } finally { done(); }
});

test('the database itself refuses two best costumes in one giveaway', async () => {
  const { done } = await withTestDb();
  try {
    const a = (await enterGiveaway(G, person(1))).id;
    const b = (await enterGiveaway(G, person(2))).id;
    await query('UPDATE giveaway_entries SET costume_best = true WHERE id = $1', [a]);
    let refused = false;
    try { await query('UPDATE giveaway_entries SET costume_best = true WHERE id = $1', [b]); } catch { refused = true; }
    assert(refused);
  } finally { done(); }
});

suite('giveaway admin: who entered');

test('the overview lists every entrant, newest first, with their details and entries', async () => {
  const { done } = await withTestDb();
  try {
    const a = (await enterGiveaway(G, person(1, { name: 'Ann One', phone: '416-555-0101' }))).id;
    const b = (await enterGiveaway(G, person(2, { name: 'Bob Two' }))).id;
    await setInstagram(a, '@annone');
    const o = await giveawayOverview(G);
    equal(o.entries.map((e) => e.id), [b, a], 'newest first');
    const ann = o.entries.find((e) => e.id === a);
    equal([ann.name, ann.email, ann.phone, ann.postal_prefix, ann.instagram_handle, ann.tickets],
      ['Ann One', 'p1@example.com', '416-555-0101', 'L1W', 'annone', 2]);
    equal(o.total, 2);
  } finally { done(); }
});

test('the CSV quotes awkward cells and cannot carry a spreadsheet formula', () => {
  const csv = entriesCsv([{ id: 1, created_at: '2026-10-06T14:00:00Z', name: '=HYPERLINK("x")', email: 'a@b.ca',
    phone: null, postal_prefix: 'L1W', tickets: 2, has_account: true, newsletter: false, instagram_handle: 'zed',
    video_status: null, status: 'entered', note: 'said "hi", twice' }]);
  const lines = csv.trim().split('\r\n');
  equal(lines.length, 2);
  assert(lines[0].startsWith('id,entered_at,name,email'));
  assert(lines[1].includes(`"'=HYPERLINK(""x"")"`), 'a leading = is neutralised and quotes are doubled');
  assert(lines[1].includes('"said ""hi"", twice"'));
  assert(lines[1].includes(',zed,'), 'the handle is written without an @, which a spreadsheet would treat as a formula marker');
});

suite('Black Friday page: only the bannered units');
test('bfGroups keeps Black Friday markdowns only, biggest saving first', () => {
  const u = (id, price, note, on = true) => ({ id, make: 'M', model: id, price, compareAt: 1000, onClearance: on, clearanceNote: note });
  const g = bfGroups([u('A', 900, 'Black Friday'), u('B', 400, 'Black Friday'), u('C', 100, 'Clearance'), u('D', 100, 'Black Friday', false)]);
  equal(g.map((x) => x.rep.id).join(','), 'B,A');
});
test('the Black Friday buttons land on the Black Friday page', () => {
  const d = DEALS.find((x) => x.id === 'blackfriday');
  equal(d.hero.cta.href, '/black-friday');
  equal(d.banner.href, '/black-friday');
});
