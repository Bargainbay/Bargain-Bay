import { productPath, charmPrice } from '../../lib/constants';
// app/feed/route.js — Meta product feed at /feed (CSV).
// Point Commerce Manager at https://<your-domain>/feed as a SCHEDULED feed.
// Reuses the SAME data the storefront renders: catalog + clearance markdowns,
// availability from reservations, images from lib/images. The `id` here equals
// the pixel content_ids, so dynamic / Advantage+ catalog ads line up.
import { getAll } from '../../lib/inventory';
import { decorate as decorateClearance } from '../../lib/clearance';
import { consignmentFloors } from '../../lib/consignment';
import { unavailableSkus } from '../../lib/reservations';
import { hasRealImage, imageFor } from '../../lib/images';
import { seoDescription, warrantyPhrase, listedWarrantyMonths } from '../../lib/specs';
import { specFor } from '../../lib/model-specs';
import { feedTitle } from '../../lib/feed-title';
import { SITE_URL } from '../../lib/site';
import { partnerOf, SET_LISTINGS } from '../../lib/set-only';
import { setFigures } from '../../lib/set-listing';
import { resolvePrices } from '../../lib/pricing';
import { minimumFor, fixedPriceFor } from '../../lib/price-minimums';
import { bestBundleDiscount } from '../../lib/bundles';
import { vestaUnits } from '../../lib/vesta';
import { setAsideSkus } from '../../lib/rep-holds';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const runtime = 'nodejs';

// Meta condition is coarse (new|refurbished|used). Open-box / scratch&dent are
// functionally new with cosmetic notes -> "new"; adjust here if you prefer.
const CONDITION_MAP = {
  'New in Box': 'new',
  'New Open Box': 'new',
  'New Scratch & Dent': 'new',
  'Scratch & Dent': 'new',
  'Like New': 'refurbished', // pre-owned: never advertised as new
  'Refurbished': 'refurbished',
  'Used': 'used',
  'Tested & Working': 'used',
};

const COLUMNS = [
  'id', 'title', 'description', 'availability', 'condition',
  'price', 'sale_price', 'link', 'image_link', 'brand',
  'product_type', 'google_product_category', 'additional_image_link',
];
const GPC_APPLIANCES = '604'; // Home & Garden > Household Appliances

const esc = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const fmt = (n) => `${Number(n).toFixed(2)} CAD`;
const absImage = (u) => { const img = imageFor(u); return img && img.startsWith('http') ? img : `${SITE_URL}${img}`; };

// Vesta's range, but only what a shopper can actually buy here: orderable (VESTA_ORDERING=1 and in stock at Vesta)
// and pictured. Switch ordering off and these rows leave the catalogue by themselves. Vesta sets the price.
async function vestaRows() {
  return (await vestaUnits())
    .filter((u) => u.orderable && u.vestaImages.length)
    .map((u) => {
      const regular = u.compareAt > u.price ? u.compareAt : u.price;
      return {
        id: u.id,
        title: (/^vesta\b/i.test(u.title) ? u.title : `Vesta ${u.title}`).slice(0, 150),
        description: (u.vestaDescription || u.title).slice(0, 5000),
        availability: 'in stock',
        condition: 'new',
        price: fmt(regular),
        sale_price: u.price < regular ? fmt(u.price) : '',
        link: `${SITE_URL}${productPath(u)}`,
        image_link: u.vestaImages[0],
        brand: 'Vesta',
        product_type: u.category || '',
        google_product_category: ['Massage Chair', 'Small Appliance'].includes(u.category) ? '' : GPC_APPLIANCES,
        additional_image_link: u.vestaImages.slice(1, 11).join(','),
      };
    });
}

// Pairs sold only as a set get ONE row, priced for both, pictured with both. No row once either has left.
async function setRows(all, blocked, setAside) {
  const byId = new Map(all.map((u) => [u.id, u]));
  const out = [];
  for (const [sku, listing] of Object.entries(SET_LISTINGS)) {
    const a = byId.get(sku);
    const b = byId.get(partnerOf(sku));
    if (!a || !b || a.active === false || b.active === false || a.comingSoon || b.comingSoon) continue;
    if (setAside.has(a.id) || setAside.has(b.id) || !hasRealImage(a) || !hasRealImage(b)) continue;
    const priced = await resolvePrices([a, b], null);
    const pkg = await bestBundleDiscount([a, b], priced);
    const { current, regular } = setFigures(a, b, priced, pkg?.discount);
    out.push({
      id: a.id,
      title: listing.title,
      description: `Sold together as a set: the price is for both machines. ${a.make} ${a.model} washer and ${b.make} ${b.model} dryer, ${a.condition}. Tested & working, ${warrantyPhrase(listedWarrantyMonths(a))}.`,
      availability: blocked.has(a.id) || blocked.has(b.id) ? 'out of stock' : 'in stock',
      condition: CONDITION_MAP[a.condition] || 'used',
      price: fmt(regular),
      sale_price: current < regular ? fmt(current) : '',
      link: `${SITE_URL}${productPath(a)}`,
      image_link: absImage(a),
      brand: a.make || 'Bargain Bay',
      product_type: 'Washer & Dryer Set',
      google_product_category: GPC_APPLIANCES,
      additional_image_link: absImage(b),
    });
  }
  return out;
}

export async function GET() {
  const all = await getAll();
  const cleared = await decorateClearance(all); // clearance markdowns applied
  // A vendor drop-off is held to the same cost + 20% floor as at checkout. This
  // feed used to skip it, so an ad could show a consigned unit at a price the
  // site then refused to charge. (The vendor uplift is in u.price already.)
  // Soft-fails to "nothing is consigned", like every other read of that table.
  const floors = await consignmentFloors(cleared.map((u) => u.id));
  const units = cleared.map((u) => {
    // ...and washers, dishwashers and electric stoves to their minimum share of retail.
    const info = floors.get(u.id);
    const fixed = fixedPriceFor(u);
    if (fixed) return { ...u, price: Math.max(fixed, info?.floor || 0) };
    const floor = Math.max(info?.floor || 0, minimumFor(u)?.public || 0);
    if (!info && !(floor > u.price)) return u;
    return { ...u, price: charmPrice(Math.max(u.price, floor), floor) };
  });
  const blocked = await unavailableSkus();          // sold / reserved units
  const setAside = await setAsideSkus();            // long admin holds (giveaway prizes)

  const rows = units
    .filter((u) => hasRealImage(u)) // Meta rejects placeholder SVG art
    .filter((u) => !u.comingSoon)    // never advertise stock that has not arrived
    .filter((u) => !partnerOf(u.id)) // set-only: its own price is not one anybody can pay
    .filter((u) => !setAside.has(u.id)) // set aside for weeks: Meta flags a long "out of stock" as a product issue
    .map((u) => {
      const current = u.price; // public, clearance-aware price
      const regular = u.compareAt && u.compareAt > current ? u.compareAt : current;
      const onSale = current < regular;
      const img = imageFor(u);
      const imageAbs = img && img.startsWith('http') ? img : `${SITE_URL}${img}`;
      return {
        id: u.id,
        title: feedTitle(u, specFor(u)),
        description: (seoDescription(u) ||
          `${u.make} ${u.model} ${u.category} — ${u.condition}. Tested & working, ${warrantyPhrase(listedWarrantyMonths(u))}.`).slice(0, 5000),
        availability: blocked.has(u.id) ? 'out of stock' : 'in stock',
        condition: CONDITION_MAP[u.condition] || 'used',
        price: fmt(regular),
        sale_price: onSale ? fmt(current) : '',
        link: `${SITE_URL}${productPath(u)}`,
        image_link: imageAbs,
        brand: u.make || 'Bargain Bay',
        product_type: u.category || '',
        google_product_category: GPC_APPLIANCES,
      };
    });

  rows.push(...await setRows(all, blocked, setAside));
  rows.push(...await vestaRows());

  const csv = [COLUMNS.join(','), ...rows.map((r) => COLUMNS.map((c) => esc(r[c])).join(','))].join('\n');
  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'inline; filename="bargain-bay-meta-feed.csv"',
      'Cache-Control': 'no-store',
    },
  });
}
