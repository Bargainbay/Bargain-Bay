// The same appliance typed two ways (YWFES3530RS / YWFES3530RS2) must be ONE product page and one
// card. Stricter than stock-match's modelsMatch: here a match changes what a shopper is shown, so
// only a revision ending counts. Imports only stock-match, which has none, so it runs anywhere.
import { normModel } from './stock-match';

const brand = (u) => String(u?.make || '').trim().toLowerCase();
const DIGITS = /^\d{1,2}$/;
const LETTER = /^[A-Z]$/;

// Returns (unit) => the model its page and card are filed under. `known` is every make/model we have
// ever listed, so a variant stays on the same page after the plain one sells.
export function modelFamilies(known = []) {
  const brands = new Map(); // brand -> normalised model -> spelling first seen
  for (const u of known) {
    const n = normModel(u?.model);
    if (!n) continue;
    if (!brands.has(brand(u))) brands.set(brand(u), new Map());
    const m = brands.get(brand(u));
    if (!m.has(n)) m.set(n, String(u.model).trim());
  }
  const canon = new Map(); // brand|normalised -> page model
  for (const [b, models] of brands) {
    const all = [...models.keys()];
    // One letter on the end is a revision, unless two different letters exist: then they are
    // probably colours (…W / …B) and must stay apart.
    const letters = (base) => all.filter((n) => n.length === base.length + 1 && n.startsWith(base) && LETTER.test(n.slice(-1)));
    const extends_ = (n, base) => {
      if (base.length < 7 || n.length <= base.length || !n.startsWith(base)) return false;
      const end = n.slice(base.length);
      if (DIGITS.test(end)) return /[A-Z]$/.test(base);
      return LETTER.test(end) && letters(base).length === 1;
    };
    const stems = new Map(); // revision digit with no plain model on file: RS1 and RS2
    for (const n of all) {
      const s = n.match(/^(.{6,}[A-Z])\d$/)?.[1];
      if (s && s.length >= 7) stems.set(s, [...(stems.get(s) || []), n]);
    }
    for (const n of all) {
      const base = all.filter((x) => extends_(n, x)).sort((x, y) => x.length - y.length)[0];
      const s = n.match(/^(.{6,}[A-Z])\d$/)?.[1];
      const sibs = !base && s && !models.has(s) ? stems.get(s) : null;
      const to = base || (sibs && sibs.length > 1 ? [...sibs].sort()[0] : n);
      canon.set(`${b}|${n}`, models.get(to));
    }
  }
  return (u) => canon.get(`${brand(u)}|${normModel(u?.model)}`) || String(u?.model || '').trim();
}

// Units with `pageModel` set wherever it differs from what was typed.
export function withPageModels(units = [], known = units) {
  const of = modelFamilies([...known, ...units]);
  return units.map((u) => {
    const m = String(u?.model || '').trim();
    const page = m ? of(u) : '';
    return page && page !== m ? { ...u, pageModel: page } : u;
  });
}

// Families holding more than one spelling, for the people who can fix the tracker.
export function modelVariants(units = []) {
  const of = modelFamilies(units);
  const map = new Map();
  for (const u of units) {
    const model = String(u?.model || '').trim();
    if (!model) continue;
    const key = `${brand(u)}|${of(u)}`;
    if (!map.has(key)) map.set(key, { make: u.make, model: of(u), spellings: new Map() });
    const s = map.get(key).spellings;
    s.set(model, [...(s.get(model) || []), u.sku || u.id]);
  }
  return [...map.values()]
    .filter((f) => f.spellings.size > 1)
    .map((f) => ({ make: f.make, model: f.model, spellings: [...f.spellings].map(([model, skus]) => ({ model, skus })) }));
}
