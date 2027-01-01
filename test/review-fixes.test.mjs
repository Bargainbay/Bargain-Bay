import { suite, test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { applyQueued } from '../lib/driver-queued.js';

suite('dispatch review fixes');

test('queued taps are laid back over a stale stop list', () => {
  const stops = [{ id: 1, status: 'scheduled' }, { id: 2, status: 'arrived', items: [{ id: 9 }] }];
  const out = applyQueued(stops, [
    { jobId: 1, kind: 'patch', body: { action: 'status', status: 'arrived', at: '2026-01-01T12:00:00Z' } },
    { jobId: 2, kind: 'patch', body: { action: 'load', itemId: 9, loaded: true, at: 'x' } },
    { jobId: 2, kind: 'complete' }
  ]);
  assert.equal(out[0].status, 'arrived');
  assert.equal(out[0].timeIn, '2026-01-01T12:00:00Z');
  assert.equal(out[1].status, 'done');
  assert.equal(out[1].items[0].loadedAt, 'x');
});

test('a refused close-out is kept; a refused tick is not', async () => {
  const { sendNow } = await import('../lib/driver-outbox.js');
  const was = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Not yours.' }), { status: 403 });
  try {
    const close = { kind: 'complete', jobId: 1, ref: 'a', fields: {} };
    assert.equal(await sendNow(close), 'refused');
    assert.equal(close.refused, 'Not yours.');
    assert.equal(await sendNow({ kind: 'patch', ref: 'b', body: { action: 'load' } }), 'drop');
  } finally { globalThis.fetch = was; }
});

test('a sales login is sent no pay, charges or rates', async () => {
  const r = await import('../lib/dispatch-redact.js');
  const board = r.boardWithoutMoney({ date: 'd', jobs: [{ id: 1, payAmount: 5, chargeAmount: 9, collectCash: 50 }], drivers: [{ id: 2 }] });
  assert.deepEqual(board.jobs[0], { id: 1, collectCash: 50 });
  assert.deepEqual(r.driversWithoutMoney([{ id: 2, hourlyRate: 20, paidAsOwner: true }]), [{ id: 2 }]);
  assert.deepEqual(r.vehiclesWithoutMoney([{ id: 3, name: 'v', dayRate: 60, day_rate: '60', km_rate: '1' }]), [{ id: 3, name: 'v' }]);
  assert.equal(r.historyWithoutMoney([{ event: 'pay_set' }, { event: 'assigned' }]).length, 1);
  // retiring a van without seeing its rate must not wipe the rate
  assert.equal(r.vehicleKeepingTerms({ id: 3, active: false }, { dayRate: 60, fuelPaidBy: 'carrier' }).dayRate, 60);
});

test('imported dates with no year are this year or next, never 2001', async () => {
  const { normalizeDateCell, normalizeTimeCell, isQuebecBound, guessMapping } = await import('../lib/stop-import.js');
  const year = new Date().getFullYear();
  for (const v of ['Aug 26', '26-Aug', '8/9', 'Friday Jan 4']) {
    const y = Number(normalizeDateCell(v).slice(0, 4));
    assert.ok(y === year || y === year + 1, `${v} gave ${normalizeDateCell(v)}`);
  }
  assert.equal(normalizeDateCell('2026-08-26'), '2026-08-26');
  assert.equal(normalizeDateCell('Jul - 04 - 2026'), '2026-07-04');
  assert.equal(normalizeTimeCell('0.375'), '09:00');
  assert.equal(isQuebecBound({ address: '12 Quebec St, Guelph' }), false);
  assert.equal(isQuebecBound({ address: '4 Rue Principale, Hull, QC J8X 1A1' }), true);
  const map = guessMapping(['Address', 'Unit Price', 'Total', 'Sale Price']);
  assert.equal(map.address, 0);
  for (const k of ['address2', 'windowEnd', 'charge']) assert.equal(map[k], undefined, k);
});
