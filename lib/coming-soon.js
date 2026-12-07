// Units listed on the site before they have arrived or been processed.
//
// One settings row, { SKU: { eta, lot, soon } }. NOT a column on `products`:
// every sync rewrites that table (same reason unit_photos is its own table).
//
// An entry means "listed ahead of RS Ops": its Untested stamps are held (see
// /api/rsops/status). `soon: true` additionally means "Coming soon": labelled on
// the site, left out of the ad feeds, and sold as a PRE-ORDER (owner, 2026-11-28).
// The entry is removed the moment RS Ops reports anything real about the unit.
import { query, hasDb } from './db';
import { getSetting, getSettingStrict, setSetting } from './settings';
import { torontoToday } from './constants';
import { normSku, comingSoonLabel } from './coming-soon-rules';

export const COMING_SOON_KEY = 'coming_soon';

// Soft read for the storefront: an unreadable table means nothing is flagged.
export async function comingSoonEntries() {
  return (await getSetting(COMING_SOON_KEY, {})) || {};
}

// For the RS Ops guard, where "could not read" must not look like "not listed".
export async function comingSoonEntriesStrict() {
  return (await getSettingStrict(COMING_SOON_KEY, {})) || {};
}

export async function registerIncoming(skus, { eta = null, lot = null } = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  const add = {};
  for (const s of skus || []) if (normSku(s)) add[normSku(s)] = { eta: eta || null, lot: lot || null, soon: true };
  if (!Object.keys(add).length) return 0;
  await getSettingStrict(COMING_SOON_KEY, {}); // creates the table
  // Merged in SQL: RS Ops reports land one at a time and must not overwrite each other.
  await query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = COALESCE(settings.value, '{}'::jsonb) || $2::jsonb, updated_at = now()`,
    [COMING_SOON_KEY, JSON.stringify(add)]
  );
  return Object.keys(add).length;
}

export async function releaseIncoming(skus) {
  const list = (skus || []).map(normSku).filter(Boolean);
  if (!list.length || !hasDb()) return 0;
  await query(
    'UPDATE settings SET value = value - $2::text[], updated_at = now() WHERE key = $1',
    [COMING_SOON_KEY, list]
  );
  return list.length;
}

// "They're here": drop the label and sell them as ordinary stock, keep holding Untested stamps
// until RS Ops has actually looked at each one. `lot` or `skus` narrows it.
export async function markArrived({ lot = null, skus = null } = {}) {
  const entries = await comingSoonEntriesStrict();
  const only = skus ? new Set(skus.map(normSku)) : null;
  const changed = {};
  for (const [sku, e] of Object.entries(entries)) {
    if (!e?.soon) continue;
    if (only && !only.has(sku)) continue;
    if (lot && e.lot !== lot) continue;
    changed[sku] = { ...e, soon: false };
  }
  const n = Object.keys(changed).length;
  if (n) await setSetting(COMING_SOON_KEY, { ...entries, ...changed });
  return n;
}

// Adds `comingSoon: { eta, label }` to the units that are still on the way.
export async function withComingSoon(units) {
  if (!units?.length) return units || [];
  const entries = await comingSoonEntries();
  if (!Object.keys(entries).length) return units;
  const today = torontoToday();
  return units.map((u) => {
    const e = entries[normSku(u.id)];
    return e?.soon ? { ...u, comingSoon: { eta: e.eta || null, label: comingSoonLabel(e.eta, today) } } : u;
  });
}

export async function comingSoonSummary() {
  const entries = await comingSoonEntries();
  const lots = new Map();
  for (const [sku, e] of Object.entries(entries)) {
    const key = e?.lot || '';
    const row = lots.get(key) || { lot: key, eta: e?.eta || null, soon: [], processing: [] };
    (e?.soon ? row.soon : row.processing).push(sku);
    lots.set(key, row);
  }
  return [...lots.values()].map((r) => ({ ...r, soon: r.soon.sort(), processing: r.processing.sort() }));
}
