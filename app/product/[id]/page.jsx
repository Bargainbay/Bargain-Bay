import { modelUrl, productPath, urlModel, publicSku } from '../../../lib/constants';
import { cache } from 'react';
import { notFound, permanentRedirect } from 'next/navigation';
import { getById, getSiblings, getAvailable, getCatalogueHistory } from '../../../lib/inventory';
import { decorateOne, decorate, resolvePrices } from '../../../lib/pricing';
import { bestBundleDiscount } from '../../../lib/bundles';
import { modelGallery } from '../../../lib/images';
import { openToOffers, offerScope, ownOfferSkus } from '../../../lib/member-offers';
import { getSession } from '../../../lib/auth';
import { isUnavailable } from '../../../lib/reservations';
import { conditionCopy, leadSentence, specRows, seoDescription, warrantyPhrase, withWarranty } from '../../../lib/specs';
import { specFor, dimensions, productName } from '../../../lib/model-specs';
import { SALES_PHONE_TEL, SALES_PHONE } from '../../../lib/constants';
import { marketplaceConditionCopy } from '../../../lib/marketplace-storefront';
import { VESTA_HOST } from '../../../lib/vesta';
import { SITE_URL, jsonLd } from '../../../lib/site';
import { brandPath, modelPath } from '../../../lib/seo-pages';
import { returnPolicySchema } from '../../../lib/return-schema';
import { schemaName, shippingSchema } from '../../../lib/product-schema';
import { loadZoneOverrides } from '../../../lib/delivery-fee';
import ProductBuyPanel from '../../../components/ProductBuyPanel';
import PedestalOffer from '../../../components/PedestalOffer';
import PixelView from '../../../components/PixelView';
import { productPageTitle } from '../../../lib/seo-title';
import StockAlertForm from '../../../components/StockAlertForm';
import { unitWidth } from '../../../lib/widths-server';
import { collectionFilter } from '../../../lib/constants';
import { ALERT_COLLECTIONS } from '../../../lib/stock-alert-rules';
import { partnerOf, SET_LISTINGS } from '../../../lib/set-only';

export const dynamic = 'force-dynamic';

const CONDITION_SCHEMA = {
  // Matches the condition the Google feed states: Google rejects a listing whose page disagrees.
  'New in Box': 'https://schema.org/NewCondition',
  'New Open Box': 'https://schema.org/NewCondition',
  'New Scratch & Dent': 'https://schema.org/NewCondition',
  'Scratch & Dent': 'https://schema.org/NewCondition',
  'Like New': 'https://schema.org/RefurbishedCondition',
  'Refurbished': 'https://schema.org/RefurbishedCondition'
};

// The units sharing a model's address, in the order the plain address picks from.
async function onSaleAt(slug, session) {
  const k = slug.toLowerCase();
  const units = (await getAvailable({ marketplace: true })).filter((x) => urlModel(x).toLowerCase() === k);
  return (await decorate(units, session)).sort((a, b) => a.price - b.price || String(a.id).localeCompare(String(b.id)));
}

// What an address names: a model (with ?unit= picking one of them), or an old SKU link.
const resolve = cache(async (param, wanted) => {
  const direct = await getById(param, { marketplace: true });
  if (direct) {
    const slug = urlModel(direct);
    return slug && slug.toLowerCase() !== param.toLowerCase() ? { unit: direct, moved: true } : { unit: direct };
  }
  const k = param.toLowerCase();
  const here = (x) => x && urlModel(x).toLowerCase() === k;
  // The unit asked for still shows (as sold) after it has gone.
  if (wanted) {
    const u = await getById(wanted, { marketplace: true });
    if (here(u)) return { unit: u };
  }
  const [first] = await onSaleAt(param, await getSession());
  let id = first?.id;
  if (!id) {
    const history = await getCatalogueHistory();
    id = history.find(here)?.id;
    // The address of a spelling that now shares another model's page.
    const variant = !id && history.find((x) => x.pageModel && urlModel({ ...x, pageModel: '' }).toLowerCase() === k);
    if (variant) return { unit: await getById(variant.id, { marketplace: true }), moved: true };
  }
  return { unit: id ? await getById(id, { marketplace: true }) : null };
});

const one = (v) => (Array.isArray(v) ? v[0] : v) || '';

export async function generateMetadata({ params, searchParams }) {
  const { id } = await params;
  const { unit: u } = await resolve(decodeURIComponent(id), one((await searchParams)?.unit));
  if (!u) return { title: 'Not found' };
  // The public price, as the page and the feed show it.
  const shown = await decorateOne(u, null);
  const name = productName(shown);
  const title = productPageTitle({ name, make: u.make, category: u.category, model: u.model, condition: u.condition });
  const description = seoDescription(shown);
  const url = `${SITE_URL}${modelUrl(u)}`;
  return {
    // Absolute: the site-wide suffix is long enough to push the model off a search result.
    title: { absolute: title },
    description,
    alternates: { canonical: url },
    // Vesta's pages repeat Vesta's own catalogue, so they stay out of search. Links on them are still followed.
    ...(u.vesta ? { robots: { index: false, follow: true } } : {}),
    openGraph: { title, description, url, siteName: 'Bargain Bay', type: 'website', images: [u.image] },
    twitter: { card: 'summary_large_image', title, description, images: [u.image] }
  };
}

// Slim, serializable shape handed to the client buy panel — only the fields the
// picker needs, so we don't ship the whole spec blob to the browser.
const SOON_COPY = 'On its way to our warehouse. It is tested after it arrives, and its condition is confirmed then.';
const explain = (x) => (x.comingSoon
  ? SOON_COPY
  : x.vesta
  ? 'Brand new in the manufacturer’s box, sold and shipped from Vesta Kitchen’s range through Bargain Bay.'
  : x.marketplace
  ? marketplaceConditionCopy(x.condition, x.vendor?.name, x.refurbNotes)
  : conditionCopy(x.condition));

function forPanel(x, sold) {
  return {
    warrantyMonths: x.warrantyMonths,
    comingSoon: x.comingSoon || null,
    ...(x.vesta ? {
      vesta: true, vestaImages: x.vestaImages || [], inStock: !!x.inStock, orderable: !!x.orderable,
      warrantyMonths: x.warrantyMonths || 24
    } : {}),
    // A vendor's unit carries who sells it and what they promise; ours carries none of this.
    ...(x.marketplace ? {
      marketplace: true, vendor: x.vendor, lane: x.lane, warrantyMonths: x.warrantyMonths,
      orderable: !!x.orderable, vendorPhotos: x.vendorPhotos || []
    } : {}),
    id: x.id,
    make: x.make,
    model: x.model,
    pageModel: x.pageModel,
    category: x.category,
    title: x.vesta ? (x.title || `${x.make} ${x.model}`) : productName(x),
    condition: x.condition,
    explainer: withWarranty(explain(x), x.warrantyMonths),
    price: x.price,
    compareAt: x.compareAt || 0,
    clientPrice: x.clientPrice,
    onClearance: !!x.onClearance,
    bf: /black friday/i.test(x.clearanceNote || ''),
    isMemberPrice: !!x.isMemberPrice,
    offerAccepted: !!x.offerAccepted,
    priceBeforeOffer: x.priceBeforeOffer,
    image: x.image,
    stockPhotos: x.vesta ? [] : modelGallery(x),
    // The gallery lives in the buy panel, so the photos have to travel with the
    // unit — picking a different one of the same model has to swap its photos
    // along with its price and condition.
    photos: x.photos || [],
    rsopsPhotos: x.rsopsPhotos || [],
    video: x.video || null,
    sold: !!sold
  };
}

export default async function Product({ params, searchParams }) {
  const { id } = await params;
  const query = (await searchParams) || {};
  const { unit: base, moved } = await resolve(decodeURIComponent(id), one(query.unit));
  if (!base) return notFound();
  if (moved) {
    // Keep whatever else the link carried (ad tags, ?ref, ?rep).
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) for (const x of [].concat(v)) q.append(k, x);
    q.set('unit', publicSku(base.id));
    permanentRedirect(`${modelUrl(base)}?${q}`);
  }
  const session = await getSession();
  const u = await decorateOne(base, session);
  // An inactive unit has left the shop (sold off the tracker, or pulled) even when no
  // order or hold names it, so its page must not offer it. Checkout already refuses it.
  // A unit held for this viewer's own accepted offer is theirs to buy, not "sold".
  const mine = (await ownOfferSkus(await offerScope(session))).has(String(u.id).toUpperCase());
  const sold = base.active === false || (!mine && (await isUnavailable(u.id)));
  const siblings = await decorate(await getSiblings(u.make, u.model, u.id, 8, { marketplace: true }), session);

  // Every available unit of this model, cheapest first; the URL's unit is the
  // one preselected in the picker. Siblings come from getAvailable(), so they're
  // already in stock — only the URL unit can be sold/on-hold.
  const open = await openToOffers([u, ...siblings]);
  const units = [forPanel(u, sold), ...siblings.map((s) => forPanel(s, false))]
    .map((x) => ({ ...x, openToOffers: open.has(String(x.id).toUpperCase()) }))
    .sort((a, b) => a.price - b.price);

  const plainId = urlModel(u) ? (await onSaleAt(urlModel(u), session))[0]?.id : u.id;

  // Partners of any set-only unit on this page, priced for this viewer, only while still for sale.
  const partners = {};
  for (const x of units) {
    const sku = partnerOf(x.id);
    if (!sku) continue;
    const p = await getById(sku);
    if (!p || p.active === false || (await isUnavailable(sku))) continue;
    const d = await decorateOne(p, session);
    // What the pair really costs: a live package on /admin/bundles comes off at checkout, so quote it here too.
    const pair = [await getById(x.id), p].filter(Boolean);
    const pkg = pair.length === 2 ? await bestBundleDiscount(pair, await resolvePrices(pair, session)) : null;
    partners[sku] = { id: sku, price: d.price, name: productName(d), off: pkg?.discount || 0 };
  }

  const explainer = withWarranty(explain(u), u.warrantyMonths);
  const rows = specRows({ ...u, widthIn: unitWidth(u) });
  const alertKind = ALERT_COLLECTIONS.find((c) => collectionFilter(c.slug)(u))?.slug || '';
  const warrantyLabel = warrantyPhrase(u.warrantyMonths);
  const vendorName = u.vendor?.name;

  const spec = specFor(u);
  const size = dimensions(spec);
  const name = u.vesta ? (u.title || `${u.make} ${u.model}`) : productName(u);
  const url = `${SITE_URL}${productPath(u)}`;
  const inches = (label) => {
    const d = size.find((x) => x.label === label);
    return d ? { '@type': 'QuantitativeValue', value: d.inches, unitCode: 'INH' } : undefined;
  };
  const properties = [
    ['Type', spec?.configuration], ['Capacity', spec?.capacity], ['Fuel', spec?.fuel], ['Features', spec?.features?.join('; ')]
  ].filter(([, v]) => v).map(([n, value]) => ({ '@type': 'PropertyValue', name: n, value }));
  const gallery = u.vesta ? [] : [...modelGallery(u), ...(u.photos || []), ...(u.rsopsPhotos || [])].map((p) => p?.url).filter(Boolean);
  const absolute = (src) => (src.startsWith('http') ? src : `${SITE_URL}${src}`);

  const breadcrumbs = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [['Home', SITE_URL], ['Shop', `${SITE_URL}/shop`], [name, url]]
      .map(([n, item], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item }))
  };

  // Delivery is stated for our own units only, and not for one that has not arrived.
  const shipping = u.vendor || u.vesta || u.marketplace || u.comingSoon ? undefined : shippingSchema(await loadZoneOverrides());

  // The unit a locked pair is listed under states the pair's price, as the Google feed does.
  const mate = SET_LISTINGS[u.id] ? partners[partnerOf(u.id)] : null;
  const offerPrice = mate ? Number(u.price) + Number(mate.price) - Number(mate.off) : Number(u.price);

  const productSchema = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: schemaName(mate ? SET_LISTINGS[u.id].title : name),
    image: [u.image, ...gallery].filter(Boolean).slice(0, 10).map(absolute),
    description: `${spec?.summary || leadSentence(u)} ${seoDescription(u)}`,
    category: u.category,
    width: inches('Width'),
    height: inches('Height'),
    depth: inches('Depth'),
    color: spec?.finish,
    additionalProperty: properties.length ? properties : undefined,
    brand: { '@type': 'Brand', name: u.make },
    mpn: u.model,
    sku: publicSku(u.id),
    offers: {
      ...(u.vendor ? { seller: { '@type': 'Organization', name: u.vendor.name } } : {}),
      '@type': 'Offer',
      price: offerPrice.toFixed(2),
      priceCurrency: 'CAD',
      availability: sold || (u.vesta && !u.inStock) ? 'https://schema.org/OutOfStock' : u.comingSoon ? 'https://schema.org/PreOrder' : 'https://schema.org/InStock',
      itemCondition: CONDITION_SCHEMA[u.condition] || 'https://schema.org/UsedCondition',
      // Ours only: a seller's or Vesta's returns are not ours to state here.
      hasMerchantReturnPolicy: u.vendor || u.vesta || u.marketplace ? undefined : returnPolicySchema(u, SITE_URL),
      shippingDetails: shipping,
      url
    }
  };

  return (
    <div>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(productSchema) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(breadcrumbs) }} />
      <PixelView id={u.id} name={name} value={u.price} />

      <ProductBuyPanel units={units} initialId={u.id} plainId={plainId} partners={partners} />

      {!sold && !u.vesta && !u.marketplace && <PedestalOffer unit={u} session={session} />}

      {alertKind && !u.vesta && !u.marketplace && (
        <StockAlertForm collection={alertKind} title={sold ? 'This one is gone. Get told when another arrives' : 'Want a different one? Get told when more arrive'} />
      )}

      <div className="product-desc">
        {/* The photo grids that used to sit here — ours and RS Ops's — are now
            slides in the gallery at the top of the page (components/ProductGallery).
            Leaving them here as well would show every photograph twice and bury
            the spec table another screen down. */}
        <h2>{u.vesta ? 'About this product' : 'About this unit'}</h2>
        {!u.vesta && <p>{spec?.summary || leadSentence(u)}</p>}
        {u.vesta ? (
          <>
            {u.vestaDescription && <p style={{ whiteSpace: 'pre-line' }}>{u.vestaDescription}</p>}
            <p>
              This is a new {u.make} product from the Vesta Kitchen range, listed at Vesta&apos;s price. It is not
              from our warehouse stock. Vesta&apos;s manufacturer warranty applies.
            </p>
          </>
        ) : u.marketplace ? (
          <>
            {u.sellerDescription && <p style={{ whiteSpace: 'pre-line' }}>{u.sellerDescription}</p>}
            <p>
              This unit is sold by {vendorName} on the Bargain Bay marketplace. {vendorName} tested and described it and
              backs it with a {u.warrantyMonths || 12}-month warranty.
              {u.lane === 'C' ? ' The seller ships it to you.' : ' Bargain Bay arranges delivery to Pickering, Scarborough and the GTA.'}
            </p>
          </>
        ) : u.comingSoon ? (
          <p>
            This unit has not arrived yet. It will be tested by our technicians before it leaves the warehouse and is
            backed by a {warrantyLabel}. Free warehouse pickup, flat-fee local delivery, and freight options serve
            Pickering, Scarborough and the GTA.
          </p>
        ) : (
          <p>
            Like every appliance at Bargain Bay, it was put through a functional bench test by our
            technicians before listing and is backed by a {warrantyLabel}. Free warehouse pickup,
            flat-fee local delivery, and freight options serve Pickering, Scarborough and the GTA.
          </p>
        )}

        {spec?.features?.length > 0 && (
          <>
            <h2>Features</h2>
            <ul>{spec.features.map((x) => <li key={x}>{x}</li>)}</ul>
          </>
        )}

        {!u.vesta && (
          <>
            <h2>Size and dimensions</h2>
            {size.length > 0 ? (
              <>
                <table className="spec-table">
                  <tbody>
                    {size.map((d) => <tr key={d.label}><th>{d.label}</th><td>{d.inches} in ({d.cm} cm)</td></tr>)}
                  </tbody>
                </table>
                <p>
                  Manufacturer&apos;s overall size for this model. Measure your space and doorways, and leave the
                  clearance the installation guide asks for. Not sure it fits? Call or text{' '}
                  <a href={`tel:${SALES_PHONE_TEL}`}>{SALES_PHONE}</a>.
                </p>
              </>
            ) : (
              <p>
                Call or text <a href={`tel:${SALES_PHONE_TEL}`}>{SALES_PHONE}</a> and we&apos;ll measure this one for you.
              </p>
            )}
          </>
        )}

        {(modelPath(u) || brandPath(u.make)) && (
          <p>
            {modelPath(u) && <a href={modelPath(u)}>More about the {u.make} {u.model}</a>}
            {modelPath(u) && !u.vesta && ' · '}
            {!u.vesta && brandPath(u.make) && <a href={brandPath(u.make)}>All {u.make} appliances</a>}
          </p>
        )}

        <h2>Condition: {u.condition}</h2>
        <p>{explainer}</p>

        <h2>Specifications</h2>
        <table className="spec-table">
          <tbody>
            {u.vesta && <tr><th>Subcategory</th><td>{u.style || u.category}</td></tr>}
            {rows.map(([k, v]) => (
              <tr key={k}><th>{k}</th><td>{v}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
