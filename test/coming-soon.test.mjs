// Stock listed before it arrives: labelled, not orderable, and not wiped by
// RS Ops's "Untested" stamp.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { comingSoonLabel, isUntestedStamp } from '../lib/coming-soon-rules.js';
import { registerIncoming, releaseIncoming, markArrived, withComingSoon, comingSoonEntries, comingSoonSummary } from '../lib/coming-soon.js';
import { handleRsopsReport, handleRsopsBatch } from '../lib/rsops-incoming.js';
import { publishIncoming } from '../lib/coming-soon-publish.js';
import { groupByModel } from '../lib/group-units.js';
import { getMany } from '../lib/inventory.js';

suite('coming soon');
const same = (a, b) => equal(JSON.stringify(a), JSON.stringify(b));

test('the label names the day, and drops a day that has passed', () => {
  equal(comingSoonLabel('2099-12-01', '2099-11-28').startsWith('Coming soon · arriving'), true);
  equal(comingSoonLabel('2026-12-01', '2026-12-02'), 'Coming soon');
  equal(comingSoonLabel(null, '2026-12-02'), 'Coming soon');
});

test('only the Untested stamp is treated as "nobody has looked yet"', () => {
  equal(isUntestedStamp(' untested '), true);
  equal(isUntestedStamp('Tested Not Working - Needs Diagnosis'), false);
  equal(isUntestedStamp('Tested Working'), false);
});

test('a model card says Coming soon only when every unit of it is', () => {
  const soon = { eta: null, label: 'Coming soon' };
  const a = { id: 'A', make: 'LG', model: 'M', price: 1, comingSoon: soon };
  const b = { id: 'B', make: 'LG', model: 'M', price: 2 };
  equal(groupByModel([a, b])[0].rep.comingSoon, null);
  assert(groupByModel([a, { ...b, comingSoon: soon }])[0].rep.comingSoon);
});

test('listing, reporting and arrival', async () => {
  const { done } = await withTestDb();
  try {
    await registerIncoming(['s-1', 'S-2', 'S-3'], { eta: '2099-12-01', lot: 'S' });
    let units = await withComingSoon([{ id: 'S-1' }, { id: 'OTHER' }]);
    assert(units[0].comingSoon.label);
    equal(units[1].comingSoon, undefined);

    // The manifest / check-in stamp writes nothing for a listed unit.
    let writes = 0; let syncs = 0;
    const deps = { sync: async () => { syncs++; } };
    const held = await handleRsopsReport({ sku: 'S-1', status: 'Untested' }, { write: async () => { writes++; } }, deps);
    equal(held.held, true);
    equal(writes, 0);

    // A unit that is not listed passes straight through, Untested or not.
    await handleRsopsReport({ sku: 'OTHER', status: 'Untested' }, { write: async () => { writes++; return {}; } }, deps);
    equal(writes, 1);
    equal(syncs, 0);

    // A real verdict is written, the site refreshed, and the entry dropped.
    await handleRsopsReport({ sku: 'S-1', status: 'Tested Not Working - Needs Diagnosis' }, { write: async () => { writes++; return {}; } }, deps);
    equal(syncs, 1);
    equal((await comingSoonEntries())['S-1'], undefined);

    // Failed test but the site could not be refreshed: stays unorderable.
    await handleRsopsReport({ sku: 'S-2', status: 'Tested Not Working - Needs Diagnosis' }, { write: async () => ({}) }, { sync: async () => { throw new Error('sheet down'); } });
    assert((await comingSoonEntries())['S-2']);

    // A batch writes only what it should.
    let sent = [];
    const out = await handleRsopsBatch(
      [{ sku: 'S-2', status: 'Untested' }, { sku: 'S-3', status: 'Tested Working - Needs Cleaning' }, { sku: 'X', status: 'Untested' }],
      async (rest) => { sent = rest.map((u) => u.sku); return rest.map((u) => ({ sku: u.sku, changed: true })); }, deps);
    same(sent, ['S-3', 'X']);
    equal(out.results.find((r) => r.sku === 'S-2').held, true);
    equal((await comingSoonEntries())['S-3'], undefined);

    // Arrived: orderable again, but the Untested stamp is still held.
    equal(await markArrived({ lot: 'S' }), 1);
    units = await withComingSoon([{ id: 'S-2' }]);
    equal(units[0].comingSoon, undefined);
    const still = await handleRsopsReport({ sku: 'S-2', status: 'Untested' }, { write: async () => { throw new Error('should not write'); } }, deps);
    equal(still.held, true);
    same((await comingSoonSummary())[0].processing, ['S-2']);
    await releaseIncoming(['S-2']);
    same(await comingSoonEntries(), {});
  } finally { done(); }
});

test('publishing flags before it writes, and leaves graded rows alone', async () => {
  const { done } = await withTestDb();
  try {
    const rows = [
      { sku: 'L-001', lot: 'L', status: 'Untested' }, { sku: 'L-002', lot: 'L', status: '' },
      { sku: 'L-003', lot: 'L', status: 'Sold' }, { sku: 'L-004', lot: 'L', status: 'Untested' }, { sku: 'Z-001', lot: 'Z', status: 'Untested' }
    ];
    let wrote = null;
    const deps = {
      read: async () => rows,
      write: async (list) => { assert((await comingSoonEntries())['L-001'], 'flag first'); wrote = list; },
      sync: async () => {}, wait: async () => {},
      liveStatus: async (skus) => skus.map((sku) => ({ sku, live: true, price: 5 }))
    };
    const dry = await publishIncoming({ lot: 'L', eta: '2099-12-01', skip: ['L-004'], dryRun: true }, deps);
    same(dry.publish, ['L-001', 'L-002']);
    equal(wrote, null);
    const r = await publishIncoming({ lot: 'L', eta: '2099-12-01', skip: ['L-004'] }, deps);
    same(wrote.map((x) => [x.sku, x.status, x.condition]), [['L-001', 'Tested Working', 'Refurbished'], ['L-002', 'Tested Working', 'Refurbished']]);
    equal(r.live.length, 2);
    let said = '';
    await publishIncoming({ lot: 'L', eta: 'Tuesday' }, deps).catch((e) => { said = e.message; });
    assert(/YYYY-MM-DD/.test(said), said);
  } finally { done(); }
});

test('the read checkout uses carries the flag', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query("INSERT INTO products (sku, make, model, price, active) VALUES ($1,'LG','M',10,true)", ['C-1']);
    await registerIncoming(['C-1'], { eta: '2099-12-01', lot: 'C' });
    assert((await getMany(['C-1']))[0].comingSoon, 'flagged');
    await releaseIncoming(['C-1']);
    assert(!(await getMany(['C-1']))[0].comingSoon, 'released');
  } finally { done(); }
});
