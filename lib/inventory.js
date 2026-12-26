// Catalog access. Source of truth is the Postgres `products` table (synced from
// the master tracker by /api/admin/sync-inventory). Falls back to the committed
// data/catalog.json snapshot when the table is empty or the DB is unavailable,
// so the storefront keeps working before the first sync. Availability
// (sold / reserved) is layered on from Postgres by lib/reservations.
import catalogFile from '../data/catalog.json';
import { imageFor } from './images';
import { warmModelPhotos } from './model-photos';
import { withRsopsPhotos, withRsopsPhotosOne } from './rsops';
import { photosBySku, listUnitPhotos } from './unit-photos';
import { videosBySku, unitVideo } from './unit-videos';
import { unavailableSkus } from './reservations';
import { hasDb, query } from './db';
import { marketplaceUnits, isMarketplaceSku, orderingOn } from './marketplace-storefront';
import { vestaUnits, isVestaSku, vestaOrderingOn } from './vesta';
import { normalizeMake } from './make';
import { withPageModels, modelFamilies } from './model-family';
import { charmPrice } from './constants';
import { normalizeCategory } from './category';
import { emptyCollectionSlugs } from './shop-facets';
import { withComingSoon } from './coming-soon';
import { withHeadline } from './headline';
import { withAutoRetail } from './auto-retail';

// A title built from the model's specs, and a market price where the tracker has none.
const shown = (u) => withAutoRetail(withHeadline(u));

const fileUnits = Array.isArray(catalogFile) ? catalogFile : catalogFile.units || [];

const COLS = `sku AS id, make, model, category, title, condition,
              price, compare_at AS "compareAt", cost, uid, image_url AS "imageUrl"`;
const num = (u) => ({
  ...u,
  make: normalizeMake(u.make),
  category: normalizeCategory(u.category, u),
  price: charmPrice(u.price),
  compareAt: u.compareAt == null ? 0 : Number(u.compareAt),
  cost: u.cost == null ? 0 : Number(u.cost)
});

// True once the products table has at least one row (i.e. a sync has run).
async function dbPopulated() {
  if (!hasDb()) return false;
  try {
    const { rows } = await query('SELECT 1 FROM products LIMIT 1');
    return rows.length > 0;
  } catch {
    return false;
  }
}

// Active inventory units (DB when synced, else the file snapshot). Exported so
// other modules (analytics) share one source without circular imports.
// opts.strict: for agent/inventory-truth reads (Sarah). When a DB is configured
// but the read fails or is empty, throw / return empty instead of silently
// serving the stale committed catalog.json — otherwise Sarah would confidently
// report months-old inventory (e.g. "no Blomberg") as if it were current. The
// storefront keeps the lenient fallback so it degrades gracefully for shoppers.
export async function loadUnits({ strict = false } = {}) {
  if (hasDb()) {
    // Retry once — the read can transiently fail under DB-pool pressure (e.g. a
    // busy Telegram turn firing many queries); a blip shouldn't drop Sarah to the
    // stale snapshot or make her say inventory is unavailable.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { rows } = await query(`SELECT ${COLS} FROM products WHERE active = true ORDER BY position ASC, sku ASC`);
        if (rows.length) return rows.map(num);
        if (strict) return []; // populated system briefly empty — be honest, don't serve the old file
        return fileUnits;      // pre-first-sync bootstrap (storefront only)
      } catch (e) {
        console.error(`products load failed (attempt ${attempt + 1}):`, e.message);
        if (attempt === 0) { await new Promise((r) => setTimeout(r, 150)); continue; }
        if (strict) throw new Error('live inventory read failed');
        console.error('  → falling back to catalog.json (storefront only)');
      }
    }
  }
  return fileUnits;
}

// Our own photos of these exact units (lib/unit-photos), for the product page's
// "Photos of this exact unit" gallery. ADDITIVE ONLY — exactly like the RS Ops
// gallery beside it. `imageFor` never looks at them, so the card, the buy panel,
// the OG tag and the Meta feed all still lead with the stock picture.
// One query for the whole page; soft-fails to no photos.
async function withOwnPhotos(units) {
  if (!units.length) return units;
  const skus = units.map((u) => u.id);
  const [map, videos] = await Promise.all([photosBySku(skus), videosBySku(skus)]);
  if (!map.size && !videos.size) return units;
  return units.map((u) => (map.has(u.id) || videos.has(u.id)
    ? { ...u, ...(map.has(u.id) ? { photos: map.get(u.id) } : {}), ...(videos.has(u.id) ? { video: videos.get(u.id) } : {}) }
    : u));
}

// Every make/model we have ever listed, so a variant keeps its page after the plain one sells.
let knownCache = { at: 0, rows: [] };
async function knownModels() {
  if (!hasDb()) return fileUnits;
  if (Date.now() - knownCache.at < 60 * 1000) return knownCache.rows;
  try {
    const { rows } = await query('SELECT make, model FROM products ORDER BY sku ASC');
    knownCache = { at: Date.now(), rows: rows.map((r) => ({ make: normalizeMake(r.make), model: r.model })) };
  } catch (e) {
    console.error('known models read failed:', e.message);
  }
  return knownCache.rows;
}
const withPage = async (u) => (u ? withPageModels([u], await knownModels())[0] : u);

// `opts.marketplace`: also include vendors' units. OFF by default and only the storefront pages turn
// it on — see lib/marketplace-storefront.js for why. Never combined with `strict` (Sarah's truth).
export async function getAll(opts = {}) {
  await warmModelPhotos();
  const own = await withOwnPhotos(await loadUnits(opts));
  const vendor = opts.marketplace && !opts.strict ? await marketplaceUnits() : [];
  const vesta = opts.marketplace && !opts.strict ? await vestaUnits() : [];
  const units = vendor.length || vesta.length ? [...own, ...vendor, ...vesta] : own;
  // RS Ops real unit photos attach as a gallery; stock image stays primary (soft-fails to no-op).
  return withRsopsPhotos(await withComingSoon(withPageModels(units.map((u) => shown({ ...u, image: imageFor(u) })), await knownModels())));
}

// Single unit by SKU — returns it even if inactive (so a just-sold unit's page
// can still render with a "Sold" badge). DB authoritative once synced.
export async function getById(id, { marketplace = false } = {}) {
  await warmModelPhotos();
  if (marketplace && isMarketplaceSku(id)) {
    const [u] = await marketplaceUnits({ ids: [id] });
    return u ? { ...u, image: imageFor(u) } : null;     // a vendor unit that is no longer live is simply gone
  }
  if (marketplace && isVestaSku(id)) {
    const [u] = await vestaUnits({ ids: [id] });
    return u ? { ...u, image: imageFor(u) } : null;
  }
  if (hasDb()) {
    try {
      // Accepts the public spelling too (publicSku in lib/constants.js): an exact
      // SKU match wins, otherwise a SKU whose public form equals the request.
      const { rows } = await query(
        `SELECT ${COLS}, active FROM products WHERE sku = $1
            OR regexp_replace(sku, 'haul[-_ ]?aways?', 'HA', 'i') = $1
          ORDER BY (sku = $1) DESC LIMIT 1`, [id]);
      if (rows.length) {
        const own = await listUnitPhotos(rows[0].id); // COLS aliases sku AS id, so rows[0].sku is undefined (534c3e5 broke this)
        const video = await unitVideo(rows[0].id);
        const u = { ...num(rows[0]), ...(own.length ? { photos: own } : {}), ...(video ? { video } : {}) };
        const [flagged] = await withComingSoon([shown({ ...u, image: imageFor(u) })]);
        return withRsopsPhotosOne(await withPage(flagged));
      }
      if (await dbPopulated()) return null; // synced + not found = genuinely gone
    } catch (e) {
      console.error('getById failed, using catalog.json:', e.message);
    }
  }
  const u = fileUnits.find((x) => x.id === id);
  return u ? withRsopsPhotosOne({ ...u, image: imageFor(u) }) : null;
}

// Used by checkout — only ACTIVE units, so a deactivated (sold-elsewhere) SKU
// can never be purchased online.
export async function getMany(ids, { marketplace = false } = {}) {
  await warmModelPhotos();
  // A vendor's unit is returned only when the caller (checkout, cart) asks AND ordering is open;
  // otherwise it is simply "not in the catalogue", which is what keeps every other reader clear of it.
  const vestaIds = (ids || []).filter(isVestaSku);
  if (vestaIds.length) {
    // Vesta items reach checkout only while VESTA_ORDERING=1, and only when Vesta shows them in stock.
    const vesta = marketplace && vestaOrderingOn()
      ? (await vestaUnits({ ids: vestaIds })).filter((u) => u.orderable).map((u) => ({ ...u, image: imageFor(u) }))
      : [];
    const rest = await getMany((ids || []).filter((id) => !isVestaSku(id)), { marketplace });
    return [...rest, ...vesta];
  }
  const vendorIds = (ids || []).filter(isMarketplaceSku);
  if (vendorIds.length) {
    const vendor = marketplace && orderingOn()
      ? (await marketplaceUnits({ ids: vendorIds })).filter((u) => u.orderable).map((u) => ({ ...u, image: imageFor(u) }))
      : [];
    const own = await getMany((ids || []).filter((id) => !isMarketplaceSku(id)));
    return [...own, ...vendor];
  }
  if (hasDb()) {
    try {
      const { rows } = await query(`SELECT ${COLS} FROM products WHERE active = true AND sku = ANY($1)`, [ids]);
      // No photo join here on purpose: getMany is the CHECKOUT read, it renders
      // no gallery, and the stock picture it does show never depended on them.
      if (rows.length || (await dbPopulated())) return withComingSoon(rows.map((r) => { const u = num(r); return shown({ ...u, image: imageFor(u) }); }));
    } catch (e) {
      console.error('getMany failed, using catalog.json:', e.message);
    }
  }
  const byId = new Map(fileUnits.map((u) => [u.id, u]));
  return ids.map((id) => byId.get(id)).filter(Boolean).map((u) => ({ ...u, image: imageFor(u) }));
}

// Every unit of our own we have ever listed, sold ones included: what the permanent brand and model
// pages are built from. Public facts only (no cost, no price).
export async function getCatalogueHistory() {
  await warmModelPhotos();
  let rows = fileUnits;
  if (hasDb()) {
    try {
      ({ rows } = await query('SELECT sku AS id, make, model, category, title FROM products ORDER BY active DESC, position ASC, sku ASC'));
    } catch (e) {
      console.error('catalogue history read failed:', e.message);
      rows = fileUnits;
    }
  }
  return withPageModels(rows.map((r) => ({ id: r.id, make: normalizeMake(r.make), model: r.model, category: normalizeCategory(r.category, r), title: r.title })));
}

// All units purchasable right now (minus reserved/sold).
export async function getAvailable({ marketplace = false } = {}) {
  const all = await getAll({ marketplace });
  const blocked = await unavailableSkus();
  return all.filter((u) => !blocked.has(u.id));
}

// Other available units of the same make+model (for the "more units of this
// model" list on a product page). Case-insensitive match, excludes the unit
// being viewed. Returns decorated-with-image units, cheapest first.
const sameModel = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
export async function getSiblings(make, model, excludeId, limit = 8, { marketplace = false } = {}) {
  if (!make || !model) return [];
  const all = await getAvailable({ marketplace });
  const page = modelFamilies([...await knownModels(), ...all]);
  const wanted = page({ make, model });
  return all
    .filter((u) => u.id !== excludeId && sameModel(u.make, make) && sameModel(page(u), wanted))
    .sort((a, b) => a.price - b.price)
    .slice(0, limit);
}

// Collections the header menu should leave out because nothing is in them. Reads
// category names only (no photos, no holds) and is kept for five minutes, since
// every storefront page asks. Any failure hides nothing.
let emptyMenu = { at: 0, slugs: [] };
export async function emptyCollections() {
  if (!hasDb()) return [];
  if (Date.now() - emptyMenu.at < 5 * 60 * 1000) return emptyMenu.slugs;
  try {
    const { rows } = await query('SELECT category, title, model FROM products WHERE active = true');
    const others = rows.length ? [...await marketplaceUnits(), ...await vestaUnits()] : [];
    emptyMenu = { at: Date.now(), slugs: emptyCollectionSlugs([...rows.map((r) => ({ category: normalizeCategory(r.category, r) })), ...others]) };
  } catch (e) {
    console.error('menu categories read failed:', e.message);
    return [];
  }
  return emptyMenu.slugs;
}

export function categories(list = []) {
  return [...new Set(list.map((u) => u.category))].sort();
}

export function brands(list = []) {
  return [...new Set(list.map((u) => normalizeMake(u.make)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
