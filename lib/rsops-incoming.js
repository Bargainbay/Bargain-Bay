// What an RS Ops report does to a unit that was listed ahead of processing
// (lib/coming-soon.js), or that has already been sold. Every other unit passes
// straight through.
import { syncInventoryFromTracker } from './catalog-sync';
import { comingSoonEntriesStrict, releaseIncoming } from './coming-soon';
import { normSku, isUntestedStamp } from './coming-soon-rules';
import { query, hasDb } from './db';
import { sendEmail, esc } from './email';
import { SALES_EMAIL, SERVICE_EMAIL } from './constants';

// Units this site has recorded as sold. A pre-ordered unit is paid for BEFORE it
// reaches the floor, and a cleaning or QA report would overwrite "Sold" on the
// tracker. A refund clears sold_at, so a returned unit reports again as normal.
// Soft-fails to "none", which is how these reports behaved before.
export async function soldSkus(skus) {
  if (!hasDb()) return new Set();
  try {
    const { rows } = await query('SELECT sku FROM products WHERE sold_at IS NOT NULL AND upper(sku) = ANY($1)', [(skus || []).map(normSku)]);
    return new Set(rows.map((r) => normSku(r.sku)));
  } catch (e) { console.error('sold check for RS Ops report failed', e?.message || e); return new Set(); }
}

const failed = (status) => /^(tested not working|salvage)/i.test(String(status || ''));

// A pre-ordered unit that did not pass: somebody has to ring the customer.
export async function alertPreorderFailed(sku, status, send = sendEmail) {
  if (!hasDb()) return 0;
  const { rows } = await query(
    `SELECT o.order_number, o.name, o.phone, o.email FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE upper(oi.sku) = $1 AND o.preorder_eta IS NOT NULL AND o.status NOT IN ('cancelled','refunded','delivered')`,
    [normSku(sku)]
  );
  for (const o of rows) {
    const subject = `Pre-ordered unit did not pass: ${sku} (${o.order_number})`;
    const html = `<p>RS Ops reported <b>${esc(sku)}</b> as <b>${esc(status)}</b>. It is on pre-order <b>${esc(o.order_number)}</b>.</p>`
      + `<p>Call ${esc(o.name || 'the customer')} ${esc(o.phone || '')} ${esc(o.email || '')} to swap it or refund them.</p>`;
    for (const to of [SALES_EMAIL, SERVICE_EMAIL]) await send({ to, subject, html });
  }
  return rows.length;
}

const warn = (alert, sku, status) => alert(sku, status).catch((e) => console.error('pre-order alert failed', sku, e?.message || e));

// One unit. `write` does the tracker write and returns the response body.
//   * Untested stamp on a listed-ahead unit: held, nothing written.
//   * Sold unit: held, so the sale stays on the tracker.
//   * Anything real on a listed unit: written, the site refreshed, then the entry
//     released, in that order, so the label never drops ahead of the site.
export async function handleRsopsReport({ sku, status }, { publishing = false, write }, deps = {}) {
  const { entries = comingSoonEntriesStrict, release = releaseIncoming, sync = syncInventoryFromTracker, sold = soldSkus, alert = alertPreorderFailed } = deps;
  const listed = Boolean((await entries())[normSku(sku)]);
  if (listed && isUntestedStamp(status)) return { ok: true, sku, status, held: true, live: false };
  if (failed(status)) await warn(alert, sku, status);
  if ((await sold([sku])).has(normSku(sku))) {
    if (listed) await release([sku]);
    return { ok: true, sku, status, held: true, sold: true, live: false };
  }
  if (!listed) return write();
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
  const { entries = comingSoonEntriesStrict, release = releaseIncoming, sync = syncInventoryFromTracker, sold = soldSkus, alert = alertPreorderFailed } = deps;
  const known = await entries();
  const gone = await sold(list.map((u) => u.sku));
  const untestedHold = (u) => Boolean(known[normSku(u.sku)]) && isUntestedStamp(u.status);
  const held = list.filter((u) => gone.has(normSku(u.sku)) || untestedHold(u));
  const rest = list.filter((u) => !held.includes(u));
  for (const u of list) if (failed(u.status)) await warn(alert, u.sku, u.status);
  const results = rest.length ? await write(rest) : [];
  const moved = rest.filter((u) => known[normSku(u.sku)]).map((u) => u.sku);
  if (moved.length) {
    try { await sync(); await release(moved); } catch (e) { console.error('sync after RS Ops batch failed', e?.message || e); }
  }
  const soldAndListed = held.filter((u) => known[normSku(u.sku)] && !untestedHold(u)).map((u) => u.sku);
  if (soldAndListed.length) await release(soldAndListed);
  return {
    results: [...results, ...held.map((u) => ({ sku: u.sku, changed: false, held: true }))],
    changed: results.filter((r) => r.changed).length
  };
}
