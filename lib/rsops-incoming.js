// What an RS Ops report does to a unit that was listed ahead of processing
// (lib/coming-soon.js). Every other unit passes straight through.
import { syncInventoryFromTracker } from './catalog-sync';
import { comingSoonEntriesStrict, releaseIncoming } from './coming-soon';
import { normSku, isUntestedStamp } from './coming-soon-rules';

// One unit. `write` does the tracker write and returns the response body.
//   * Untested stamp on a listed-ahead unit: held, nothing written.
//   * Anything real: written, the site refreshed, then the entry released — in
//     that order, so a unit that failed its test is never briefly orderable.
export async function handleRsopsReport({ sku, status }, { publishing = false, write }, deps = {}) {
  const { entries = comingSoonEntriesStrict, release = releaseIncoming, sync = syncInventoryFromTracker } = deps;
  const listed = Boolean((await entries())[normSku(sku)]);
  if (!listed) return write();
  if (isUntestedStamp(status)) return { ok: true, sku, status, held: true, live: false };
  const out = await write();
  let refreshed = publishing; // publishing syncs on its own
  if (!refreshed) {
    try { await sync(); refreshed = true; } catch (e) { console.error('sync after RS Ops report failed', sku, e?.message || e); }
  }
  const sellable = /^tested working/i.test(String(status));
  if (refreshed || sellable) await release([sku]);
  return out;
}

export async function handleRsopsBatch(list, write, deps = {}) {
  const { entries = comingSoonEntriesStrict, release = releaseIncoming, sync = syncInventoryFromTracker } = deps;
  const known = await entries();
  const held = list.filter((u) => known[normSku(u.sku)] && isUntestedStamp(u.status));
  const rest = list.filter((u) => !held.includes(u));
  const results = rest.length ? await write(rest) : [];
  const moved = rest.filter((u) => known[normSku(u.sku)]).map((u) => u.sku);
  if (moved.length) {
    try { await sync(); await release(moved); } catch (e) { console.error('sync after RS Ops batch failed', e?.message || e); }
  }
  return {
    results: [...results, ...held.map((u) => ({ sku: u.sku, changed: false, held: true }))],
    changed: results.filter((r) => r.changed).length
  };
}
