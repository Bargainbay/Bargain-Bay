import { productPath, WARRANTY_SUMMARY } from '../../../lib/constants';
// Google Merchant Center product feed (RSS 2.0 + Google Shopping namespace).
// Connect in Merchant Center: Products → Feeds → Scheduled fetch →
//   <SITE_URL>/api/merchant-feed  (daily). See README "Google Merchant Center".
import { getAvailable } from '../../../lib/inventory';
import { leadSentence, conditionCopy, withWarranty, warrantyPhrase, listedWarrantyMonths } from '../../../lib/specs';
import { specFor, sizeLine, dimensions, productName } from '../../../lib/model-specs';
import { googleCategoryId } from '../../../lib/google-category';
import { decorate } from '../../../lib/pricing';
import { modelGallery } from '../../../lib/images';
import { SITE_URL } from '../../../lib/site';
import { feedShippingWeightKg } from '../../../lib/shipping';
import { partnerOf } from '../../../lib/set-only';
import { availableSets } from '../../../lib/google-sets';
import { vestaUnits } from '../../../lib/vesta';

export const dynamic = 'force-dynamic';

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

function gCondition(condition) {
  const map = {
    'New in Box': 'new',
    'New Open Box': 'new',
    'New Scratch & Dent': 'new',
    'Scratch & Dent': 'new',
    'Like New': 'refurbished',
    'Refurbished': 'refurbished',
    'Used': 'used',
    'Tested & Working': 'used',
    'Haul-away': 'used',
  };
  return map[condition] || 'used';
}

function absoluteImage(img) {
  if (!img) return null;
  if (img.endsWith('.svg')) return null; // Google rejects placeholder art
  return img.startsWith('http') ? img : `${SITE_URL}${img}`;
}

function describe(u, spec) {
  const size = sizeLine(spec);
  return [
    spec?.summary || leadSentence(u),
    spec?.features?.length ? `Features: ${spec.features.join('; ')}.` : '',
    size ? `Size: ${size}.` : '',
    spec?.capacity ? `Capacity: ${spec.capacity}.` : '',
    withWarranty(conditionCopy(u.condition), listedWarrantyMonths(u)),
    `Condition: ${u.condition}, ${warrantyPhrase(listedWarrantyMonths(u))}. Pickup in Pickering; delivery in Scarborough and the GTA.`
  ].filter(Boolean).join(' ').slice(0, 4900);
}

function item(u, img) {
  const spec = specFor(u);
  const extra = [...modelGallery(u), ...(u.photos || []), ...(u.rsopsPhotos || [])]
    .map((p) => absoluteImage(p?.url)).filter((x) => x && x !== img);
  const size = Object.fromEntries(dimensions(spec).map((d) => [d.label, d.inches]));
  const name = productName(u);
  const details = [
    ['Type', spec?.configuration], ['Capacity', spec?.capacity], ['Fuel', spec?.fuel], ['Finish', spec?.finish],
    ['Size', sizeLine(spec)]
  ].filter(([, v]) => v);
  const lines = [
    `<g:id>${esc(u.id)}</g:id>`,
    `<title>${esc(`${name.slice(0, 150 - u.condition.length - 3)} (${u.condition})`)}</title>`,
    `<description>${esc(describe(u, spec))}</description>`,
    `<link>${esc(`${SITE_URL}${productPath(u)}`)}</link>`,
    `<g:image_link>${esc(img)}</g:image_link>`,
    ...[...new Set(extra)].slice(0, 10).map((x) => `<g:additional_image_link>${esc(x)}</g:additional_image_link>`),
    `<g:price>${Number(u.price).toFixed(2)} CAD</g:price>`,
    `<g:shipping_weight>${feedShippingWeightKg(u)} kg</g:shipping_weight>`,
    // Google calls depth "length".
    size.Depth ? `<g:product_length>${size.Depth} in</g:product_length>` : '',
    size.Width ? `<g:product_width>${size.Width} in</g:product_width>` : '',
    size.Height ? `<g:product_height>${size.Height} in</g:product_height>` : '',
    '<g:availability>in_stock</g:availability>',
    `<g:condition>${gCondition(u.condition)}</g:condition>`,
    u.make ? `<g:brand>${esc(u.make)}</g:brand>` : '',
    u.model ? `<g:mpn>${esc(u.model)}</g:mpn>` : '',
    `<g:identifier_exists>${u.make && u.model ? 'yes' : 'no'}</g:identifier_exists>`,
    `<g:google_product_category>${googleCategoryId(u.category)}</g:google_product_category>`,
    `<g:product_type>${esc(`Appliances > ${u.category}`)}</g:product_type>`,
    ...(spec?.features || []).slice(0, 10).map((x) => `<g:product_highlight>${esc(String(x).slice(0, 150))}</g:product_highlight>`),
    ...details.map(([n, v]) => `<g:product_detail><g:attribute_name>${n}</g:attribute_name><g:attribute_value>${esc(v)}</g:attribute_value></g:product_detail>`)
  ].filter(Boolean);
  return `    <item>\n      ${lines.join('\n      ')}\n    </item>`;
}

// One entry for a locked pair. Its price is what the listed unit's page states in its structured data.
function setItem({ a, b, title, price }) {
  const img = absoluteImage(a.image);
  if (!img) return null;
  const second = absoluteImage(b.image);
  const lines = [
    `<g:id>${esc(a.id)}</g:id>`,
    `<title>${esc(`${title} (${a.condition})`.slice(0, 150))}</title>`,
    `<description>${esc(`Sold together as a set: the price is for both machines. ${a.make} ${a.model} and ${b.make} ${b.model}, ${a.condition}. ${warrantyPhrase(listedWarrantyMonths(a))}. Pickup in Pickering; delivery in Scarborough and the GTA.`)}</description>`,
    `<link>${esc(`${SITE_URL}${productPath(a)}`)}</link>`,
    `<g:image_link>${esc(img)}</g:image_link>`,
    second ? `<g:additional_image_link>${esc(second)}</g:additional_image_link>` : '',
    `<g:price>${price.toFixed(2)} CAD</g:price>`,
    `<g:shipping_weight>${feedShippingWeightKg(a) + feedShippingWeightKg(b)} kg</g:shipping_weight>`,
    '<g:availability>in_stock</g:availability>',
    `<g:condition>${gCondition(a.condition)}</g:condition>`,
    a.make ? `<g:brand>${esc(a.make)}</g:brand>` : '',
    '<g:identifier_exists>no</g:identifier_exists>',
    '<g:is_bundle>yes</g:is_bundle>',
    `<g:google_product_category>${googleCategoryId(a.category)}</g:google_product_category>`,
    '<g:product_type>Appliances &gt; Washer &amp; Dryer Set</g:product_type>'
  ].filter(Boolean);
  return `    <item>\n      ${lines.join('\n      ')}\n    </item>`;
}

// Vesta's range, same rows as the Meta feed: only what can be bought here (ordering on, in stock) and pictured.
function vestaItem(u) {
  const [img, ...more] = u.vestaImages;
  const category = ['Massage Chair', 'Small Appliance'].includes(u.category) ? '' : googleCategoryId(u.category);
  const lines = [
    `<g:id>${esc(u.id)}</g:id>`,
    `<title>${esc((/^vesta\b/i.test(u.title) ? u.title : `Vesta ${u.title}`).slice(0, 150))}</title>`,
    `<description>${esc((u.vestaDescription || u.title).slice(0, 4900))}</description>`,
    `<link>${esc(`${SITE_URL}${productPath(u)}`)}</link>`,
    `<g:image_link>${esc(img)}</g:image_link>`,
    ...more.slice(0, 10).map((x) => `<g:additional_image_link>${esc(x)}</g:additional_image_link>`),
    `<g:price>${Number(u.price).toFixed(2)} CAD</g:price>`,
    `<g:shipping_weight>${feedShippingWeightKg(u)} kg</g:shipping_weight>`,
    '<g:availability>in_stock</g:availability>',
    '<g:condition>new</g:condition>',
    '<g:brand>Vesta</g:brand>',
    // Not standing in our warehouse, so it is never in the local inventory feed: keep it out of
    // the in-store listings, or Google blocks each one for "missing local inventory data".
    '<g:excluded_destination>Local_inventory_ads</g:excluded_destination>',
    '<g:excluded_destination>Free_local_listings</g:excluded_destination>',
    '<g:identifier_exists>no</g:identifier_exists>',
    category ? `<g:google_product_category>${category}</g:google_product_category>` : '',
    `<g:product_type>${esc(`Appliances > ${u.category}`)}</g:product_type>`
  ].filter(Boolean);
  return `    <item>\n      ${lines.join('\n      ')}\n    </item>`;
}

export async function GET() {
  // The PUBLIC price the product page shows (clearance, floors, promos): Google drops a product
  // whose feed price differs from its page.
  const available = await getAvailable();
  const units = await decorate(available.filter((u) => !u.comingSoon && !partnerOf(u.id)), null); // not here yet, not advertised

  const items = [
    ...units
      .map((u) => ({ u, img: absoluteImage(u.image) }))
      .filter(({ img }) => img) // skip units that only have SVG placeholders
      .map(({ u, img }) => item(u, img)),
    ...(await availableSets(available)).map(setItem).filter(Boolean),
    ...(await vestaUnits()).filter((u) => u.orderable && u.vestaImages.length).map(vestaItem)
  ].join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>Bargain Bay — Liquidation Appliances</title>
    <link>${esc(SITE_URL)}</link>
    <description>Tested &amp; working name-brand appliances with a ${WARRANTY_SUMMARY}. Pickering, Scarborough &amp; the GTA.</description>
${items}
  </channel>
</rss>
`;

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      // Serve repeats from Vercel's edge cache (Google fetches this ~daily), so a
      // public URL can't be looped to force full-catalog DB scans on every hit.
      'Cache-Control': 's-maxage=3600, stale-while-revalidate=86400'
    }
  });
}
