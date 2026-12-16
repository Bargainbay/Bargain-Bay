// Inventory sync into the Postgres `products` table. Two sources share one
// upsert: the Google-tracker read (auto/nightly) and a CSV import (manual,
// keyless). Units no longer in the supplied set are deactivated (drop off site).
import { isMarketplaceSku as isMpSku } from './marketplace-storefront';
const isMarketplaceSku = (s) => isMpSku(s) || /^VS-\d+$/.test(String(s || '')); // a seller's or Vesta's item is never on our tracker
import { readAvailableReport, writeGradesTab, sheetsConfigured, writebackEnabled, writeSoldRows, writeUnsoldRows } from './sheets';
import { hasDb, query, withTransaction } from './db';
import { modelsWithoutStockPhoto } from './images';
import { modelsWithoutSpecs } from './model-specs';
import { warmModelPhotos } from './model-photos';
import { getSetting, setSetting } from './settings';
import { sendEmail, esc } from './email';
import { SALES_EMAIL, SERVICE_EMAIL } from './constants';
import { isProduction } from './environment';
import { autoFixStockPhotos } from './stock-photo-finder';
import { applyListPriceOverrides } from './list-price-overrides';
import { applyGradePricingLive } from './grade-pricing';
import { applyLotPricing } from './lot-pricing';
import { makeLaundrySets } from './laundry-sets';

// units: [{ id, make, model, category, title, condition, price, compareAt, cost, uid }]
export async function upsertProducts(units) {
  if (!hasDb()) throw new Error('Database not configured (POSTGRES_URL).');
  const clean = (units || []).filter((u) => u && u.id);
  const skus = clean.map((u) => u.id);
  return withTransaction(async (client) => {
    let synced = 0;
    for (let i = 0; i < clean.length; i++) {
      const u = clean[i];
      await client.query(
        // active is forced false for any unit already marked sold locally, so a
        // re-import of a stale tracker row can't put a sold unit back on the site.
        `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost, uid, image_url, position, active, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,now())
         ON CONFLICT (sku) DO UPDATE SET
           make=EXCLUDED.make, model=EXCLUDED.model, category=EXCLUDED.category,
           title=EXCLUDED.title, condition=EXCLUDED.condition, price=EXCLUDED.price,
           compare_at=EXCLUDED.compare_at, cost=EXCLUDED.cost, uid=EXCLUDED.uid,
           image_url=EXCLUDED.image_url, position=EXCLUDED.position,
           active=(products.sold_at IS NULL), synced_at=now()`,
        [u.id, u.make, u.model, u.category, u.title, u.condition, u.price, u.compareAt, u.cost ?? null, u.uid ?? null, u.imageUrl ?? null, i]
      );
      synced++;
    }
    // Deactivate units no longer in the tracker — BUT guard against a bad/partial
    // read silently dark-shipping the whole store. An empty read never wipes, and a
    // single sync won't deactivate a suspiciously large share of a non-trivial
    // catalog (almost always a truncated/failed read, not real sell-through).
    const { rows: ab } = await client.query('SELECT COUNT(*)::int AS c FROM products WHERE active = true');
    const activeBefore = ab[0].c;
    let deactivated = 0;
    let skippedDeactivation = false;
    if (clean.length === 0) {
      skippedDeactivation = true; // an empty read is an error, not "everything sold"
    } else {
      const { rows: td } = await client.query(
        'SELECT COUNT(*)::int AS c FROM products WHERE active = true AND NOT (sku = ANY($1))',
        [skus]
      );
      if (activeBefore >= 10 && td[0].c > activeBefore * 0.6) {
        skippedDeactivation = true; // would drop >60% in one sync — refuse, keep store up
      } else {
        const del = await client.query(
          'UPDATE products SET active=false, synced_at=now() WHERE active=true AND NOT (sku = ANY($1))',
          [skus]
        );
        deactivated = del.rowCount;
      }
    }
    if (skippedDeactivation) {
      console.warn(`sync guard: skipped deactivation (read ${clean.length} units, ${activeBefore} active) — likely a partial/failed tracker read`);
    }
    return { synced, deactivated, total: clean.length, skippedDeactivation };
  });
}

// Mark units sold locally (paid order or paid CRM invoice). Deactivates them so
// they drop off the storefront and stay off across re-import. sold_at is set once
// (first sale wins) so the original sale time/ref is preserved. Best-effort: a
// failure here must never block the payment path that calls it.
// `prices` (optional) is a { sku: unitPrice } map for the precise per-unit sold
// price (each invoice/order line carries its own price); falls back to `price`.
export async function markUnitsSold(skus, { channel = 'manual', ref = null, price = null, prices = null } = {}) {
  if (!hasDb()) return { sold: 0 };
  // A marketplace unit is not on the master tracker and is not ours to mark sold here: its
  // listing moves itself (lib/vendor-orders). Writing it to the sheet would log a "no Item ID" error.
  const list = [...new Set((skus || []).map((s) => String(s || '').trim()).filter((s) => s && !isMarketplaceSku(s)))];
  if (!list.length) return { sold: 0 };
  const res = await query(
    `UPDATE products
        SET active = false,
            sold_at = COALESCE(sold_at, now()),
            sold_channel = COALESCE(sold_channel, $2),
            sold_ref = COALESCE(sold_ref, $3),
            sold_price = COALESCE(sold_price, $4),
            synced_at = now()
      WHERE sku = ANY($1)`,
    [list, channel, ref, price]
  );
  // Precise per-unit sold price where the caller supplied a line-item map.
  if (prices) {
    for (const sku of list) {
      const p = prices[sku];
      if (p != null) await query('UPDATE products SET sold_price = $2 WHERE sku = $1', [sku, p]).catch(() => {});
    }
  }
  // A sold unit can't be on clearance — deactivate any markdown so it stops
  // cluttering the admin clearance list (and can't reapply if it's relisted).
  await query("UPDATE clearance SET active = false, updated_at = now() WHERE sku = ANY($1) AND active = true", [list])
    .catch((e) => console.error('clearance deactivate on sale failed', e.message));

  // Write the sale back to the master tracker (Status=Sold + per-unit Sold Price
  // + Date Sold) when write-back is on. Best-effort — never block the sale.
  if (writebackEnabled()) {
    try {
      const r = await writeSoldRows(list.map((sku) => ({ sku, price: prices?.[sku] ?? price ?? null })));
      // Remember what each unit WAS (Untested, in cleaning...) so undoing the sale
      // puts it back there and not onto the sellable list. Best-effort.
      for (const [sku, was] of Object.entries(r?.prior || {})) {
        await query(
          `INSERT INTO sale_prior_status (sku, prior_status) VALUES ($1, $2)
             ON CONFLICT (sku) DO UPDATE SET prior_status = EXCLUDED.prior_status, set_at = now()`,
          [sku, was]).catch(() => {});
      }
    } catch (e) { console.error('tracker Sold write-back failed', e.message); }
  }
  return { sold: res.rowCount };
}

// Reverse a sale on the master tracker after a refund/relist. The sale path
// writes Sold back to the sheet, but nothing wrote the reversal — so a refunded
// unit stayed "Sold" there while Postgres had it active, and the next tracker
// sync dutifully deactivated it again. Best-effort: a sheet failure must never
// block a refund.
export async function reverseTrackerSale(skus) {
  const list = [...new Set((skus || []).map((s) => String(s || '').trim()).filter((s) => s && !isMarketplaceSku(s)))];
  if (!list.length || !writebackEnabled()) return { written: 0, missing: [] };
  try {
    // Back to what each unit WAS before the sale, where we remembered it.
    let statusBySku = {};
    try {
      const { rows } = await query('SELECT sku, prior_status FROM sale_prior_status WHERE sku = ANY($1)', [list]);
      statusBySku = Object.fromEntries(rows.map((x) => [x.sku, x.prior_status]));
    } catch { /* table not migrated yet: the default applies */ }
    const r = await writeUnsoldRows(list, { statusBySku });
    if (r.missing?.length) console.error('tracker un-sold write-back: no Item ID match for', r.missing.join(', '));
    await query('DELETE FROM sale_prior_status WHERE sku = ANY($1)', [list]).catch(() => {});
    return r;
  } catch (e) {
    console.error('tracker un-sold write-back failed', e.message);
    return { written: 0, missing: list, error: e.message };
  }
}

// Take a sale back: the unit is ours to sell again. Used when the last payment on
// a part-paid invoice is removed -- the unit goes back to HELD, not sold.
export async function unsellUnits(skus) {
  const list = [...new Set((skus || []).map((s) => String(s || '').trim()).filter(Boolean))];
  if (!list.length) return { relisted: 0 };
  const res = await query(
    `UPDATE products SET active = true, sold_at = null, sold_price = null, sold_channel = null,
                         sold_ref = null, tracker_synced = false, synced_at = now()
      WHERE sku = ANY($1)`, [list]);
  await reverseTrackerSale(list);
  return { relisted: res.rowCount };
}

// Units sold locally that the owner hasn't yet marked Sold in the master tracker.
// This is the reconciliation checklist shown in Operations.
export async function listSold({ pendingOnly = true } = {}) {
  if (!hasDb()) return [];
  const where = pendingOnly ? 'WHERE sold_at IS NOT NULL AND tracker_synced = false' : 'WHERE sold_at IS NOT NULL';
  const { rows } = await query(
    `SELECT sku, make, model, title, sold_at, sold_price, sold_channel, sold_ref, tracker_synced
       FROM products ${where} ORDER BY sold_at DESC`
  );
  return rows.map((r) => ({ ...r, sold_at: r.sold_at ? r.sold_at.toISOString() : null, sold_price: r.sold_price == null ? null : Number(r.sold_price) }));
}

// Un-sell a unit: clears the sold ledger, puts it back on the storefront, and
// cancels any non-cancelled order holding it (so availability stops blocking it).
// For a unit sold via a CRM invoice there's no order, so only the product flips.
export async function reactivateUnit(sku) {
  if (!hasDb()) throw new Error('Database not configured');
  const s = String(sku || '').trim();
  if (!s) return { ok: false, relisted: 0, cancelledOrders: 0 };
  const upd = await query(
    `UPDATE products
        SET active = true, sold_at = null, sold_price = null, sold_channel = null,
            sold_ref = null, tracker_synced = false, synced_at = now()
      WHERE sku = $1`,
    [s]
  );
  const ords = await query(
    `UPDATE orders SET status = 'cancelled'
      WHERE status <> 'cancelled' AND id IN (SELECT order_id FROM order_items WHERE sku = $1)
      RETURNING id`,
    [s]
  );
  if (ords.rowCount) {
    await query('DELETE FROM reservations WHERE order_id = ANY($1)', [ords.rows.map((r) => r.id)]);
  }
  // ok reflects whether a product actually flipped back to active — a non-existent
  // SKU updates zero rows and must not report success.
  return { ok: upd.rowCount > 0, relisted: upd.rowCount, cancelledOrders: ords.rowCount };
}

// Owner checked the unit off the reconciliation list (marked Sold in the tracker).
export async function markTrackerSynced(skus) {
  if (!hasDb()) return { updated: 0 };
  const list = [...new Set((skus || []).map((s) => String(s || '').trim()).filter(Boolean))];
  if (!list.length) return { updated: 0 };
  const res = await query('UPDATE products SET tracker_synced = true WHERE sku = ANY($1)', [list]);
  return { updated: res.rowCount };
}

// Stock photos are the sales side's job, and the Manager does it WITHOUT being
// asked (owner, 2026-11-19: "this should be something the Manager does
// automatically"). Every sync (button, nightly, intake, agent):
//   1. tries to find and set a photo for each model that has none
//      (lib/stock-photo-finder.js: AJ Madison, then Frigidaire Canada — only a
//      page that names the model and an image that loads; never a guess);
//   2. emails sales ONE note: what it set (so somebody can glance at it) and
//      what it could not find (a person has to).
// A model it could not find is retried at most once a day and mailed only once
// ("told" is remembered per model). If a source REFUSED to answer (rather than
// not carrying the model) it is asked again about an hour later, and sales is
// only told after MAX_TRIES of those. Production only: staging shares the
// database, and a redirected mail would mark models told and silence the real
// alert. Best-effort: never fails a stock refresh.
const RETRY_MS = 24 * 60 * 60 * 1000;
const SOON_MS = 50 * 60 * 1000; // just under the hourly cron
const MAX_TRIES = 3;
const retryingSoon = (t) => !!t && t.retry && t.n < MAX_TRIES;
// Bump the version when the finder learns a new source, so every model it gave
// up on is looked for again at the next pass.
const PHOTO_TRIED_KEY = 'stock_photo_autotried_v4';

// Which of these photo-less models really need a person: ones the finder has
// looked for and given up on. A model it has not reached, or is about to ask
// about again, is still its own job and is not raised. A dead finder is caught
// by the health check on the stock-photos cron. { model: why }
export async function photoGapsNeedingAPerson(gaps) {
  const tried = (await getSetting(PHOTO_TRIED_KEY, {})) || {};
  const told = new Set((await getSetting('stock_photo_alerted', [])) || []);
  const out = {};
  for (const g of gaps || []) {
    const t = tried[g.model];
    if (told.has(g.model) || (t && !retryingSoon(t))) out[g.model] = t?.why || '';
  }
  return out;
}

export async function handlePhotoGaps(gaps) {
  const out = { fixed: [], remaining: gaps || [], told: 0 };
  if (!isProduction() || !(gaps || []).length) return out;
  try {
    // { model: { at, n, retry, why } }
    const tried = (await getSetting(PHOTO_TRIED_KEY, {})) || {};
    const now = Date.now();
    const due = gaps.filter((g) => {
      const t = tried[g.model];
      return !t || now - t.at > (retryingSoon(t) ? SOON_MS : RETRY_MS);
    });
    const res = due.length ? await autoFixStockPhotos(due) : { set: [], notFound: [], why: {} };
    const fixedSet = new Set(res.set.map((x) => x.model));
    for (const m of res.notFound) {
      const before = tried[m];
      tried[m] = { at: now, n: retryingSoon(before) ? before.n + 1 : 1, retry: !!res.why[m]?.transient, why: res.why[m]?.text || '' };
    }
    for (const m of fixedSet) delete tried[m];
    // Forget models that now have a photo (fixed by anyone) so a later loss alerts again.
    const stillMissing = new Set(gaps.filter((g) => !fixedSet.has(g.model)).map((g) => g.model));
    for (const m of Object.keys(tried)) if (!stillMissing.has(m)) delete tried[m];
    await setSetting(PHOTO_TRIED_KEY, tried);

    out.fixed = res.set;
    out.remaining = gaps.filter((g) => !fixedSet.has(g.model));

    const told = new Set((await getSetting('stock_photo_alerted', [])) || []);
    const kept = [...told].filter((m) => stillMissing.has(m));
    // Only a model we have actually looked for, and are not about to ask again.
    const fresh = out.remaining.filter((g) => !told.has(g.model) && tried[g.model] && !retryingSoon(tried[g.model]));
    if (res.set.length || fresh.length) {
      const fixedRows = res.set.map((x) => `<li><b>${esc(x.model)}</b> — from ${esc(x.source)}</li>`).join('');
      const freshRows = fresh.map((g) => `<li><b>${esc(g.model)}</b> — ${esc(g.make)} ${esc(g.category)} (${g.units ?? g.skus.length} unit${(g.units ?? g.skus.length) === 1 ? '' : 's'}: ${esc(g.skus.slice(0, 4).join(', '))})${tried[g.model].why ? `<br><small>${esc(tried[g.model].why)}</small>` : ''}</li>`).join('');
      // The owner wants a REPORT, not a question: "N units were missing, it is done".
      const fixedUnits = gaps.filter((g) => fixedSet.has(g.model)).reduce((n, g) => n + (g.units ?? g.skus.length), 0);
      const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
      const subject = fresh.length
        ? `Stock photos: ${plural(fixedUnits, 'unit')} fixed, ${plural(fresh.length, 'model')} need you`
        : `Stock photos: ${plural(fixedUnits, 'unit')} were missing a photo — all set`;
      const html = `${res.set.length ? `<p>${plural(fixedUnits, 'unit')} (${plural(res.set.length, 'model')}) were missing a stock photo. The Manager found and set them automatically; nothing for you to do. Change one on Admin → Photos if it looks wrong.</p><ul>${fixedRows}</ul>` : ''}`
        + `${fresh.length ? `<p>${plural(fresh.length, 'model')} still have NO stock photo and the Manager could not find one (placeholder art; the Meta feed skips them). Add each on Admin → Photos.</p><ul>${freshRows}</ul>` : ''}`;
      // sendEmail takes one recipient: sales works the photos, the owner is told.
      const sent = await sendEmail({ to: SALES_EMAIL, subject, html });
      if (sent && sent.ok !== false) await sendEmail({ to: SERVICE_EMAIL, subject, html }).catch(() => {});
      if (sent && sent.ok === false) out.error = 'email failed';
      else { out.told = fresh.length; kept.push(...fresh.map((g) => g.model)); }
    }
    await setSetting('stock_photo_alerted', kept);
  } catch (e) {
    console.error('stock photo handling failed', e?.message || e);
    out.error = 'failed';
  }
  return out;
}

// A unit gone back to its vendor is not our product cost: zero it on the site's
// copy and take it off the salvage list if an earlier status had put it there.
// A sold unit is never touched. Putting the status back restores the cost on the
// next sync, because a listed row is rewritten from the tracker.
export async function dropReturnedCost(skus = []) {
  const list = (skus || []).filter(Boolean);
  if (!list.length || !hasDb()) return 0;
  const r = await query('UPDATE products SET cost = 0, active = false WHERE sku = ANY($1) AND sold_at IS NULL', [list]);
  await query("DELETE FROM salvage_units WHERE sku = ANY($1) AND status <> 'disposed'", [list]);
  return r.rowCount;
}

export async function syncInventoryFromTracker() {
  if (!sheetsConfigured()) {
    throw new Error('Google Sheets not configured — set GOOGLE_CREDENTIALS and SHEET_ID in the environment.');
  }
  // `report` rides along so the caller can say what was skipped and why. A sync
  // that silently imports less than the tracker holds is indistinguishable from
  // a sync that worked.
  const { units: sheetUnits, report } = await readAvailableReport();
  // A list price typed on /admin/member-pricing wins over the sheet's Retail x Condition % (lib/list-price-overrides.js).
  // GA/GB New Scratch & Dent list 5 points higher (lib/grade-pricing.js); typed overrides still win.
  const { units: graded, gradePricing } = await applyGradePricingLive(sheetUnits, { refreshSheet: (g) => writeGradesTab(g) });
  const units = await applyListPriceOverrides(applyLotPricing(graded).units);
  const result = await upsertProducts(units);
  await dropReturnedCost(report.returned).catch((e) => console.error('returned units not cleared', e?.message || e));
  // Units the site will show with placeholder art. Computed here, where the
  // import is, so the sync button, the nightly pass and the email all say the
  // same thing. See CLAUDE.md "Every listed unit needs a stock photo".
  await warmModelPhotos();
  const gaps = modelsWithoutStockPhoto(units);
  const photoAlert = await handlePhotoGaps(gaps);
  const noStockPhoto = photoAlert.remaining;
  // A washer and a dryer that match are listed as a set the moment both are on the site.
  if (isProduction()) await makeLaundrySets().catch((e) => console.error('laundry sets not made', e?.message || e));
  return { ...result, report: { ...report, noStockPhoto, noSpecs: modelsWithoutSpecs(units), gradePricing, photoAuto: { set: photoAlert.fixed.length, told: photoAlert.told } } };
}
