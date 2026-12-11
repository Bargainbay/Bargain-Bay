// A matching washer and dryer in stock get listed as a set under Washer & Dryer Sets, by themselves
// (owner, 2026-12-10). Runs after every stock sync, so a pair is listed the day its second half lands.
//
// "Matching" is deliberately strict: same brand, same model series and the same colour letter. A pair
// it is not sure about is left alone. The set is 8% off the two prices (what the owner's own sets are),
// but never under the minimum for either half (lib/price-minimums.js).
import { hasDb } from './db';
import { brandKey, kindOf } from './build-bundle-rules';
import { minimumFor } from './price-minimums';
import { money, round2 } from './constants';

export const SET_OFF = 0.08;
const MADE_KEY = 'laundry_sets_made';

const modelOf = (u) => String(u?.model || '').toUpperCase().split('/')[0].replace(/[^A-Z0-9]/g, '');

// The first three digits of the model's longest number: WM6700HBA and DLEX6700B are both 670.
export function seriesOf(u) {
  const runs = modelOf(u).match(/\d{3,}/g);
  return runs ? runs.sort((a, b) => b.length - a.length)[0].slice(0, 3) : '';
}

// The colour letter at the end of the model, ignoring a revision number. LG washers end "..HBA": the B is the colour.
export function finishOf(u) {
  const m = modelOf(u).replace(/\d+$/, '');
  if (brandKey(u.make) === 'lg' && /H[A-Z]A$/.test(m)) return m.at(-2);
  return /[A-Z]$/.test(m) ? m.at(-1) : '';
}

const matchKey = (u) => {
  const b = brandKey(u.make), s = seriesOf(u), f = finishOf(u);
  return b && s && f ? `${b}|${s}|${f}` : '';
};

// Pure. One washer to one dryer; `taken` are units already in a set.
export function findPairs(units, taken = new Set()) {
  const free = units.filter((u) => !taken.has(u.id) && !u.marketplace && !u.vesta && !u.comingSoon && matchKey(u));
  const dryers = free.filter((u) => kindOf(u) === 'dryer');
  const used = new Set();
  const out = [];
  for (const washer of free.filter((u) => kindOf(u) === 'washer')) {
    const dryer = dryers
      .filter((d) => !used.has(d.id) && matchKey(d) === matchKey(washer))
      .sort((a, b) => Math.abs(a.price - washer.price) - Math.abs(b.price - washer.price) || String(a.id).localeCompare(String(b.id)))[0];
    if (!dryer) continue;
    used.add(dryer.id);
    out.push({ washer, dryer });
  }
  return out;
}

// The set price, or null where the two are already at their minimum and there is no discount left to give.
export function setPrice(washer, dryer) {
  const a = minimumFor(washer), b = minimumFor(dryer);
  if (!a || !b) return { price: null, why: 'no retail price on record' };
  const sum = round2(washer.price + dryer.price);
  const minimum = round2(a.public + b.public);
  const price = round2(Math.max(sum * (1 - SET_OFF), minimum));
  if (price > sum - 1) return { price: null, why: `the two come to ${money(sum)}, and the minimum for the pair is ${money(minimum)}` };
  return { price };
}

const COLOURS = /\b(black steel|black stainless|graphite steel|graphite|white|navy|titanium|champagne|silver|black)\b/i;
export function setWords(washer, dryer) {
  const make = String(washer.make || '').trim();
  const colour = (COLOURS.exec(washer.title || '') || COLOURS.exec(dryer.title || ''))?.[1];
  const nice = colour ? colour.replace(/\b\w/g, (c) => c.toUpperCase()) : '';
  return {
    title: `${make}${nice ? ` ${nice}` : ''} Washer & Dryer Set`,
    blurb: `Matching ${make} washer (${washer.model}) and dryer (${dryer.model}).`
  };
}

// Lists every new matching pair. dry: says what it would list and writes nothing.
export async function makeLaundrySets({ dry = false } = {}) {
  const out = { made: [], waiting: [], listed: 0 };
  if (!hasDb()) return out;
  const { getAvailable } = await import('./inventory');
  const { decorate } = await import('./pricing');
  const { listBundles, saveBundle } = await import('./bundles');
  const { getSetting, setSetting } = await import('./settings');
  const units = await decorate((await getAvailable()).filter((u) => !u.comingSoon && !u.marketplace && !u.vesta), null);
  const here = new Set(units.map((u) => u.id));
  // A set whose other half has sold no longer holds this one back.
  const live = (await listBundles()).filter((b) => b.skus.every((s) => here.has(s)));
  out.listed = live.filter((b) => b.active && b.skus.some((s) => kindOf(units.find((u) => u.id === s)) === 'washer')).length;
  const taken = new Set(live.flatMap((b) => b.skus));
  // A pair listed once is never listed again, so one the owner deletes stays deleted.
  const before = await getSetting(MADE_KEY, []);
  const done = new Set(Array.isArray(before) ? before : []);
  for (const { washer, dryer } of findPairs(units, taken)) {
    const key = `${washer.id}|${dryer.id}`;
    if (done.has(key)) continue;
    const words = setWords(washer, dryer);
    const { price, why } = setPrice(washer, dryer);
    const row = { title: words.title, skus: [washer.id, dryer.id], models: `${washer.model} + ${dryer.model}` };
    if (!price) { out.waiting.push({ ...row, why }); continue; }
    if (!dry) {
      try { await saveBundle({ ...words, price, skus: row.skus }, 'Manager'); }
      catch (e) { out.waiting.push({ ...row, why: e.message }); continue; }
      done.add(key);
      await setSetting(MADE_KEY, [...done]);
      try {
        const { logAction } = await import('./manager-actions');
        await logAction({ kind: 'laundry_set', summary: `Listed a new washer and dryer set: ${words.title} (${row.models}) at ${money(price)}`, detail: { ...row, price }, dedupeKey: `laundry_set:${key}` });
      } catch (e) { console.error('laundry set not logged', e?.message || e); }
    }
    out.made.push({ ...row, price });
  }
  return out;
}
