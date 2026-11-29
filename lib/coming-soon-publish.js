// Put a lot on the site as "Coming soon" before it arrives.
import { readTrackerRows, setTrackerStatuses } from './sheets';
import { syncInventoryFromTracker } from './catalog-sync';
import { intakeLiveStatus } from './intake';
import { INTAKE_CONDITIONS } from './constants';
import { registerIncoming, comingSoonEntriesStrict } from './coming-soon';
import { normSku } from './coming-soon-rules';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Only rows nobody has graded or tested are touched: blank or "Untested".
const isFresh = (row) => /^(|untested)$/i.test(String(row.status || '').trim());

export async function publishIncoming({ lot, eta, condition = 'Refurbished', skip = [], dryRun = false } = {}, deps = {}) {
  const {
    read = readTrackerRows, write = setTrackerStatuses, sync = syncInventoryFromTracker,
    liveStatus = intakeLiveStatus, wait = sleep
  } = deps;
  const lotId = String(lot || '').trim();
  if (!lotId) throw new Error('Which lot?');
  if (!INTAKE_CONDITIONS.includes(condition)) throw new Error(`Unknown condition: ${condition}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(eta || ''))) throw new Error('Give the arrival date as YYYY-MM-DD.');
  const skipped = new Set((skip || []).map(normSku));
  const rows = (await read()).filter((r) => r.lot === lotId);
  if (!rows.length) throw new Error(`No units on the tracker for lot ${lotId}.`);
  const take = rows.filter((r) => isFresh(r) && !skipped.has(normSku(r.sku)));
  const left = rows.filter((r) => !take.includes(r)).map((r) => ({ sku: r.sku, status: r.status }));
  if (dryRun) return { lot: lotId, dryRun: true, publish: take.map((r) => r.sku), left };
  if (!take.length) return { lot: lotId, published: [], left, live: [], notLive: [] };
  const skus = take.map((r) => r.sku);
  // Flagged FIRST: a sync landing between the two writes must not show them as buyable.
  await registerIncoming(skus, { eta, lot: lotId });
  await write(take.map((r) => ({ sku: r.sku, status: 'Tested Working', condition })));
  // The price cells are formulas that recalculate a beat after the condition lands.
  let live = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    await wait(attempt === 0 ? 3000 : 5000);
    await sync();
    live = await liveStatus(skus.slice(0, 50)).then(async (a) => (skus.length > 50 ? a.concat(await liveStatus(skus.slice(50, 100))) : a));
    if (live.length && live.every((x) => x.live)) break;
  }
  return {
    lot: lotId, published: skus, left,
    live: live.filter((x) => x.live).map((x) => ({ sku: x.sku, price: x.price })),
    notLive: live.filter((x) => !x.live).map((x) => x.sku)
  };
}

// Change the condition (and so the price) of a lot that is already listed ahead
// of arrival. Only units still on that list and still "Tested Working" are
// touched: once RS Ops has looked at a unit, its grade is RS Ops's.
export async function setIncomingCondition({ lot, condition, dryRun = false } = {}, deps = {}) {
  const {
    read = readTrackerRows, write = setTrackerStatuses, sync = syncInventoryFromTracker,
    liveStatus = intakeLiveStatus, wait = sleep
  } = deps;
  const lotId = String(lot || '').trim();
  if (!lotId) throw new Error('Which lot?');
  if (!INTAKE_CONDITIONS.includes(condition)) throw new Error(`Unknown condition: ${condition}`);
  const entries = await comingSoonEntriesStrict();
  const take = (await read()).filter((r) => r.lot === lotId && entries[normSku(r.sku)] && /^tested working$/i.test(String(r.status || '').trim()));
  const skus = take.map((r) => r.sku);
  if (!skus.length) throw new Error(`No listed units on lot ${lotId}.`);
  if (dryRun) return { lot: lotId, dryRun: true, change: skus.map((sku, i) => ({ sku, from: take[i].condition })) };
  await write(skus.map((sku) => ({ sku, condition })));
  await wait(3000);
  await sync();
  const live = [];
  for (let i = 0; i < skus.length; i += 50) live.push(...await liveStatus(skus.slice(i, i + 50)));
  return {
    lot: lotId, changed: skus,
    live: live.filter((x) => x.live).map((x) => ({ sku: x.sku, price: x.price })),
    notLive: live.filter((x) => !x.live).map((x) => x.sku)
  };
}
