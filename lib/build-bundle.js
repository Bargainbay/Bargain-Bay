// Server side of create-your-own packages (rules in lib/build-bundle-rules.js).
// The owner's rates live in the `settings` table; floors come from cost and stay here.
// Like a curated package, the saving reaches an order as a discount that competes
// with a typed code or promotion: the shopper gets the best ONE, never both.
import { hasDb } from './db';
import { getSettingStrict, setSetting } from './settings';
import { consignmentFloors } from './consignment';
import { minimumFor } from './price-minimums';
import { round2, productPath } from './constants';
import {
  DEFAULT_BUILD_RULES, cleanBuildRules, quoteBuild, missingKinds, rankPairs, kindOf, brandKey, KINDS, ROOMS
} from './build-bundle-rules';

export const BUILD_CODE_PREFIX = 'BUILD-';
const KEY = 'build_bundle';
const OFF = { ...DEFAULT_BUILD_RULES, enabled: false };

// A rate that can't be read is no discount: defaults must never override an owner who switched it off.
export async function getBuildRules() {
  if (!hasDb()) return OFF;
  try {
    return cleanBuildRules(await getSettingStrict(KEY, null));
  } catch (e) {
    console.error('build-package rules unavailable', e?.message || e);
    return OFF;
  }
}

export async function saveBuildRules(input) {
  if (!hasDb()) throw new Error('Database not configured.');
  const rules = cleanBuildRules(input);
  await setSetting(KEY, rules);
  return rules;
}

// A unit as the rules see it. `p` is its resolved price row (pricing.resolvePrices, or the decorated
// unit itself). Member prices, accepted offers, sellers' and Vesta units never earn a package saving.
function lineFor(u, p, floors, rules) {
  const cost = Number(u.cost) || 0;
  return {
    id: u.id, category: u.category, title: u.title, model: u.model, make: u.make,
    price: Number(p?.price ?? u.price) || 0,
    eligible: !u.marketplace && !u.vesta && !p?.isMemberPrice && !p?.offerAccepted
      && (rules.includeClearance || !p?.onClearance),
    // Never under cost, and never under the owner's minimum share of retail on laundry and stoves.
    floor: Math.max(floors.has(u.id) ? floors.get(u.id).floor : cost, minimumFor(u)?.public || 0)
  };
}

// The saving a real cart earns, or null. Same shape of call as bestBundleDiscount. Never throws.
export async function bestBuildDiscount(items, priced) {
  try {
    if (!items?.length) return null;
    const rules = await getBuildRules();
    if (!rules.enabled) return null;
    const floors = await consignmentFloors(items.map((u) => u.id));
    const q = quoteBuild(items.map((u) => lineFor(u, priced.get(u.id), floors, rules)), rules);
    if (!(q.discount > 0)) return null;
    return {
      discount: q.discount, pieces: q.pieces, code: `${BUILD_CODE_PREFIX}${q.pieces}`,
      label: `Build-your-own package (${q.pieces} pieces)`
    };
  } catch (e) {
    console.error('build-package pricing unavailable', e?.message || e);
    return null;
  }
}

// What the builder, the add-to-cart prompt and the cart show: the saving on what is picked, and what
// to add next with what each addition would do to it. `units` are DECORATED available units of our
// own stock; `costs` maps sku -> cost, because decorate() strips it.
export async function buildQuote(units, { skus = [], anchor = null, costs = new Map(), perKind = 3 } = {}) {
  const rules = await getBuildRules();
  const floors = await consignmentFloors(units.map((u) => u.id));
  const line = (u) => lineFor({ ...u, cost: costs.get(u.id) }, u, floors, rules);
  const byId = new Map(units.map((u) => [u.id, u]));
  const picked = [...new Set(skus)].map((s) => byId.get(s)).filter(Boolean);
  const pickedLines = picked.map(line);
  const quote = quoteBuild(pickedLines, rules);
  const anchorUnit = (anchor && byId.get(anchor)) || [...picked].reverse().find((u) => kindOf(u)) || null;
  const have = new Set(picked.map((u) => u.id));
  const suggestions = [];
  if (anchorUnit) {
    for (const kind of missingKinds(picked.length ? picked : [anchorUnit], anchorUnit)) {
      const pool = units.filter((u) => !have.has(u.id) && !u.marketplace && !u.vesta && !u.comingSoon && kindOf(u) === kind);
      const seen = new Set();
      const choices = [];
      for (const u of rankPairs(pool, anchorUnit)) {
        const model = `${u.make}|${u.model}|${u.price}`;
        if (seen.has(model)) continue;
        seen.add(model);
        const after = quoteBuild([...pickedLines, line(u)], rules);
        choices.push({
          id: u.id, title: u.title || `${u.make} ${u.model}`, make: u.make, condition: u.condition,
          price: Number(u.price) || 0, compareAt: Number(u.compareAt) || 0, image: u.image, href: productPath(u),
          sameBrand: !!brandKey(u.make) && brandKey(u.make) === brandKey(anchorUnit.make),
          extraSaving: round2(Math.max(0, after.discount - quote.discount)), totalSaving: after.discount
        });
        if (choices.length >= perKind) break;
      }
      if (choices.length) suggestions.push({ kind, label: KINDS[kind].label, units: choices });
    }
  }
  const room = KINDS[kindOf(anchorUnit)]?.room;
  return {
    rules: { enabled: rules.enabled, tiers: rules.tiers, brandPct: rules.brandPct },
    quote, suggestions, room: room ? ROOMS[room] : null,
    anchor: anchorUnit ? { id: anchorUnit.id, title: anchorUnit.title || `${anchorUnit.make} ${anchorUnit.model}`, make: anchorUnit.make } : null,
    memberPricing: picked.some((u) => u.isMemberPrice)
  };
}
