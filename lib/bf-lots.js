// The Black Friday slideshow: EVERY unit that still carries the Black Friday banner, one slide per model (owner,
// 2026-11-28: "everything we have left on sale needs to be on that slide show"). A model that sells out keeps its
// slide with a SOLD OUT stamp until the sale ends.
//
// Pure, tested without a database. The impure half (settings + inventory) is lib/bf-lots-load.js.
//
// A LOT is the remembered snapshot of one model that has been on the slideshow. A sold unit is no longer in the live
// catalogue, so the snapshot is the only honest thing to draw it from. A live model is always drawn from the live
// catalogue; its snapshot follows it, so the SOLD OUT slide shows the last price it was offered at.
import { isBfDeal } from './bf-hero';
import { groupByModel, isVestaUnit, modelKey } from './group-units';
import { shortName } from './short-name';

// What is "left on sale": our own units, banner on, in the building (a coming-soon unit is not).
export const onSlides = (u) => isBfDeal(u) && !u.vendor && !isVestaUnit(u) && !u.comingSoon;

const keyOf = (x) => (String(x?.model || '').trim() ? modelKey(x) : String(x?.sku || x?.id || '').toLowerCase());

// Lots are saved for EVERYBODY, so they are priced at the PUBLIC price whoever happens to render first. A signed-in
// member's units carry their wholesale price in `price`; saving that would show it on a SOLD slide.
const atPublicPrice = (u) => ({ ...u, price: u.clientPrice ?? u.price });

const snapshot = ({ rep: u, minPrice }) => ({
  sku: u.id, make: u.make || '', model: u.model || '', title: u.title || `${u.make || ''} ${u.model || ''}`.trim(),
  category: u.category || '', condition: u.condition || '', image: u.image || '', price: minPrice, compareAt: u.compareAt
});

// The saved lots brought up to date with the live catalogue. Returns the SAME array when nothing changed (no write).
export function mergeLots(lots = [], liveUnits = []) {
  const now = new Map(groupByModel(liveUnits.map(atPublicPrice).filter(onSlides)).map((g) => [keyOf(g.rep), snapshot(g)]));
  let changed = false;
  const next = (lots || []).map((lot) => {
    const fresh = now.get(keyOf(lot));
    now.delete(keyOf(lot));
    if (!fresh || JSON.stringify(fresh) === JSON.stringify(lot)) return lot;
    changed = true;
    return fresh;
  });
  if (!changed && !now.size) return lots;
  return [...next, ...now.values()];
}

// A row with no brand sometimes carries the brand as its whole title ("Miele"). One plain word only, never a guess.
const brandOf = (x) => x.make || (/^[A-Za-z\u00C0-\u00FF&-]+$/.test(String(x.title || '')) ? x.title : '');

const off = (price, was) => (was > price && price > 0 ? Math.round((1 - price / was) * 100) : 0);
const saving = (s) => Math.max(0, (s.was || 0) - (s.price || 0));

// Lots + the live catalogue -> slides, biggest dollar saving first.
//  - units of the model still on sale -> live slide on the cheapest, with how many are left
//  - the remembered unit is still for sale but lost its banner -> dropped (off the sale, not sold)
//  - otherwise -> a SOLD slide drawn from the snapshot
export function lotsToSlides(lots = [], liveUnits = []) {
  const groups = new Map(groupByModel(liveUnits.filter(onSlides)).map((g) => [keyOf(g.rep), g]));
  const stillListed = new Set(liveUnits.map((u) => u.id));
  const slides = (lots || []).flatMap((lot) => {
    const g = groups.get(keyOf(lot));
    if (g) {
      const u = g.rep;
      const was = u.compareAt || lot.compareAt;
      return [{
        sold: false, id: u.id, make: brandOf(u), name: shortName(u), title: u.title || `${u.make} ${u.model}`.trim(),
        condition: u.condition || '', image: u.image || lot.image, price: u.price, was, pct: off(u.price, was), left: g.count
      }];
    }
    if (stillListed.has(lot.sku)) return [];
    return [{
      sold: true, id: lot.sku, make: brandOf(lot), name: shortName(lot), title: lot.title, condition: lot.condition,
      image: lot.image, price: lot.price, was: lot.compareAt, pct: off(lot.price, lot.compareAt), left: 0
    }];
  });
  return slides.sort((a, b) => saving(b) - saving(a)).map((s, i) => ({ ...s, n: i + 1 }));
}

// Slide to open on: the first one still for sale (a hero that opens on SOLD wastes the first impression).
export const firstLive = (slides = []) => Math.max(0, slides.findIndex((s) => !s.sold));
