import { returnRulesApply } from './return-rules.js';
import { normalizeCategory } from './category.js';

// Shared constants — safe for both server and client components (no fs, no env).

// A number somebody has to dial off a screen or a sheet of paper, in a van.
// 4374888549 is not that. Anything that isn't ten digits is handed back
// untouched — a half-typed number is still the only number we have.
export const formatPhone = (v) => {
  const d = String(v || '').replace(/\D+/g, '');
  const ten = d.length > 10 ? d.slice(-10) : d;
  return ten.length === 10 ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : String(v || '');
};

// The same number, spelled one way, for matching rather than for display.
// `formatPhone` above is what a person reads; this is what a lookup compares.
//
// ONE DEFINITION, because there were already three: lib/consent's normPhone,
// lib/drivers' e164, and lib/sarah-threads' normalizePhone — each slightly
// different, and a fourth was about to be written for customer identity. Two
// spellings of one number is how a suppression list gets holes in it and how a
// customer becomes two customers.
//
// Identical in behaviour to lib/consent's original, which is the most careful
// of the three: ten digits are assumed North American, eleven starting with 1
// are already that, and anything else is kept as given rather than guessed at.
// What a CUSTOMER sees for a unit's SKU. The real SKU (tracker Item ID) is
// the key everywhere internally - reservations, tracker write-back, photos,
// RS Ops - and is NEVER changed. A haul-away lot's SKUs carry the lot name
// ("SS-Haulaways-020"), which a buyer should not read, so the word is shortened
// on every public surface: "SS-HA-020". getById accepts either spelling.
// Keep the regex in step with the SQL in lib/inventory.js getById.
export const publicSku = (sku) => String(sku ?? '').replace(/haul[-_ ]?aways?/i, 'HA');

// Product pages live at /product/<model number>. Identical units share that page;
// ?unit=<sku> says which one, and the page drops it again when it is the one the
// plain address would show anyway. Units with no usable model number (and Vesta's,
// whose "model" is a title) stay at /product/<sku>. Old SKU links redirect.
export const urlModel = (u) => {
  if (!u || typeof u !== 'object' || /^VS-\d+$/.test(String(u.id || ''))) return '';
  const m = String(u.pageModel || u.model || '').trim();
  if (m.length < 4 || m.length > 30 || !/\d/.test(m) || m.split(/\s+/).length > 2) return '';
  return m.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
};
const skuPath = (sku) => `/product/${encodeURIComponent(publicSku(sku))}`;
// The model's page: canonical address and sitemap.
export const modelUrl = (u) => (urlModel(u) ? `/product/${urlModel(u)}` : skuPath(u?.id));
// A link to ONE unit. Given only a SKU it returns the old form, which redirects.
export const productPath = (u) => {
  if (!u || typeof u !== 'object') return skuPath(u);
  return urlModel(u) ? `${modelUrl(u)}?unit=${encodeURIComponent(publicSku(u.id))}` : skuPath(u.id);
};
// For links a person reads: no ?unit unless the list holds another of that model.
export const linkIn = (units) => {
  const count = new Map();
  for (const u of units) { const k = urlModel(u).toLowerCase(); count.set(k, (count.get(k) || 0) + 1); }
  return (u) => (count.get(urlModel(u).toLowerCase()) > 1 ? productPath(u) : modelUrl(u));
};

export const phoneKey = (p) => {
  const digits = String(p || '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  return `+${digits}`;
};

// Every invoice the team raises carries a number we can ring (owner, 2026-12-31). Ten
// digits is a full North American number. No imports, so the forms use the same rule.
export const phoneProblem = (p) => (String(p || '').replace(/\D/g, '').length >= 10
  ? '' : 'Add the customer’s phone number, with area code. Every invoice needs one.');

// The same rule said to the customer, on website orders, offers and quote requests.
export const contactPhoneProblem = (p) => (phoneProblem(p)
  ? 'Please enter a phone number with area code, so we can reach you.' : '');

// Why a quote did not become a sale.
//
// A FIXED LIST, so the answers stay countable — same reasoning as LEAD_SOURCES
// and jobs.services. One reason spelled four ways is four buckets, and the
// whole point of asking is to be able to add them up.
//
// `no_answer` is deliberately separate from `changed_mind`: a customer who went
// quiet and one who said no are different failures, and only the first is
// something the shop can do anything about.
export const QUOTE_LOST_REASONS = {
  price: 'Too expensive',
  bought_elsewhere: 'Bought elsewhere',
  changed_mind: 'Changed their mind',
  no_answer: 'Never heard back',
  not_available: "We didn't have it",
  timing: 'Not buying yet',
  other: 'Something else'
};

export const isQuoteLostReason = (r) => Object.prototype.hasOwnProperty.call(QUOTE_LOST_REASONS, r);

// A supplier's name, folded to its identity.
//
// ONE DEFINITION, same reasoning as phoneKey. The rule is lib/stock-vendors'
// original: lowercased with punctuation and spacing removed, so "SecondShop",
// "Second Shop" and "secondshop " are one supplier. That module has grouped
// tracker rows this way all along; the supplier master had to agree with it
// exactly or the By vendor tab and the supplier list would disagree about how
// many suppliers there are.
export const supplierKey = (name) =>
  String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '') || null;

export const HST_RATE = 0.13;
// The standard delivery price (owner, 2026-11-30). Our own online deliveries are
// priced by distance (lib/delivery-zones.js, Zone A is the same $94.99).
export const DELIVERY_FEE = 94.99;

// Nothing dated before this is pulled into the books by an automatic feed. The
// shop only started running on this system in August 2026; everything earlier
// lives in whatever was being used at the time, and importing it would produce a
// P&L that is half one system and half another. Overridable per-install via the
// `ledger_start` setting — see getLedgerStart() in lib/finance.js.
export const LEDGER_START_DEFAULT = '2026-08-01';

// Every refund keeps a restocking fee (owner, 2026-11-27; /policies/returns publishes 20%). The
// refund screen applies it by default; only an admin can waive it (lib/return-rules.js).
export const RESTOCKING_FEE_PCT = 20;
export const MAX_RESTOCKING_FEE_PCT = 50;

// ---- Invoice / order line kinds -------------------------------------------
// A line was only ever 'unit' or 'service', and every test in the codebase read
// "is it a service?" with "unit" as the else. Two more kinds broke that, so the
// question is now asked the other way round: `isUnitLine` is the one that
// decides whether a line carries a SKU, a warranty, a cost, and stock movement.
//
//   unit     — a physical appliance. The only kind that moves inventory.
//   service  — Installation / Delivery / Haul away / Door Removal. A charge,
//              no stock. A haul-away is a service and NOT a trade-in: we are
//              paid to take the old appliance away and dispose of it, rather
//              than crediting the customer for it (see INVOICE_SERVICES).
//   discount — money off the sale. Always negative.
//   trade_in — the customer's old appliance, taken in part-exchange. Always
//              negative, and the ONLY kind the delivery team has to physically
//              collect and bring back, which is why it isn't just a discount.
export const LINE_KINDS = {
  unit: 'Unit',
  service: 'Service',
  discount: 'Discount',
  trade_in: 'Trade-in'
};
// Kinds that are money coming OFF the sale. Stored negative, so a line total is
// always just SUM(amount) and nothing downstream needs to know about signs.
export const CREDIT_KINDS = ['discount', 'trade_in'];
export const isUnitLine   = (kind) => !kind || kind === 'unit';
export const isCreditLine = (kind) => kind === 'discount' || kind === 'trade_in';
export const normalizeLineKind = (kind) => (LINE_KINDS[kind] ? kind : 'unit');

// The one-tap service lines on the invoice form and the invoice editor. It lived
// as a copy-pasted array in both, which is the same way those two screens drifted
// before `InvoiceLines` was pulled out of them — so a service added to one was
// missing from the other, and reps found it on the new-invoice screen and not
// when they came back to correct the sale.
//
// A HAUL-AWAY IS NOT A TRADE-IN, and the difference is which way the money goes:
// the customer PAYS us to take their old machine away (a positive service line),
// where a trade-in is a credit against the sale. Both put something on the van
// going back, which is why `jobFromOrder` tags the dispatch job for either.
export const INVOICE_SERVICES = ['Installation', 'Delivery', 'Haul away', 'Door Removal', 'Handrail Removal'];

// Extended warranty is a plain service line whose TEXT carries the term, so it
// needs no new kind, column or migration and reopens exactly as typed.
export const EXTENDED_WARRANTY_YEARS = [2, 3, 4];
export const extendedWarrantyText = (years) => `Extended warranty - ${years} year`;
export const extendedWarrantyYears = (kind, text) => {
  if (kind !== 'service') return null;
  const m = /^extended warranty\s*[-\u2013]\s*(\d)\s*year/i.exec(String(text || '').trim());
  return m ? Number(m[1]) : null;
};

// Does this line read as a haul-away? Matched on the text because a haul-away is
// an ordinary service line with no kind of its own — one of INVOICE_SERVICES, or
// whatever the rep typed ("haul away old fridge", "haulaway"). Used to tag the
// dispatch job so the crew knows to make room on the truck.
export const isHaulAwayLine = (kind, text) =>
  kind === 'service' && /haul[\s-]?away|haulaway/i.test(String(text || ''));

// Installation and door removal are ordinary service lines too, read the same
// way: the crew has to know BEFORE they load (an install needs the fittings and
// the time, a door removal needs the tools). One of INVOICE_SERVICES or whatever
// the rep typed ("install dishwasher", "installation").
export const isInstallLine = (kind, text) =>
  kind === 'service' && /\binstall/i.test(String(text || ''));
export const isDoorRemovalLine = (kind, text) =>
  kind === 'service' && /(door|hand[\s-]?rail)[\s-]?removal|remove (the )?(door|hand[\s-]?rail)/i.test(String(text || ''));

// ---- Credit card fee -------------------------------------------------------
// Added by staff, by hand, after checking the card is CREDIT (never debit or
// prepaid). A service line, so HST follows it like any other and a full refund
// gives it back. It is NOT delivery or service income: the queries that read
// service lines as delivery billing leave it out.
export const CARD_FEE_PCT = 2.4;
export const CARD_FEE_LINE = `Credit card fee (${CARD_FEE_PCT}%)`;
export const isCardFeeLine = (kind, text) => kind === 'service' && /^credit card fee/i.test(String(text || '').trim());

// ---- Where the sale came from --------------------------------------------
//
// How the CUSTOMER reached us, as stated by the person who took the sale — a
// different fact from `orders.source`, which is first-touch web attribution
// derived from a UTM tag or a referrer (see lib/attribution.js). One is machine-
// read and only ever exists for a storefront visit; this one is a human's
// answer, and it is the only thing that can ever explain a walk-in. They are
// kept in separate columns so neither overwrites the other: an ad-driven web
// order keeps its channel AND reads as a website lead.
//
// A fixed list, not free text, so the answers stay countable — same reasoning as
// jobs.services. Anything unusual goes to `other` and is explained in `leadBy`.
export const LEAD_SOURCES = {
  walk_in:     'Walk-in',
  // 'website' is stamped directly by the storefront checkout (app/api/checkout)
  // on every order it creates — a checkout IS a website lead, so nobody has to
  // type it. Renaming this key means changing that INSERT too.
  website:     'Website',
  phone:       'Phone enquiry',
  facebook:    'Facebook / Instagram',
  marketplace: 'Facebook Marketplace',
  kijiji:      'Kijiji',
  google:      'Google search',
  referral:    'Referral / word of mouth',
  repeat:      'Repeat customer',
  trade:       'Contractor / property manager',
  other:       'Other'
};
// Sources that are meaningless without a name attached: "a referral" from nobody
// in particular is the answer that gets typed when the rep is in a hurry, and it
// is exactly the one the owner opens this report to chase.
export const LEAD_SENDER_REQUIRED = ['referral', 'trade'];
export const leadSourceLabel = (key) => LEAD_SOURCES[key] || null;
// Accepts a key or the label it displays as (an imported or spoken answer comes
// back as words), and returns the key — or null, which means "nobody said".
export function normalizeLeadSource(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return null;
  if (LEAD_SOURCES[s]) return s;
  const hit = Object.keys(LEAD_SOURCES).find((k) => LEAD_SOURCES[k].toLowerCase() === s);
  return hit || null;
}

// Online card payment is switched on with the CARD_PAYMENTS env var (lib/clover.js).

// ---- Per-unit tracker photos (PR#44) --------------------------------------
// The master tracker can carry a per-unit photo URL that the storefront prefers
// over the AJ Madison manufacturer photos. Temporarily OFF: the links that were
// loaded don't render publicly (Google Drive blocks image hotlinking, returning
// a login/403 instead of the photo), so cards showed broken images sitewide.
// With this off we fall back to the AJ Madison manufacturer photos as before.
// Flip back to true once the tracker holds real, publicly-renderable image URLs.
export const TRACKER_PHOTOS_ENABLED = false;

// Interac e-transfer destination shown at checkout / on the order page / in
// emails. Auto-deposit is on, so no security question is needed.
export const ETRANSFER_EMAIL = 'accounting@bargainbay.ca';
// Public contact / reply-to address. Domain email is now live, so this is the
// real @bargainbay.ca inbox. (The transactional "from" address is separate —
// see RESEND_FROM, which must stay on the verified bargainbay.ca domain.)
export const SALES_EMAIL = 'sales@bargainbay.ca';
// Post-delivery support contact (shown in the "Order Delivered" email).
export const CUSTOMER_SERVICE_EMAIL = 'customerservice@bargainbay.ca';
export const PICKUP_ADDRESS = '1135 Squires Beach Rd, Pickering, ON L1W 3T9';
// The Bargain Bay sales line (owner, 2026-11-30). Shown with Call and Text buttons across the shop.
// The verified Google Business Profile for 1135 Squires Beach Rd (Business Profile Manager's store code).
export const GOOGLE_STORE_CODE = '11453245239488919484';
export const SALES_PHONE = '(647) 943-7714';
export const SALES_PHONE_TEL = '+16479437714';
export const callHref = () => `tel:${SALES_PHONE_TEL}`;
// `?&body=` is the spelling both iPhone and Android accept.
export const smsHref = (body) => `sms:${SALES_PHONE_TEL}${body ? `?&body=${encodeURIComponent(body)}` : ''}`;
// Showroom / pickup hours (also drives the bookable slots in lib/pickup.js).
export const BUSINESS_HOURS = 'Open 7 days, 10am–8pm';

// ---- Business identity (shown on invoices / packing slips) ----------------
export const BUSINESS_NAME = 'Bargain Bay';
export const BUSINESS_LEGAL = 'RS Solutions Inc.';
export const BUSINESS_ADDRESS = '1135 Squires Beach Rd, Pickering, ON L1W 3T9, Canada';
export const HST_NUMBER = '708490016 RT0001';
// Warehouse mailbox on the STOREFRONT side — where a Bargain Bay packing slip is
// emailed to be picked. Not the delivery desk below; the two are one letter apart
// and do different jobs.
export const DISPATCH_EMAIL = 'dispatch@bargainbay.ca';
// Returns & warranty claims contact (matches /policies/returns + /policies/contact).
export const SERVICE_EMAIL = 'Service@rssolutions.ca';
// The RS Solutions DELIVERY DESK — the dispatch coordinator's mailbox. Every
// delivery conversation is meant to land here rather than in the owner's Service@
// inbox: the office copy of a completion, a couldn't-complete, an import that
// needs a decision, and the reply-to on anything a dispatch client receives.
//
// Read through dispatchDesk() rather than directly, so it can be moved with the
// DISPATCH_EMAIL env var (set on Vercel, then redeploy) without a code change.
export const RS_DISPATCH_EMAIL = 'dispatch@rssolutions.ca';
export const dispatchDesk = () => process.env.DISPATCH_EMAIL || RS_DISPATCH_EMAIL;

// Condensed Returns & Refund policy for the invoice footer. The full version
// lives at /policies/returns — keep these in sync (this is the short form).
// The rules themselves (30%, 24 hours, 20%, the start date) are in ./return-rules.js.
export const RETURN_POLICY_SUMMARY = [
  'FINAL SALE: any item sold for more than 30% off retail is automatically final sale, as is anything marked Final Sale or As-Is. No returns, refunds or exchanges.',
  'All refunds are subject to a 20% restocking fee. Delivery, installation and haul-away charges are not refundable once performed.',
  'Dead on arrival (does not power on or perform its main function), final sale items included: report within 24 hours of pickup or delivery, with photos or video, for an exchange. No cash refund. After 24 hours it is handled under warranty.',
  'Inspect at pickup or delivery. Report shipping damage, missing parts, a wrong model or an undisclosed major defect within 24 hours, with photos. We replace or exchange it; a refund is given only if we cannot.',
  'Disclosed cosmetic defects (scratches, dents, missing minor pieces) are accepted at the time of purchase and are not grounds for a return. Any cost for missing parts is the customer\'s responsibility.',
  'Items 30% off retail or less: change-of-mind return within 14 days if uninstalled, unused and complete. 20% restocking fee, and you pay return transport.',
  'Deposits are non-refundable. If an order is cancelled before delivery or pickup, a 20% restocking fee is deducted and the balance is issued as store credit.',
  'One-year functional warranty on covered units, 3 months on refurbished (separate from returns): we repair or replace functional failures under normal household use. Cosmetic wear, customer damage and improper installation are not covered.',
  'Appliance care: gas (LP/NG) appliances must be installed and leak-tested by a licensed gas fitter. Refrigeration must stand upright for 12 hours after delivery before being plugged in. Water-using products must not be exposed to sub-zero temperatures.',
  'We will never ask for your credit card details by email or phone. If you receive a suspicious message claiming to be from us, tell us right away.'
];
// One-line version for the invoice summary box, directly under the totals.
export const DEPOSIT_NOTE = 'Items more than 30% off retail are final sale. All refunds carry a 20% restocking fee. Deposits are non-refundable.';

// The terms an invoice raised BEFORE the rules changed was sold under. Its customer keeps them.
const RETURN_POLICY_SUMMARY_BEFORE = [
  'Deposits are non-refundable. If an order is cancelled before delivery/pickup, a 20% restocking fee is deducted and the balance is issued as store credit.',
  'Inspect at pickup/delivery. Report shipping damage, missing parts, or visible defects within 48 hours, with photos.',
  'Open-box and scratch & dent units: existing cosmetic defects (scratches, dents, missing minor pieces) are noted at inspection at the time of purchase and are not grounds for a return. Any cost for missing parts is the customer\'s responsibility.',
  "Doesn't work on arrival (DOA): contact us within 48 hours for a repair, replacement, or full refund — your choice, at no cost.",
  'Not as described (wrong model / undisclosed major defect): tell us within 7 days for an exchange or full refund.',
  'Change of mind: return within 14 days if uninstalled, unused, and complete (all parts/manuals). Subject to a 20% restocking fee and return transport.',
  'One-year functional warranty on covered units (separate from returns): we repair or replace functional failures under normal household use. Cosmetic wear, customer damage, and improper installation are not covered.',
  '"As-Is" / "Final Sale" items and units that have been installed, used, or modified are not eligible for change-of-mind returns (DOA and warranty still apply where noted).',
  'Appliance care: gas (LP/NG) appliances must be installed and leak-tested by a licensed gas fitter. Refrigeration must stand upright for 12 hours after delivery before being plugged in. Water-using products must not be exposed to sub-zero temperatures.',
  'We will never ask for your credit card details by email or phone. If you receive a suspicious message claiming to be from us, tell us right away.'
];
const DEPOSIT_NOTE_BEFORE = 'Deposits are non-refundable. If an order is cancelled, 20% is deducted as a restocking fee and the balance is issued as store credit.';

/** The policy text to print on a sale made at `at` (no date = being made now). */
export const returnTermsFor = (at = null) => (returnRulesApply(at)
  ? { summary: RETURN_POLICY_SUMMARY, note: DEPOSIT_NOTE }
  : { summary: RETURN_POLICY_SUMMARY_BEFORE, note: DEPOSIT_NOTE_BEFORE });

// Our Google listing: "Bargain Bay", 1135 Squires Beach Rd, Pickering. Everything about reviews points
// here (owner, 2026-11-30). An older listing, "Bargain Bay Inc." (no address), is no longer linked.
const GOOGLE_PLACE_ID = 'ChIJmUqleovf1IkR3YKxK392r0Q';
// Google Business review link — powers the "Leave us a review" CTA in the
// delivered/picked-up email and on the shop. The driver app's QR code is a separate setting
// (Dispatch → People & access).
export const REVIEW_URL = `https://search.google.com/local/writereview?placeid=${GOOGLE_PLACE_ID}`;
// Our Instagram page, for the giveaway checklist. INSTAGRAM_URL (a runtime env,
// not NEXT_PUBLIC_, which is frozen at build time) overrides the default.
export const INSTAGRAM_HANDLE = 'bargainbayinc';
export const INSTAGRAM_URL = process.env.INSTAGRAM_URL || `https://www.instagram.com/${INSTAGRAM_HANDLE}/`;
// The review text is read live from the listing (components/GoogleReviews); `stars` and `count`, read
// on `checked`, show only until Google answers or if it cannot.
export const GOOGLE_RATING = {
  stars: 5.0, count: 22, checked: '2026-11-30',
  placeId: GOOGLE_PLACE_ID,
  url: `https://www.google.com/maps/search/?api=1&query=Bargain+Bay+Pickering&query_place_id=${GOOGLE_PLACE_ID}`,
  writeUrl: REVIEW_URL
};

export const money = (n) =>
  '$' + Number(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const round2 = (n) => Math.round(n * 100) / 100;

// How many of one thing a quote line is for. Builders order in bulk; anything
// that isn't a sensible whole number means one.
export const QUOTE_MAX_QTY = 500;
export const quoteQty = (v) => Math.min(Math.max(Math.floor(Number(v)) || 1, 1), QUOTE_MAX_QTY);

// A unit cost typed (or not) on an invoice or order line, as a number or NULL.
//
// NULL means "nobody stated one, use the product's cost from the tracker"; a
// stored 0 means "this unit really cost nothing" (a haul-away) and WINS over the
// tracker. So an empty box must never become 0 -- and `Number('')` and
// `Number(null)` are both 0, which is exactly how every unit picked from stock
// was saved at $0 cost and hid its real cost from the profit reports.
export const costOrNull = (v) => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? round2(n) : null;
};

// Warranty term shown on invoices. months: 3 | 6 | 12 | 24 (null = none).
export const warrantyLabel = (months) => {
  const m = Number(months);
  if (m === 24) return '2-year warranty';
  if (m === 12) return '1-year warranty';
  if (m === 3 || m === 6) return `${m}-month warranty`;
  return null;
};

// The term a unit line starts with when it is picked from stock: Refurbished (and its retired name, Used) gets
// REFURBISHED_WARRANTY_MONTHS, everything else a year. It is only the starting value; the rep can still choose another.
export const defaultWarrantyMonths = (condition) =>
  (/^\s*(refurbished|used)\s*$/i.test(String(condition || '')) ? REFURBISHED_WARRANTY_MONTHS : 12);

// Homepage collections — mirror the old Shopify store's collections.
export const COLLECTIONS = [
  { slug: 'refrigerators',     label: 'Fridges & Freezers', cats: ['Refrigerator', 'Freezer', 'Beverage Center', 'Wine Cooler', 'Refrigerator Accessories'] },
  { slug: 'washers-dryers',    label: 'Washers & Dryers',   cats: ['Washer', 'Dryer', 'Laundry Centre', 'Washer Dryer Combo', 'All in One', 'Laundry Pedestal', 'Air Dresser'] },
  { slug: 'dishwashers',       label: 'Dishwashers',        cats: ['Dishwasher'] },
  { slug: 'ranges-ovens',      label: 'Ranges & Ovens',     cats: ['Range', 'Wall Oven', 'Warming Drawer', 'Cooktop'] },
  { slug: 'microwaves-hoods',  label: 'Microwaves & Hoods', cats: ['Microwave', 'Range Hood', 'Range Hood Accessories'] },
  { slug: 'massage-chairs',   label: 'Massage Chairs',     cats: ['Massage Chair'] },
  { slug: 'tvs',               label: 'TVs',                cats: ['Television'] },
  { slug: 'small-appliances',  label: 'Small Appliances',   cats: ['Small Appliance', 'Vacuum', 'Air Conditioner', 'Dehumidifier', 'Air Purifier', 'Water Dispenser'] },
  { slug: 'under-500',         label: 'Deals under $500',   maxPrice: 500 }
];

export function collectionFilter(slug) {
  const col = COLLECTIONS.find((c) => c.slug === slug);
  if (!col) return () => true;
  return (u) =>
    (col.cats ? col.cats.includes(normalizeCategory(u.category, u)) : true) &&
    (col.maxPrice ? u.price < col.maxPrice : true);
}

// Plain-English condition explainers shown on product pages.
export const CONDITIONS = {
  'New in Box': 'Brand new and unused, still in its original factory packaging.',
  'New Open Box': 'Brand new and never used — the box was opened (floor model, customer return, or repackaged). Full functionality, big savings.',
  'New Scratch & Dent': 'Brand new and never used, with a cosmetic blemish from transit or handling — often on a side or back panel that hides against a wall. Performance is not affected.',
  'Scratch & Dent': 'Fully functional with cosmetic blemishes — a scratch or dent, often on a side or back panel that hides against a wall. Performance is not affected.',
  'Like New': 'Certified tested and fully working. May show small signs of use.',
  'Refurbished': 'Professionally inspected, repaired where needed, and bench-tested back to full working order by our technicians.',
  'Used': 'Previously owned. Bench-tested and confirmed working; expect normal signs of use.',
  'Tested & Working': 'Bench-tested by our technicians and confirmed fully functional before listing.'
};

// The business runs on Toronto time and the servers run on UTC, so ANY date or
// time rendered on the server has to say which zone it means. Left to the
// default, a 4:02pm delivery is emailed to the office as 8:02pm, and a stop
// finished after 8pm prints TOMORROW's date on the form the customer signed.
export const TZ = 'America/Toronto';

// The longest shift that is still a real day's work. Past it, a shift is taken
// to be a clock-off nobody tapped until the next morning: the Profit tab leaves
// it out of Crew (and counts it), the Times tab marks it "not costed", and the
// shift editors refuse to type one in. ONE number for all three, so a shift the
// office can save is never a shift the report then refuses.
//
// It was 14 on the Profit/Times side and 20 in the editors. 14 was wrong for
// this crew: long drives put Ruban and Kowsi past it on genuine, clocked-off
// days (owner, 2026-09-14). The broken shifts it exists to catch were 83 and
// 191 hours, nowhere near the line.
export const MAX_SHIFT_HOURS = 20;

// The shift editors only show hours and minutes. Saving a box nobody changed must keep the exact time on record:
// dropping its seconds moved a staff shift 30s over the drive before it, and payroll left that whole drive unpaid.
export const keepRecorded = (typed, recorded) =>
  (typed && recorded && Math.floor(new Date(typed).getTime() / 60000) === Math.floor(new Date(recorded).getTime() / 60000)
    ? recorded : typed);
// Today, on Toronto time. The business day is a Toronto day everywhere in this
// app — dashboard bucketing, dispatch, backdated invoices — and Vercel runs as
// UTC, so `new Date()` is the wrong answer for eight hours of every evening.
//
// ONE DEFINITION. There were three identical ones: lib/jobs (exported and
// imported by seven modules), plus private copies in lib/orders and
// lib/invoices. Same consolidation as phoneKey, and for the same reason — three
// copies of a rule is three places for it to drift.
// The day the owner's invoicing and delivery-billing changes start (decided
// 2026-10-13: "effective starting tomorrow"). Invoices DATED before it, and
// deliveries scheduled before it, behave exactly as they did.
//   - tax-included invoices leave services (delivery, installation...) before tax
//   - a delivery's billing amount comes from what its sale charged for services
export const SERVICE_BILLING_FROM = '2026-10-14';
// The same day, for the stock rules: a unit goes Sold on its invoice's first
// payment, and the 20-minute check that proves the tracker agrees begins. Before
// it, payments behave as they always did.
export const SALE_RULES_FROM = '2026-10-14';
export const saleRulesOn = (day = null) => String(day || new Date().toLocaleDateString('en-CA', { timeZone: TZ })).slice(0, 10) >= SALE_RULES_FROM;
export const servicesBeforeTaxOn = (day) => String(day || '').slice(0, 10) >= SERVICE_BILLING_FROM;

// An optional instant, so callers that are handed a `now` (the Manager's passes, tests) get
// THAT day in Toronto rather than silently the real one.
export const torontoToday = (d = new Date()) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ });

export const torontoTime = (v) =>
  (v ? new Date(v).toLocaleTimeString('en-CA', { hour: '2-digit', minute: '2-digit', timeZone: TZ }) : null);
// For a screen drawn on the server AND the phone: the two spell AM/PM differently ("p.m." in Node,
// "PM" in Safari), which React reports as a broken page. Built from numbers, so both say the same.
export const clockTime = (v) => {
  if (!v) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hourCycle: 'h23', timeZone: TZ })
    .formatToParts(new Date(v)).map((x) => [x.type, x.value]));
  const h = Number(p.hour) % 24;
  return `${h % 12 || 12}:${p.minute} ${h < 12 ? 'a.m.' : 'p.m.'}`;
};
export const torontoDate = (v) =>
  (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: TZ }) : null);

// A walk-in who wants no paperwork. The invoice tables all require an email, so a quick
// sale carries this stand-in instead of a made-up customer. It is never a real mailbox,
// never becomes a customer record, and is never shown on a document.
export const QUICK_SALE_EMAIL = 'quick-sale@walk-in.invalid';
export const isQuickSaleEmail = (e) => String(e || '').trim().toLowerCase() === QUICK_SALE_EMAIL;

export const STATUS_LABELS = {
  pending_payment: 'Pending payment',
  confirmed: 'Confirmed',
  ready: 'Ready',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  refunded: 'Refunded'
};

export function pctOff(price, compareAt) {
  if (!compareAt || compareAt <= price) return 0;
  return Math.round((1 - price / compareAt) * 100);
}

// The ONE list of what we buy. Three copies of this had drifted — the intake
// dropdown, the AI invoice reader, and RS Ops — which is how "Laundry Center"
// reached RS Ops as a category it had never heard of, silently landing the unit
// on the wrong cleaning checklist and leaving it unsubmittable.
//
// A laundry centre (two drums in one shell), a washer-dryer combo (one drum that
// washes then dries) and an all-in-one are three DIFFERENT machines and are
// tested and cleaned differently downstream — they cannot share one word.
export const INTAKE_CATEGORIES = [
  'Refrigerator', 'Freezer',
  'Washer', 'Dryer', 'Laundry Centre', 'Washer Dryer Combo', 'All in One',
  'Dishwasher',
  'Range', 'Wall Oven', 'Cooktop', 'Range Hood', 'Microwave',
  'TV', 'Vacuum', 'Small Appliance',
  'Other'
];

// The ONE list of conditions a unit can be TAKEN IN as, for the same reason
// INTAKE_CATEGORIES above is one list. It had already drifted: the vendor
// drop-off form still offered the retired 'Scratch & Dent' and 'Used' after
// they were renamed, and a rep picking a retired label writes a string the
// tracker's pricing tiers do not match — no Condition %, no price, and
// lib/csv.js drops the row without a word. The unit is added, synced, and never
// appears.
//
// NOT the same list as the shop's condition FILTER (app/shop/ShopClient.jsx),
// which deliberately keeps the retired labels: live stock still carries them,
// and dropping an option there hides real units. You can no longer take a unit
// IN as one; you can still find the ones that already are.
export const INTAKE_CONDITIONS = [
  'New in Box', 'New Open Box', 'New Scratch & Dent', 'Like New', 'Refurbished'
];

// Like New (owner, 2026-11-26): pre-owned units that may show small signs of use
// but are certified tested. They list at a FLAT 60% of retail, above and below
// $1,000 alike (the tracker's under-$1,000 tier and its cost-plus floor do not
// apply), and carry the ordinary one-year warranty. Marketplace sellers cannot
// use it (lib/listing-rules.js).
export const LIKE_NEW = 'Like New';
export const LIKE_NEW_PCT = 60;

// ── Stock a vendor dropped off is never sold thin ───────────────────────────
// Consigned units (today: Abi's) are ours to sell and somebody else's to be
// paid for, so a thin sale is not a thin margin — it is our money going out.
// The owner's rule (2026-09-22): at least cost + 20%.
//
// THE TWO SIDES ARE QUOTED DIFFERENTLY AND THAT IS THE WHOLE TRAP. Abi's costs
// are TAX-INCLUDED and he gives us no HST invoice, so $1,600 is $1,600 out of
// the bank with nothing to claim back. Our prices are PRE-TAX: the HST a
// customer pays on top is collected for the CRA, not earned. So the comparison
// is our PRE-TAX price against his FULL cost — comparing a tax-in price to it
// would look like a $200 margin on a unit that actually made nothing.
export const CONSIGNMENT_MIN_MARGIN_PCT = 20;

// Abi's drop-offs are priced off RETAIL, not off the tracker's Condition %
// (owner, 2026-11-04). His cost is about 65% of retail, tax included, and he is
// LISTED at a share of retail by condition: New in Box 90%, New Open Box and
// Scratch & Dent 85%, Refurbished 60%. This replaced a +20% uplift on the
// tracker price, which ran past retail whenever the row's retail was blank. A
// percentage of retail can never exceed retail, which is the point.
// The SAME table is written into the tracker's Suggested Sale Price formula
// (lib/vendor-formula.js), so the sheet and the site cannot disagree.
export const VENDOR_LIST_RULES = {
  abi: {
    'New in Box': 90,
    'New Open Box': 85,
    'New Scratch & Dent': 85,
    'Refurbished': 60
  }
};
export const vendorListRule = (vendor) => VENDOR_LIST_RULES[supplierKey(vendor)] || null;

// The public price for a tracker row. `condition` is the mapped label
// (mapCondition). With no retail, or a condition the rule does not name, there
// is nothing to take a percentage of, so the tracker's price stands untouched
// rather than being guessed at.
export function vendorListPrice(basePrice, retail, vendor, condition) {
  const p = Number(basePrice) || 0;
  const rule = vendorListRule(vendor);
  const r = Number(retail) || 0;
  const pct = rule ? rule[condition] : null;
  // A condition the rule does not name keeps the tracker's price, but never above retail.
  if (!pct || !(r > 0)) return rule && r > 0 ? Math.min(p, r) : p;
  return round2(r * pct / 100);
}

// Legacy: the sheet-formula wrapper (lib/vendor-formula.js, applyVendorUpliftToTracker)
// still reads this. The storefront no longer applies it.
export const CONSIGNMENT_VENDOR_UPLIFT_PCT = { abi: 20 };

// CEIL, not round: a floor that rounds down is not a floor.
//
// RETAIL BEATS THE FLOOR (owner, 2026-11-30: "no one will buy at 95% of retail"):
// the floor stops at CONSIGNMENT_MAX_FLOOR_PCT of retail, though never under what
// we owe the vendor, and never above retail (VD-MW2EBYMLQOZ, cost $799 on $945,
// showed $959). With no retail on record there is nothing to cap against.
export const CONSIGNMENT_MAX_FLOOR_PCT = 90;

export function consignmentFloor(cost, retail) {
  const c = Number(cost) || 0;
  if (!(c > 0)) return 0;                 // a cost of 0 (haul-away) floors nothing
  const floor = Math.ceil(c * (1 + CONSIGNMENT_MIN_MARGIN_PCT / 100));
  const r = Number(retail) || 0;
  if (!(r > 0)) return floor;
  const ceiling = Math.max(Math.floor(r * CONSIGNMENT_MAX_FLOOR_PCT / 100), Math.min(c, r));
  return Math.min(floor, ceiling);
}

// Where a run starts. "Order these by route" begins here. CDA's own depot is the
// start of every CDA run; the warehouse is the other one we leave from.
export const ROUTE_BASES = [
  { key: 'cda', name: 'CDA Base', address: '808 Courtland Avenue East, Kitchener, ON N2C 1K3', street: '808 Courtland Avenue East', city: 'Kitchener', postal: 'N2C 1K3', clientLike: 'Canadian Discount' },
  { key: 'warehouse', name: 'Pickering warehouse', address: PICKUP_ADDRESS, street: '1135 Squires Beach Rd', city: 'Pickering', postal: 'L1W 3T9', clientLike: null }
];

// A Refurbished unit carries a 3-month warranty (owner, 2026-11-05); everything else keeps its own (default 12).
export const REFURBISHED_WARRANTY_MONTHS = 3;
// How the shop describes its warranty wherever the sentence covers more than one kind of unit. A bare "one-year
// warranty" over a list that can hold refurbished stock promises nine months we do not give.
export const WARRANTY_SUMMARY = `one-year warranty (${REFURBISHED_WARRANTY_MONTHS} months on refurbished units)`;

// Money an owner takes out of the business ("Owner draw", "Owner draw - Sai"). It comes OUT of profit, so a
// profit statement never counts it as a cost.
export const isOwnerDraw = (category) => /^\s*owner draw/i.test(String(category || ''));
// Principal paid on a loan pays down a liability; it is not a running cost (interest is, and is its own category).
export const isLoanRepayment = (category) => /^\s*loan repayment/i.test(String(category || ''));

// EVERY PRICE WE SHOW ENDS IN .49 OR .99 (owner, 2026-12-02). The nearest one;
// `floor` is a figure the result may never go under (cost, consignment floor), in
// which case the next ending up is used. Zero / no price stays as it is.
export function charmPrice(price, floor = 0) {
  const n = Number(price);
  if (!(n > 0)) return n || 0;
  let c = Math.max(Math.round((Math.round(n * 100) + 1) / 50), 1) * 50 - 1;
  const min = Math.round((Number(floor) || 0) * 100);
  while (c < min) c += 50;
  return c / 100;
}

// Most one online card payment may be (HST and delivery included). Above it: e-transfer or in person.
export const CARD_MAX_ONLINE = 10000;
