# CLAUDE.md — Bargain Bay (RS Solutions)

**Owner's rule #1 for 2027:** never ask the owner to do something until every method and source for doing it yourself has been tried.

Context for Claude Code working in this repo. Read this first.

## What this is
Bargain Bay is RS Solutions' customer-facing **liquidation appliance storefront** (Pickering/Durham Region/Scarborough/GTA, Ontario, Canada). **Warehouse + pickup: 1135 Squires Beach Rd, Pickering, ON L1W 3T9, open 10am–8pm** (moved from Lynden/Hamilton Jul 2026 — `PICKUP_ADDRESS` / `BUSINESS_ADDRESS` / `BUSINESS_HOURS` in `lib/constants.js` are the source of truth; pickup slot hours live in `lib/pickup.js`). Every unit is **one-of-a-kind (qty 1)** — open-box, scratch & dent, refurbished, tested-working appliances. Custom e-commerce site, **not** Shopify. **The Shopify store is not in use at all** (owner, 2026-09-11) — this custom build is the only storefront.

One consequence worth knowing before you touch the tracker: the master tracker has a **`Shopify Export (Grouped)` tab** carrying its own condition labels in `Option1 Value` — 37 `Scratch & Dent`, 12 `Tested & Working`, 8 `Used` as of 2026-09-11, all retired terms. **Leave it alone.** It feeds nothing, it looks generated, and a find-and-replace run across *All sheets* will land in it. Scope every label pass to **Main** — which is also where the Condition column that actually prices a unit lives.

- **Live site:** https://bargainbay.ca (canonical Vercel URL: bargain-bay-two.vercel.app)
- **Repo:** `Bargainbay/Bargain-Bay` (public), default branch `main`, auto-deploys to Vercel on push.
- **Vercel project:** `rs-solutions-inc-s-projects/bargain-bay` (**Pro** — checked
  against the Vercel API 2026-09-15; this file said Hobby for months and it is
  the kind of stale fact that costs a session: a plan limit is the first thing
  anybody blames when a cron looks like it is not firing, and on Pro it is
  never the answer).
- **Stack:** Next.js 16 (App Router), **plain JavaScript/JSX** (no TypeScript), React 19, Postgres (`pg`), **Stripe Checkout** (`lib/stripe.js`; card payments currently OFF — see LANDMINE 8), `bcryptjs` + `jose` auth, `googleapis` for sheet sync.

## Source of truth & the catalog pipeline
The **master inventory tracker (Google Sheet / `RS Solutions Master Inventory Tracker.xlsx`)** is the source of truth for inventory. It is NOT in this repo. Flow:

```
Master tracker sheet
  → /api/admin/sync-inventory  (the Sync button, and the sync-inventory cron)
  → Postgres `products`                                   (one row per unit)
  → Next.js storefront
  → checkout → 30-min SKU reservation (Postgres) → Stripe Checkout → webhook → mark sold + writeSold() back to the sheet
```

A unit object: `{ id (SKU), make, model, category, title, condition, price, compareAt (retail) }`. **Sold/reserved units are filtered out at request time from Postgres.**

**`data/catalog.json` IS DECOMMISSIONED AND MUST STAY EMPTY.** It was an offline
snapshot `lib/inventory.js` fell back to when the products read failed. It went
months stale, and twice a transient database blip had Sarah report that old list
to a customer as current fact — so #124 emptied it. The file being empty is the
safety property: `fileUnits` is then `[]` and the fallback degrades to "no stock
right now" rather than to June's stock. `npm run sync` now refuses to write it
without `--force`, and the nightly GitHub Action that regenerated it has been
deleted (it had never once succeeded in three months — and success would have
committed the regression to `main` and auto-deployed it).

The public chat (`app/api/chat`) reads LIVE stock since 2026-11-30 (`lib/chat-catalog.js`):
our own available units at public prices, "coming soon" listed apart, read per reply and never
cached across visitors. It does not read this file.

## Key files
- `lib/pricing.js` — **authoritative price resolver**. Layers: catalog price → clearance markdown → member tier. Used by every storefront page AND `app/api/checkout`. Never trust client price; always resolve here.
- `lib/clearance.js` — clearance layer on a Postgres `clearance` table (sku, price, warranty_months, note, active). Degrades to "no clearance" with no DB.
- `lib/members.js` + `data/member-prices.json` — wholesale/member pricing (see rules below).
- `lib/inventory.js` — `getAll()`, `getById()`, `getAvailable()`. Reads Postgres `products`; the `data/catalog.json` fallback is deliberately empty (above).
- `lib/images.js` — `imageFor(unit)`, `hasRealImage(unit)`. Manufacturer photos (AJ Madison CDN) keyed by model via `data/images.json`; falls back to branded per-category placeholder SVG in `public/stock/`. `hasRealImage` is false for placeholders.

### The product page is a gallery (added 2026-09-11)
`components/ProductGallery.jsx`, rendered by `ProductBuyPanel`. One square
viewer, arrows, swipe, a thumbnail strip, and a caption per slide. It REPLACED
the two photo grids that used to sit further down the product page (ours and
RS Ops's) — keeping both would show every photograph twice and push the spec
table another screen down.

- **Slide 0 is always the stock photo**, then our own intake photos, then RS Ops's
  inspection set. Same order rule `imageFor` follows for cards and the feed.
- **Every slide says which kind it is**, and that caption is load-bearing, not
  decoration: on a one-of-a-kind used appliance "this is the actual unit" is the
  most valuable sentence on the page, and a buyer cannot tell a stock render from
  a warehouse photo of a clean machine unless told.
- **Photos travel with the UNIT** (`forPanel` passes `photos` / `rsopsPhotos`),
  so picking a different unit of the same model swaps its photos along with its
  price and condition, and the gallery resets to slide 0.
- **Thumbnails are `contain`, never `cover`.** A cropped thumbnail of the actual
  unit hides the very blemish the buyer opened the photo to look at.
- **Plain `<img>`, not `next/image`, on purpose.** Stock photos come from a dozen
  manufacturer and retailer CDNs and `data/images.json` is meant to be editable
  without a deploy; `next/image` needs every host named in `next.config.mjs` and
  an unlisted one throws at runtime and takes the product page down. A gallery
  needs the full-size file the moment somebody opens a photo anyway, so one
  download serves both the thumbnail and the large view. (This knowingly gives up
  the resizing added in #225 — that traded against a crash risk on a page that
  sells things.)
- `.product-img` carries **`align-self: start`**. It is a grid item of
  `.product-layout` and was stretching to the height of the info column beside
  it — a 534x717 frame around a 532px square photo, with 185px of dead white
  underneath. Same family of bug as the tile one below.

### One card per model, on EVERY grid (fixed 2026-09-17)
`lib/group-units.js` (no imports) — `groupByModel` / `newestModels`. Identical
make + model collapse into one card ("N available", "from" the cheapest), and
the product page lists every unit to pick from (`getSiblings`). **Every grid of
product cards must group through it.** The grouping used to be written inline in
`app/shop/ShopClient.jsx` only, so `/shop` showed one "4 available" Hisense
RQ22A4CSD card while the home page's New arrivals (and Clearance) showed the same
four fridges as four identical tiles — which read as the feature breaking every
time a lot of identical units arrived. A unit with no model number is never
grouped: nothing says it is the same appliance.

### Categories are normalised, and filter counts follow the filters (added 2026-11-30)
`lib/category.js` (no imports) — `normalizeCategory(raw, { title, model })` is the one definition of a unit's category, applied
where a row becomes a unit (`lib/csv.js`, `lib/inventory.js`, marketplace units) and again in `collectionFilter` / add-ons.
Laundry centres were missing from Washers & Dryers because the tracker says "Laundry Centre" and the collection matched
"Laundry Center". Canonical spellings are the intake ones (`Laundry Centre`, `Washer Dryer Combo`); "Pedestal" -> `Laundry
Pedestal`. Only a row filed "Other" / "Appliance" / blank is placed by its title or model. **A new category must go in a
collection's `cats`** or it only shows under "All". `lib/shop-facets.js` runs the `/shop` filters: every dropdown count is of
the units you would get with the other filters left as they are. Empty collections get no home tile, shop dropdown entry or header
link (`components/CategoryLinks.jsx`, `emptyCollections` in `lib/inventory.js`, 5-minute cache); they return with stock.


**A model typed two ways is ONE product** (`lib/model-family.js`): a revision ending (1-2 digits, or a single
letter when only one exists) files the unit under the plain model (`pageModel`) for cards, address and the
"N available" list; the typed model is never rewritten. Two different letters stay apart (colours). RS Manager
raises "model typed more than one way" so the tracker row gets fixed.

### `/refurbished` (added 2026-10-09)
`app/refurbished/page.jsx` — same shape as `/clearance`, same source and filter as
the Condition dropdown on `/shop` (`condition === 'Refurbished'`, marketplace units
included), so the two cannot disagree. Linked from the header nav, the categories
row, the footer and the home page (banner, only when there is stock), and in the
sitemap. Green (`.refurb-*` in globals.css) so it reads as a different thing from
the red Clearance.

### Like New (added 2026-11-26)
A fifth condition for our own stock: pre-owned, **certified tested**, may show small signs of use. First used for the
refurbished units of lot S-ORD116266. **Flat 60% of retail above and below $1,000** (`LIKE_NEW_PCT`, enforced in
`lib/csv.js`), **one-year warranty** (owner; NOT Refurbished's 3 months). Own page `/like-new`, blue pill, in the shop
filter; feeds call it `refurbished`; left out of the Black Friday sale like Refurbished. **Sellers cannot use it**
(`LISTING_CONDITIONS`). Tracker: a "Like New" tier on Settings row 10 and an OUTERMOST wrapper on the Suggested Sale
Price formula (`lib/like-new-formula.js`, `POST /api/admin/tracker-writeback { likeNewRule: { dryRun, revert } }`); the
grade and vendor formula actions peel it before they work. RS Ops writes the label for that lot's "Refurb" units and
offers "Like New" as a QA grade.

### Several manufacturer pictures per model (added 2026-11-30)
Owner: every unit online should show more than one stock photo (front, sides, back, inside, feature
close-ups). The order in the gallery is lead stock photo, the model's other manufacturer pictures, then
the photographs of the actual unit, with a "See this exact unit" link so those are not buried.
`modelGallery` (lib/images.js) reads **`data/model-galleries.json`** (`{ MODEL: [https urls] }`, keyed like
images.json), collected from Best Buy Canada, the makers' own pages and appliance retailers and **checked by
eye** — right model, right colour, no promo banners, no pictures that include a second appliance or an
accessory sold separately, no used-unit pictures. Add a model there the same way. Pictures with wide white
margins are trimmed copies in `public/model-gallery/`. Models that arrive later
are filled by `lib/gallery-finder.js` inside the hourly stock-photos cron: **Best Buy Canada only, exact
model, never a marketplace seller** (nobody reviews that path), 4 per run, stored in settings
`model_galleries`. A picture that stops loading drops out of the gallery. Cards, the OG tag and `/feed`
still use the one lead photo. **A 403 or 429 from a source means stop, not retry harder**: on 2026-11-30
AJ Madison refused scripted page reads and the Shopify stores rate-limited them.
A second pass the same day covered 23 older models, mostly from canadianappliance.ca (found through its
product sitemap), kept as local copies. Two of the models left with one photo look like **wrong model
numbers on the tracker** and need the rating plate: `MLE27N4AWWC` (that number is a Midea dryer; the
listing and photo are the MLH27N4AWWC washer) and `DVE53BB6700V` (no such listing found).

### Shop filters (rebuilt 2026-12-05)
Sidebar of tick boxes (`components/ShopFilters.jsx`; a "Filters" button on phones): appliance, **exact width buttons, several at once** (never
"fits up to"; `SIZE_SETS` / `sizeClass` in `lib/widths.js`: fridges 24/28/30/33/36, ranges/cooktops/hoods 24/30/36/48, wall ovens 24/27/30,
laundry 24/27/29, dishwashers 18/24, odd sizes in stock get their own button), type, counter/standard depth, fuel, capacity, features, price,
brand, condition, colour. Modelled on canadianappliance.ca. `lib/shop-attributes.js` derives each from the title and `data/model-specs.json`:
**only what is stated, never guessed** (depth is "Standard" when stated or the cabinet is 33 in.+ deep; otherwise blank). Filters live in the URL.
Arrival alerts take exact sizes (`stock_alerts.sizes`, migration 0095; old `max_width` rows keep "up to").

### The product tile is square; the photo is not
`.thumb` (app/globals.css) is `aspect-ratio: 1/1` **plus `min-height: 0`**, and
its image is **absolutely positioned**. All three are load-bearing and the reason
is worth keeping, because the bug they fix is invisible in testing:

`aspect-ratio` alone did NOT produce a square tile. `.thumb` is a flex item of
`.card` (column flex), so its automatic minimum size is its CONTENT height, which
overrides the ratio — and `height: 100%` on the image could not resolve against a
parent whose height came from `aspect-ratio`, so the image fell back to its
intrinsic height and pushed the tile taller again.

**Square sources came out right by coincidence**, which is why this survived
months of AJ Madison photos (all padded to 1000x1000 by `normalizeImg`). It only
appeared once the catalogue gained stock photos from other hosts: a 721x1128
Whirlpool range gave itself a 233x365 tile and rendered half again the size of the
fridge next to it. Measured live 2026-09-10: tiles were 233x233, 233x324, 233x365
and 233x339 in one row.

So: **a non-square stock photo is fine.** Do not go hunting for square-only
sources, and do not reach for an image pipeline to trim and pad them — the tile
normalises presentation now. `normalizeImg` stays useful for AJ Madison because
it also strips their baked-in white border.

### Every stock photo fills its tile the same amount (added 2026-10-09)
The tile is a fixed square and the photo is `object-fit: contain`, so tiles were
always equal — but an appliance looked big or small by how much white margin its
SOURCE FILE carried: LG's wide 3:2 renders put the product in ~58% of the frame
and read as toys beside an AJ Madison photo. `node scripts/normalize-stock-photos.mjs`
(report) / `--write` measures every non-AJ entry in `data/images.json`, and anything
filling under 95% of its frame is trimmed, scaled to 98% of a 1000x1000 white
square, saved to `public/model-photos/<KEY>.jpg` and re-pointed there. AJ Madison
entries are skipped — `normalizeImg` already does the same trim-and-pad at request
time. **Run it after adding photos to `data/images.json`**; it is idempotent. Hosts
that 403 scripts (Whirlpool, Maytag, Beko) are reported, not fixed — measured by
hand in a browser on 2026-10-09 they all sit at 93–100%, so they are fine.

### Descriptions and sizes fill themselves (added 2026-12-12)
`lib/spec-finder.js`, run by the hourly `/api/cron/stock-photos` pass, 4 models at a time. A size is kept only if
the number is printed on a page about that exact model; saved in setting `model_specs_auto`.
`data/model-specs.json` (hand-checked) always wins. A model with nothing found is retried weekly.

Remote photos that CANNOT be normalised into the repo (Vesta's store, links saved on
`/admin/photos`) are trimmed on request by `/photo-fit` (`lib/photo-fit.js` names the allowed hosts;
added 2026-12-24), and Vesta's sale-poster images are filtered out in `toUnit`.

### Adding to `data/images.json`
The lookup is `modelImages[model]` — an **exact string match**, no trimming, no
case folding. Three things follow, all learned filling the gap on 2026-09-10:
- **Key on the model EXACTLY as the tracker spells it**, typo and all. One range
  is in the tracker as `YWFE745HOFS` with a letter O where Whirlpool uses a zero.
  It is keyed BOTH ways: the typo is what the site asks for today, the correct
  spelling is what it will ask for the moment somebody tidies the row. Same for
  `ELFG7637AT1`, where the tracker carries a revision suffix the manufacturer
  doesn't market. A second key costs nothing; a silent placeholder costs a listing.
- **Verify the URL RENDERS before committing it.** Several manufacturer CDNs
  (Whirlpool especially) 403 every server-side request including for URLs that
  are perfectly valid in a browser — so curl cannot tell a good URL from a bad
  one there, and a guessed filename that looks right can be wrong. A guess that
  404s is worse than the placeholder it replaced: a placeholder is branded art, a
  broken `<img>` is nothing. Load it in a real browser and check it is also the
  RIGHT appliance.
- **Prefer `assets.ajmadison.com`** where the model exists there: `normalizeImg`
  rewrites only that host, trimming the baked-in white border and padding every
  product onto an identical 1000x1000 canvas — which is what keeps a grid of
  cards from looking ragged. Other hosts are served as-is, so pick something
  close to square.
- **Watch for claims baked into the artwork.** Midea's Canadian renders carry a
  `2 YEARS LIMITED WARRANTY` badge in the corner. Every Canadian retailer uses
  Midea's own asset, so there is no clean alternative for those models — the four
  Midea entries added on 2026-09-10 carry it. Fine on a New-in-Box unit, worth a
  thought on a used one, where our own warranty is one year.
### Every listed unit needs a stock photo (added 2026-10-05)
`data/images.json` is hand-filled and nothing forced anyone to fill it, so new
stock simply arrived without a picture: 28 models on `/shop` showed placeholder
art on 2026-10-05 (and `/feed` skips them, so they could not be advertised).
`modelsWithoutStockPhoto` (lib/images.js) now runs inside
`syncInventoryFromTracker`; the sync buttons warn with the model list
(`report.noStockPhoto`) and the nightly pass emails `SERVICE_EMAIL` while any
remain. **The fix is one key per model in `data/images.json`.** AJ Madison and
its CDN bot-block scripted lookups (403 even from a browser session) — fetch
those by hand in a normal browser, don't hammer it.

**Sales owns stock photos, and the Manager does it WITHOUT being asked (2026-11-19, owner).** Every sync runs `handlePhotoGaps` (`lib/catalog-sync.js`): `lib/stock-photo-finder.js` looks each photo-less model up on AJ Madison, then Frigidaire Canada's product-support page, and sets the photo (`setModelPhoto`) only if the page answers 200 AND names the model AND the image loads — never a guess; no match = nothing set. It emails `SALES_EMAIL` one note: what it set (to glance at) and what it could not find (a person adds those on Admin → Photos). Unfound models are retried at most daily (setting `stock_photo_autotried_v3`) and mailed once (`stock_photo_alerted`). **(2026-11-25)** A source that REFUSED to answer (403/429/5xx/timeout) is retried hourly and only mailed after 3 goes, and the email says what each source said. A cdn.shopify.com picture whose check is refused (not 404) keeps the link from the store's own catalogue. A model with no digits ("Laundry Centre") is never searched; bundle listings ("X & Y") are skipped; models past the per-run cap are not counted as failures. Max 8 per sync; production only (staging shares the DB). It also runs HOURLY on its own (`/api/cron/stock-photos`, minute 20, in `EXPECTED`) over the `products` table, so a new lot never waits for the nightly sync to get its pictures; that pass lists/delists nothing and never touches the tracker. The RS Manager's sales tools: `fix_stock_photos` (no confirmation), `stock_photo_gaps`, `set_stock_photo` (confirmed write, for the ones the finder misses). Sources, in order: AJ Madison, Frigidaire Canada, then ANY brand via (3) the open `/search/suggest.json` of seven Canadian Shopify appliance stores (`SHOPIFY_STORES` in the finder; the product TITLE must name the model) and (4) a web search whose result PAGES we fetch and check ourselves (page title/h1 names the model, og:image loads and is not a logo; the model only nominates pages, never an image URL; needs `ANTHROPIC_API_KEY`, untested end-to-end before shipping). Tested 2026-11-19 on the 27 non-Frigidaire models already on the site that AJ Madison lacks: sources 1-3 resolve 15; the rest (Shark, Samsung, GE, some Whirlpool/LG/Maytag) fall to the web search or a person. Manufacturer and big-retailer sites (Whirlpool, LG, Best Buy, Home Depot) block servers, so they are not direct sources.

**The Manager fixes photo gaps; it only reports what it could not (2026-11-25).**
`lib/stock-photo-finder.js` runs hourly and after every sync. `checkPhotos` raises a
model only once the finder has given up on it, with what it tried. A web-search page
counts when its headline names the model, its own product data declares it, or
Costco's "Item N | Model X" line does (Costco headlines carry no model). A failed
pass returns 500 so the health check sees a dead finder. Bump `PHOTO_TRIED_KEY`
when the finder learns a source, so given-up models are retried.

**Managed at `/admin/photos` (Photos tab, staff; added 2026-10-05).** Stock photo per
MODEL via `lib/model-photos.js` / table `model_photos` (migration 0011) — a row
WINS over `data/images.json`, the file stays as the fallback so nothing was
migrated. `imageFor` stays synchronous: overrides are loaded into an in-process
map (`warmModelPhotos`, 30s TTL) at the top of `getAll`/`getById`/`getMany` and
the sync. A pasted link is **previewed in the browser, never fetched
server-side** (CDNs 403 servers). Uploads go to the private Blob store under a
fresh key each time (`/api/photo` is cached an hour). The second tab manages
`unit_photos` through the existing `/api/admin/unit-photos`.

### The "To photograph" list (added 2026-11-04)
`lib/photo-queue.js`, `components/PhotoQueue.jsx` (first tab of `/admin/photos`), `GET /api/admin/unit-photos?queue=1`
(staff), `test/photo-queue.test.mjs`. Every unit on sale with no picture of the ACTUAL machine, worked down on a phone:
Photograph -> Take photo (repeatable) / Choose from phone -> Save -> it leaves the list.
- **"Has a photo" = our own `unit_photos` OR RS Ops's inspection set** (`photos` / `rsopsPhotos`), the two things the product
  page shows after the stock picture. The stock picture does NOT count. A unit RS Ops already shot is not asked for again.
- **Built from `getAvailable()` without `{ marketplace: true }`**, so sellers' and Vesta units never appear (we can't photograph them).
- Two buttons, no `capture` on the multi-select input (iOS makes `capture` camera-only). Photos are shrunk on the phone
  (`photo-pick.compressPhotos`). **A failed upload keeps the shots on screen** — never costs the rep the pictures.
- The spot (`currentLocations`) is shown when known and soft-fails to nothing.
- **The unit is CHOSEN, never typed in full** (the "Find a unit" tab searches as you type; `?find=` -> `findUnits`). The upload
  route runs the SKU through `resolveUnitSku` and REFUSES anything that is not on the AVAILABLE inventory list (active, not sold, not held by an
  order or checkout — the shop's own `unavailableSkus` test; the chooser offers only those too): on 2026-11-04 Roushi typed the
  MODEL number (PRFS2883AF) into the old free-text box, and two photos saved, loaded, and belonged to nothing. A model number now
  gets "pick the exact unit: <its SKUs>"; the SKU is stored as `products` spells it (case/space-insensitive). A unit booked in but
  not yet synced is refused until Sync inventory runs.
- **One photo per request** (`components/unit-photo-upload.js`). A serverless function takes ~4.5MB of body; two raw phone photos
  (2.8MB + 3.0MB) exceeded it, the platform answered with an HTML "Request Entity Too Large" page, and the screen tried to parse it as
  JSON. Photos are also shrunk on the phone first. Never go back to one multi-file request.

- `lib/reservations.js` — race-safe 30-min SKU holds in Postgres. `unavailableSkus()`, `isUnavailable()`.
- `lib/stripe.js` — Stripe Checkout (+ `app/api/stripe-webhook`). `lib/sheets.js` — read + writeSold via Google service account.
- `lib/auth.js` — bcryptjs + jose JWT cookie `bb_session`. `lib/db.js` — lazy `pg` pool (build never needs `POSTGRES_URL`).
- `lib/constants.js` — `phoneKey`, `torontoToday`, HST 13%, $95 delivery, COLLECTIONS, condition labels, `money()`, `pctOff()`. `lib/specs.js` — `seoDescription()`, spec rows. `lib/site.js` — `SITE_URL`.
- `app/` — `page.jsx` (home), `shop/`, `product/[id]/`, `cart/`, `checkout/`, `clearance/`, `order/[orderNumber]/` (status timeline), `track/`, `account/ login/ signup/`, `admin/` (ADMIN_EMAILS-gated order board + reservations + `/api/admin/migrate`), `policies/`, `contact/`, `api/*`.

## Meta / Facebook ads integration (added 2026-06-16)
- `components/MetaPixel.jsx` — base pixel + PageView on route change, rendered in `app/layout.jsx`. Renders nothing if `NEXT_PUBLIC_FB_PIXEL_ID` is unset.
- `lib/fpixel.js` — event helpers (ViewContent, AddToCart, InitiateCheckout, Purchase).
- `components/PixelView.jsx` — ViewContent on product pages.
- **Purchase counts PAID website orders only (2026-11-25).** Never from the browser. Checkout writes a
  `meta_purchases` row (migration 0083, also created at runtime) holding the pixel cookies;
  `/api/cron/meta-purchases` (every 10 min, `lib/meta-purchases.js`) sends it through the Conversions API once the order
  is paid (past `pending_payment`, invoice not owing; pay-in-person also needs a recorded payment or delivery),
  once per order, event time = order time. Staff invoices, walk-ins and earlier orders are never sent. A cancelled or
  unpaid order never counts; a refund after sending is not retracted. `/api/meta-capi` refuses `Purchase`.
- `app/api/meta-capi/route.js` — server-side Conversions API (hashes email/phone). Soft-fails if unconfigured; never blocks a page.
- `app/feed/route.js` — **Meta product feed (CSV) at `/feed`**. Reuses catalog + clearance + reservations + images. Columns: `id,title,description,availability,condition,price,sale_price,link,image_link,brand,product_type,google_product_category`. Clearance/discounts show as `sale_price` vs retail `price`. Placeholder-image units are skipped; sold/reserved → `out of stock`.
- **THE RULE:** feed `id` == pixel `content_ids` == CAPI `contentIds` == the unit SKU. If they ever drift, dynamic/Advantage+ catalog ads break.
- A unit under an admin hold longer than a rep may place (> 48h, e.g. a giveaway prize) is LEFT OUT of `/feed` (`setAsideSkus` in `lib/rep-holds.js`): listed as out of stock for weeks, Meta flags it as a product issue.
- A set-only pair gets ONE feed row (`SET_LISTINGS` in `lib/set-only.js`), filed under one SKU of the pair, priced at both less any live package, second photo in `additional_image_link`. The cart adds the partner itself.
- Note: there is also a pre-existing Google Shopping feed at `/api/merchant-feed` (RSS). `/feed` is the Meta-tuned one (adds `sale_price`).

### Live Meta asset IDs
- Business portfolio: **Bargain Bay - Shopify**, `business_id=1324307745784770`.
- Pixel / Dataset: **"Bargain Bay's Online Data"**, ID `1485393316082981` → this is `NEXT_PUBLIC_FB_PIXEL_ID`.
- Catalog (owned, NOT Shopify-managed): **"Bargain Bay - Vercel feed"**, Catalog ID `4715561388714620`. Scheduled hourly data feed pulling `https://bargainbay.ca/feed`, currency CAD. Pixel is connected to this catalog.
- Commerce account (Facebook + Instagram shop): "Bargain Bay", ID `1211523878112561`, on the owned catalog above (created 2026-12-03). The old Shopify-fed account `1061914982830967` was permanently deactivated that day: it was why the shop went stale. **Never attach the shop to a Shopify catalog.** The shop's checkout link is `/meta-checkout?products=SKU:1&coupon=CODE` (`app/meta-checkout`, `lib/meta-checkout.js`).
- Two **Shopify-managed** catalogs also exist (partner-controlled) — do NOT use them for ads; that's exactly the problem we left behind.

## Google Analytics / Google Ads (added 2026-11-30)
- GA4 `G-QL992BMC7Z` (property 487622317, under `bargain.bay.save@gmail.com`), linked to Google Ads 709-651-0801.
  `lib/gtag.js` + `components/GoogleTag.jsx`; `view_item`, `add_to_cart`, `begin_checkout` hang off the `lib/fpixel`
  helpers, `order_placed` fires at checkout.
- **Only public shop pages report** (`isPublicPage`, an ALLOW-list) with ad parameters only on the address: invoice,
  quote, order and client URLs carry private tokens. A new public section must be added to that list. The stream's
  history-based page views are OFF on purpose; `GoogleTag` sends `page_view`.
- **`purchase` counts PAID orders only**, sent by `lib/google-purchases.js` from the meta-purchases cron through the
  Measurement Protocol, on the same `PAID_WHERE` as Meta. Needs `GA4_API_SECRET` in Vercel (set in Production
  2026-11-30); unset, nothing is sent.
- In Google Ads the imported `purchase` is primary and `order_placed` secondary (observed only).
- **Store sales** (added 2026-11-30): `lib/google-store-sales.js` + `/api/cron/google-store-sales` (daily) rewrite a
  Google Sheet with every PAID staff invoice of the last 60 days (not web or salvage, Bargain Bay only), matched on
  SHA-256 hashed email / phone, for Google Ads Data Manager to import as the conversion `Store sale`. Anyone who opted
  out of email or texts is left out. ON since 2026-11-30: `GOOGLE_STORE_SALES_SHEET_ID` is set, the sheet is shared with
  the service account, the owner accepted the Ads customer data terms and the privacy policy says so ("Measuring our
  ads"). Change what is sent and that paragraph changes with it.
- **RS Solutions seats** (added 2026-11-30): `lib/google-rs-sales.js`, run by the same cron, reads
  rssolutions.ca `/api/ops/store-sales` (key `META_LEADS_KEY`, contacts already hashed) into RS's OWN sheet
  (`GOOGLE_RS_STORE_SALES_SHEET_ID`, set in Production 2026-11-30) for RS Ads 999-600-4611, conversion
  `Workshop seat paid in person`.
- **Enquiry forms** (added 2026-11-30): `gaEnquiry(name)` in `lib/gtag.js`, one event per form (`ENQUIRY_EVENTS`):
  quote request, price offer, reseller / affiliate / seller application, giveaway entry, text sign-up. Fired only after
  the server accepted it, never with anything typed, and only on public pages (the same forms on `/account` or an
  order page send nothing). A new public form needs its name added there. Phone and text taps on the shop send `phone_click` / `text_click`
  (`components/ContactButtons.jsx`) and the visit form sends `visit_request`. Not imported into Ads, so bidding is unchanged.

## Pricing rules (don't break these)
- **Every shown price ends in .49 or .99** (owner, 2026-12-02): `charmPrice` in `lib/constants.js`, nearest ending, never under cost or a
  consignment floor. Applied where our stock is read (`lib/inventory`), in `unitPrices` (public, member, typed), clearance and package
  prices. Delivery zones and online add-ons follow the same rule
  ($94.99 / $139.99 / $224.99; catalog overrides are rounded too). NOT applied to: client billing rate sheets (`lib/delivery-rates.js`), HST-in totals, retail strike-through, sellers' or Vesta prices, the tracker cells, or
  existing invoices/quotes.
- **HST 13%**, delivery from $95 / free Pickering pickup. CAD throughout. Delivery zones in `/policies/shipping` are distance-from-Pickering (`lib/delivery-zones.js`).
- **Member/wholesale:** 55% of retail on regular items, and 10% off the clearance
  price on clearance items. Approval-gated (`role=member`, `member_status=approved`).
  **Both are floored at the HIGHER of cost + 10% and $200 clear, and the floor is in
  `lib/pricing.js`, not in the data.** The $200 is only asked for where the unit can
  carry it — if the public price is less than $200 above cost, no member price can
  produce $200, so the percentage floor stands alone and the member keeps a real
  discount. Applying it unconditionally was measured against the 132 live units and
  would have stripped the member discount from 69 of them (from 22) while reaching
  $200 on none of the extra 47. It used to be pre-computed into `data/member-prices.json` — a hand-built
  table of 139 SKUs, last written 2026-06-15, that nothing regenerates — so every
  unit taken in after that date missed the lookup and sold to members at a bare 55%
  of retail with no floor at all. `costFloorOf` / `boundMemberPrice` are the one
  definition; the table is now just an override for the SKUs it happens to name.
  **The public price is the CEILING and is applied last, so it beats the floor:**
  where cost + 10% is already at or above what we list a unit at, a member gets no
  discount rather than a higher price — a member must never pay more than a regular
  shopper. That also means a deliberate below-cost clearance markdown still stands
  for members; only the extra 10% underneath it is floored. A cost of 0 (haul-away)
  is a real answer and floors nothing.
- **Minimum 10% off public for members (2026-11-12, owner).** `MEMBER_MIN_DISCOUNT` in `lib/pricing.js`: on the regular path the
  member price is the LOWER of (55% of retail / the June table) and 90% of the public price, then the cost floor still applies,
  then the public ceiling. Why: many units are listed near 50% of retail, so 55% of retail sat above the public price and 12 of
  109 units gave members nothing. Typed prices are exempt. Units whose cost + 10% is near the public price still get under 10%.
- **A TYPED member price is bound only by cost and the public price (2026-11-12, owner)** — `boundTypedPrice` in `lib/pricing.js`. The $200-clear
  and cost + 10% floors apply to the percentage rates only; they were refusing a typed $250 on a $100-cost cooktop that was plainly profitable.
  A typed price under cost is still lifted to cost.
- **A list price above the tracker's is a LIST-PRICE OVERRIDE (2026-11-13, owner).** The importer prices a unit as Retail x Condition % and
  IGNORES the sheet's Suggested Sale Price cell, so typing a price there does nothing. On `/admin/member-pricing` a public price ABOVE the
  tracker price now saves `list_price_overrides` (`lib/list-price-overrides.js`, settings key, `{sku: {price, tracker}}`), updates
  `products.price` immediately, and is re-applied on every sync (`syncInventoryFromTracker`), so it survives. A price at or under the tracker
  price is still a clearance markdown. "Back to tracker price" removes either. Retail and Condition are never touched.
- **The four member numbers are SETTINGS now, not constants (2026-10-28).** `/admin/member-pricing`
  (ADMIN; `lib/member-rates.js`, `lib/member-rate-rules.js`, settings keys `member_rates` and
  `member_price_overrides`) sets the 55% / 90% / cost + 10% / $200, and a typed member price for one SKU.
  The constants in `lib/pricing.js` are the DEFAULTS, used until something is saved and if the settings
  cannot be read. **Every change is previewed against live stock through `unitPrices()` — the same function
  `decorate()` and checkout use — so the screen cannot disagree with what a member is charged.**
  Hard limits live in `MEMBER_RATE_LIMITS`: the cost floor cannot go under 100% of cost, so no setting can
  sell a member something below cost. Overrides are still held between the floor and the public price.
  Rates are cached 30s per instance and a failed read keeps the last good value. Each save is in `audit_log`.
  A typed price applies to clearance units too (`unitPrices` in `lib/pricing.js`; it was read only on the regular path, so a typed price on a clearance unit was silently ignored until 2026-10-28), still held between the floor and the clearance price.
  Only an APPROVED MEMBER's price ever reads the saved rates. The June `data/member-prices.json` table still
  applies where no typed override exists.
- **`/admin/member-pricing` is one table (2026-10-28, owner).** "Adjust member pricing": every unit on sale, 50 per page, search by SKU / brand / model / name, and a public price and a member price typed in the row (`set_prices` on `/api/admin/member-pricing`). A typed member price is the same override as before (`member_price_overrides`); the old separate "specific price for one unit" form is gone. **A public price here is a clearance markdown** (`clearance` table, same consignment floor as `/api/admin/clearance`), so it can only mark a unit DOWN from its tracker price and the unit shows on `/clearance`; "Back to tracker price" removes it. To raise a public price, change Retail or Condition on the tracker. The four shop-wide rates are underneath in a fold.
- **Reseller front door (2026-10-28).** `/resellers` is the public landing page and apply form (header, footer and
  sitemap link it): signed out -> create account / sign in, then the existing `MemberRequest` form and agreement
  appear on the same page (`#apply`); pending -> "under review"; approved -> redirected to `/account/member`.
  **It quotes NO percentage** — the rates are editable now, so a figure written into marketing copy goes stale.
  `/account/member` is the approved member's dashboard (wholesale catalogue with their price, orders, open
  invoices and quotes); anyone else is redirected to `/resellers`. **Wholesale prices are shown to approved
  members only**, and only because `decorate()` itself gives a member price to nobody else.
- **Reseller applications are reviewed at `/admin/resellers` (2026-10-29, admin; nav tab "Resellers").** Same
  `AdminMembers` component and `/api/admin/members` as the fold on Operations (kept), so the two cannot disagree.
  Active members show orders / spent / last order (`memberOrderStats` in `lib/members.js`): orders placed while
  signed in to the account, pre-tax goods, cancelled left out. Guest or invoiced orders are not tied to the
  account and are not counted. The stats read soft-fails, so Approve still works if it ever breaks. The
  new-application email to the owner links here (it used to link to bare `/admin`). The nav tab carries a red
  pending count (`components/PendingBadge.jsx`, fetched client-side from `/api/admin/members?count=1` like the clock
  pill, so `AdminNav` stays a data-free server component; shows nothing at zero or on any failure).
- **An existing account can be made a reseller from the back end (2026-10-29).** "Add a reseller without an application" on
  `/admin/resellers` (`components/AddReseller.jsx`, `listUnappliedAccounts` / `addAsReseller` in `lib/members.js`, `decision: 'add'`
  on `/api/admin/members`, admin): lists accounts with no application (driver accounts left out), search, type the business name,
  approve. Same end state as an approval (role member, approved, "you're approved" email awaited), with `member_note` saying it was
  added by an admin and an `audit_log` row (`member.add`). Refuses a driver or an account already a member. Exists so a customer
  who signed up and never finished the form is not asked to apply again.
- **The member dashboard is a portal, not a table (2026-10-28).** `components/MemberPortal.jsx` on
  `/account/member`: category chips, **one row per model with a quantity stepper** (each + adds ONE specific unit,
  cheapest first, because every unit is one of a kind and the cart is a set of SKUs; "See each unit" lists them),
  a sticky **order tray** with subtotal, HST, savings (reads the same `bb_cart` the rest of the site uses), and
  **new since your last visit** and a **watchlist**, both in `lib/member-prefs.js` (settings row
  `member_prefs:<user id>`, no migration). **"New" is a comparison of SKUs, not dates** — `products` has no
  arrival date (`synced_at` is rewritten on every sync) but a SKU never comes back. First visit flags nothing; the
  baseline moves forward only after `SEEN_REFRESH_MS` (6h), so a reload keeps the badges (a test caught the first
  version advancing the baseline on the very visit that flagged them). A failed read never writes, or a database
  blip would empty somebody's watchlist. Watchlist terms are lower-case substrings of make / model / category /
  title, saved through `/api/account/member-prefs` (approved members only, member taken from the session).
  **Not built:** "total saved this year" (needs the public price stored on each order line — only what they paid is
  kept today) and a quote request from the tray (it links to /bundle).
- **Clearance keeps the standard ONE-YEAR warranty** (`warranty_months` default 12 — NOT the 3 months that was originally spec'd). Clearance threshold = units aged > 45 days.
- A real bug we already fixed: checkout/cart once charged full catalog price on clearance units. `lib/pricing.js` is now authoritative for both display AND checkout. Keep it that way.

## Reaching us, shop shelves and trust (added 2026-11-30)
- **Sales line** `SALES_PHONE` in `lib/constants.js`: (647) 943-7714 (owner). The Christina voice agent
  built for it is NOT taking calls. Call / Text in the header, product page, contact, footer, chat.
- **`/visit`** (`lib/visit-requests.js`): a REQUEST for a pickup or viewing time. It becomes an unassigned
  My Day follow-up plus an email to sales; a person confirms. It holds no unit and no order slot.
- **`/shop` has three tabs** (in stock / coming soon / Vesta, `shelfOf` in `lib/group-units.js`), 24 models
  a page, `?tab=&page=`. Grids order ready stock first (`readyFirst`). Filter counts are of the
  tab being looked at (`lib/shop-facets`).
- **Google reviews** (`components/GoogleReviews`, `lib/google-reviews`): up to 5, with the score, read
  LIVE in the shopper's browser from the Pickering listing "Bargain Bay" (`GOOGLE_RATING.placeId`) once
  the section scrolls into view. Never stored (Google's terms). Places API (New) is on in Google Cloud
  project `bargain-bay-sync`. Billable per view, held by a daily quota there; past it the typed score
  shows. Product pages show only the typed score. `REVIEW_URL` (delivery emails)
  points at the same listing; the driver QR is the `google_review_url` setting. The older "Bargain Bay
  Inc." listing is no longer linked.
- **Product page:** rating, warranty and the dead-on-arrival exchange sit above a plain final-sale note.
  The policy itself is unchanged and checkout still requires the tick.
- **Abandoned carts** can be cleared ("Spoken to") on the Sales dashboard: `clearAbandonedCarts`, kept in
  the `abandoned_carts_handled` setting; a cart returns only if something new goes into it.
- **The abandoned-cart list fills in what the cart lacks** (2026-12-07): phone/name from the account, customer
  record or a past order (labelled with where it came from), photo, condition, age, bought-before, and a
  customer link on every cart.

## Route map and Optimize route (added 2026-11-30)
- **A map is always on the dispatch Board and at the top of the driver app** (`components/RouteMap.jsx`,
  `DayRouteMap`, `DriverRouteMap`; data `lib/route-map.js`, `GET /api/admin/dispatch?view=route_map` and
  `/api/driver/route`, which shows a driver only their own stops). Drivers ALSO see where the other
  drivers and tracked vans are (`/api/driver/live`, `crewPositions`: name, position and age only, last
  12h; owner 2026-11-30), and their location chip says so. Keep it saying so. Unassigned stops show as "?" pins on the
  board. Pins carry the numbers on the cards. The road line comes from the Routes API with
  `GOOGLE_MAPS_SERVER_KEY` (`lib/route-geometry.js`), cached per run in the `route_geo_cache` setting.
- **Optimize route** (`routeDay`; a button on every driver column): finished stops keep their numbers, the
  stop the van is at stays next, the rest is ordered from there (else the last finished stop, else the base:
  CDA's depot for a CDA run, otherwise the warehouse). A second crew member gets the run they ride on. "Return to base" stays last and a load-at-base stop
  first. At most 24 stops are ordered (the rest follow). It runs ONLY when pressed, and ignores a
  transfer's pickup end. Drive times use traffic (`TRAFFIC_AWARE`: live today, forecast for 9am on a
  later day; plain times if that fails) and both maps draw Google's traffic layer. The traffic matrix
  is a dearer Google SKU, billed per stop PAIR on each press.
  Windows are constraints, not tiers (`lib/route-order.js`): late costs far more than driving, and a window
  that cannot be met is named. `dryRun: true` on the API works it out without saving. The old version put
  any window starting after 10:00 last, started in Kitchener by default and ordered the empty "To assign"
  column unless a driver was picked.

## Environment variables (Vercel → Project → Settings → Environment Variables)
See `.env.example` for the full annotated list. The site builds and browses with none of them set.
- `POSTGRES_URL` — accounts/orders/reservations/admin (Neon).
- `AUTH_SECRET` — login sessions. `ADMIN_EMAILS` — admin gate (comma-separated; admin user id=1 is service@rssolutions.ca).
- `SALES_EMAILS` — **sales-associate gate** (comma-separated). Since 2026-09-25
  this is the FLOOR, not the whole list: roles can also be granted in
  `staff_access` from /admin/operations without a redeploy (see below). Sales get the Sales dashboard, Quotes, Invoices (full invoice control: create/send/edit/mark-paid/void/refund), **Orders** and **Dispatch** — the surfaces you need to sell a thing and then get it to the customer. Cost-derived figures are hidden from them: the Profit KPI, the Profit column in sales-by-category, and the per-line cost input on the invoice form. Helpers live in `lib/auth.js`: `isAdmin` / `isSales` / `isStaff` (admin implies sales). Nav is filtered via `<AdminNav salesOnly>` and `<DashboardShell salesOnly>`.

  **Gate rule (rewritten 2026-09-08, by the owner). The line is NOT "money vs
  not" — sales handle money all day. It is THE CUSTOMER'S SALE versus THE
  BUSINESS'S BOOKS.**

  - **Staff** — everything a sale needs from the customer's side: quotes,
    invoices (create/send/edit/**mark paid**/void/**refund**), the orders board
    (`/admin/orders`, and `/api/admin/{orders,order-edit,schedule-delivery,order-rep,pod}`)
    including cancelling and refunding an order, and dispatch — scheduling,
    assigning drivers, pulling BB orders onto the board, the run sheet, POD.
    Plus **vendor drop-off intake** (`/admin/intake`, the consignment path on
    `/api/admin/{intake,unit-photos,sync-inventory}`) — booking in an appliance a
    vendor left at the loading bay, photographing it and putting it on the site.
    NOT the "Pending — tested working?" queue: see the vendor drop-off section.
  - **Admin** — what the business costs and earns, and what it pays people:
    cost and profit anywhere, the dashboards' Profit KPI and Profit column, the
    per-line cost input, `dispatch_expenses`, and on the dispatch board the
    **Times, Billing, Pay and Profit** tabs (hidden AND refused server-side —
    a hidden tab is not a permission), plus `charge_amount` / `pay_amount` on
    a job card, which ride on `canManageClients`. Payroll, the books, the
    ledger, the P&L, HST, campaigns, coupons and Operations stay admin as they
    were.

  When adding a surface, ask which of those two it is. If it is something a rep
  would do with a customer on the phone, it is staff.
- `SITE_URL` = `https://bargainbay.ca` (used by feed links, canonical, Clover redirects).
- `CLOVER_ENV` / `CLOVER_MERCHANT_ID` / `CLOVER_PRIVATE_TOKEN` — card payments (blank token = pay-on-pickup mode).
- `GOOGLE_CREDENTIALS` / `SHEET_ID` / `GOOGLE_SHEETS_TAB` / `SHEET_WRITEBACK` — sheet sync + sold write-back.
- `NEXT_PUBLIC_FB_PIXEL_ID` = `1485393316082981`, `META_CAPI_ACCESS_TOKEN` = (secret) — Meta pixel + CAPI. Both scoped to Production.
- `RESEND_API_KEY`, `IMAGES_BASE_URL`, `CRON_SECRET` — email, remote photos, cron protection.

## Deploy workflow
Push to `main` → Vercel auto-builds and promotes to Production (bargainbay.ca). DB bootstrap: deploy, sign in with an `ADMIN_EMAILS` account, open `/admin`, click **Run schema migration** (`/api/admin/migrate`).

**Schema changes go in `db/migrations/`** (added 2026-09-25), numbered, applied
in filename order, each in its own transaction, recorded in `schema_migrations`.
`npm run migrate`, `-- --status`, `-- --dry`. The button and the CLI run the same
code so they cannot disagree.

- **An applied migration is history.** The runner checksums them and REFUSES to
  continue if one changes — the file would no longer describe the database, and
  every later reading of it would be wrong. Write a new one.
- **A failure rolls back and stops the run.** Postgres has transactional DDL,
  which is the whole reason this beats re-running one big idempotent blob.
  Later migrations do not run: they may assume the failed one did.
- `-- migrate:no-transaction` on the first line for `CREATE INDEX CONCURRENTLY`.
- **`0001_baseline.sql` is not the whole database on its own, and `0023_runtime_schema.sql`
  is the rest.** (2026-10-09.) 30 files in `lib/` used to create their own tables at
  runtime, so a database built from migrations alone was missing 22 of them. 0023
  carries that DDL verbatim, every statement idempotent, so it is a no-op on
  production. **The `ensureXSchema()` functions were deliberately LEFT IN PLACE** —
  removing them is a separate, riskier change, and `jobs_type_check` is still
  rewritten from `JOB_TYPES` on every boot. `test/runtime-schema.test.mjs` builds a
  database from the migrations only and fails if the code reads or writes a table
  that no migration creates, so **a new `ensureXSchema()` needs a migration too**
  or that test names the table.
- **`next.config.mjs` must keep tracing `./db/migrations/**/*.sql`.** It named
  `db/schema.sql` exactly; a directory would have deployed EMPTY and the button
  would report "no migrations found" on production while working in dev.

## Invoicing, orders & what counts as revenue (changed 2026-08-22)
An invoice raises its **fulfilment order immediately**, not when it's paid — see
`createAndSendInvoice` in `lib/invoices.js`.

- The order is created `pending_payment`, dated to the **invoice date**, and
  linked via `invoices.order_id`. `markInvoicePaid` flips it to `confirmed`.
- Its units are held off the storefront by a long **reservation**
  (`OFFLINE_HOLD_MINUTES`), not by the order's status — so nothing tells the rest
  of the system the unit is *sold* until the money is actually in.
  `markUnitsSold` (and the tracker's Sold write-back) still happen at payment.
- **Revenue is booked on the invoice date.** `SALE` in `lib/analytics.js` is a
  predicate, not an IN-list: it counts settled orders *plus* a `pending_payment`
  order backed by an `open`/`partial` invoice. Deposits therefore count on the
  day of sale. The Revenue KPI splits "collected · still owing".
- `lib/finance-report.js` keeps its **own cash-basis `SALE`** on purpose — the
  books report money collected. Don't unify the two without deciding which basis
  each surface should use. `lib/customers.js` and `lib/campaigns.js` likewise.
- Void / delete / refund / per-line refund all cancel-or-shrink that order and
  drop its hold, which is what makes the dashboard self-correct.
- `expireReservations` **must** keep excluding invoice-bridged orders. They live
  in `pending_payment` with no `payment_method` until they settle, which is
  exactly the shape the 24h abandoned-checkout sweep cancels.
- The nightly backfill sweep only reaches back `LIVE_BACKFILL_DAYS` (14) for
  unpaid invoices; `backfillAllInvoiceOrders({ all: true })` — the Sync button —
  is the opt-in full pass. Reaching further on a schedule would move historical
  revenue and delist stock behind invoices nobody expects to be paid.

**A unit picked from stock starts with its condition's warranty** (2026-11-28): `defaultWarrantyMonths` (lib/constants) gives Refurbished
3 months and everything else 12, carried on `stockForInvoicing`. The rep can still change it. Invoices already issued were not touched.

`listInvoices({ q, status, limit, offset })` searches **every** invoice (number,
BB order number, name/email/phone, memo, line description, SKU); `status:
'unpaid'` is the open+partial meta-filter.

**Every sale has an INV number, storefront ones included.** Checkout raises an
invoice with `channel='web'` that ATTACHES to the order it just created
(`attachToOrderId`) rather than raising a second one — a second order would book
the sale twice. It is not emailed: the order confirmation already carries the
same itemisation and e-transfer box.

For a web sale **the order leads and the invoice follows** —
`mirrorOrderToWebInvoice` (in `lib/web-invoices.js`) maps order status onto the
invoice (confirmed/ready/out/delivered→paid, cancelled→void, refunded→refunded)
and does nothing else: no emails, no unit delisting, no writes back to orders.
A `manual` invoice is the opposite — it DRIVES its order — so the mirror only
ever touches `channel='web'` rows. Hooked into `updateOrderStatus`, `refundOrder`,
and the payment webhook.

`lib/web-invoices.js` exists as its own module **only to break an import cycle**
(`lib/invoices.js` imports `lib/orders.js`, so orders/reservations importing the
mirror from invoices.js closed a loop through the checkout path). Keep its
imports to `./db`.

**LANDMINE:** `expireReservations`' 24h abandoned-checkout sweep skips orders
protected by an invoice — that guard MUST stay scoped to
`COALESCE(channel,'manual') <> 'web'`. Every checkout now has an invoice, so
guarding on "has an invoice" would stop the sweep dead and let abandoned card
checkouts hold their unit forever. The sweep also voids the web invoices of the
orders it cancels.

**Every invoice records who raised it.** `invoices.created_by` (email — the stable
identity, matching the `SALES_EMAILS` gate) and `created_by_name` (snapshotted at
creation so the record survives a rename or a departure). Stamped **from the
session, never from the request body** — otherwise one rep could raise an invoice
in another's name. Quote conversions credit whoever converted; Sarah's phone
orders credit `sarah@bargainbay.ca`. The name is also pushed onto the bridged
order's `sales_rep`, which is what the dashboard's per-rep revenue leaderboard
reads — nothing populated that before, which is why the panel was always empty.
The invoice list has a "Raised by" column (click a name to filter) and a rep
filter including "No rep recorded" for invoices predating this.

**Editing a SETTLED invoice is allowed** (`updateInvoice` takes open/partial/paid;
void/refunded are closed records). Correcting an old sale adjusts it **in its own
month** — the bridged order keeps its `created_at` and only its total moves, so a
$1,500 May sale corrected to $1,300 in August moves May by −$200 with no second
record anywhere. Rules that must hold:
- a line kept at a **different price** does NOT move stock. It stays sold and off
  the site; the new price is pushed to `products.sold_price` and the tracker.
- a line **removed** relists its unit + `reverseTrackerSale`; a line **added** sells it.
- crossing the settled line re-syncs stock both ways. Going settled → owing
  un-sells the units but **re-holds everything the invoice still carries** —
  otherwise the edit puts a unit the customer is still buying back on sale.
- status is re-derived from the payment ledger. Paying more than the corrected
  total is reported as `overpaid`; no refund record is invented, because no money
  has physically moved.

## Sold units leave the website on their own (2026-12-07, owner)
An invoice holds its unit off the site at once; any payment marks it Sold. A unit marked Sold / Returned to
Vendor / Salvage by hand on the tracker is deactivated by `delistGoneUnits` (lib/sale-integrity.js) inside the
20-minute `sale-integrity` cron. It only removes; the nightly sync relists a row that is changed back.

## Where the sale came from (added 2026-09-15)
Every sale now records **how the customer reached us** and, where a person sent
them, **who**. `LEAD_SOURCES` in `lib/constants.js` is the fixed list;
`components/LeadSource.jsx` is the one field editor; `leadReport()` in
`lib/analytics.js` is the view, rendered by `components/LeadSources.jsx` on
`/admin/dashboard` under the per-salesperson table — that one says who CLOSED
it, this one says who SENT it.

- **`lead_source` is NOT `orders.source`, and merging them loses one of them.**
  `source` is first-touch WEB attribution (utm / referrer, `lib/attribution.js`)
  — machine-read, and it only exists for a storefront visit. `lead_source` is a
  human's answer, and it is the only thing that can ever describe a walk-in.
  Separate columns, so an ad-driven web order keeps its ad channel AND reads as
  a website lead. Both live on `orders`; the marketing dashboard's ROAS table
  still reads `source` and is untouched.
- **The report reads ORDERS, not invoices.** Revenue lives on orders (so the
  table agrees with the Revenue KPI on the same screen to the cent), and a
  storefront sale has no manual invoice anybody typed an answer into. The
  invoice carries its own copy because it is the document the rep filled in —
  reopening shows what they said, and an edit corrects it — and
  `createAndSendInvoice` pushes it onto the bridged order via `stampLead`, which
  **COALESCEs on an attach** so a web order's own answer is never overwritten.
- **Nothing is inferred at read time.** Checkout stamps `lead_source='website'`
  at insert (a checkout IS a website lead) and Sarah stamps `'phone'` (that is
  what she is). Both are facts about the channel, not guesses about the
  customer — `leadBy` is deliberately left empty rather than invented.
- **A fixed list, so the buckets stay countable** (same reasoning as
  `jobs.services`). `normalizeLeadSource` stores an unrecognised answer as NULL
  rather than as its own bucket: one free-text answer spelled four ways is four
  buckets. The "sent by" field CAN'T be a list — the point is finding out who
  they are — so both invoice screens offer a **datalist of names already used**.
  That suggestion list is the only thing stopping "Dave", "dave" and "Dave S."
  from becoming three referrers who are one person.
- **Required on CREATE, never forced on an EDIT.** The new-invoice form refuses
  to submit without a source (and without a name on a referral or a trade lead —
  "a referral" from nobody in particular is exactly the row the owner opens this
  report to chase). The EDITOR only refuses to CLEAR one: an invoice raised
  before this existed has no source, and making somebody fixing a typo on a
  three-month-old sale guess where that lead came from produces a guess that
  then counts. **The SERVER accepts a blank source from every path** — quote
  conversions, salvage, dispatch client billing and Sarah must keep raising
  invoices — so the insistence lives on the screen where a person is sitting in
  front of the answer.
- **UNRECORDED IS A ROW, NOT A GAP.** The panel leads with how much of the
  period nobody answered for, and prints "Not recorded" with its revenue. On the
  day this shipped that is everything: a report showing only the marked sales
  would have read as a complete picture of the month from its first hour. Every
  source is listed even at zero for the same reason — "no walk-ins this week" is
  a real answer and an absent row is not.
- `lead_by` is searchable from the admin search box, so a name on the referrals
  panel can be typed straight in to see that person's actual sales.
- **LANDMINE — `.dash-2col` could not shrink, and it was the whole page.** Fixed
  here because this panel found it: a `1fr` track's automatic minimum is its
  CONTENT, and `table.admin` carries `min-width: 760px`, so two tables side by
  side sized their own tracks to 804px each and blew a 1400px viewport out to
  1660px — the right-hand panel's Revenue column simply off the screen, with
  `.table-wrap`'s `overflow-x: auto` standing by and never asked to scroll.
  `.dash-2col > * { min-width: 0 }` is now in `app/globals.css`; it also fixes
  the four pre-existing dashboard panels (Top sellers, Sales by category, Top
  customers, Recent orders) that had it all along. Same family as the `.thumb`
  bug below. These two panels are nonetheless **full width**, because at half
  width the table only scrolls its own Revenue and Share columns out of sight,
  and those are the numbers the panel exists to show.

## An invoice's lot IS its order number (changed 2026-09-17)
`lotForInvoice` in `lib/intake.js`, used by `addIntakeLines` (the purchase-invoice
upload and the intake queue both land there). **The owner does not want a lot
renamed.** It used to be a minted `IN-<clock>`, so SecondShop's S-ORD115612 went
into the tracker as `IN-MU4H8DGQ`, RS Ops opened a second lot under that name for
appliances it had already booked in as SS-117082, and both had to be untangled by
hand.

- **Lot cell = the number as typed. SKU prefix = the same number made safe**
  (anything outside `[A-Za-z0-9._-]` becomes a dash — SKUs go into product URLs,
  photo keys and stickers). A minted `IN-…` is only the fallback for no number.
- **Numbering carries on** (`highestSkuNumber`). The 300-unit cap tells people to
  split an invoice into two commits; restarting at `-001` would have given the
  second half the first half's SKUs.
- **`appendTrackerUnits` refuses a SKU already on Main.** Everything downstream
  takes the FIRST matching row, so a duplicate is never an error anywhere — it is
  just invisible. The whole commit is refused, so nothing is half-added.
- RS Ops's manifest route reuses a lot that already exists by that id, so a
  second commit against the same order lands in the same RS Ops lot.
- **Not covered:** stock RS Ops booked in by hand first (its own `SS-<number>`
  lot) still arrives as a second lot when the invoice is committed afterwards.
  Nothing links the two automatically; that is a data fix, not a naming one.

## Stock that doesn't add up — RS Ops, the tracker and the sales (added 2026-09-17)
`lib/stock-reconcile.js` (server), `lib/stock-match.js` (NO imports — the invoice
form uses it too), `/admin/inventory-gaps` (**Stock gaps**, staff),
`/api/rsops/units`, `/api/cron/inventory-gaps` (daily, 12:00 UTC). RS Ops's half:
`/api/intake/own-units`, `/api/intake/linked`, `sendUnitsToTracker` in its
`lib/tracker.js`.

**Why:** on 2026-09-17, 64 of the 114 appliances RS Ops held were not on the
tracker. Purchase invoices were never uploaded, so nothing put them there; they
sold anyway on invoices with TYPED lines, so nothing marked them sold. The invoice
form's stock picker only listed units live on the website, so anything sold while
still in cleaning or repair — most of them — could only be typed.

- **RS Ops → tracker, immediately.** A hand-booked unit is sent when its
  assessment is SUBMITTED; the daily cron sweeps everything RS Ops holds for our
  own stock (not drafts, not shipped, never a client's lot). Each unit comes back
  `on-tracker`, `re-keyed`, `added` or `skipped`; RS Ops marks the first three
  `trackerLinkedAt`, and from then on its status changes reach the tracker like a
  manifest unit's (`fromTracker`).
- **`added` = a row marked `NEEDS INVOICE` in the Invoice column**, no cost, no
  retail, so it cannot reach the website. `isWaitingForInvoice` is a prefix test
  — the cell may carry "(lot name says PS-INV117057)".
- **`re-keyed`** is the S-ORD115612 / PS-INV116968 case: the invoice DID reach the
  tracker under intake-minted SKUs while RS Ops booked the same appliances in by
  hand. A row is renamed to the RS Ops number only when the lot's invoice number
  is in its Invoice cell, the model matches, it is unsold, RS Ops doesn't already
  use that SKU, and **no invoice line or reservation points at it** (`skusInUse`
  fails CLOSED). The old SKU is written into Tested Notes.
- **A HAUL-AWAY is marked, not left waiting** (added 2026-10-02). `HAUL_AWAY` /
  `isHaulAway` / `isHaulAwayLot` in `lib/stock-match.js`; `acceptRsOpsUnits`
  writes `HAUL-AWAY` in the Invoice column and a cost of **0** for any unit
  arriving from a lot whose name folds to "haulaway".

  Somebody pays US to take their old appliance away. There is no supplier, no
  paperwork, and nothing to wait for — but every unit RS Ops sends was marked
  NEEDS INVOICE, so 10 haul-aways booked in on 2026-09-30 joined the Stock gaps
  list and the daily email for ever. A list that shouts about rows nobody can
  ever action is a list people stop reading, which costs the rows that DO matter.
  RS Ops held 31 of them, so this was going to keep happening.
  - **Same reasoning as `CONSIGNMENT`**: an empty Invoice cell reads as a number
    nobody has typed in yet, so the cell has to SAY what the row is.
  - **The cost is a real ZERO, never blank.** Blank means nobody has looked it
    up; zero means there is nothing to look up. That difference is the whole
    point of the marker, and `lib/pricing.js` already treats a cost of 0 as a
    real answer that floors nothing.
  - **The LOT NAME is the signal**, because it is the only one RS Ops sends,
    folded case- and punctuation-insensitively like `supplierKey`.
  - It stops being waiting, so `fillWaitingRows` refuses it and a supplier's
    invoice can never absorb a machine nobody bought. The marker is NOT
    invoice-like, so `invoiceCellBlocked` still lets it be corrected to a real
    invoice number if a unit turns out to have been purchased after all.
- **The purchase invoice arriving later fills those rows — ONLY ONCE AN ADMIN
  APPROVES** (owner, 2026-09-17). Committing (upload screen or email queue) does
  not write matched rows: `requestFills` files one `stock_fill_requests` row per
  unit carrying the whole invoice line, and they come off the line's quantity;
  only the unmatched remainder is added as new units and sent to RS Ops. An admin
  answers on Stock gaps:
  - **approve** → `approveFillRequests` → `fillWaitingRows` writes cost, retail,
    vendor, invoice number and Lot = order number, re-checking each row against a
    fresh read. A row that stopped waiting or changed model is marked `refused`
    with the reason, never overwritten.
  - **reject** → the unit stays NEEDS INVOICE untouched, and the invoice LINE is
    added as a new unit (plus manifest) — commit held it back on the match, so
    rejecting must not lose the appliance the invoice paid for.
  - One open request per SKU (partial unique index); filing again replaces it.
    A unit with an open request is not offered to another upload
    (`pendingFillSkus`). The requests carry COST, so they are listed and answered
    by admins only — stripped server-side for staff on `/api/admin/inventory-gaps`.
  - If the approval table can't be written, commit adds every line as new and
    says so on screen, rather than holding appliances nowhere. **A row whose lot is named after a
  DIFFERENT invoice is never offered** (`pointsElsewhere`) — RS Ops typing
  MRU217BST for MRU21C7BST put another delivery's fridge at the top of the list.
- **An invoice whose stock is ALREADY on the tracker records its HEADER ONLY**
  (added 2026-09-29). `unitsOnInvoice` + `POST /api/admin/purchase-intake`
  actions `invoice_units` (read-only) and `record_header`, rendered by the
  "Record an invoice on its own" panel under the upload.

  It exists because the normal path cannot reach that invoice. RS Ops books a
  delivery in by hand, the paperwork arrives days later, and by then those rows
  no longer say NEEDS INVOICE — so `matchInvoiceLines` matches nothing and a
  commit would add every appliance a SECOND time. That left the invoice's HST
  with nowhere to go, and an unclaimed input tax credit is money. It was $902.60
  across five invoices on 2026-09-28.

  - **It writes to `purchase_invoices` and nothing else.** No units, no tracker
    write, no manifest to RS Ops. The tracker is READ, never touched.
  - **`units` is COUNTED from the tracker, never taken from the caller** — the
    whole point is that nobody is typing the units in. `sameInvoiceNumber`
    matches on case and punctuation only, and is deliberately NOT a substring
    test: "117036" must not claim "PS-INV1170361", and an empty cell must not
    match an empty query or every blank row joins the first invoice recorded.
  - **A row still WAITING is excluded**, even though its cell names the invoice
    ("NEEDS INVOICE (lot name says PS-INV117036)"). It carries no cost, so
    counting it would drag the reconciliation under the subtotal and make a
    correct invoice look wrong.
  - **`invoiceCostProblem` is the check that matters**: SUM(cost of those units)
    must equal the invoice subtotal, because every one of those costs came off
    this invoice. It WARNS, never blocks — an invoice can legitimately cover
    stock that is not all on the tracker. This is the check that catches a
    wrong cost: on 2026-09-28 a parser wrote each invoice's TAX as its last
    line's cost on five invoices and every individual figure still looked
    plausible ($258.08 for a dishwasher). One sum found all five.
  - `recordPurchaseInvoice` is an upsert on vendor + invoice number, so
    recording twice CORRECTS rather than claiming the credit twice. The screen
    says when it corrected an existing record.
- **THE INVOICE CELL IS CORRECTABLE** (added 2026-09-29). `setTrackerInvoice`
  (lib/sheets.js) + `invoices: [{ sku, invoice, lot?, vendor? }]` on
  `POST /api/admin/tracker-writeback`.

  Nothing could write that cell. `fillWaitingRows` only ever touches a row that
  still says NEEDS INVOICE — the row nobody has told anything. A lot RS Ops
  books in by hand carries whatever the floor typed in the Invoice column, so
  when the paperwork arrives days later there was no way to record it, and
  **until that cell names the invoice the invoice's own cost check has nothing
  to check**: `unitsOnInvoice` counted ZERO units against the $15,000
  Bertazzoni/Fulgor invoice (PS-INV117078, 21 rows booked as `SS-12345678`), so
  `invoiceCostProblem` stayed silent on a lot whose costs do not add up.
  - **It moves no money.** Cost, retail, condition and status are not writable
    here, and a field left out is left ALONE, never blanked — so a mistaken call
    can never empty the row it was pointed at.
  - **A row already naming a DIFFERENT invoice is REFUSED and named**
    (`invoiceCellBlocked`, in `lib/stock-match.js` with the other pure
    predicates). Overwriting it moves one delivery's stock onto another's
    paperwork silently, which is precisely how the S-ORD115612 / PS-INV116968
    tangle happened. A note, a filename, `CONSIGNMENT` or a NEEDS INVOICE
    placeholder is not a claim on the row and is replaceable. `force: true`
    overrides, per call.
  - Writing the same number twice is free, for the same reason recording an
    invoice twice corrects rather than double-claiming.
- **AND SO IS WHAT THE APPLIANCE IS** — `correctTrackerUnit` +
  `corrections: [{ sku, model?, make?, description?, category?, serial? }]` on
  the same route. A wrong model is not cosmetic: `modelsMatch` is what pairs a
  supplier's invoice line to a row already on the tracker, so a typo means the
  next invoice for that appliance matches NOTHING and books it in a second time.
  Two rows of the Bertazzoni lot were recorded as models that do not exist
  (`F8PGR366S2`, `F6PDF366S2`) and two of PS-INV117057 as `MRU217BST` /
  `MTE52M2BGG`; every one had to be worked around by hand first.
  **Identity only** — cost, retail, condition, status, sold price and the
  invoice are all unreachable from it, so correcting what a machine is can never
  move money or put something on sale. Omitted fields are left alone.
  **The unit's own rating-plate photo is the evidence**, not the supplier's
  list: RS Ops photographs a model sticker at intake, and on this lot the
  supplier's own spreadsheet was the less reliable of the two — it says in its
  own description column that one model was "assumed".
  - **It does NOT rename the SKU.** The lot cell and the Item ID are different
    things: RS Ops' photo blobs are named after the SKU (418 files on that one
    lot), so re-keying orphans every photograph. Renaming a LOT is a cell;
    renaming a SKU is a migration.
- **Model matching tolerates exactly three things** (`modelsMatch`): case and
  punctuation, O/0 and I/1, and a revision suffix of ≤3 characters on a model of
  ≥7. GRFS2853AF ≠ GRFN2853AF and MLTW ≠ MLTE on purpose.
- **Sales without a stock unit** (`unlinkedSaleLines`): appliance lines with no
  SKU, and SERVICE lines naming a model we hold, last 120 days, web invoices
  excluded. Stock gaps offers the unsold units of that model; `linkSaleLine` sets
  the SKU on the invoice and order line, then a paid invoice runs
  `markUnitsSold` (tracker Sold via the write-back) and an unpaid one holds the
  unit. **Nothing picks the unit automatically** — which of three identical
  dishwashers left is only known on the floor.
- **One typed line can sell several appliances, and linking SPLITS it**
  (added 2026-09-17). "2x Frigidaire … PRFS2883AFG/H" at $1,858.40 is one line
  for two fridges, and a line carries ONE SKU — every reader downstream (payment,
  refunds, the editor's stock diff, the order bridge, the packing slip, dispatch
  cargo) assumes it. Linking one fridge used to take the line off the list with
  the other still in stock. Stock gaps now takes ticks, and `linkSaleLine(itemId,
  skus[])` turns the line into one line per unit, in one transaction:
  - **The money adds back to the cent.** `splitAmount` (lib/stock-match.js, so
    the screen previews the exact figures) divides in whole cents with the
    leftover on the LAST line; `typed_amount` on a tax-in invoice and `cost` are
    split the same way, independently. Subtotal, HST and total are not touched
    and cannot move — which is why this is NOT an `updateInvoice` edit: nothing
    is relisted or re-sold except the units being linked.
  - **The bridged order line is split the same way** (found as before: same
    order, no SKU, same title and price). If it has drifted and can't be found,
    the invoice is still split and the screen says to check the order.
  - **The line keeps its place.** Copies land at the end in id order, so every
    line after it is re-inserted behind them (`moveLinesAfter`) — the invoice
    still reads fridge, fridge, Delivery. That changes those lines' ids, which is
    safe because nothing stores a line id (`updateInvoice` rewrites them all on
    every save). Columns are read from `information_schema`, so a column added
    later is copied rather than silently dropped.
  - A leading "2x " comes off the split lines' description (each IS one
    appliance); nothing else in the text changes. `quantityHint` shows "the line
    says 2x / 6 sets" as a HINT only — it never caps the count, because a
    washer/dryer "set" is two units and typed quantities are what's wrong here.
  - Refused: a SKU picked twice, sold on the tracker, or on any live invoice —
    re-checked under an advisory lock inside the transaction, so two screens
    can't put one unit on two invoices. One unit still works exactly as before
    (description untouched). Candidates per line went 8 → 24 for "6 sets".
  - **Lines linked to ONE unit before splitting existed are listed too**, in
    their own table ("Linked to one unit, but the line sold more"). INV-1204's
    two-fridge and two-stove lines had each been linked to their first unit, so
    they were not "unlinked" and never appeared. A linked line is listed only when
    its text names a quantity (`quantityHint`) and no other line on the invoice
    carries the same text (i.e. it hasn't been split). `linkSaleLine(id, skus,
    { alreadyLinked })` adds units to it: the unit already there stays first on
    its own row, and must match what the screen saw or it asks for a reload. On a
    paid invoice only the NEW units go through `markUnitsSold` — the existing one
    just has its sold price corrected (`products.sold_price` + the tracker's Sold
    Price cell), because re-selling it would re-stamp Date Sold with today.
 `PRFS2883AFG` and
    `PRFS2883AFH` (an ending of ≤3 characters after a slash replaces the same
    number at the end of the model). It split on the slash and offered only the
    first, so the owner's own example line could not find its AFH fridge. A
    token still only counts when it matches a unit actually in stock.
- **The invoice form: appliances are PICKED, not typed.** `stockForInvoicing` is
  everything on the tracker not Sold/salvage and not on a live invoice, priced
  from the catalogue when live. A unit line has a stock search instead of a text
  box; "Not from our stock?" allows an exception WITH a reason
  (`invoice_items.off_stock_reason`), and every such line is listed on Stock gaps
  daily. `stockRuleProblem` enforces it in `/api/admin/invoices` POST and edit
  ONLY — quote conversion, salvage, dispatch billing and Sarah keep their own
  paths. On an edit, lines already on the invoice (matched by description) pass,
  so old typed sales stay correctable; the editor marks them `legacy`.
- **The daily email** goes to `SERVICE_EMAIL` only when something is waiting,
  unlinked or awaiting approval, or the RS Ops call failed. "Check RS Ops now" on Stock gaps runs the
  same pass without the email.

### A cost typed on Stock gaps (added 2026-11-25)
`lib/unit-cost.js`, `test/unit-cost.test.mjs`. ADMIN only: each unit under "Waiting for a purchase invoice" has a cost box
(pre-tax; `set_costs` on `/api/admin/inventory-gaps`, logged in `audit_log`). It writes the tracker's Cost of Product cell, then
`propagateUnitCost` copies the new Total Cost to `products`, `salvage_units` (re-spread over parts if parted out) and sale lines.
A line is changed only where its cost is blank, 0 or the unit's previous total; a different typed cost is left and named. The row
STAYS NEEDS INVOICE, so the later invoice still matches; approving that fill carries its cost through the same function.
**The list (and the daily email and manager count) is only units with NO cost** (owner, 2026-11-25): NEEDS INVOICE and Cost of
Product blank or 0. A saved cost drops the unit off it.

### Sold and never in stock: the express add (added 2026-11-25)
`addSoldUnits` (lib/stock-reconcile.js), `add_sold` on `/api/admin/inventory-gaps`, ADMIN. Each "Sold without a stock unit" row takes a
cost (WHOLE line, pre-tax) plus optional model and unit count; Enter or **Save all** puts the unit on the tracker (`BI-L<line id>-<n>`,
lot `BI-SOLD`, NEEDS INVOICE; Sold and dated to the SALE when the invoice is paid), links the line (`linkSaleLine`) and saves the cost on the
invoice and order lines in the same transaction. Make and category are read off the line. A model we hold unsold is refused until saved a
second time. A save that fails after the tracker write finishes the same SKU next time. Keep the lot free of invoice-like codes or a later
purchase invoice will not match the row. **Not for vendor drop-offs** (nothing records the money owed).

## Finding the unit, and not adding it twice (added 2026-09-22)
Written after INV-1236: six appliances, one picked from stock, five typed through
"Not from our stock?" with the reason **"Already delivered"** — and after a
vendor drop-off put a fourth Hisense RQ22A4CSD on the tracker (VD-MU7671R18FL)
when S-ORD115612 had already put three there.

- **One stock search, `searchStockUnits` in `lib/stock-match.js` (no imports),**
  behind every picker: the invoice line, the invoice form's "Add from stock", the
  editor, the quote builder, and Stock gaps' suggestions. The floor says stove and
  fridge, the tracker says Range and Refrigerator — "LG stove" found 0 units live
  while "LG range" found 18. Appliance words have synonyms and match at the start
  of a word (so "washer" doesn't find dishwashers, and an over-the-range microwave
  doesn't answer "stove"); two appliance words are EITHER-OR ("washer dryer set");
  a size must agree with a size the unit states; a model matches with
  `modelsMatch`'s tolerance. **A word nothing in stock contains is set aside and
  SHOWN**, not allowed to empty the list — an empty list is what sends reps to the
  escape hatch.
- **"Not from our stock?" is a fixed list** (`OFF_STOCK_REASONS`) plus "Other:"
  with an explanation, checked on screen AND in `stockRuleProblem`. "Other" that
  says delivered/sold/gone/already is refused with the reason: a unit that went out
  is still ours, and picking it is what marks it sold. A reason saved before the
  list existed stands (`savedReason`), so old invoices stay editable.
  `fromInvoice` now reopens an off-stock line AS one — it used to come back as an
  empty stock search the editor refused to save.
- **"Not on the tracker? Book it in"** on an invoice line →
  `POST /api/admin/invoices/book-in` → `bookInForInvoice`. Model AND serial are
  required. **Refused, with no override, whenever `heldUnitsLike` finds the serial
  anywhere on the tracker, the model on any unsold non-salvage row, or either at
  RS Ops not yet on the tracker** — those come back to pick instead (an RS Ops one
  is brought across with `acceptRsOpsUnits` and picked under RS Ops' SKU). The
  owner's rule: the team must not add to the tracker at random, and somebody at
  the invoice form is not looking at the machine. A genuinely new unit goes on as
  `BI-…`, **NEEDS INVOICE**, no cost, no retail — off the website, and on Stock
  gaps' no-invoice list every day until its purchase invoice explains it.
- **The vendor drop-off form runs the same check** (in `/api/admin/intake`, before
  `addConsignmentUnit`). Model number now required. A matching serial is refused
  outright; a matching model stops and lists what we hold, and going ahead needs
  the serial plus a ticked "a vendor left another one", which is written into the
  row's Notes with who said so and which SKUs they were shown. The override exists
  here and not on the invoice because here somebody IS looking at the appliance.
- **Stock gaps suggests units for a line with no model number** (`loose: true`):
  brand + appliance type (+ size) through the same search, only when the line
  names both a brand and a type. Labelled on screen as the right KIND of unit, not
  a match — which one went out is the serial's call.
- **The book-in asks WHERE IT CAME FROM, and that is not cosmetic.** A vendor
  **drop-off** (today that is Abi) is booked as `VD-…` with the vendor on the row,
  `CONSIGNMENT` in the Invoice cell and a `consignment_units` record — stock we
  hold and do not own, with the money owed the day it sells. Miss that and the
  sale credits Inventory for a unit nobody paid for and the vendor is owed
  nothing on paper (see the consignment section). Anything else is `BI-…` /
  NEEDS INVOICE. Sales may book in a drop-off themselves (owner, 2026-09-22);
  the purchase-invoice path tells them to check with the warehouse first.
- **Stock by vendor** — `lib/stock-vendors.js`, the **By vendor** tab on
  `/admin/warehouse`, `GET /api/admin/warehouse?view=vendors`. Read from the
  TRACKER, not `products`: the units a vendor rings up about are the ones that
  are not listed — untested, in cleaning, waiting for a part. `groupRows` is pure
  and exported so it can be tested without a tracker; vendor names are folded
  case- and punctuation-insensitively (`Abi` and `abi ` are one vendor) and the
  first spelling seen is the one shown. **Cost is stripped server-side**
  (`withoutCost`) for a non-admin, same rule as the invoice form's cost box.
- **Quotes pick from stock too** (closed 2026-09-22). The builder's list is
  `stockForInvoicing` — everything on the tracker that isn't sold, not just
  what's live on the website, which is what made typing the only option for a
  unit in cleaning. Every line that isn't tied to a unit offers a per-line search,
  and submitting names those lines and asks for a yes. **It is a warning, not a
  refusal**: a quote is routinely written for something that hasn't arrived, and
  a quote reserves nothing. `convertQuoteToInvoice` returns `untied`, and the
  Convert button says how many lines reached the invoice with no unit, with a
  link to Stock gaps. `stockRuleProblem` is still NOT run on conversion — an
  accepted quote can't be edited, so refusing there would be a dead end.

## Vendor drop-offs — stock the sales floor lists itself (added 2026-09-10)
Some vendors just leave appliances with us. **No invoice, a cost agreed out loud,
and we pay them once the unit sells.** They arrive KNOWN WORKING, which is the
whole point: there is nothing for the refurb floor to test, so routing them
through `Untested` parks live, sellable stock in a queue waiting on an inspection
nobody is going to do.

`/admin/intake` is the tab (staff). `VendorIntake.jsx` → `addConsignmentUnit`
(lib/intake.js) → `unit_photos` (lib/unit-photos.js) → **Sync inventory from
tracker**, which is now staff-level too. Operations keeps the whole thing as its
`intake` fold for the owner's muscle memory — the SAME components, so the two
cannot drift.

- **This is the ONE path that writes Status itself**, and it is a deliberate,
  narrow exception to "Condition and Status belong to RS Ops". That rule exists
  because a machine's state should come from the thing that tested it; here the
  person filling the form IS the person who took the unit in and looked at it.
  It is a **separate function**, not a flag on `addIntakeUnits`, so an invoice
  manifest can never reach it by passing an extra field, and the route refuses
  any multipart body that isn't `mode: 'consignment'`.
- **Sales get the intake form and the sync button. They do NOT get the
  "Pending — tested working?" queue.** That queue is machines off the refurb
  floor, and calling one fit to sell is RS Ops's judgement, not a selling
  decision — so a non-admin can reach nothing on `/api/admin/intake` but the
  consignment POST. Same gate question as everything else: this is a thing a rep
  does with a vendor at the loading bay, so it is staff.
- **Condition and retail are REQUIRED here** and optional everywhere else,
  because the unit is going straight on sale. The tracker prices it as
  Retail × Condition%, and `lib/csv.js` **drops a priceless row without
  comment** — the unit would be added, synced, and simply never appear.
- **Qty is always ONE.** The photos are of a specific machine; stamping one set
  onto five SKUs shows a buyer a different appliance than the one they get.
- **The Invoice column is written `CONSIGNMENT`** (plus any note). An empty cell
  reads as an invoice number nobody has typed in yet; whoever settles up with
  this vendor has to be able to see off the tracker that the money is owed
  **on sale**, not already paid. The books know it too — see below.

### Tracker status "Returned to Vendor" (owner, 2026-11-30)
For a unit sent back: off the website and every picker, out of the vendor and stock-value reports, and its Cost of Product is
not counted (`lib/returned-formula.js` in the sheet; `isReturnedStatus` + `dropReturnedCost` in the sync). Parts and labour
spent on it still count. `POST /api/admin/tracker-writeback` `{ returnedStatus: { dryRun } }` installs the dropdown value and
formulas; `unsold` with `unsoldStatus: 'Returned to Vendor'` marks a unit. A consigned unit's agreement row is left as it is.

### Retail beats the drop-off floor (owner, 2026-11-30)
`consignmentFloor(cost, retail)` stops at 90% of retail (`CONSIGNMENT_MAX_FLOOR_PCT`; never under cost, never over retail; `consignmentFloors` reads `products.compare_at`), and an Abi row whose
condition the list rule does not name is held at retail too. A price a person types (clearance, list-price override) is not capped.
The tracker's old +20% Abi formula survived on the template row every new row copies; `vendorListRule` now takes `rows: [..]`
and swaps that buried wrapper for the retail-share rule (`upgradeLegacyUplift`), and never double-wraps a cell.

### Nothing a vendor dropped off is sold thin (added 2026-09-22)
**The owner's rule: a consigned unit goes out at no less than cost + 20%**, and
below that an invoice is REFUSED (an admin can override, per save). Consignment
stock is ours to sell and somebody else's to be paid for, so a thin sale isn't a
thin margin — it is our own money covering the vendor's cost.

- **THE TWO SIDES ARE QUOTED DIFFERENTLY AND THAT IS THE TRAP.** Abi's costs are
  **tax-included and carry no HST invoice we can claim** (owner, 2026-09-22), so
  $1,600 is $1,600 out of the bank. Our prices are **pre-tax** — the HST on top is
  collected for the CRA, not earned. So the floor compares our PRE-TAX price with
  his FULL cost. Comparing a tax-in selling price against it flatters every line
  by 13%, which on his LF25S6206S ($1,258.80 listed, $1,250 cost) is the
  difference between "thin" and "a loss".
- **UPDATE 2026-11-10 (owner): the INVOICE check (`consignmentFloorProblem`, and the `minPrice` hint on the line) only refuses a line under the vendor's COST (pre-tax price vs full cost), not cost + 20%.** The +20% floor still governs the storefront, clearance and coupons.
- `CONSIGNMENT_MIN_MARGIN_PCT` / `consignmentFloor(cost)` in `lib/constants.js` —
  one definition, `Math.ceil` because a floor that rounds down is not a floor.
  A cost of 0 floors nothing.
- **Four places enforce it**, because each is a different way to sell a unit:
  `decorate()` in `lib/pricing.js` clamps the storefront price UP to the floor
  (and the member price with it, which is capped by the public price anyway);
  `/api/admin/clearance` refuses a markdown under it; `/api/admin/invoices` POST
  and edit refuse a line under it (`consignmentFloorProblem`), checked on the
  PRE-TAX lines `priceInvoice` is about to store, so a tax-inclusive invoice is
  compared like for like; and `stockForInvoicing` carries `minPrice` so the rep
  sees the line before quoting. **The floor is the one cost-derived figure a
  sales screen is shown** — it is a price, not a cost, and blocking somebody
  without telling them the number is not a workable rule.
- **Abi is LISTED at a share of RETAIL by condition (owner, 2026-11-04), replacing the +20% uplift.** His cost is ~65% of
  retail, tax included. New in Box 90%, New Open Box and Scratch & Dent 85%, Refurbished 60% (`VENDOR_LIST_RULES` /
  `vendorListPrice` in `lib/constants.js`, applied in `lib/csv.js`). A condition the table does not name, or a row with no
  retail, keeps the tracker price untouched. The old `upliftedPrice` ran uncapped when a row's retail read blank
  (VD-MW2ILKUM54B listed $1,078.92 on $999 retail) and nothing compared a price to its retail; the sync report now lists
  any unit priced above retail (`report.aboveRetail`). **The same table is written into the tracker's Suggested Sale Price
  formula** (`applyVendorListRuleToTracker`, `POST /api/admin/tracker-writeback` `{ vendorListRule: { dryRun, revert,
  fixTyped } }`), wrapping the original formula so `revert` restores it exactly; it replaces the earlier x1.2 wrapper
  (`applyVendorUpliftToTracker`, legacy). Typed prices on Abi rows are listed by the dry run, never overwritten without `fixTyped`.
- **Every check degrades OPEN**: an unreadable `consignment_units` table means
  "nothing is consigned". Losing a real sale to a failed lookup is worse than a
  thin one.
- The **By vendor** tab counts units the TRACKER prices under the floor — the
  storefront won't sell them that low, but the row is where it gets fixed
  (Retail, or the Condition that multiplies it).
- `removeConsignmentUnit` + **"Not consigned"** on the ledger's owed panel: a
  unit booked in as a drop-off that was ours all along. The row is DELETED, not
  settled — marking it paid would record money leaving the bank that never did.
  A unit already settled is refused.

### Stock we hold but do not own
`lib/consignment.js`, table `consignment_units`, ledger account **2150 "Owed to
consignment vendors"**, and an *Owed to consignment vendors* panel on
`/admin/reports/ledger` (admin settles; an accountant can read it).

Two things were wrong by default, and both are silent:

- **`inventoryAtCost()` counted it as an asset.** We didn't buy it, and nothing
  is owed for it until it sells — so it overstated what the business owns AND,
  with no matching liability, overstated equity by the same amount. Consigned
  units are now excluded from every owned figure and reported on their own line,
  so the exclusion is never invisible. The guard is `NOT EXISTS` against a
  **separately-run** query, not a join: `one()` soft-fails, and a join against a
  table that doesn't exist yet would have returned zero stock. If the
  consignment table can't be read at all it falls back to the old answer
  (everything owned) rather than reporting no inventory.
- **The COGS entry credited Inventory (1200) for a unit that was never debited
  into it**, so inventory drifted NEGATIVE by the cost while the money owed to
  the vendor appeared nowhere. A consigned line now credits **2150** instead —
  the liability starts the day the unit sells, which is the deal — and clears
  Dr 2150 / Cr bank when the vendor is actually paid.

Rules that must hold:
- **The COGS query reads per LINE and splits in JS**, rather than joining
  `consignment_units`. `safe()` swallows a failed query, so a join against a
  missing table would have **silently deleted COGS from the entire ledger**. An
  unreadable consignment table degrades to "nothing is consigned".
- **It is settled per UNIT, not per document** — the vendor is paid for the
  appliance that went out, not for the five still standing here. That is why it
  is a separate panel from *Owed to suppliers* and not another row in it.
- **A typed amount beats the agreed cost.** Settling at a round number is
  ordinary, and the figure that left the bank is the one the ledger carries.
  Blank means "what was agreed".
- **The P&L needed no change.** Cost was already recognised per-unit at the sale,
  which is the right period either way. Only the balance sheet was wrong.
- **`recordConsignmentUnit` is best-effort at intake and the failure is SHOWN.**
  The tracker row is the record of the appliance and must not be lost over a
  bookkeeping write; the screen tells the rep the books don't know we owe for
  this one, because nothing else would.

### The photos, and why they are not on `products`
`unit_photos` is its own table, keyed by SKU, joined on read by `lib/inventory`.
**`upsertProducts` rewrites every column of a product row on every sync**, and
pressing Sync is literally the next thing the rep is told to do — a photo stored
in `products.image_url` would be gone before the unit was on sale. Kept apart, a
sync cannot touch them and a unit relisted later still has its pictures.

- Files go to the **private Blob store** at `products/<sku>-<n>.jpg` and are
  served through the pre-existing `/api/photo/<key>` proxy, so the storefront,
  the OG tags and the Meta feed all get a stable public URL on our own domain.
  The key sanitising in `lib/unit-photos.js` and in that route must stay in step.
- **`imageFor` does NOT look at them. The STOCK picture always leads** — card,
  buy panel, OG tag, Meta feed — and the real photographs come after it on the
  product page. Same rule RS Ops's gallery has always followed. This is the
  owner's call (2026-09-10) and it is about how the shop reads: a wall of studio
  shots at one angle on one background is what makes a listing page look like a
  shop, and a phone photo taken at the loading bay sitting next to eleven of them
  looks like a mistake. The real pictures are what close the sale, and they are
  one scroll down where a buyer is already looking for them.
  **The cost is real and is not hidden:** a unit with no manufacturer photo for
  its model falls through to the branded category placeholder, `hasRealImage` is
  false for a placeholder, and `/feed` therefore skips it — that unit cannot be
  advertised until a stock photo for the model exists in `data/images.json`. Do
  not "fix" that by quietly promoting our own photo for placeholder units: the
  ad would show a real machine and the landing page a placeholder, which is worse
  than not advertising it.
- Photos are attached by `withOwnPhotos` in `lib/inventory`, one query per page,
  and every read soft-fails to "no photos" — the storefront must render whether
  or not the table exists yet. **Not on the checkout read** (`getMany`): it
  renders no gallery and would be buying a query it cannot use.
- `POST /api/admin/unit-photos` adds more to a unit already booked in, because
  otherwise a photo mistake could only be fixed by deleting the unit and adding
  it again, which changes the SKU.
- **No `capture` on the library input** — same rule as the driver app: on iOS it
  makes an input camera-ONLY and ignores `multiple`. Two buttons.

**LANDMINE — "Synced 43 units" is not an answer to "is my fridge on the site".**
The tracker's Condition% / Suggested Price cells are formulas that recalculate a
beat after a row lands, and the importer drops a row with no price silently
(`markIntakeTested` sleeps and retries for exactly this reason). A rep who adds a
unit and presses Sync immediately gets a cheerful success message about somebody
else's stock. So the screen keeps what was added this session and asks
`intakeLiveStatus` afterwards: **per-unit ✓ live / not live yet**, with what to
check.

### The sync says what it SKIPPED (added 2026-09-10)
`readAvailableReport()` (lib/sheets.js) returns `parseTrackerCsv`'s report
alongside the units; `syncInventoryFromTracker` passes it through; both sync
buttons render it via `syncSummary` (lib/sync-report.js — **no imports, it runs
in the browser**).

This exists because of a live outage. The Settings tab's pricing tiers were
renamed to the current four condition labels, 61 rows still carried the retired
`Scratch and Dent` / `Used`, and with no matching tier their Condition % and
Suggested Sale Price went blank. `parseTrackerCsv` drops a priceless row **in
silence**, `upsertProducts` then deactivates anything absent from the import, and
the sync reported "synced 65" while half the storefront went dark. The number
that explained it — `skippedNoPrice` — had been computed all along and thrown
away at `readAvailable`.

- **`skippedNoPrice` is the one that matters**: rows the tracker calls Tested
  Working that the site will not show.
- **`skippedNotTested` is deliberately NOT surfaced.** It counts every sold,
  untested and salvage row — most of the tracker — so showing it would be a large
  alarming number that means nothing is wrong.
- The 60%-deactivation guard reports itself too: if it fired, the read was
  probably partial and the site is showing stale stock.

### Units sell while they are still being cleaned (added 2026-09-17)
`SELLABLE_STATUSES` in `lib/csv.js`: **"Tested Working", "Tested Working - Needs
Cleaning" and "Tested Working - Needs QA"** all reach the storefront (owner,
2026-09-17: stock that works shouldn't wait on a cloth). Everything else stays
off — untested, not working, waiting for parts, sold, salvage.

- **Still gated on a price.** A row in cleaning with no Condition has no price
  and does not list. That is the normal state of an ungraded unit, so it is
  counted as `skippedUngraded`, NOT `skippedNoPrice` — the warning that exists
  for the 61-unit outage below must only ever count finished "Tested Working"
  rows, or it becomes noise. On the day this shipped: 13 cleaning rows had a
  Condition (all set on purpose), 35 did not.
- **Know what you're publishing when you write a Condition.** Purchase-invoice
  intake can carry a condition off the supplier's invoice; with this rule a unit
  RS Ops then moves to cleaning is on sale from that moment, before QA. RS Ops
  routes a unit to cleaning even when its assessment says "Partially working",
  so a condition on such a row is a decision to sell it.
- **Photos: stock first, then the real ones after QA.** Nothing new was needed.
  `lib/rsops.js` reads RS Ops's `/api/storefront` feed, which only lists a unit
  that is `listed` — set when QA/admin approve its sale photos AND the unit has
  `publishIntent` (set by the admin decision for sellable decisions on our own
  stock; "clean, order parts, fix" does NOT set it, so such a unit needs
  "publish to website" ticked in RS Ops or its photos never arrive).
- The sync message says how many listed units are still in cleaning or QA.
- RS Ops's `lib/tracker.js` comment still says only bare "Tested Working"
  publishes — that is now out of date on its side.

### The intake screen says when a model has no stock photo
`GET /api/admin/model-photo?model=` (staff) → `modelImage()`, asked debounced as
the rep types. A vendor drop-off is usually a model we have never carried, so it
usually has no `data/images.json` entry — and since the stock picture leads, the
card is then a category placeholder AND `/feed` skips the unit entirely
(`hasRealImage` is false for placeholder art). The rep could not tell from the
form; the first drop-off shipped exactly this way and was noticed days later.
It **warns, never blocks** — the unit is perfectly sellable without one.

## A video of every unit (added 2026-12-03)
`lib/unit-videos.js` / `lib/video-rules.js` (no imports) / `lib/video-queue.js`, table `unit_videos` (migration 0092),
`/api/admin/unit-videos` (staff), public player `/api/video/<id>`, `components/{UnitVideo,VideoQueue}.jsx`.
Owner: photos can hide dents; a walk-around video leaves no room for error.
- Filmed on a phone from `/admin/photos` ("To film" list, or "Find a unit"). One video per unit; a new one replaces it.
- The file uploads **straight from the browser to the private Blob store** (client upload token); it never passes
  through a function. 250 MB cap. **iPhone HEVC is refused** with the camera setting to change.
- The player route **must keep answering byte ranges** (iPhone requires them), 4 MB per request.
- Product page: slide 2 of the gallery plus a "Watch the video of this exact unit" button. Not in feeds, cards or checkout.
- Videos are excluded from the off-site Blob backup.
- RS Ops has its own **Videos** tab (sales and floor) over `/api/ops/unit-videos` (`RSOPS_INTAKE_KEY`); it stores nothing.
  RS Ops keeps a copy of `lib/video-rules.js`: keep the two in step.
  Its cleaning job and unit page also film (`floor: true` on that route: the unit need not be on sale yet; the video waits by SKU).

## Internal notes and extras on orders and stops (added 2026-10-29)
`lib/order-notes.js`, migration `0044_order_notes` (**run Run schema migration after deploy**), `components/OrderNotes.jsx`,
`/api/admin/order-notes` (anyone with dispatch access: sales, coordinator, owner), driver notes via `PATCH /api/driver/jobs`
`action: 'note'` (+ `GET ?notes=<jobId>`), `test/order-notes.test.mjs`.

- **A note is for the next person handling the customer; never shown to the customer.** An **extra** is a note saying the
  crew did something that wasn't on the job. Open extras show as a yellow **Extras to bill** panel on the dispatch board
  (NOT scoped to the day on screen) and an "N extras to bill" badge on the stop card; **mark billed** clears one and moves no money.
- **Keyed on order AND/OR job.** A stop with a Bargain Bay order stores both, so the note appears on the orders board and the
  stop; an external client's stop carries job_id alone. Append-only; author from the session, never the body.
- Drivers add notes online only (not through the offline outbox): a failed save shows an error rather than queueing.
- Not built: extras carrying a suggested dollar amount, and a customer-visible note.

## The orders board has its own tab (added 2026-09-08)
`/admin/orders` (staff) renders the same `AdminOrders` the Operations page has
always folded away, and `lib/order-board.js` is the ONE loader behind both — the
orders, the drivers, the reps and the POD photos — so the two boards cannot
drift. Operations keeps its Orders fold for the owner's muscle memory.

It moved because the people who take the orders could not mark one paid, ready,
or out for delivery, and could not put a delivery on a driver's day: the board
was behind an admin-only page, so they sold the appliance and then asked
somebody else to press the buttons. Scheduling from here goes through
`assignDelivery`, which creates and assigns the dispatch job too — the board and
Operations must never disagree about who is delivering what.

Sales get the **whole** board, cancel and edit/refund included (`/api/admin/order-edit`
and the `[number]/edit` screen are staff for the same reason the invoice editor
is). The order editor carries `cost` through its state to preserve it on save and
renders it nowhere — check that stays true if that screen ever grows a column.

## Returns policy — final sale, 20% on every refund (2026-11-27, owner)
`lib/return-rules.js` (no imports) is the one definition; `lib/final-sale.js` stamps sales; `lib/refund-guard.js` enforces;
migration `0086_final_sale` (also applied at runtime by `ensureInvoiceSchema`); `test/return-rules.test.mjs`.

- **Rules:** sold for MORE than 30% off retail = final sale (no returns, refunds or exchanges); exactly 30% is not. Every refund
  keeps 20%. DOA within 24h of pickup/delivery = exchange (store credit if none comparable), final sale included. Damage /
  missing parts / wrong item: 24h; full refund only if WE got it wrong and cannot replace. Warranty is unchanged.
- **Dated** (`RETURN_RULES_FROM`): earlier sales keep the old terms — `returnTermsFor(createdAt)` prints the old summary on old
  invoices and the guard ignores them. Do not remove the old text.
- **"Sold for" is pre-tax, after discount lines / promo codes spread over the appliances.** A trade-in is not a discount.
  Retail = the product's `compare_at`, else the tracker's Retail. **No retail on record = not flagged**, and so is a typed line
  with no SKU.
- **Stamped on `invoice_items.final_sale` / `retail_price` at the sale** (create and edit); an edit re-judges against the
  recorded retail, never a newer one.
- **Enforced in `/api/admin/invoices` and Sarah's `refund_invoice`, not in the refund functions** (a seller who cannot fulfil
  must still be reversible). Staff cannot refund a final sale line, waive the fee, or give back more than 80% as money; an ADMIN
  can with "Override the returns policy" plus a reason (audit log says POLICY OVERRIDE). Money-only on an invoice with a final
  sale line: store credit, before delivery only (the cancellation button).
- Shown on: product page, cart, checkout (required tick box, browser only), order page and email, invoice page/PDF/email, the
  invoice line editor, Facebook captions, `/policies/returns`, and every agent prompt (`returnsPolicyBrief`).
- Not covered: the manager's money-only refund (owner-instructed), quotes carry no final-sale note, product cards in grids.

## Refunds — three shapes, one ledger (added 2026-08-26)
`/admin/invoices/<INV>/refund` is the whole refund surface (`RefundControl`).
Every path writes an `invoice_refunds` row, moves `invoices.refund_total`, and
takes the money **off the bridged order**, which is what makes the correction
land in the month of the ORIGINAL sale with no second record anywhere.

- `refundInvoiceItems` — the unit(s) came back: relisted, `reverseTrackerSale`,
  their money off the order.
- `refundInvoice` — the whole remaining balance. **Cancels the order** (that's
  what takes a fully reversed sale out of revenue even when the invoice is
  service-only).
- `refundInvoiceAmount` — **money only, moves no stock, ever.** A price
  adjustment after the fact, a goodwill credit, a deposit handed back. Capped at
  what was actually collected less what has already gone back (a `paid` invoice
  predating the payment ledger falls back to its total). The figure typed is
  what leaves the bank, so it is treated as **tax-inclusive** when the invoice
  charged HST and the order's subtotal/HST both move by their share. It posts to
  the order as its own negative line. Available on a `partial` invoice too —
  handing a deposit back used to require voiding the sale.

**The restocking fee (`RESTOCKING_FEE_PCT` = 20, the published policy in
`/policies/returns`) is money we KEEP, so it must stay booked as revenue.** The
returned line comes off the order and a `Restocking fee (20%)` line goes on in
its place; the order still totals what we actually earned. HST follows the money
on both halves — a restocking fee is itself a taxable supply in Ontario.

**LANDMINE — why the full and per-line paths cross over each other.** A full
refund *without* a fee cancels the order. A full refund *with* one cannot: that
would erase the fee. So `refundInvoice` with a `restockingPct` hands off to
`refundInvoiceItems` over every un-refunded line, and that path closes the
invoice out itself (`isFull`). They do not recurse — `refundInvoiceItems` only
calls back when **no** fee is kept. Keep the split: the per-line arithmetic works
off the LINES, and that is the only thing that stops a fee kept on an earlier
partial return from being refunded back out on a later one (totals-based maths
treats the retained fee as refundable and gives 80% of it away).

(Superseded 2026-11-27: Sarah's `refund_invoice` now keeps the fee by default — see the returns policy above.) Before then she called
both functions with the default 0%. Keeping a fifth of a customer's money is the
owner's call, not the phone agent's.

## Store credit (added 2026-11-04)
`lib/store-credit.js`, migration `0050_store_credit` (**run Run schema migration after deploy**), `/admin/store-credit` (ADMIN; on the
Reports hub), `/api/store-credit` (public balance check, balance only), `test/store-credit.test.mjs`. Owner's rules: a cancelled order's
deposit is non-refundable, 20% is kept as the restocking fee, the rest is issued as store credit; **no expiry; transferable (a code, anyone
holding it can spend it)**; usable at checkout AND on a staff invoice.

- **A credit is a CODE** (`SC-XXXX-XXXX`, no 0/O/1/I/L). Its balance is never stored: `SUM(store_credit_entries.amount)`, append-only (a
  trigger refuses UPDATE/DELETE). A restore after a failed sale is a new `adjustment` row. Spending takes a per-credit advisory lock.
- **Issuing** = the existing refund paths with `asCredit` (`refundInvoice`, `refundInvoiceItems`, `refundInvoiceAmount`; checkbox on the
  refund screen, plus "Cancellation: 80% as store credit" on the amount tab). `settleRefund` writes the refund row with `to_credit = true`,
  issues the code and emails it. **If the credit cannot be issued it THROWS, saying the refund was recorded and the customer is owed the
  money** - the invoice is already marked refunded by then.
- **Spending is a TENDER, not a discount**: an `invoice_payments` row with method `Store credit` (internal key `credit`, deliberately NOT in
  `PAYMENT_METHODS`, so no dropdown or phone agent can pick it). HST is therefore charged on the full new sale; it was reversed when the
  credit was issued. `applyStoreCreditToInvoice` (staff: "Use credit" on the invoice's payment control). A credit payment cannot be voided.
- **At checkout** the code is validated server-side, spent INSIDE the order transaction (like a coupon), and recorded as a payment on the
  web invoice; a credit covering the whole total settles the invoice and confirms the order. `orders.store_credit` holds the amount;
  the e-transfer amount shown on the order page and email is `total - store_credit`. Not offered with card payment (refused).
- **Books:** account **2170 Owed to customers (store credit)**. Refund-to-credit credits 2170 instead of the bank; a credit payment debits
  2170 instead of the bank. Invariant (tested): 2170 equals the sum of every credit's balance. Ask the accountant to confirm.
- **Not built:** staff cannot issue a credit that did not come from a refund; credit is not offered on the member portal; a partial-invoice
  cancellation still needs the amount tab (the invoice stays open, nothing cancels the order for you).

## Packages — washer/dryer pairs and whole-kitchen bundles (added 2026-10-28)
`lib/bundles.js`, migration `0043_bundles` (run **Run schema migration** after deploy), `/bundles` (storefront,
header + sitemap), `/admin/bundles` (ADMIN), `/api/admin/bundles`, `components/{BundlesManager,AddBundleButton}.jsx`,
`test/bundles.test.mjs`. Not to be confused with `/bundle`, the "ask for a custom quote" form.

- **A package names specific SKUs and one price** (stock is one-of-a-kind). It shows only while EVERY unit is still for
  sale, and only if its price beats the units' current prices.
- **The price reaches an order as a discount, worked out in `/api/checkout` from authoritative prices**: the units'
  prices minus the package price, only when the whole package is in the cart. It competes with a typed code and an
  automatic promotion (shopper gets the best ONE, never both) and is recorded as `orders.coupon_code = BUNDLE-<id>`
  with a "Package price" discount line. It is NOT a coupon row, so nothing is redeemed.
- **Floors hold**: each unit gives up at most price minus cost (cost + 20% for consigned stock), and saving a package
  below the units' total floor is refused. A member whose prices are already under the package price gets no extra.
- Buying the same units one by one still earns the package price; the "Add the package" button is only a shortcut.
- Marketplace sellers' and Vesta units are never packaged.

## Coupons & affiliates (added 2026-08-26)
`/admin/coupons` (ADMIN only — a coupon changes what the storefront charges,
which is not a selling-surface permission). `lib/coupons.js`, tables `coupons` /
`coupon_redemptions`, plus `orders.coupon_code` / `orders.discount`.

- **The affiliate lives ON the coupon.** An affiliate with no code has nothing to
  report on, and one with three codes is still one line in the report. The name
  is snapshotted onto `coupon_redemptions` rather than joined, so retiring or
  reassigning a code later never rewrites history. `commission_pct` is
  **reporting only** — nothing is paid out automatically.
- **The discount that reaches an order is always recomputed server-side.**
  `/api/coupon` prices the cart itself (never a subtotal from the browser) so the
  Apply button shows the same figure `/api/checkout` will apply — and checkout
  re-validates anyway. Same rule as `lib/pricing.js`.
- **A code that stops holding between Apply and Place order does not fail the
  sale.** Checkout drops it, charges full price, and returns `couponError` so the
  page can say so. Losing the order over a promo is the worse outcome.
- The discount comes off the **goods**, never the delivery fee (a third-party
  cost we pass through). HST is charged on what's left plus delivery.
- `exclude_clearance` narrows the eligible base to non-clearance units;
  `resolvePrices` now returns `onClearance` for exactly this.
- **The web invoice carries the discount as a negative `service` line**, so the
  paperwork totals what the customer pays. `createAndSendInvoice` /
  `updateInvoice` therefore accept a negative amount **on a service line only**
  (a negative unit line is a typo and would confuse the order bridge), and still
  require at least one positive line and a positive subtotal.
- **LANDMINE — one representation at a time.** The delivery fee is nowhere
  stored; every reader infers it as `total − subtotal − hst`, which a discount
  silently corrupts. So `orders.discount` is added back in wherever that
  inference is made (`updateOrderItems`, `OrderEditor`, the order page) — and
  when `updateInvoice` re-syncs an order it **zeroes `orders.discount`**, because
  the discount is by then a line item on the order and counting both would
  double it.
- Redemption is booked **inside the checkout transaction**, so a coupon can never
  be counted against an order that failed to be created. The 24h abandoned-
  checkout sweep calls `releaseCouponForOrder` — a checkout nobody finished must
  not burn a use of a limited-run code. An order a **human** cancels keeps its
  redemption (it was a real order) and simply reports no revenue.
- Deleting a coupon that has been redeemed **turns it off instead**, so nobody
  erases an affiliate's numbers by tidying up.

### A promo code on a staff invoice (added 2026-12-25)
`lib/invoice-coupon.js`, `POST /api/admin/invoices/coupon`, the "Promo code" box on the new-invoice form. Same rules as checkout;
it is a `Promo code X` discount LINE (never `orders.discount`), and raising the invoice books the redemption (use count, affiliate
commission). Not counted against a flat-plan rep's 10% limit.
- **The edit screen takes codes too** (2026-12-25): `components/PromoCode.jsx` is the one box for both screens. Applying a
  code on an edit releases whatever the order had booked and books the new one; removing its line gives the use and the
  commission back (`syncEditedCoupon`); an untouched line books nothing. The sale's own booking never counts against
  `maxUses` / per-email (`excludeOrderId`).

## Line kinds — discounts and trade-ins (added 2026-08-26)
A line was only ever `unit` or `service`, and every test in the codebase asked
"is it a service?" with unit as the else. Two more kinds broke that, so the
question is asked the other way round now: **`isUnitLine` (lib/constants.js) is
what decides whether a line carries a SKU, a warranty, a cost, and stock
movement.** `invoice_items.kind` and `order_items.kind` both hold:

| kind | sign | moves stock | on the van |
|---|---|---|---|
| `unit` | + | yes | delivered |
| `service` | + | no | — (a haul-away is the exception — see below) |
| `discount` | − | no | — |
| `trade_in` | − | no | **collected** |

### A haul-away is a SERVICE, not a trade-in (added 2026-09-24)
Asked for by sales. `INVOICE_SERVICES` (lib/constants.js) is the one-tap service
list on **both** invoice screens — it was a copy-pasted array in `InvoiceForm`
and `InvoiceEditor`, which is how those two drifted before `InvoiceLines` was
pulled out of them, and a service on one and not the other means a rep can add it
when raising the sale and not when correcting it.

- **The difference from a trade-in is which way the money goes.** A haul-away is
  a positive service line — the customer PAYS us to take their old machine and
  dispose of it. A trade-in is a credit against the sale. Both put something on
  the van going back, and that is the part that has to reach dispatch.
- **`jobFromOrder` tags the job `haul_away`** (the tag already existed in
  `JOB_SERVICES` and already renders on the board card, the run sheet and the
  driver's stop), plus a `HAUL-AWAY PAID FOR:` note, exactly as the trade-in does.
  Without it the pull produced an untagged stop and the crew found out at the
  door, with no room left on the truck.
- **Recognised by its TEXT** (`isHaulAwayLine`), because there is no line kind
  for it and there should not be: a kind is what decides SKUs, warranties, cost
  and stock movement, and a haul-away behaves like every other service on all
  four. The match covers what the rep typed as well as the preset.
- **Installation, haul-away and door removal reach the job from the invoice, and stay in step** (2026-10-14).
  `serviceInfoFromItems` / `syncJobServicesFromOrder` (lib/jobs.js): the job is cut once from the order, so an
  install added to the invoice later used to reach nobody. `updateInvoice` and the "Pull Bargain Bay orders"
  pass now re-sync open jobs (only the `trade_in` / `haul_away` / `install` tags are managed; hand-added tags
  survive; closed stops untouched). The packing slip (`/admin/packing-slip/<INV>`) lists them in a "do at the
  door" box and is open to staff, the dispatch coordinator and a driver for their OWN stop (link on the driver's
  stop card); it shows no prices. Staged imports (CDA etc.) tag `install` / `haul_away` from the service, notes
  and item text, or an Install / Haul away column.
- **Not to be confused with `jobs.collect_cash`** — that is a haul-away the
  customer pays the DRIVER for at the door, which no invoice knows about. An
  invoice line is money billed on the sale. The line editor says so, because
  charging both is charging twice.

- **Sign is enforced, never trusted.** A credit is TYPED as a plain positive
  number ("take fifty off") and STORED negative, so a subtotal is always just
  `SUM(amount)`. The flip happens at exactly two boundaries — `toPayload` /
  `fromInvoice` in `lib/invoice-lines.js` — which is what stops an edit negating
  the same line twice. `normalizeLines` in `lib/invoices.js` re-applies it
  server-side regardless of what arrived.
- A negative **unit** line is REJECTED with a message, never silently dropped:
  it's a typo, and deleting the appliance somebody just typed is worse.
- `components/InvoiceLines.jsx` is the one line editor, used by both
  `InvoiceForm` (new) and `InvoiceEditor` (edit). They were copy-pasted, which is
  how they drifted. The `5% / 10% / 15%` buttons snapshot a percentage **to
  dollars** on the spot — an invoice line is a figure, and re-deriving it later
  would move a total somebody has already quoted out loud.
- `order_items.kind` is what makes an order self-describing. Without it a
  trade-in and an appliance being delivered are both just a title and a price,
  and dispatch cannot tell them apart. NULL = unit (every pre-existing row).

**LANDMINE — refunding a line off a discounted invoice.** An invoice carrying a
credit charged LESS than its charged lines add up to, so refunding a line at face
value hands back money nobody paid. `refundInvoiceItems` therefore spreads the
credit across the charged lines (`creditFactorOf`): refunding a $1,000 unit off a
$1,000 sale that had $100 off returns **$900**, and the reclaimed $100 goes back
on the order as its own line so the order's items still sum to its subtotal.
Credit lines themselves are **not refundable** — you can't return a discount —
so they're excluded from the picker and from the "was that the last line?" test.

## Trade-ins — the unit that has to come back (added 2026-08-26)
We take the customer's old appliance in part-exchange and credit them for it. The
money is a `trade_in` line; the **logistics are the point** — a van that leaves
without it has left behind something we have already paid for.

- **Read live, never stamped.** `tradeInsForOrders` (lib/jobs.js) reads
  `order_items WHERE kind='trade_in'` on every board / run-sheet / driver load,
  exactly like `balancesForOrders` and for the same reason: a trade-in agreed on
  the phone at 11am has to be on the run sheet at 3pm.
- It shows on **five** surfaces, because each is the only one somebody looks at:
  the board card, the printed run sheet (boxed, so it survives a photocopy), the
  packing slip (both printed and emailed — the last paper read before the van
  loads), the driver's stop, and the driver's close-out.
- **The driver has to answer.** Close-out asks "Is their old unit on the van?"
  with no default. A `no` demands a reason and is written to `job_events` in
  capitals — a trade-in that was NOT picked up is what the office most needs to
  hear today, not next month off a stock count. `jobs.trade_in_collected` only
  ever moves forward, so a replayed close-out off the offline queue can't
  un-collect something already loaded.
- `importReadyBargainBayOrders` auto-tags the job `trade_in` and puts the unit in
  the job notes; **cargo excludes credit lines**, or the crew goes looking for a
  box called "Promo code SUMMER10".
- A job with no Bargain Bay order behind it (an external client) can carry the
  `trade_in` **service tag** by hand; every surface falls back to "see the notes"
  rather than showing nothing.

## Tax-inclusive pricing (added 2026-08-26)
The shop quotes both ways. "Twelve hundred out the door" is a tax-INCLUSIVE
figure, and the invoice still has to show it as $1,061.95 + $138.05 HST — an HST
registrant must state the tax separately. `lib/tax.js` does that split.

**The stored invoice is identical either way: line amounts are ALWAYS pre-tax.**
Tax-in is a way of *typing*, not a second way of storing money — nothing
downstream (the order bridge, refunds, dashboards, credit lines) knows or cares.
`invoices.tax_inclusive` records only how it was keyed, so reopening shows the
rep the figures they typed instead of $884.96 where they entered $1,000. It
changes no arithmetic.

- **The split is server-side.** `normalizeLines(items, { addHst, taxInclusive })`
  in `lib/invoices.js` converts, so create and edit can't drift and the browser's
  preview is never taken as read. The forms call the same helper only to preview.
- **The subtotal comes off the quoted TOTAL, not from dividing each line.**
  Dividing line by line and adding up drifts; the total is the number the
  customer was actually told, so that is the one that gets honoured. The rounding
  residue is then pushed onto the largest lines so the parts still add to the whole.
- **Roughly one cent-value in eight has no exact 13% split.** $100 tax-in is the
  standard example: $88.50 + $11.51 is a cent over, $88.49 + $11.50 a cent under.
  `exTaxOf` picks the closest and prefers to be UNDER rather than over, and the
  form says so out loud rather than letting a rep find an unexplainable penny in
  front of a customer.
- **Per-line cents are not recoverable, and that's fine.** [100, 100] tax-in and
  [100.01, 99.99] tax-in back out to the same pre-tax subtotal, so reopening may
  shuffle a cent between lines. The TOTAL is stable, re-saving an untouched
  invoice moves nothing, and the total is what was quoted out loud. Storing the
  typed figures as well would be a second representation of the same money —
  see the coupon landmine for how that ends.
- The mode is a **two-way** (`components/TaxMode.jsx`): before-tax or tax-in.
  Switching CONVERTS what's already in the boxes, so it reads the numbers rather
  than being a thing you must set first and remember. Credit lines convert too —
  a discount quoted tax-in is tax-in as well.
- **Nothing can be raised without HST any more.** Both invoice screens offer only
  the two modes, and the salvage screen's "Add 13% HST" checkbox — which
  defaulted to OFF, and is how zero-HST invoices got into the books at all — is
  gone; `/api/admin/salvage` now passes `addHst: true` unconditionally. Parts-only
  or not, it's a taxable supply.
- **`none` is nonetheless still a state an invoice can BE in**, because the
  historical ones are still in the database. Reopening one and hitting save must
  not silently add 13% to a settled sale, so the editor renders a third option
  *only* when the invoice it loaded already has zero HST; choosing a real mode
  retires it. Don't "tidy" that away — it's for records that already exist, not
  a choice anyone is offered.
- Sarah can raise a tax-in invoice (`taxInclusive` on `create_invoice`); a phone
  quote is exactly where "out the door" pricing gets used.

## Scheduled jobs (added 2026-08-27)
`lib/cron-jobs.js` holds what the scheduled work DOES; the `/api/cron/*` routes
are thin triggers over it. The orchestration used to live inline in the routes,
where it couldn't be composed and each one re-implemented the same
try/log/carry-on scaffolding.

- **The three jobs stay SEPARATELY scheduled** in `vercel.json`
  (`expire-reservations`, `sync-inventory`, `sync-ads`). Do not merge them into
  one entry: each scheduled invocation gets its own function time budget, so one
  combined pass would give all three what one of them gets alone — and the
  finance pass is already the long one.

  **Checked against the Vercel API on 2026-09-15: the project is on Pro, crons
  are enabled (since 2026-06-12), and all SEVEN entries are registered against
  the current production deployment** — including `freightcom` at `*/15 6-22`
  and `cda` at `5 */3`, both of which Pro allows. So **a cron that looks like it
  is not running is not a plan limit and not a schedule Vercel refused.** Look at
  what the job itself does instead; on 2026-09-15 the answer was a missing
  environment variable failing silently on every run. Note that the crons API
  exposes no per-run history, so "is it firing" and "is it working" are different
  questions and only the second one is worth asking.

  A scheduled job may still run anywhere inside its minute, so nothing here may
  depend on one job finishing before another starts.
- **`/api/cron/nightly` runs all three back to back** in one request. It is NOT
  scheduled — it's the catch-up path after an outage.
- **Order and timeouts are deliberate.** Cheapest and most time-sensitive first
  (a held unit is off the storefront until it's freed), and every call to
  somebody else's API is capped — a hanging request to Meta or Intuit must not
  eat the invocation and starve the finance pass behind it. Every step is
  independently caught: a cron pass is a sequence of unrelated chores, and one
  failing is a log line, not a reason to skip the rest.
- **`syncInventoryFromTracker` is the one step allowed to fail the response.**
  The rest is best-effort housekeeping; stale stock is what customers see.

## The general ledger (added 2026-08-27)
`lib/ledger.js` → `/admin/reports/ledger`. Double-entry, trial balance, balance
sheet, GL detail as CSV.

- **The journal is DERIVED, never typed.** Nobody here keys journal entries, but
  every document already implies its own: an invoice is Dr receivable / Cr sales
  / Cr HST, a payment Dr bank / Cr receivable, a stock invoice Dr inventory / Dr
  HST recoverable / Cr bank, a sale's COGS Dr cost / Cr inventory. `journal()`
  recomputes them on every read. Nothing to post, nothing to keep in sync, and
  the ledger cannot drift from the documents it describes. Do NOT add a stored
  journal table "for speed" without solving that drift.
- **Every entry is written as a balanced pair**, so the trial balance balances by
  construction rather than by luck. `outOfBalance` is displayed: if it is ever
  non-zero the bug is in `journal()`, not in the data.
- **Opening equity is computed, not asked for.** Assets − liabilities at the
  opening date. Asking an owner for "owner's equity" is asking the one question
  they can't answer, and a guessed figure would be silently absorbed.
- **Accounts payable is real** (`2100`, `purchase_invoices.paid_at`). Most of
  this shop's stock is bought on terms, so a supplier invoice credits PAYABLES on
  its date and the bank only when it's marked paid — often a different month.
  Booking it straight to the bank would understate cash and hide a live
  liability. `/admin/reports/ledger` lists what's owed and marks it paid.
- **Three expense categories are not expenses.** `Loan repayment` debits the loan
  account, `Owner draw` debits equity, and wages route to their own account.
  All three arrive in a bank feed looking like an ordinary withdrawal; booking a
  draw or a repayment as a cost understates profit by the whole amount.
- **`inventoryAtCost()` is the balance-sheet number, NOT the dashboard's
  "inventory capital".** That one counts `products WHERE active = true` — live
  sellable stock only. A balance sheet wants everything owned: sellable, bought
  but not yet listed (`active = false` and unsold), and salvage still on hand.
  Reaching for the dashboard figure understates assets, which is why the opening
  page computes and breaks out the right one.
- **LANDMINE — the bank balance is derived, not observed.** There is no accounts
  payable, so every entry assumes payment from the bank on the document's date;
  something bought on terms is treated as paid immediately. The consequence is
  specific and checkable rather than vague: `bankDrift()` compares the derived
  figure to a real balance, and the gap IS the measure of what the records are
  missing (unrecorded cash, credit purchases, owner draws). The page says this.
  When Plaid is live, wire the real balance in and make the comparison automatic.
- `SALE` exists in FOUR files in its accrual form (`lib/analytics.js`, `lib/pnl.js`,
  `lib/books.js`, `lib/ledger.js`) and as a plain status list in four more
  (`campaigns`, `customers`, `payroll`, `finance-report`). Still deliberate,
  still: change one, change all — and `test/sale-predicate.test.mjs` now reads
  them out of the source and fails if any copy drifts, so the rule is enforced
  rather than merely written down.

## CDA's live workbook — removed 2026-12-28
We no longer deliver for Canadian Discount Appliances, so the OneDrive sheet watcher (cron, panel, `cda_status`) was deleted.
Their client record, past stops and invoices stay. `MS_CLIENT_ID` / `MS_CLIENT_SECRET` are unused.

## Freightcom auto-staging (added 2026-09-10)

Parallel forwards a Freightcom "Pick Up Notification" and asks, in prose, for RS to collect it and
bring it to SecondShop. Three of those went missing on 2026-09-10 — confirmed to the client by reply
and on nobody's board — because the only thing that turned one into a stop was a person reading the
mail. `lib/freightcom-watch.js` now reads them.

- **It stages; it never boards.** Same rule as every other import: a batch waits on the Import tab
  until somebody approves it. An address a model read out of a PDF is a guess until a human agrees.
- **The BOL's consignee IS the drop** (owner, 2026-09-10): an Ontario delivery is driven to the
  address on the BOL. The one exception is a **Quebec-bound** load — pickup only, cross-docked at
  Burlington — and that is the EXISTING `quebecRule` in `lib/stop-import.js`, on by default for every
  staged batch. The watcher deliberately rewrites no addresses. A first draft redirected every row to
  SecondShop's warehouse on the strength of the covering email's prose ("bring it to SecondShop");
  that is wrong for every Ontario stop, which is most of them. **Don't infer the routing rule from one
  client's covering note.**
- **Dedupe is on the BOL number, not the Gmail message id.** The thread fills with replies carrying the
  same subject AND the same forwarded PDF; `source_msg_id` on `import_batches` (partial unique index,
  NULLs don't collide) holds `bol:PSC10392`. `alreadyStaged()` **fails CLOSED** — if it cannot tell, it
  does not stage, because a duplicate stop is worse than one that waits for the next run. A CANCELLED
  batch counts as staged: throwing one away is a decision, and re-staging would undo it every 15 min.
- **No `jobDate` is set.** The notification's shipment date is when the CARRIER wanted it moved, which
  is routinely not the day RS runs it. Left open it becomes the batch's first question.
- Trigger: `/api/cron/freightcom` every 15 min 06:00–22:00, plus **📥 Check Freightcom mail** on the
  Import tab — the same function, so the button and the schedule can never disagree. `?dry=1` reads and
  redirects without writing a batch.
- **Setup it needs:** the watched mailbox must be on `SARAH_EMAIL_INBOXES` (`resolveInbox` THROWS
  otherwise) and domain-wide delegation must cover **rssolutions.ca**, which the existing Sarah setup
  only proves for bargainbay.ca. The watcher returns `{ok:false, reason}` naming the mailbox rather
  than an empty result, so a delegation gap doesn't read as a quiet day.

## The dispatch coordinator's portal (added 2026-09-09)

The owner hired someone to run deliveries. They get dispatch and nothing else.

- **The role is DATABASE-backed** (`dispatch_access`, `lib/dispatchers.js`), for the
  same reason accountant access is: a hire starts on a Monday and might be gone by
  Friday, and revoking has to be two clicks, not a redeploy. Granted and revoked
  from the **People & access tab on the dispatch page itself** (the one-page
  rule), by an admin only.
- **Access was added, never widened.** `isStaff` / `isSales` / `isAdmin` in
  `lib/auth.js` are UNCHANGED, and a coordinator is on none of them — which is
  what makes every other surface in this app refuse them without knowing the role
  exists. Verified: /admin/{dashboard,operations,orders,invoices,quotes,payroll,
  campaigns,coupons,financial,reports/books,reports/pnl,agent} all answer "Not
  authorized". **If a coordinator can't do something, add dispatch — never put
  them in SALES_EMAILS**, which hands over the whole sales portal.
- **`lib/dispatch-access.js` is the only place the rule is written.** Every dispatch
  surface calls `dispatchAccess()` and gets `{ session, allowed, full, coordinator }`.
  `full` is the old `isAdmin` test renamed: admin-equivalent INSIDE dispatch, true
  for the owner and for the coordinator (the owner's decision — they run the board,
  the billing, the pay, the P&L and the costs). Sales still get `allowed` without
  `full`, exactly as before.
- **`isAdmin` still means strictly the owner**, and guards one thing: granting
  someone dispatch access. A coordinator appointing another coordinator is how a
  revoked hire gets back in.
- **Every dispatch surface must use the resolver.** Today that is
  `app/admin/dispatch/{page,print,pod/[id]}`, `app/api/admin/dispatch/{route,sheet,
  receipt}`, `app/api/admin/pod`, and `/admin` itself (which lands a coordinator on
  the board instead of the dashboard they can't open). **A new dispatch route that
  gates on `isStaff` silently locks the coordinator out of their own job** — the
  xlsx/BOL sheet route was exactly that mistake, caught by testing. The unmerged
  import-batches work (PR #215) adds more of these: give them `dispatchAccess()`.
- **LANDMINE in `/api/admin/dispatch`:** POST FALLS THROUGH to `createJob`, so an
  action that handler doesn't recognise silently creates a stop. The access actions
  were first written into PATCH, where `revisit` lives, and a grant attempt from the
  UI created a job instead. New setup-style actions go in POST, above the fall-through.
- The nav for this role is `<AdminNav dispatchOnly>`: the Dispatch tab, and a
  **Sign out** button (`components/NavSignOut.jsx`) because the portal is one page
  with no /account link and the warehouse browser is shared. No search box — it
  reaches customers, orders, invoices and quotes. No "View store" — on an
  rssolutions.ca host that is a link into the other company. Note `/logout` is NOT
  a route in this app despite being named in `proxy.js`'s allow-list; logging out is
  a POST to `/api/auth/logout`.
- **The coordinator still needs an ordinary account**: they sign up at `/signup`
  with the address that was granted. The grant is by email, so the order doesn't
  matter.

### Delivery email goes to the dispatch desk
`dispatch@rssolutions.ca` (`RS_DISPATCH_EMAIL` / `dispatchDesk()` in
`lib/constants.js`, overridable with the `DISPATCH_EMAIL` env var + a redeploy) is
the coordinator's mailbox, and it is now:
- where the **office copy** of every dispatch email goes (`DISPATCH_INBOX` in
  `lib/jobs.js` — completion, couldn't-complete, the lot). It used to fall through
  to `SERVICE_EMAIL`, the owner's inbox.
- the **reply-to and the letterhead contact on everything an RS Solutions client
  receives** (`brands.rs_solutions.contactEmail`), including the hosted invoice
  page. This is the half no mail rule can do: it decides where the client presses
  Reply. A redirect rule only catches what has already been sent to the wrong place.
- the default **From** for RS Solutions mail — but `RESEND_FROM_RS` is set in
  Production to the Service@ address and overrides it, so that env var has to change
  too. Resend verifies the DOMAIN, so the dispatch mailbox sends with no new setup.
**Don't confuse it with `DISPATCH_EMAIL` the constant** (`dispatch@bargainbay.ca`),
which is the storefront warehouse mailbox that packing slips are sent to. One letter
apart, different jobs.

## The books, and accountant access (added 2026-08-27)
`/admin/reports/books` — every source record for a period, each section
downloadable, plus the P&L built from them. `lib/books.js`.

- **Accountant access is DATABASE-backed, not an env var** (`accountant_access`,
  `lib/accountants.js`). Every other role here lives in `ADMIN_EMAILS` /
  `SALES_EMAILS`, which is right for people who work here and wrong for this one:
  an accountant is brought in for a season and cut off again, and that has to be
  two clicks rather than a redeploy. Hence `canKeepBooks(session)` in
  `lib/auth.js` is **async** where `isAdmin` is sync.
- **Revoking keeps the row** (`revoked_at` / `revoked_by`) rather than deleting
  it. Who had the financials, between which dates, and who let them in, is
  exactly what gets asked later; "we think we removed them" is not an answer.
- **What an accountant gets:** the financial dashboard, the P&L, the records
  pack, and the expense APIs — categorising and answering HST is the work they
  are here to do. **What they don't:** orders, inventory, pricing, payroll,
  dispatch, the admin search box, granting other accountants, and the
  QuickBooks/Plaid connect-disconnect panels. Linking a bank is an access grant,
  not bookkeeping, so those panels are `admin &&` inside an otherwise-shared page.
- **LANDMINE — this is a RECORDS pack, not financial statements.** There is no
  general ledger with double entry, no trial balance, no balance sheet, because
  there is no chart of accounts, no opening balances and no owner equity in this
  system. Cash on hand, loans, draws and retained earnings are absent. The page
  says so in as many words. Do NOT add a "balance sheet" that derives assets from
  inventory + AR and quietly omits equity — it would balance to nothing real and
  somebody would file it.
- `SALE` is copied in FOUR places in this form (`lib/analytics.js`, `lib/pnl.js`,
  `lib/books.js`, `lib/ledger.js` — the ledger one was never listed here).
  Deliberate — each surface would be worse if it silently disagreed — but change
  one, change all four. `test/sale-predicate.test.mjs` enforces it.

## Expense sorting, the ledger floor, and the P&L (added 2026-08-27)

### Where the books start
`getLedgerStart()` (`lib/finance.js`, setting `ledger_start`, default
`LEDGER_START_DEFAULT` = **2026-08-01**). **Both automatic feeds refuse anything
older**: QBO narrows its query to it, Plaid drops the transaction in
`mapTransaction`. The shop only started running on this system in August 2026 and
everything before that lives in whatever they used previously — importing it
gives a P&L stitched from two systems. Manual entry and uploaded purchase
invoices are deliberately **not** capped: those are a person recording something
on purpose.

### Sorting rules
`expense_rules` — a substring of a vendor name → a category, and optionally a tax
treatment. Both feeds run every incoming row through them, and
`applyRulesToExisting` sorts what's already in the ledger (a rule that only
helped future transactions would leave the pile that prompted it untouched).

- **Longest match wins**, so `canadian tire gas` beats `canadian tire`. Substring,
  not regex — these get typed by a shop owner between deliveries.
- **QBO's own account name beats a rule** when it has one: if the books already
  say Fuel, the books are more specific than a substring. A rule only fills in
  where QBO says nothing or "Uncategorised". For Plaid it's the reverse — a rule
  beats Plaid's guessed category, because the owner knows their own suppliers and
  Plaid has never heard of the wholesaler down the road.
- **The tax column is opt-in, and that is the point.** A rule saying "Esso carries
  13%" is the owner's judgement about a supplier they know. With no rule the row
  keeps `tax = NULL` and goes to the review queue. Never default it —
  auto-applying 13% is how invented input tax credits get onto a tax return.
- **Rule tax applies to Plaid only.** A bank line is gross, so `hst` splits it. A
  QBO line already carries its own tax figure from `TxnTaxDetail`, and overriding
  what the books say with a substring guess would be worse than the gap.
- `applyRulesToExisting` **only fills blanks** — a category set by hand, or a tax
  already answered, is never overwritten by a rule written afterwards.

### Suggesting the rules
`suggestExpenseRules` + the "Patterns worth a rule" panel. The difference between
another review queue and actually less work: two thousand transactions are rarely
two thousand different things, they're thirty patterns repeated.

- **It works on BANK DESCRIPTORS, not merchant names**, because a large share of
  this shop's spending is e-transfers with no payee: `SEND E-TFR *z27 SUPP`. The
  only signal is the suffix the owner types (`SUPP`, `EXP`), so `descriptorTokens`
  tokenises the whole descriptor and throws away what never repeats.
- **Reference codes are dropped by their `*` marker**, not by looking for digits:
  `*z27` has one, `*pAz` doesn't, and both are unique per transaction. Missing
  that makes every e-transfer look like a brand-new pattern.
- **Ranked by TOTAL, not count.** Ten $2,000 supplier transfers deserve the
  owner's attention before forty $4 coffees.
- Single words AND adjacent pairs are offered (`esso`, `esso circle`), and a
  short token is dropped when a longer phrase already covers ~the same rows —
  two suggestions for one decision is worse than one.
- Accepting a suggestion **saves and applies in the same request**; a rule that
  only helped future transactions would leave the pile that prompted it.

### The P&L statement
`lib/pnl.js` → `/admin/reports/pnl`, printable, CSV at `/api/admin/pnl`.
Revenue → COGS → gross profit → operating expenses itemised by category → net
profit, with the previous comparable period beside it.

- **Same basis as the Sales dashboard** — its `SALE` predicate is deliberately a
  copy. A statement that disagreed with the revenue dashboard would be worse than
  no statement; if one changes, change both.
- **HST is excluded throughout.** Revenue is ex-HST because the tax is collected
  for the CRA, not earned; expenses are pre-tax because the recoverable part
  comes back as an input tax credit.
- **It states its own two failure modes** rather than leaving them to be
  discovered: cost coverage below 95% (gross profit is flattering by whatever the
  uncosted units cost) and any expense rows with no HST answered (counted at the
  full charge, so both expenses and the remittance are overstated).

## Bank feed (Plaid) + QuickBooks — where expenses come from (added 2026-08-27)
Two independent feeds into the same `expenses` ledger, both dormant until their
env vars are set, both idempotent via `expenses.ext_id`.

- **Plaid** (`lib/plaid.js`) is the bank. `/transactions/sync` is a CURSOR
  endpoint — the cursor is persisted **after every page**, because a first pull
  of two years across several accounts will hit the function time limit and a
  cursor written only at the end would restart from scratch every night and
  never catch up.
- **The webhook is what makes it live** (`/api/plaid/webhook`). It carries no
  data we trust — it only triggers a pull with our own credentials — so the
  guard is "is this one of our items" plus a 60s throttle, not signature
  verification. Full JWT verification would be reasonable hardening; it is not
  what stands between this and bad data.
- **The nightly pull runs inside `runNightlyOps`**, beside the QBO sync — see the
  cron section below. "Pull now" on the Financial tab is the by-hand trigger.
- **What is deliberately NOT imported:** pending rows (they're replaced when they
  post), money IN, and `TRANSFER_IN`/`TRANSFER_OUT`/`LOAN_PAYMENTS`/`INCOME`. A
  credit-card payment is the same money as the purchases it settles — importing
  both counts every charge twice. A `BANK_FEES` row IS a cost and is kept.
- **An imported amount is GROSS and its tax is NULL.** The bank never saw the
  receipt. Guessing 13% on import would invent input tax credits on wages,
  insurance and US purchases. `listUnreviewedExpenses` + the "HST to confirm"
  panel is where a person answers them, in batches — one at a time is how
  thousands of rows never get answered at all.
- **LANDMINE — two splits, two rules.** `splitGross` (lib/tax.js) divides a known
  charge so the halves add back to it exactly; `exTaxOf` finds a subtotal that
  reconstructs a QUOTED total and may land a cent off. Expenses use the first,
  invoices the second. `bulkSetExpenseTax` does `splitGross`'s arithmetic in SQL
  so several thousand rows are one statement — keep it in step with the helper
  or the review screen previews a figure it will not produce.
- **QuickBooks** (`lib/qbo.js`) was already complete; it only ever needed
  `QBO_CLIENT_ID` / `QBO_CLIENT_SECRET`. If BOTH feeds are connected to the same
  bank account the same spend arrives twice under two different `ext_id`s —
  pick one per account.
- **LANDMINE — the sync window silently hides everything.** `syncQboExpenses`
  asks QBO for `TxnDate >= today - days`: 35 on the nightly cron, 90 from "Sync
  now". Books that haven't been posted to for a few months return NOTHING, which
  looks exactly like a broken integration. Found live on 2026-08-27: RS Solutions
  Inc. has **744** expenses in QuickBooks and the most recent is dated
  **27/04/2026** — four months before the sync ran, so a 90-day window matched
  zero of them. Hence "Import last 12 months" (365 is the route's cap), and a
  zero result that names the window instead of just saying "Synced 0".
- **LANDMINE — sandbox keys import a DEMO company's spending as if it were real.**
  Found live on 2026-08-27: the production site had been connected to Intuit's
  "Sandbox Company US 93dd" for 48 days, and 46 rows of a fictional landscaping
  firm's car washes and burger receipts were sitting in the expense ledger,
  marked "edit in QB" so the table offered no way to remove them. The panel said
  `CONNECTED` in green and nothing else. `qboStatus` now returns `env` and
  `sandboxCompany` (Intuit's demo companies are all named "Sandbox Company …",
  so the name is checked as well as the env var — the var can be changed without
  the stored tokens being redone), the panel says so in red, and the
  already-existing `purge_synced` action finally has a button. Sandbox and
  production keys are DIFFERENT keys: switching worlds means replacing both
  secrets, not just flipping `QBO_ENV`.

### Bank balances, and splitting one bank line (added 2026-11-04)
`plaidBalances` (lib/plaid.js, `POST /api/admin/plaid` action `balances`), shown in `PlaidPanel`; `splitExpense` / `unsplitExpense`
(lib/finance.js, `PATCH /api/admin/expenses` actions `split` / `unsplit`), **Split** / **Undo split** on each row of Operating expenses,
`test/expense-split.test.mjs`.
- **Balances use `/accounts/get`** (the balance Plaid last saw, refreshed with each transactions update, no per-call charge), NOT
  `/accounts/balance/get` (asks the bank live, billed per call). The panel prints "as of" and says it can run hours behind the banking app.
  A credit card's balance is what is OWED and is kept out of the "total in bank accounts" line.
- **A split is checked in whole cents against the bank's charge** (amount + tax) and nothing is written if it is off. The parent row stays and keeps
  part 1; the other parts are new rows with ext_id `<parent>#s2`... Each part picks its own category and HST mode (13% inside / none / decide later).
- **The record of a split lives in the `expense_splits` setting** (`{ parentId: { extId, orig, children } }`), because the bank feed re-sends a changed
  transaction and `syncPlaidTransactions` would otherwise write the full amount back over part 1 and count the charge twice. The sync loads
  `splitExtIds()` once and skips those lines; a bank-retracted charge, or deleting the parent, deletes the whole family. **Undo** restores the line
  exactly as the bank sent it (from `orig`). A part cannot be split again.
- The Operating expenses table now loads 1,000 lines (it was 100, whatever the period tab said), with a search box and "show 100 more".

### Categorizing the bank feed at scale (added 2026-11-05)
`/admin/categorize` (admin + granted accountant), `components/CategorizeWorkspace.jsx`, `/api/admin/categorize`, `lib/payee.js` (NO imports),
`listForCategorize` / `payeeGroups` / `bulkCategorize` / `restoreCategorized` / `annotateExpenses` in `lib/finance.js`, migration `0052_expense_categorize`,
`test/categorize.test.mjs`. Linked from the Financial page (once a bank is connected) and the Reports hub.
- **The unit of work is the PAYEE, not the line.** `payeeKey` strips what is unique to one transaction (`*nMU` reference codes, `#7045` store numbers, long
  merchant ids) so every "Home Depot" is one group and TD's `SEND E-TFR *nMU EXP` / `*Vav EXP` fold into one "send e tfr exp" group. A thousand lines become a few
  dozen decisions. The same code runs on the server and in the browser (no imports), so a group on screen is the group applied.
- **TD e-transfers carry NO recipient name.** The descriptor is a per-transfer reference code plus the memo the owner typed (EXP, SUPP). So "who was it sent to"
  is a field a person types (`payee_override`, "Who is this?"): it wins over the bank's name, is written to `vendor`, and the sync never overwrites it. Name a whole group at once.
- **The queue is `reviewed_at IS NULL`, not "category is blank"**: the bank's guess fills a category on arrival, so a blank test finds nothing. `cat_source`: `rule` (the
  owner's own rule, counts as decided), `guess` (Plaid's category or "Other", needs a person), `manual` / `bulk` (a person decided), `qbo`. Non-bank rows are reviewed on creation.
- **A person's decision is never undone by the bank re-sending the line** (`upsertExpense`): `manual`/`bulk` category and status are kept, and when the charge's total
  is unchanged the cost/HST split someone worked out is kept too. This also fixed an older bug: a re-sent line wrote the gross back over a pre-tax amount that still carried
  its tax, counting the HST twice. A changed charge takes the bank's figure and goes back to "HST not set".
- **What the bank said is kept** (`expenses.bank` jsonb + `payee`, `bank_desc`, `memo`, `account_label`): counterparties, payment_meta (reason, reference), original description,
  its category guess and confidence, location. The Sync asks for `include_original_description`. **Existing lines are filled in by a one-off re-read** (`DETAILS_V` on the item in
  `plaid_items`): the cursor restarts, and while it runs `fillExpenseDetails` only UPDATES lines we already hold, so a line somebody deleted does not come back and nothing a person decided changes.
- **Bulk apply sets category and HST in one statement** (`taxMode` hst / none / review / leave), mirroring `splitGross`. "Remember this payee" saves a rule only from
  `rulePrefix` (text literally in the descriptor, before any code or number) and never for a bare transfer ("send e-tfr" would sweep up every transfer). The response carries what
  each line was, and **Undo** restores it (rules the action saved stay; remove them under Sorting rules). Every bulk action and undo is in the audit log.
- **One category list** (`EXPENSE_CATEGORIES`) = the Costs section's wording plus Fuel / delivery, Wages, Tools / supplies, Other, Loan repayment, Owner draw. Marketing and Fees were
  merged into Advertising and Card & bank fees (migration + the schema's runtime pass rename saved rows and rules). **Interest is "Interest charges", not "Loan interest"**: the ledger
  routes any category matching /loan|repayment/ to the loan liability, and interest is a cost.
- **`saveExpenseRule` had never worked**: its `ON CONFLICT (match_text)` did not match the unique index on `lower(match_text)`, so adding a rule, or accepting a suggested one, threw.
- Not built: money-IN lines (e-transfers received are matched to orders on Payments in, not categorized here), per-payee keyboard shortcuts, and a receipt/attachment per line.

### Who an e-transfer went to — from Interac's own email (added 2026-11-05)
`lib/interac-names.js`, `/api/cron/interac-names` (hourly, heartbeat + `EXPECTED`), `listSubjects` in `lib/gmail.js`, **Find e-transfer recipients** on `/admin/categorize`,
`test/interac-names.test.mjs`. TD's feed carries no recipient on `SEND E-TFR *nMU EXP`; the confirmation Interac emails the sender does
("Your $1,356.00 transfer to OURR HOME & APPLIANCES has been successfully deposited", from `catch@payments.interac.ca`).
- **Setup (owner):** those emails land in `rssolutionsincc@gmail.com`, a personal Gmail the app cannot read. Add a Gmail filter forwarding mail from `payments.interac.ca` to
  `INTERAC_INBOX` (default `Service@rssolutions.ca`), and make sure that mailbox is on `SARAH_EMAIL_INBOXES` or `GMAIL_EXTRA_INBOXES` and covered by domain-wide delegation. Unreadable = a throttled (24h) email to Service@, and a 500 on the cron.
- **IT NEVER GUESSES.** A line is named only when exactly ONE email has its amount within the date window (email from 1.5 days before to 8 days after the debit) AND exactly one line fits that email.
  A dozen $500 transfers in a month stay blank. A name a person typed (`payee_override`) is never overwritten; each email is used once (`interac_used_emails` setting).
- Only `source = 'plaid'` lines that look like an e-transfer SENT and have no payee are considered, from the last 75 days. The note on a named line says where the name came from.
- Only the "has been successfully deposited" subject is parsed. A different wording from the bank would need another pattern in `parseInteracSent`.

## HST remittance — the Sales dashboard panel (added 2026-08-27)
`hstOwed()` in `lib/analytics.js`, rendered by `components/TaxOwed.jsx` on
`/admin/dashboard` directly under the revenue KPIs. Owner-only (`!salesOnly`),
same reasoning as the Profit KPI beside it.

- **Basis: the sale date.** Every figure is dated to `orders.created_at` — the
  invoice date for an invoice-raised sale — because HST is charged when the sale
  is made, not when the money lands. That is what an accrual filer reports, and
  it is the same basis as the Revenue KPI, so the two agree on screen.
- **The collected / still-to-come split is deliberate.** The liability and the
  cash position are different questions: on a deposit sale the tax is owed from
  the day the invoice was written, while most of the money arrives on delivery.
  The "collected, not yet remitted" card is the one that stops a good year
  becoming a bad quarter.
- **Refunds need no line.** A refund shrinks its order's `hst` in place, in the
  month of the original sale, so every total is already net of anything handed
  back. Don't add a "refunded" figure — it would double-count.
- **Quarters are calendar quarters** (most small registrants file quarterly), and
  a quarter with no sales still prints as zeros so a gap reads as a quiet quarter
  rather than as missing data. The quarter in progress is flagged; a part-period
  total read as a finished one is how a remittance comes up short.
- **LANDMINE — one live invoice per order.** The uncollected-HST expression takes
  the NEWEST live invoice (`ORDER BY i.id DESC LIMIT 1`), not a SUM over them —
  same guard as `balancesForOrders` in `lib/jobs.js`. Summing would report the
  same tax as uncollected twice. (`revenueDashboard`'s own `owing` still JOINs;
  if that is ever corrected, correct it the same way.)
### Input tax credits — the other half
`hstRemittance` nets **credits** off what was charged. They come from three
places, all dated to the document (accrual, same basis as the sales side):

- **Stock invoices** (`purchase_invoices.tax`) — the biggest one for this
  business. Captured when a supplier invoice is uploaded at intake: the extractor
  now reads the invoice's own subtotal/tax/total footer as well as the line
  items, and the review screen makes the owner CONFIRM the tax before it's
  claimed. A model reading a scan is not something to file on trust, so the
  screen also flags a total that doesn't add up or a tax that isn't ~13%.
- **Operating expenses** (`expenses.tax`) — entered by hand or synced. The form
  takes either the pre-tax cost or the receipt total and splits it (`lib/tax.js`,
  the same helper the invoice screens use).
- **Ad spend** (`ad_spend.tax`).

Rules that must hold:
- **`amount` stays PRE-TAX.** The P&L is built on it, and folding the recoverable
  tax into a cost would overstate every expense. `tax` is a separate column.
- **NULL is not zero.** A NULL `tax` means nobody has looked at that row yet.
  `coverage` reports how much of the year's recorded spending is still NULL, and
  when it's under 80% (or there are no credits at all) the panel relabels the
  total "at most" and says why. A remittance that silently treats unreviewed
  spending as tax-free overstates what's owed, and nothing would say so.
- **A stock purchase is NOT an expense row.** Unit cost already reaches the P&L
  per-unit through the tracker; putting the purchase in `expenses` too would
  double-count every appliance. `purchase_invoices` exists for the tax alone.
- **Re-uploading a supplier invoice UPDATES it** (unique on vendor + invoice
  number). Claiming the same credit twice is the way this feature could cost real
  money. An invoice with no number can't be de-duped and always inserts — a
  visible duplicate beats a silently merged pair.
- The QBO sync **no longer discards the tax**. It pro-rates `TxnTaxDetail.TotalTax`
  onto the share of lines that survive `EXCLUDE_ACCOUNT`, and a hand-corrected
  figure is never blanked by a later sync (`COALESCE(EXCLUDED.tax, expenses.tax)`).

**Still not captured:** anything that never becomes a record — cash spends, bank
and e-transfer activity nobody enters. That is the gap `coverage` is there to
make visible.



## Client contacts and the client delivery portal (added 2026-11-02)
`clients.contact_name` (migration 0046, which also fills in Canadian Discount Appliances: Matt Graham, Matt@grahams.ca,
(519) 658-3409 — an UPDATE only, no seeded rows), **Edit** on each client in Dispatch -> People & access
(`DispatchSetup.jsx`, POST `action: 'client'` with `id`), `lib/client-portal.js`, `/client/<id>?t=<token>`,
`/client/<id>/job/<jobId>`, `/api/client/pod`, `test/client-portal.test.mjs`.

- Invoicing a client with no email used to say "add one" with nowhere to add it; the client list could only ADD.
  `upsertClient` on an edit keeps any field not passed (notify/active are `undefined`, not false) and validates the email.
- The invoice carries the client's phone and "Attn: <contact>" in the memo; letterhead reads **GST/HST#** (same number as `HST_NUMBER`).
- **The portal is a private link, not a login.** Token = `linkToken('client', id)` (HMAC, derived, not stored). Every query is
  scoped by client_id, so changing an id in the URL returns nothing. It shows times (time in/out, minutes on site), the POD form,
  signature and door photos. It NEVER returns `pay_amount`, `job_events` or order notes. `/client/` is in `proxy.js`'s allow-list.
- **`/client/demo`** (and `/client/demo/job/<n>`, `/client/demo/invoice`) render the same pages from invented data in
  `lib/client-portal-demo.js` — no database, no real names — so the owner can see what a client sees before a link is sent.
- **Clients add their own deliveries** (`ClientRequestForm`, `POST /api/client/request`, `createClientRequest`): name, phone,
  email, address, units, services (`CLIENT_SERVICES`), notes, optional preferred date. It lands as an UNSCHEDULED stop,
  `source = 'client_portal'` (card says "requested by client"), emails the dispatch desk, and sets NO price. A preferred date goes
  in the notes, never on `job_date`, or it would look scheduled with nobody assigned. Capped at 60 an hour per client.
  Staff assign the driver/day and set the charge as for any stop. The client sees past, present and future stops, scoped by client_id.
- **RS client invoices use the client layout** (`components/RsInvoiceDocument.jsx`, and `renderRs` in the PDF route): reference /
  customer / services per row (`lib/invoice-job-line.js`, written by `invoiceClientJobs`, read back by `jobsForInvoice`), GST line,
  each row a link to that stop's POD (PDF rows are link annotations). The line -> stop link is derived from the text, not stored.
  `clients.address` (migration 0047) prints under "Invoice for". `/client/*` renders with no storefront chrome (`SiteChrome`).
- **The portal asks for a PASSWORD (added 2026-11-02).** The link names the client; a password the office sets per client
  (Dispatch -> People & access -> Edit -> Portal password, admin only; `client_portal_password`) lets anyone holding it in — one
  shared password per company, no accounts. `lib/client-portal-auth.js`, `lib/client-portal-session.js` (`portalAccess`),
  `/api/client/login`, `ClientPortalLogin`, migration 0048 (also created at runtime by `ensureJobSchema`).
  FAIL CLOSED: no password set = nobody gets in ("Almost ready"). bcrypt hash, never sent to a browser (the client list returns only
  `portal_password_set`). A signed httpOnly cookie `bb_cp_<id>` (30 days) is bound to a digest of the CURRENT hash, so setting a new
  password — or "Switch portal off" — signs everybody out; use it when somebody leaves. Wrong guesses are counted in
  `client_portal_attempts` (10 per client or 5 per IP per 15 min locks). Pages, `/api/client/pod` and `/api/client/request` all call
  `portalAccess`; **a new client API must too.** The emailed invoice link (`/invoice/<n>?t=`) is separate and stays token-only.
- **Invoices section** on the portal (`listClientInvoices`): invoices raised from that client's stops, balance owing, due, overdue.
- Staff copy the link with **Copy client link** on the client row; an RS invoice page also links to it.

### When the bank asks for a sign-in again (added 2026-11-30)
`ITEM_LOGIN_REQUIRED` sets `needsReauth` on the item; the balance card at the top of `/admin/financial` shows **Sign in again** (admin only,
`components/plaid-link.js`, shared with the bank feed panel). Plaid's update mode keeps the same token, so success posts `reconnected`
(clear the flag, pull) and **never exchanges a token or resets the cursor** - a reset re-reads history in "details only" mode and the missed
lines would not become expenses. A newly linked bank starts at `DETAILS_V` for the same reason.

**A phone number is required on every invoice a person raises or edits** (owner, 2026-12-31; `phoneProblem` in
`lib/constants.js`, 10+ digits): new invoice incl. quick sale, edit, approval request, quote conversion (asks for one if the
customer has none on file), salvage and Sarah. Not on dispatch client billing, which is automatic.
The website asks too, checked on the SERVER (`contactPhoneProblem`): checkout, offers (guest and reseller; a reseller with
no number on the account is asked once and it is saved), bundle quote requests and lot requests. Offers and orders are
different routes, so a new one must call it.

## Dispatch — deliveries & service calls (added 2026-08-25)
The daily run sheet used to be built by hand because the work comes from several
client companies through several channels (email, spreadsheet, phone) and no one
system holds it all. `/admin/dispatch` is the board; `/admin/dispatch/print` is
the paper run sheet that replaces it.

- **A job is NOT an order.** Orders carry money, tax, inventory and revenue
  meaning; a service call run for another company carries none of it, and putting
  it in `orders` would pollute every revenue query. A Bargain Bay delivery is a
  job that links back via `jobs.order_id`. See `lib/jobs.js`, tables `jobs` /
  `job_items` / `job_events` / `clients`.
- **Delivery windows are promised to customers and set per job by the team —
  they can start at ANY hour.** So an arbitrary `window_start` / `window_end` is
  the real input; `WINDOW_PRESETS` are only one-tap shortcuts. Routing (phase 3)
  therefore sorts by `window_start` and may only reorder stops whose windows
  OVERLAP — a route can never be resequenced across a promise, which is what
  keeps the cheap Directions API sufficient instead of the fleet solver.
- **A service call is raised against one of OUR sales or an external client.**
  The form asks which first: "Something we sold" searches past buyers (name /
  email / phone / BB- number), then lists their orders — picking one fills the
  address, names the unit, and stores `service_tickets.order_id` so a warranty
  call always points back at the sale. "External client" skips all of it and is
  typed by hand. Lookups: `findServiceCustomers` / `ordersForServiceCall`.
- **A service ticket is the customer's PROBLEM; a job is one visit against it**
  (`service_tickets`, `jobs.ticket_id`). They're separate because a repair
  routinely takes several trips, and "how many open service calls?" has to count
  problems or every revisit inflates the number. `completeServiceVisit` records
  time in/out, outcome, parts used/needed and who signed, and the OUTCOME is what
  moves the ticket (`OUTCOME_TO_TICKET`): fixed/no-fault resolve it, parts_needed
  parks it on `awaiting_parts`, not_fixed/pending leave it open.
- `shipment_type` is **white_glove | threshold** — how far into the property the
  crew goes (into the room and unpacked, vs the door and no further). The driver
  has to know before getting out of the van, so it's shown on the board card and
  in bold on the run sheet.
- `jobs.services` is a **text[] of tags** (`JOB_SERVICES`: delivery_only, install,
  haul_away, exchange, return_pickup, parts_drop, warranty) — one visit is
  routinely several at once. Tags rather than free text so they stay countable;
  anything unusual goes in `notes`. Unknown tags are dropped on write.
- **Lat/lng is captured from the address autocomplete at entry time**, so routing
  never pays to geocode the same address twice. Keep that in any new job form.
- **A failed stop is a real outcome** with a reason code (`FAIL_REASONS`), not an
  absence of a completion. `setJobStatus` refuses `failed` without one.
- Bargain Bay orders enter by **pull, not push** (`importReadyBargainBayOrders`,
  the "Pull Bargain Bay orders" button). Deliberate: nothing new hangs off the
  order-status path the storefront depends on, and the dispatcher controls the
  day. Idempotent — an order that already has a job is skipped.
  **Eligible = `confirmed` | `ready` | `out_for_delivery`** (`IMPORTABLE_ORDER_STATUSES`)
  with `delivery_method = 'delivery'`, an address, and no job already against the
  order. `out_for_delivery` is in that list because it is what the owner reaches
  for when an order is loaded and going out today; without it the pull silently
  did nothing (BB-1179). A job that was **cancelled** still blocks the automatic
  re-import — cancelling is how a stop comes OFF the board, and a pull that undid
  that every morning would be worse.
  **The pull reports what it declined and why** (`skipped[]`), because a button
  that can no-op in silence is how an order ends up delivered from memory, and
  every reason except a missing address carries **"Add anyway"**
  (`importOneBargainBayOrder`, POST `action: 'import_order'`) so the dispatcher
  is never sent off to edit an order to fix a board they're looking at.
- **Every card says whose job it is and which order.** `dispatchBoard` joins
  `orders` for `order_number`; the card and the run sheet print
  `RS-1021 · BB-1179 · Bargain Bay` (or the client's name). The driver is asked
  about "the BB-1179 fridge" on the phone, never about RS-1021.
- **Any order can be put on the board by number** (the `BB-1078` box next to the
  pull button). The pull only scans the recent weeks; a special order sold in
  June still gets delivered in August. If the order has no address — every
  **pickup** order has none — it asks for one and puts it on the JOB, not back
  onto the order: the customer still bought it as a pickup, we're just driving it.
- **The driver's sign-in link takes TWO steps on purpose.** `GET /d/<token>`
  only ASKS ("Sign in on this phone"); the button POSTs and that is what spends
  the token. A GET used to redeem it, so the preview card iMessage/WhatsApp
  builds by fetching the URL was burning the link before the driver's thumb got
  there — the session went to a crawler and the driver saw "already used".
  Crawlers don't POST. `peekDriverSignInLink` reads the link without spending it;
  the POST redirect is **303** (a 307 replays the POST at /driver → 405).
- **A driver's session belongs to the host the link opened** (`dispatch.rssolutions.ca`)
  — the cookie is host-only and bargainbay.ca can never see it. `/driver` says so
  when signed out rather than implying the driver isn't set up.
- **Photos can be added AFTER close-out.** `POST /api/driver/jobs` with
  `mode=photos` stores pictures and nothing else — no completion, no signature,
  no delivered email (re-saying it would email the customer twice). Batches
  dedupe on `job_photos.ref` (NOT unique — one batch is several rows), checked
  before anything is written. The pictures are the part of a stop a driver
  remembers after walking away from it.
- **Never put `capture` on a photo input.** On iOS it makes the input
  camera-ONLY — no library, and `multiple` ignored — so a driver who shot the
  delivery with the normal Camera app cannot attach it. Offer two buttons.
  Decoding goes through `components/photo-pick.js`: `createImageBitmap` first,
  an `<img>` fallback (iPhone HEIC), then the original file if the shrink fails,
  and failures are COUNTED and shown, never swallowed.
- **The balance is collected from the job card.** PATCH `action: 'record_payment'`
  → `jobInvoiceForPayment` → `recordInvoicePayment` on the ORDER'S invoice, so
  there is one money ledger and not a dispatch copy of one; the job gets a
  `job_events` line. Staff-level, matching the Invoices page — the person who
  takes the cash has to be the one who can log it, or it gets logged tomorrow
  from a note in a pocket. Paying off the balance settles the invoice through
  the normal `markInvoicePaid` path (receipt, order → `confirmed`).
- **What's still owed prints on the stop.** `balancesForOrders` reads the live
  invoice ledger (`total − payments` on an `open`/`partial` invoice) and the board,
  the run sheet and `/driver` all show "Collect $X". Read live on every load,
  never stamped on the job: the shop's flow is deposit now / balance on delivery,
  so a payment taken at 11am has to change what the driver is told at 3pm.
- **The board pages sideways and each column scrolls itself** (`BoardColumn`,
  `.disp-page` / `.disp-scroll`). Columns are a fixed width so one page is one
  column, and the arrows are rendered only when there is something off-screen —
  this runs on a warehouse touchscreen with no trackpad, where a scroll area
  nobody can see the edge of is a driver's whole day nobody knows exists. Both
  are off under 700px, where the columns stack.
- **Any job can be corrected after the fact** (`updateJob`, PATCH `action: 'edit'`)
  — name, phone, email, address, the transfer's pickup end, what's on it, window,
  day, shipment type, services, notes. The **same `JobForm`** does it, prefilled:
  a second form would drift from the first. Only what's PASSED is written, so a
  caller that doesn't know a field can never blank it; a changed address clears
  the old lat/lng with it (stale coordinates route the driver to where the
  customer used to live); `appliance`/`issue` are written to the TICKET, not the
  visit, or the next revisit still carries the wrong fault. Money and `type` are
  NOT editable here — charge goes through `setJobCharge` (which refuses to move
  an invoiced one) and changing a delivery into a service call would orphan its
  ticket. Editing a BB-linked job says so: it changes the STOP, not the order.
- **`assignJob` only writes `seq` when it is GIVEN.** It used to set it
  unconditionally, so every other thing that function does — changing the driver,
  pairing a second one, moving the day — silently wiped the stop's place in the
  run. That was harmless while nothing was ordered and became a quiet reshuffle
  of somebody's route the day the board started numbering. The one case that DOES
  clear it is a stop changing hands: a position only means something inside one
  person's run, and carrying "4" into another driver's column drops it into the
  middle of a route it was never part of.
- **The run is ordered from the card** — a numbered seat plus ▲▼ on every stop a
  driver OWNS, calling `resequence` with that whole run in its new order
  (renumbering only the card that moved would leave two stops claiming one
  place). Numbered because "third stop" is how a dispatcher and a driver talk on
  the phone; arrows and not drag for the same reason assignment is a tap — this
  is used one-handed on a warehouse touchscreen.
  **`resequence` writes `seq` and NOTHING else.** It used to write `driver_id`
  and `job_date` on every id it was handed, which turned a reorder into a
  reassignment — and a driver's column also shows the stops they are riding on as
  somebody's SECOND man, so nudging one card up in Ruban's column quietly made
  Ruban the primary driver of every paired stop in it, and those stops vanished
  out of the column of the driver actually running them. A stop the caller
  doesn't own is skipped, not stolen. The board mirrors that split: `byDriver`
  (what the column shows, either seat) is now separate from `ownedBy` (the run —
  what numbers, reorders and counts), and a column carrying both says so
  ("3 own stops · riding on 2 of someone else's").
- **A stop can carry TWO drivers** (`jobs.driver2_id`). Two people sent together
  are ONE van doing ONE run, so it is a second NAME on the job, not a second copy
  of it — the running order, the money, the POD and the completion all stay
  single, and there is no way to half-finish a stop from two phones. Both see it
  (`driverJobs` matches either seat), and `jobBelongsToDriver` lets both through —
  a second driver who can see a stop but not sign it is worse than one who can't
  see it. The board lists the card in BOTH columns, but only the primary's column
  owns the ▲▼ (`seat` is null in the other), and the second reads "Riding with
  <name>". `assignJob` refuses to seat the same person twice or to fill the
  second seat with the first empty. **Pay is still one `pay_amount` on the job** —
  who splits it is a decision nobody has made yet.
- **Nothing on the board is a dead end.** A closed stop (done / failed /
  cancelled) can be **Reopened** (`reopenJob`, PATCH `action: 'reopen'`) — a
  customer rings back, a driver taps Done on the wrong card, a cancelled
  delivery is rebooked for Thursday. `assignJob` still refuses to move a closed
  job, and now names the button that fixes it. Reopening KEEPS the signature, the
  photos and the money: it says the work isn't finished, not that it never
  happened. It DOES clear `time_in`/`time_out` (writing what they were into
  `job_events` first) — those are stamped once and only once now, so leaving them
  behind would mean a stop reopened at 2pm and genuinely finished at 4pm still
  reported 2pm, and that number is what the profit report bills an hour against.
- **Cancelled stops stay on the board**, in their own greyed column, because a
  card that vanishes is indistinguishable from a deleted one — and a cancelled
  BB job still blocks its order from being pulled in again. `dispatchBoard`
  returns them as `cancelled[]`; don't filter them back out of the query.
- **The card can move a stop to another day** (the Day picker → `assignJob`'s
  `jobDate`). Before that the only route was cancel-and-retype, which is absurd
  for the most ordinary thing that happens to a delivery.
- **Every date or time rendered on the SERVER must name its zone.** Vercel runs
  as UTC and the business runs on Toronto time, so `toLocaleTimeString` with no
  `timeZone` emailed the office **8:02 pm** for a stop the driver finished at
  **4:02** — and would print TOMORROW's date on a POD for anything closed after
  8pm, on a form a customer had signed. `torontoTime` / `torontoDate` in
  `lib/constants.js` are the only way these should be formatted server-side. The
  driver app and the board format in the BROWSER, which is already on Toronto
  time, which is exactly why the discrepancy showed up as the app and the email
  disagreeing rather than as one obviously wrong clock.
- **Dispatch mail goes to the RS inbox** (`DISPATCH_INBOX()` = `DISPATCH_EMAIL`
  env, else `SERVICE_EMAIL` = Service@rssolutions.ca). Left to `sendEmail`'s
  default it falls back to `NOTIFY_EMAIL`, a **Bargain Bay gmail** — the people
  running the runs would never see it.
- **A failed stop emails the office immediately** (`emailJobFailed`, off
  `setJobStatus`). It is the one thing that has to be acted on TODAY — rebooked,
  customer rung, someone sent back — and waiting for whoever next opens the board
  to notice is how it becomes tomorrow's angry phone call. Office only: a client
  hears about a failure from a person, not an automated apology.
- **Somebody is told when a stop finishes.** `emailJobComplete` mails the office
  every completion and the CLIENT when `clients.notify_on_complete` is set —
  that column was collected in the form, stored, and read by nothing, so a client
  company found out by asking. Best-effort and after the write: a mail hiccup
  must never fail a completion a driver is standing in a doorway waiting on.
- **The run sheet is ONE PAGE PER RUN, not per driver.** Two drivers sent
  together are one van doing one route, and it used to print that route TWICE —
  once under each name, identical, because it grouped by driver and a driver's
  list included the stops they were only riding on. Two sheets for one van is two
  sheets to keep in step, and nothing on either said they were the same run. The
  page belongs to whoever OWNS the stops (the primary holds the running order),
  the header carries both names ("RUBAN + ARDY"), and a driver who is only ever a
  second seat gets no page of their own. Same `byDriver` / `ownedBy` split the
  board draws — see the resequence landmine above.
  When the whole run shares one second driver, the name goes in the HEADER and
  comes off every row, where it printed seven times over and read as noise; a
  mixed day still notes "with X" per stop. The Collect column only renders when
  the run actually has money to bring back (it was a column of "—"), phone
  numbers print as `(437) 488-8549` rather than `4374888549`, "Own job" no longer
  prints as a label for the absence of a client, and every stop carries **In /
  Out** rules — the office costs a delivery by the time it took, so the times
  have to survive a dead phone and get typed in off the sheet.
- **Cash at the door is not the invoice balance** (`jobs.collect_cash` +
  `collect_cash_note`, `lib/cash-at-the-door.js`). A haul-away the customer pays
  for on the spot, a client's own surcharge — money the driver has to come back
  with that no invoice knows about. It surfaced as a sentence buried in a
  client's imported notes ("CUSTOMER OWERS DRIVERS $50"), printed in italics at
  the same weight as a reference number, on a sheet somebody reads in a van.
  **Two sources, deliberately different.** A typed `collect_cash` is
  authoritative — stated flat, totalled into the run's "to collect". Anything
  `cashOwedInNotes` reads out of the client's prose is FLAGGED as read, never
  presented as fact: the run sheet prints "read off the note — check it before
  you ask" under the box, and the board card says the same. The reader exists
  because those notes are already in the database and arrive that way with every
  import; a structured field alone would be correct and would do nothing for the
  stops on the board today.
  It is deliberately conservative — an amount needs an owed/collect/cash/driver
  word in the SAME clause, and any clause carrying paid/prepaid/deposit/credit is
  skipped, so "customer already paid the driver $50" prints nothing. A miss keeps
  the status quo; a false positive has a driver asking a customer for fifty
  dollars they don't owe.
  `lib/cash-at-the-door.js` imports NOTHING — it runs on the server for the
  printed sheet and in the browser for the board and the driver's phone.
  Shown boxed in **black** on the run sheet (louder than the trade-in's outline,
  and the box holds the amount ALONE so it can never wrap), in the Collect
  column, in the run's header total, on the board card, and on the driver's stop.
  **The paper and the phone say the same thing the same way** — the loud block is
  the amount and nothing else, and the qualifier ("read off the note — check it
  before you ask", or what the office agreed it is for) sits underneath it in
  quiet type. On the phone it reads "$50.00 CASH AT THE DOOR" rather than a
  second "COLLECT", so a stop carrying an invoice balance AND cash doesn't show
  two near-identical blocks. The driver's header totals both kinds of money for
  the day, exactly as the run sheet's does — the phone used to make drivers add
  it up stop by stop, or find out at the end of the day that they were short.
  **`formatPhone` (lib/constants.js) is the one phone formatter**, used by the
  run sheet and the driver app. Nobody dials 5483335001 off a screen in a van,
  and a number that can only be tapped can't be read aloud to the office. Set from the job form — staff-level, because it is an
  instruction to collect, not a price we charge.
- **Anything meant to be printed carries a Print button** (`components/PrintButton.jsx`
  → `window.print()`): the run sheet and the POD form. "Press ⌘P" is not a
  feature, and on the warehouse tablet there is no ⌘P at all — Save as PDF is a
  destination in that same dialog, so one button covers both. Each page's
  `generateMetadata` puts the date / order number in the title, because the
  browser names the saved PDF after `document.title` — "Run sheet 2026-08-26.pdf"
  in a folder of thirty beats "Run sheet.pdf". Their print CSS also unwinds the
  portal's `.wrap` (its max-width would print as a narrow column) and keeps a
  stop from splitting across two pages.
- **The signed POD form is the paper form.** `jobs.pod_form` (jsonb) holds the
  two damage answers, the explanation, the per-item table and the printed name;
  `/admin/dispatch/pod/<id>` renders it for printing or emailing to a client.
  One jsonb because it is a FORM — read back whole, printed whole, its shape
  following the paper it replaces rather than a query. `normalizePodForm`
  sanitises on the way in (a phone running an old build can never widen it), and
  the write is `COALESCE($8, pod_form)` so a replayed completion off the offline
  queue can't blank a form somebody already signed. The consent paragraph names
  the CLIENT company when the job has one — on a shared form the indemnified
  party has to follow the job.
- **Item lines are prefilled from the job**, ticked by default, untickable. A
  driver retyping a model number on a doorstep is how "Whirlpool WRFF3536SW"
  becomes "whirpool fridge".
- **Driver pay is single-sourced by an EXPLICIT dispatch amount.** `payroll.js`
  pays a flat rate per delivered BB order; dispatch pays `jobs.pay_amount` per
  stop. Payroll now skips an order whose job carries a `pay_amount` — and ONLY
  then. An unpriced job still earns the flat rate, because silently leaving a
  driver unpaid is a far worse failure than counting a delivery twice. The
  payroll table shows what it carried ("+2 paid on dispatch") so a short count
  is never a mystery.
- **Proof of delivery is downloadable**, not just viewable:
  `/api/admin/pod?...&download=1&name=<label>` sets Content-Disposition, the card
  has a ⤓ per item and a "save all", and the filename is the job + order, never a
  blob id. It has to be able to leave the building for a damage claim.
- **Places autocomplete is per INPUT, not per form** (`attachAutocomplete(e, which)`).
  The pickup end of a transfer is a real address somebody has to find; it was
  being typed by hand while the drop-off got autocomplete.
- **A client's sheet becomes stops on the Import tab** (`lib/stop-import.js` +
  `components/StopImport.jsx`, POST `action: 'import_stops'`). **Paste is the
  primary input, not upload** — what people do is select the rows in the Excel
  the client emailed and hit copy, and Excel's clipboard is a TAB-separated
  table. That one input therefore covers the attachment AND the stops typed into
  an email body, with nothing to save first. **`.xlsx` is read directly** —
  `lib/xlsx-lite.js` opens the workbook with nothing but Node's own zlib (an xlsx
  is a ZIP of XML: the sheet is `xl/worksheets/sheet1.xml` and its text lives
  once in `xl/sharedStrings.xml`), so there is no SheetJS to keep patched. It
  goes through `POST /api/admin/dispatch/sheet`, which only READS — a
  spreadsheet that creates stops by being uploaded is a spreadsheet nobody
  checked. Multi-tab workbooks get a sheet picker; `.xls` is a different format
  and says so.
  The parser lives in `lib/stop-import.js` and knows NOTHING about the page —
  the future email inbox hands it the same rows. It sniffs the delimiter, handles
  quoted commas (addresses are full of them), decides whether row 1 is a header,
  guesses the mapping from ~90 header aliases, and normalises dates (incl. Excel
  serials) and times. **Nothing is written until every row has been previewed**
  with its problems named; a missing address blocks that row and only that row.
  Three things a real client sheet taught it: **Excel error literals**
  (`#VALUE!`, `#N/A`) are blanked, or they print on a run sheet a driver reads in
  a van; the mapping walks the **FIELDS** and takes the strongest alias, because
  header order used to decide it and a sheet carrying both `Model` and `Product
  Description` put the SKU in the item line and threw the description away; and a
  pickup column must contain a **street number** — freight sheets put a HUB name
  ("Kitchener") in `Origin`, and reading that as an address turns every stop into
  a transfer to nowhere, so it goes to the notes instead.
  **Item cells split on `;` and `|` but NEVER on commas** — "One pallet -
  radiator, 175 lbs" is one thing, and splitting it puts a phantom line on a POD
  the customer signs.
- **A PDF run sheet or BOL is READ, not parsed** (`lib/pdf-stops.js`, same route).
  A spreadsheet is a table; a bill of lading is a LAYOUT — boxes, per-page
  headers, consignee in one corner and shipper in another — and a parser guessing
  at one produces wrong addresses silently, which is worse than reading none. So
  it goes to Claude as a `document` block exactly as `lib/purchase-intake.js`
  already does for supplier invoices, and comes back as **the same table shape**
  the spreadsheet importer produces (`PDF_COLUMNS` is literally a header row the
  mapper knows), so preview, problems and confirm are one code path. Photos of a
  paper sheet work too — same block, `image` instead of `document`.
  The prompt's hard rules are the ones that matter: **never invent an address, a
  postal code or a phone number** (a missing field is fine, a wrong one sends a
  van to the wrong door); the delivery address is the CONSIGNEE's, never the
  shipper's or the carrier's own; a depot NAME with no street number is not a
  pickup address; and items join with `;` because a comma inside one item makes
  it look like two. A reply cut off at `max_tokens` is repaired back to the last
  complete row and flagged, rather than failing the upload. The rows carry a
  visible **"read by AI — check every row"** banner in the preview; the model
  proposes and a dispatcher still confirms.
- **A BOL bound for Quebec is OUR PICKUP, not a drive to Montreal.** The owner's
  standing arrangement: those loads are collected from the shipper and dropped at
  the cross-dock (`QUEBEC_DROP`, default 1213 International Boulevard, Burlington
  — the address already on the board for every one of them, overridable by env).
  So `toJobs` rewrites the stop: destination becomes the drop, the SHIPPER block
  becomes the pickup (with its contact and phone), and the real consignee is kept
  in the notes because that is what the paperwork and the phone call both refer
  to. `isQuebecBound` trusts the province column when it has one and falls back
  to city names, since plenty of BOLs leave province blank. It is a **checkbox,
  on by default**, and the redirect is stated in the row's problems — a stop
  quietly redirected to another city is exactly the kind of thing that should
  never happen invisibly. A QC row with no pickup address is BLOCKED: a
  cross-dock drop with nowhere to collect from is not a job.

## An import is STAGED, and it knows whose sheet it is (added 2026-08-29)
`lib/import-batches.js` + `lib/client-match.js`, tables `import_batches` /
`client_sheet_profiles` / `client_aliases`. Written after a client's whole
spreadsheet went onto the board filed under the wrong company, and the only way
back was the edit form, one card at a time.

- **An upload STAGES; it does not import.** The rows land in `import_batches` as
  a draft the moment the file is read, and only `approveBatch` turns them into
  jobs. A draft is not a stop: it has no address anybody drives to. Staging is
  what lets the review happen somewhere other than the tab it was uploaded in —
  a batch has an id, so a phone call can be reading row 4 while the person who
  uploaded it has walked away. It is also what makes an import survive a closed
  tab; open drafts are listed on the Import tab so a staged batch can't leak.
- **Corrections live in `overrides`, keyed by row index — never written back
  over `rows`.** "What did their spreadsheet actually say" is the first question
  asked when a stop turns out wrong, and an importer that overwrites the sheet
  with its own corrections cannot answer it.
- **`clientName` is a real import field**, separate from `customerName`. A sheet
  that names an account per row (`Account`, `Bill to`, `Dealer`) gets each stop
  filed under the company that row names; the batch-level client is the fallback,
  not the override. `Client Name` deliberately still means the CONSIGNEE — on a
  delivery sheet it is the customer, and the two must not be conflated.
- **A match is either confident enough to apply or it is a QUESTION.** There is
  no middle setting (`lib/client-match.js`): exact name, a known alias, a ≥3
  letter initialism (CDA), or full token containment apply; a Levenshtein
  near-miss never does, and two clients scoring within 0.1 of each other is
  ambiguous and applies neither. "Parallel Supply" and "Paragon Supply" are one
  idea apart and two different companies in the driveway.
- **A name on a sheet NEVER creates a client.** A parser inventing companies
  leaves a client list nobody can invoice from. Unknown names come back unknown
  with the text preserved, so the answer is one tap — and answering it once
  writes a `client_aliases` row, which is the only way an alias is ever learned.
- **The sheet's LAYOUT is remembered** (`client_sheet_profiles`, keyed on
  `fingerprintHeaders` — the normalised heading row, sorted so a moved column
  still lands on the same profile). Next time that sheet arrives it maps itself
  and names its own client. Saved **only on approve**: a mapping learned off a
  draft nobody accepted would teach it the wrong lesson.
- **Client detection is ordered by how much the signal deserves to be trusted**:
  a remembered profile, then a per-row client column that agrees with itself,
  then the filename. A sheet carrying three companies has no single answer and
  is not forced into one — each stop keeps the one it names.
- **The day defaults to TOMORROW, not to the board's date.** A client's sheet
  arrives the day before the run; defaulting to today put a whole client's
  next-day stops on the wrong date every time the date column was missing.
- **The client is a sentence at the top of the screen, not a dropdown three rows
  down.** It used to be a `<select>` whose state survived a successful import, so
  importing sheet B after sheet A silently filed B under A's client.
- **Problems are objects now** (`{ kind, text, blocking, info, suggest }`), not
  strings — the voice agent has to act on them, not just print them. Anything
  that only wants to print goes through `problemText`.
- **`setJobsClient` fixes what is already on the board** ("Set client" on the
  board bar → `components/BulkClient.jsx`, PATCH `action: 'client_bulk'`). An
  INVOICED job is **refused and named**, never quietly skipped: its client is who
  was billed, and moving it would take a line off one company's invoice and put
  it on another's.
- **LANDMINE — a quote only opens a field when it is the field's FIRST
  character.** `splitRow` treated `"` anywhere as an opening quote, so
  `Whirlpool 36" Fridge` swallowed every delimiter to the end of the line and
  shifted the whole row left — the window, the order type and the notes all
  landed in the item description. Inches are universal on an appliance sheet.
  This only ever bit the paste/CSV path (an xlsx hands over cells already split),
  and paste is the primary input.
- **LANDMINE — `guessMapping` assigns globally, strongest pair first.** It used
  to walk the fields in declaration order, so an EARLIER field could take a
  column on a loose match that a LATER field named exactly. With a `Client` field
  in front of `Customer` that is not theoretical: it would swallow the
  `Client Name` column that means the customer. Strength decides, not order.

## The import rings you (added 2026-08-29)
`lib/import-call.js` + `POST /api/dispatch/import-call`. "📞 Call me about this"
on a staged batch: the office phones the owner, reads the sheet out, names only
the rows that need an answer, takes them as speech, and puts nothing on the
board until he says so.

A client's sheet arrives the night before a run and the owner is not at a
screen — he's in the warehouse or a van. So the review either happened late or
happened badly, and the stops that needed a second look were the ones that went
out wrong. This is why the import is staged: a batch has an id, so the call can
be reading row 4 while whoever uploaded it has already walked away.

- **Built out of what was already here.** Twilio's REST API called the way
  `lib/sms.js` calls it, ElevenLabs through `lib/voice.js`, and
  `lib/sarah-audio.js` for the public mp3 URL — Twilio's media fetch is
  anonymous and the Blob store is private, which `sarah-audio` already solved.
  No new service, no new account.
- **The loop is Twilio's to run.** One URL for the whole call: Twilio POSTs to
  start, and again after every `<Gather input="speech">`. Each hit returns TwiML
  that speaks and opens the next gather, so nothing has to hold a socket open
  inside a serverless function.
- **The route is unauthenticated by session and locked by TWO checks, neither
  optional.** Twilio's `X-Twilio-Signature` (HMAC-SHA1 over the URL plus every
  POST param sorted by name) proves it came from Twilio; a token in the URL
  (`batchToken`, HMAC over the batch id) proves it is about a batch we actually
  rang out on. Verified against Twilio's own documented example vector.
  **The signed URL is built from `brandFor('rs_solutions').url()`, never from
  the incoming request** — by the time it arrives its host and protocol have
  been through a proxy and will not match what Twilio signed. It comes off the
  BRAND rather than being defined twice: `RS_SITE_URL` is unset in production,
  and the first cut's private fallback through `SITE_URL` would have pointed
  both the webhook and the spoken audio at bargainbay.ca for a call that is
  entirely RS Solutions.
- **It only ever rings ONE number** (`DISPATCH_CALL_TO`, else the
  `dispatch_call_to` setting). Never a number from the request body and never
  one off a sheet: a review call that can be pointed anywhere is a robocaller
  with our name on it. Setting it is admin; placing the call is staff.
- **The agent can only touch its own staged batch.** Its tools wrap the same
  functions the screen calls — there is no second way to change a batch, so the
  phone and the browser can never disagree about what row 4 says — and there is
  nothing in its reach that can touch a stop already on the board, an invoice, a
  driver or an order. `approve` is the one tool that writes to the board.
- **The opening summary is arithmetic off the batch, not something the model
  reads back.** There is no reason to give it a chance to get a count wrong.
- **A name is read back before it is written.** A misheard street number is a van
  at the wrong door, and speech-to-text on a phone line is exactly where that
  comes from.
- **A voicemail is not a review** — `MachineDetection` is on and a machine gets
  a hangup. The batch is still on the Import tab either way, which is also what
  happens when nobody speaks (one reprompt, then goodbye) or when anything
  throws. **Every failure path leaves the sheet untouched and says so.**
- **The tool loop is capped at three passes.** Enough for "read me the bad ones,
  fix that one, now add them"; a loop that can run forever is a phone call going
  silent while Twilio's webhook times out. Same reason the model is Sonnet by
  default (`DISPATCH_CALL_MODEL`) — a turn is a round trip somebody is listening
  to.
- **A fresh call clears `call_log`.** An old transcript has the model answering a
  question nobody just asked. The log is capped at 16 turns: it is context for
  the next turn, not a recording — the batch's own state is the record.
- **LANDMINE — the `<Gather>` action URL already carries a query string**, so
  the silence fall-through has to JOIN onto it. Appending `?silent=1` produced a
  second `?` and Twilio posted back with the flag glued to the token.
- **LANDMINE — `/api/dispatch/import-call` depends on `proxy.js` letting `/api`
  through on the RS host.** Narrowing that allow-list kills the call mid-
  conversation, with the batch half-answered.

## The Voice Manager rings the owner (added 2026-11-04)
`lib/manager-issues.js` (one read-only scan), `lib/manager-rules.js` (no imports: when it may ring, what it says),
`lib/manager-call.js` (the call, its tools, the confirm rule), `POST /api/manager/call` (Twilio's webhook),
`/api/cron/manager-call` (13:00, 17:00, 21:00 UTC), `/admin/manager` + `/api/admin/manager-call` (ADMIN; "Call me now",
snooze, notes, recent calls; on the Reports hub and the nav), migration `0051_voice_manager` (`manager_calls`,
`manager_notes`; also created at runtime), `test/manager.test.mjs`. Owner's instruction: an agent that reports on any issue,
discrepancy or thing to work on, takes instructions by voice and fixes what it safely can.

- **Built on the import-review call, not beside it.** Twilio places the call, `<Gather input="speech">` loops it, ElevenLabs
  speaks, a Claude tool loop decides what to say. `twilioSignatureOk`, `sayTwiml` and `callBaseUrl` are IMPORTED from
  `lib/import-call.js`: one definition of "really from Twilio". The webhook has the same two locks (Twilio signature + an HMAC
  token for the call id) and must keep both.
- **It rings ONE number: the owner's** (`managerTarget`: env `MANAGER_CALL_TO`, else setting `manager_call_to`; **no default in the source since 2026-11-20, because this repository is public** - unset rings nobody and the scan raises a high issue in production). Never a number from a request or a browser. `outbound('voice')` refuses outside production.
- **The scan is the single list** (phone, page and email agree). Checks: scheduled jobs/config (the same `evaluateHealth` as the
  daily email), models with no stock photo, /shop and /feed up and /feed vs the database, inventory sync age, prices at zero or
  above retail, stock gaps, loose dispatch stops, unconfirmed door cash, pending reseller applications, the owner's notes.
  **A check that throws becomes an issue ("Could not check X")** instead of vanishing — a scanner that reports all-clear because
  half of it threw is the silent-failure bug this exists to end. Add a check to `CHECKS`; keep it read-only.
- **Only high and medium issues earn a call** (`shouldCallNow`): inside 8am-8pm Toronto, not again once he has answered that day,
  retries spaced 90 minutes, three attempts a day, none for a list of only small things. Voicemail is hung up on (the page has it).
  Snoozed issues are hidden AND counted, never silent. The opening line is arithmetic off the scan, not the model.
- **What it can do is a short list:** read the scan, copy one model's stock photo to another (`setModelPhoto`), refresh stock from the
  tracker (same as Sync), snooze, keep a note, email the list. **It has no tool for money, invoices, orders, customers, prices, drivers
  or stops**, and a test fails if one is added. Anything needing a typed link is emailed.
- **EVERY WRITE NEEDS A SECOND YES, ENFORCED IN CODE.** A write tool only proposes (stored on `manager_calls.pending`, with the turn
  number) and runs only when the SAME tool is called with the SAME arguments on a LATER turn, i.e. after he has spoken again. The model
  cannot confirm its own proposal. What was done is in `manager_calls.actions`.
- **Not built:** it cannot be called BY the owner (inbound), has no per-issue "fix it" beyond the tools above, and sends no text message.
  Run Run schema migration after deploy (the tables are also created on first use).

- **Everything dispatch does happens on `/admin/dispatch`.** Board, service-call
  queue, and clients/drivers are TABS on that one page, not separate screens, and
  a client can be added from inside the new-job form itself. Do not move any of
  it to another route: sending someone elsewhere to add a client mid-call is the
  friction that sends a dispatcher back to paper.
  `/admin/dispatch/tickets` is only a redirect kept so older links resolve.
- **Both sides of the money live on the job.** `pay_amount` is what it costs us
  (what the driver/tech is owed); `charge_amount` is what the CLIENT pays us.
  Margin per run is therefore visible while it's fresh. Both admin-only.
  **Both are set from the STOP's own card** (`MoneyForm`, "Set charge"), on any
  job, at any status, client company or not. They were previously reachable only
  from places that excluded exactly the jobs that needed them: a charge only from
  the Billing tab, which lists **finished** jobs belonging to a **client**, so an
  imported Bargain Bay delivery (no client, not yet delivered) had no reachable
  charge at all; and pay only from inside the close-out form, so a stop already
  done could not be priced. The card still calls `setJobCharge`/`setJobPay`, so
  the invoice guard and the admin gate are unchanged, and it sends only the half
  that actually moved — re-posting an unchanged charge on an invoiced job would
  be refused over a number nobody touched.
  **The edit form's charge box used to write nowhere.** `JobForm` renders it,
  prefills it and sends it on every save; `updateJob` had no column for it and
  silently dropped it. It now hands off to `setJobCharge` (not a second write
  path — the invoice rule has to hold), and only when the value changed. Because
  `action: 'edit'` is STAFF-level while a charge is admin-only, the route strips
  `chargeAmount` from the patch for a non-admin: routing money through a staff
  action would quietly widen the gate.
- **Weekly client invoicing.** The Billing tab lists finished, not-yet-billed jobs
  per client for a period; one button raises a real invoice through
  `createAndSendInvoice` (a line per job, unsent, lands in Invoices and books
  revenue on its date like any other). `jobs.invoice_id` is stamped only AFTER
  the invoice saves, and `setJobCharge` refuses to move a charge once it's set —
  a job can never appear on two invoices. Needs `clients.contact_email`.
- **A job can be a transfer** — `pickup_address` / `pickup_city` /
  `pickup_postal` set means it runs FROM there TO `address`, and it carries its
  own **company AND contact**: `pickup_company` / `pickup_name` / `pickup_phone`.
  Both, because they are different things and a BOL names both — "Avron School
  and Daycare Supplies" is written on the building the driver is looking for,
  "AMRITA NADAR" is who to ask for inside. The drop end has had this split all
  along (`customer_name` + `phone`); the pickup end was carrying a person in the
  field that should hold a business. **Both ends of a transfer are
  somewhere a driver has to be let into**, so both need somebody to ring — a
  locked door with no number on the sheet is how a transfer becomes a wasted
  morning. Shown on the board card, the run sheet and the driver's stop, and the
  driver gets a second Call button (the two are labelled "Call pickup" and
  "Call drop-off" only when there are two, so an ordinary delivery still just
  says Call). Shown as "A → B" on
  the board and as FROM/TO on the run sheet; the driver needs both ends.
- **Times and pay.** Closing out ANY job (not just a service call) records
  `time_in` / `time_out` — time actually on site — plus who signed. `pay_amount`
  is what the person who did that job is owed, set per job at close-out and
  **admin-only**. The Pay tab rolls it up per person for today / this week / this
  month, counting COMPLETED jobs only, and reports how many are still unpriced so
  a short total is never mistaken for a finished one.
  **This is separate from `lib/payroll.js`**, which pays shop work by piece rate
  and drivers a flat rate per Bargain Bay *order* delivered. Using both for the
  same delivery counts it twice — external clients' work only exists here, so
  there's no overlap on that side.
- **Revisits.** `bookRevisit(ticketId)` — the "+ Revisit" button on a ticket row —
  copies the customer, address and appliance onto a new visit against the SAME
  ticket and drops it in "To assign". Without it a second trip opens a second
  ticket and the open-service-call count inflates.
- **Gate exception:** dispatch uses `isStaff`, making it another staff surface
  beyond the selling ones named in the gate rule above. Intentional — whoever answers
  the phone has to be able to put the job on the board. Adding a **client** is
  staff too (it's a company name). Adding a **driver** stays `isAdmin` — that one
  is a real access grant.

### It can FIX things now (added 2026-11-04)
`lib/manager-fixes.js`. Tools: `stale_stops_preview` / `close_stale_stops` (two-turn yes), `run_backup_now`
(two-turn yes), `cda_status`, `request_code_change` (writes `DEV: ...` to `manager_notes`). The Manager page has the
same fixes as buttons ("Close them", "Run backup now").
- **Old stops:** evidence (signature, photos or clock-in) -> `done` with NO invented finish time; no trace -> `cancelled`.
  A stop with money reported against it or a balance owing is ALWAYS left alone and named. Each closure is in the stop's history.
- **`summariseBackupFailure`:** the backup cron used to return 500 with the reason nested and no top-level `error`, so the
  heartbeat stored an empty reason (625 failures, no cause). It now names it.
- **Still cannot:** touch money, invoices, orders, prices, customers or drivers, or change code or secrets.

## Partial deliveries (added 2026-11-02)
INV-1251 was a fridge and a stove; only the fridge went. The driver's close-out form has always had a per-item
"delivered" tick, but **nothing read it**: the stop closed, the whole order went to Delivered, and re-dispatching the
stove **vanished silently** — `assignDelivery` found the finished stop (`status <> 'cancelled'`), `assignJob` refuses a
closed stop, and the error was swallowed.

- `job_items.delivered` (migration 0045): true went in / false stayed on the van / NULL nobody said.
  `recordJobItemDelivery` (lib/jobs.js) reads the signed form (matched on SKU, then description, then the serial box —
  the form's lines now carry `sku`) and writes it. `markOrderDeliveredForJob` calls it: if anything is false the order
  is **NOT** marked delivered, **no** "delivered" email goes, only the units that arrived are marked sold, and
  `createPartialFollowUp` makes a stop for what is left (To assign, idempotent — an existing live stop on the order is
  returned instead).
- **A closed stop with an undelivered item no longer counts as "on the board"** (`PARTLY_DONE_NOT` in `ORDER_FOR_BOARD`,
  and the same test in `assignDelivery`), so Operations' assign, "Add anyway" and the pull all create the follow-up.
  `jobFromOrder` leaves out units a finished stop already delivered.
- **Office correction for stops closed as fully delivered** (INV-1251 itself): **Partial delivery** on a done delivery's
  card -> `PATCH action: 'partial_delivery'` -> `recordPartialDelivery` (staff). Tick what is still to deliver, pick the
  driver and day; the order goes back to out-for-delivery and a follow-up stop is created and assigned. **It moves no
  stock and no money** — the unit was paid for and stays sold.
- Not built: the customer is not emailed about a partial delivery; the follow-up is not auto-assigned to the same driver.

## The driver app (phase 2, added 2026-08-25)
`/driver` is the driver's whole world: today's stops, and the three things they
do to one. It replaced the order-based screen — that one could only ever show
Bargain Bay deliveries, so a service call for another company was invisible to
the person doing it. **It is jobs now** (`lib/driver-jobs.js`), and the old
order-based `/api/driver/{deliveries,start,pod}` + `DriverDeliveries` /
`PodCapture` are deleted.

- **Each stop shows what the customer was charged** (`components/DriverInvoice.jsx`):
  Delivery / Installation / Haul-away / Door removal with the amount or "NOT on
  invoice", then every invoice line and the totals, paid invoices included
  (`lib/stop-invoices.js`, never cost). The reading is `lib/invoice-charges.js`,
  matched on line text. A stop tag or cash-at-the-door note that points the other
  way reads "Check with office", never "not on invoice". Only invoices linked to
  the stop's order are seen. The packing slip still shows no prices.
- **Sign-in is a text message.** The office adds a driver by NAME + MOBILE
  (`addDriverByPhone`); they get an SMS, tap it once, and that phone is signed in
  for 180 days. No signup, no password — that friction is what kept drivers on
  paper. The account is still a `users` row (so `jobs.driver_id`, the board's
  columns and the pay report are unchanged), with a synthetic
  `driver-<digits>@drivers.bargainbay.ca` email and a deliberately unusable
  password hash: there is nothing to phish, and the account is on no staff list,
  so a driver's phone can only ever reach driver surfaces.
- **The everyday door is a phone number and six digits** (`startDriverCode` /
  `verifyDriverCode`, `POST /api/driver/signin`, the form on a signed-out
  `/driver`). The driver types the mobile the office already has for them, we
  text a code, they type it, and that phone is signed in for 180 days. The link
  is for DAY ONE only: it is one message that gets deleted, tapped on the wrong
  phone, or lost with the device, and then somebody is standing at a van waiting
  for the office to open. Both steps answer identically for an unknown number —
  a form that says "no such driver" tells anyone who drives here. Code lives 15
  minutes, dies after 5 wrong guesses, 5 sends per driver per hour, hashed at
  rest, and a new one retires the old.
- `driver_links` stores the **hash** of the token, 14 days, and is **REUSABLE**
  inside that window. It was single-use, which drivers reported as "the link
  expires every fifteen minutes" — they reopen the app the only way they
  remember, the text, and the second tap said expired. Minting a new link no
  longer kills the old ones either: killing them silently broke the text a driver
  still had. `used_at` records the first tap for the roster and never blocks a
  later one. The link is ALWAYS shown to the office too — a failed Twilio send
  must never leave a driver unable to start.
- **`/d/<token>` must stay in `proxy.js`'s allow-list.** The link is texted on
  the RS host; without it every driver is bounced to a board they can't see.
- **Tomorrow is visible today**, in its own collapsed list under the day's work
  (`driverJobs` returns `tomorrow[]`). Drivers asked for it: you plan the night
  before — what's loaded, which end of the region you start at, whether the 8am
  is white glove. It is a SEPARATE array rather than more rows in `stops`, and
  its cards carry Navigate/Call and nothing else, so nothing on the phone can
  start, finish or fail a stop that isn't today's.
- **Nothing waits on the network.** Every tap is written to IndexedDB
  (`lib/driver-outbox.js`) and sent afterwards — basements and rural stops lose
  signal, and a completion that fails and loses the signature sends drivers back
  to paper. Photos and the signature are BLOBS in the queue, which is why it's
  IndexedDB and not localStorage. The queue drains on load, on `online`, and on a
  30s timer (a van drives in and out of signal without firing an event).
- **Replays must be free.** Each queued item carries a `ref`; `jobs.pod_ref` is
  the completion already recorded, so a second upload is answered, not written.
  Status changes are idempotent server-side (a replayed "arrived" on a finished
  stop returns ok). Refreshing the list is SKIPPED while anything is queued —
  the queue is the truth until it drains, or the server's older answer would
  wipe the driver's screen.
- **A finished BB delivery marks its ORDER delivered** (`markOrderDeliveredForJob`)
  — customer email, delivered_at, units sold — exactly as the old screen did.
  A deposit sale still in `pending_payment` IS moved: the goods physically left,
  and `markInvoicePaid` only promotes `pending_payment`/`confirmed`, so settling
  the balance later can't drag it backwards.
- **The balance is collected in the app**: the close-out screen prefills what's
  owed, and the money is queued FIRST — if the phone gets one thing out before
  the signal dies again, it should be the money. It is a **report, not a
  payment** — see below.
- **Assigning from Operations reaches the board too** (`assignDelivery` creates
  and assigns the job). Two assignment screens that don't agree is how a driver
  ends up with a stop nobody told them about.
- Proof of delivery lives on the job (`jobs.signature_path`, `job_photos`) and is
  readable by the office through `/api/admin/pod?jobsig=`/`?jobphoto=`, shown on
  the board card. Proof nobody can look at is not proof.
- PWA: `public/driver.webmanifest` + `public/driver-sw.js` (shell only —
  network-first for the page, never caches `/api`). Installed via **Add to Home
  Screen**; there is no app store and no native build.
- **Refused work is never deleted from a phone** (2026-12-31). A 4xx on a close-out, photos, money, fuel,
  a note or a status keeps the item, shows the driver the reason with a Delete button; only ticks, "review
  asked" and clock taps are dropped. One sender at a time (`jobLine` / `shiftLine`). `lib/driver-queued.js`
  lays unsent taps back over the stop list. Office side: Edit sends only changed fields, a closed stop can't
  be moved by the status buttons (Reopen first), and an order's delivery fee counts on one stop only.
- **Pay, charges and van/driver rates are admin-only on the SERVER** (2026-12-31): `lib/dispatch-redact.js`
  strips them from every dispatch response for a non-`full` login. A new dispatch response carrying money
  must go through it.
- **Close-out and import rules** (2026-12-31): the money question is Yes/No and never pre-ticked; a signature
  needs a real stroke; a refused payment or note does not hold back the signature and photos; a bad fuel
  odometer is noted, not rejected. Imports: a date with no year is this or next year, Excel time fractions are
  read, headings match on whole words only. Closing a ticket takes its unstarted visits off the board.
- **The phones update themselves** (added 2026-09-08). An installed app is opened
  once and then lives in a pocket for days, so a phone can run an old build long
  after a change ships. The SW already `skipWaiting()`s and claims the page; a
  `controllerchange` in `DriverShell` now reloads onto the new build.
  **`CACHE` in `driver-sw.js` is the lever that reaches every home screen** —
  bump it (`bb-driver-vN`) and the next activation drops each phone's cached
  shell and build assets. The reload NEVER lands on a half-filled close-out:
  `lib/driver-busy.js` is held by `DriverFinish`/`DriverPhotos` while a sheet is
  open, because a signature just drawn and eight photos exist nowhere else until
  Done is pressed. Note the limit: a phone sitting open and idle won't see the
  new worker until it navigates or the browser's own update check runs.

#### Loose ends — the stops nobody closed (added 2026-09-08)
`staleStops()` / `staleStopCount()` in `lib/jobs.js`, `GET /api/admin/dispatch?view=stale`,
`StaleStops.jsx` behind the **Loose ends** tab (count on the tab). Stale = a job
with a `job_date` before today whose status is not done / failed / cancelled.
Capped at 300 and it SAYS when it is capped.

Each row carries what is actually known — driver, whether the clock was ever
stopped, signature/photo count (it happened), balance owing, and any pending
`job_collections` money sitting against it. Four actions, all existing endpoints:
close it out **with the real times** (`action:'times'` + `markDone`, never "now",
or a two-hour delivery from last Tuesday costs as a six-day one), move it to
today (`assign` with `jobDate`), couldn't complete (`status` + reason), cancel.
**There is deliberately no clear-all** — each row is a different question, and a
sweep would erase the only thing the list is for.

#### The day on the phone is ONE day (changed 2026-09-08)
`driverJobs` used to carry every unfinished stop from every earlier day inline
into today's run, so a driver opened the app to last week's leftovers above this
morning's first delivery — and the "to go" count and the "$ to collect" total at
the top were both counting them. Four buckets now, and they are separate arrays
on purpose:

- `stops` — the day being looked at, and nothing else.
- `earlier` — before today, never closed. Its own folded section at the BOTTOM of
  the screen, still finishable from there. The carry-forward existed for a good
  reason (a stop that drops off at midnight is forgotten for a week); it is held
  apart, not deleted.
- `tomorrow` — the day after, for planning. Nothing on it can be started.
- `tomorrow` and `earlier` are returned **only when the day on screen is today**.
  Looking back at last Tuesday returns last Tuesday.

`/driver` has ‹ › and a date picker over any past day (`GET /api/driver/jobs?date=`).
**The server decides what "today" is, never the phone** — a driver's clock can be
a day out and the run sheet cannot — and a date after today is clamped back.

Two drivers ride one stop as ONE row (`driver_id` + `driver2_id`), so closing it
closes it for both; there is no second copy. What was missing was who: the
finished card now carries `closedBy` (the last `done`/`service_complete`/`failed`
job_event), so a stop the mate closed doesn't just look like one that never went
anywhere.
### Money at the door is REPORTED by the driver and CONFIRMED by the office (changed 2026-09-08)
A finished delivery used to mark its invoice **paid** outright: the driver ticked
"I took the money", tapped Done, and the phone's `action:'payment'` went straight
into `recordInvoicePayment` → `markInvoicePaid`. Revenue booked, units delisted,
receipt emailed to the customer, payment ledger locked — all on the say-so of a
tick box in a van, before anybody in the office had counted anything. If the cash
never arrived, unpicking it was a refund and an argument.

A door collection is now a **claim** (`job_collections`, provisioned in
`ensureJobSchema`), and `lib/door-money.js` owns the whole life of one:

- `recordDoorCollection` — what the driver says they took. Writes NO payment: the
  invoice stays `open`/`partial` and the balance stays owing. Deduped on the
  offline queue's `ref`, so a close-out replayed from a basement doesn't put the
  same $500 on the office's list twice, and capped at what is actually owing
  (minus anything already claimed and unjudged).
- `confirmDoorCollection` — **this is what marks the invoice paid.** Calls the
  ordinary `recordInvoicePayment`, dated to the day the money was *collected*,
  not the day it was confirmed. The amount is editable: a $500 claim that is
  $480 in the envelope is confirmed as $480. Claims the row first
  (`WHERE status = 'pending'`) so two screens can't confirm it twice, and rolls
  back to pending if the ledger refuses it.
- `rejectDoorCollection` — it never arrived. The invoice is untouched and still
  owing, which is the entire point.

Surfaces: a **Money to confirm** queue at the top of `/admin/dispatch` (NOT
scoped to the day on screen — money reported at 7pm is confirmed the next
morning), the same claim on the invoice's own row in `/admin/invoices`
(`ConfirmCollection`), and the stop card on both boards showing what has been
reported against it. Confirming and rejecting are **admin only** on both
surfaces; the office typing a payment in itself (the card's Record payment,
`MarkPaidControl`) is unchanged and still immediate — that IS an admin
confirming.

The order side is untouched by the delay: the driver's completion still marks the
order delivered and the units sold, and `markInvoicePaid` only ever promotes
`pending_payment`/`confirmed`, so confirming money after delivery cannot drag a
delivered order backwards.

### Why the office stopped getting completion emails, and why one driver could not close a stop (fixed 2026-08-27)
Two reports, four separate defects, and every one of them was silent — which is
the thread running through all of it: a driver's screen said Done and the office's
inbox said nothing, and neither side had any way to tell which one was wrong.

- **Dispatch mail was fired and forgotten inside a serverless function.**
  `emailJobComplete`, `emailJobFailed` and the customer's `sendOrderStatusEmail`
  were all `.catch()`ed but never awaited. A Vercel instance is **frozen the
  moment the response goes out**, so whether the send finished came down to
  whether Resend answered before the driver's phone got its 200 — a coin flip
  nobody could see, and exactly the "I get some of them" the office reported.
  They are **awaited now**, after the write, still wrapped in a catch so a mail
  problem can never fail a stop. Do not "optimise" them back to fire-and-forget.
- **`sendEmail` retries, inside a hard budget.** Resend allows **two requests a
  second**; one finished stop can fire three emails (office, client, customer)
  and the offline queue drains several stops back to back, so the third over the
  line came back 429, got logged once and was gone. Now: 3 attempts, 429/408/5xx
  only, 6s per attempt and 10s overall — because these sends are on the driver's
  own request now, which has 60 seconds for everything it does. A 4xx that isn't
  429 is a decision and is returned as it stands. A send that never leaves logs
  **`resend GAVE UP`**; that line is the only trace, so grep for it first.
- **LANDMINE — the replay guard was armed before the work it guards.** `pod_ref`
  is stamped on the way IN, before the photos upload and before `completeJob`.
  So a completion that died halfway (a blob upload, eight pictures on one bar of
  LTE) was answered *"already recorded"* on the retry: the phone dropped it, the
  stop was never completed, and no email was ever owed. `podAlreadyRecorded` now
  also requires the job to have actually reached **done/failed** — a ref on a
  stop that never closed is unfinished business, not a replay. Stops already
  jammed this way heal on the next attempt. Completion photos carry the same ref
  so the upload **resumes** instead of restarting and storing the first five
  twice.
- **LANDMINE — one stuck item used to freeze a driver's whole day.** `flush()`
  sent oldest-first and `break`(!)ed on the first failure, and this route returns
  **500 for every error**, deterministic ones included. So a single item the
  server kept refusing blocked everything behind it forever — *and* froze the
  stop list, which refuses to refresh while anything is queued. A driver in that
  state could finish stops all afternoon and the office would hear about none of
  them. It now **skips past a jammed stop and carries on with the others**;
  ordering is only ever guaranteed WITHIN one stop (the payment before the
  completion), never across them.
- **"No answer" and "answered badly" are different, and only the second counts.**
  `sendNow` returns `sent` / `drop` / `retry` / `offline`. Attempts are only
  counted against an item when the **server actually answered** — a driver with
  no signal for an hour must never be told their work is failing. After 6 real
  refusals an item is **stuck**: still held, still retried on a widening backoff,
  but shown to the driver in red and no longer allowed to hold the stop list
  hostage. Silence was the bug; nothing is ever discarded.
- **The queue is no longer a hard dependency.** `queueOrSend` writes to IndexedDB
  first (that is what makes a basement work) and, if the phone refuses — storage
  full, an in-app browser, Safari dropping its database connection after the app
  has sat in a pocket all afternoon — **sends it straight down the wire instead**.
  Before this, a phone that could not remember could not close a stop for the
  rest of the day, on any amount of signal. `storageError` turns the DOMException
  into something a driver can act on; the old screen printed the same eleven
  words whatever happened, and a DOMException frequently has **no message at
  all**, which is how "Could not save that on the phone." became the entire
  diagnosis for a signed form with nowhere to go.
- **An optimistic update that fails is put back.** `act()` painted "Arrived" on
  the card and threw the error away — the start of a stop the server never heard
  about, on a screen that agreed it had happened.
- **The close-out's refs are minted once per screen**, not per tap. Fresh refs on
  a retry queued the money as NEW work; the outbox is keyed on `ref`, so reusing
  them makes a second Done overwrite the first attempt instead of stacking a
  second payment behind it.

- **Never hard-code "Share → Add to Home Screen".** That is the iPhone-Safari
  answer to a question four phones answer four ways, and a driver who cannot find
  the button we named concludes the app is broken (it happened). `AddToHome.jsx`
  asks the phone: Android Chrome gets a real **Install** button off
  `beforeinstallprompt` (⋮ → Add to Home screen as the fallback), iPhone Safari
  gets the Share icon plus "no bar at the bottom? tap the bottom edge" (it hides
  on scroll), an in-app browser (WhatsApp/Facebook/Instagram, or Chrome/Firefox
  on iOS) is told to reopen in the real browser and offered a copy-link button,
  and an already-installed app is told nothing at all.

## The driver PHONE APP (added 2026-12-31)
The same `/driver` screens inside a real app, built from the PRIVATE `dispatch-platform` repo
(`mobile/customers/rssolutions`, `ca.rssolutions.driver`, loads dispatch.rssolutions.ca/driver). This repo
only carries the hooks: `lib/native-app.js`, `components/AppLocation.jsx`, `trackShift` in `DriverShift`,
`/api/driver/location` with `background: true` (kept only for time on shift, `recordShiftPings`) and
`/api/driver/changes` (new-stop alerts, `lib/day-changes.js`). Every hook does nothing in a browser.
Not wired: push (alerts are by polling) and native background sending of saved work (the web queue sends
while the app is open). The API shapes must match the app: change them in both repos.

## The clock, and what a delivery makes (added 2026-08-26)
Three things arrived together because they are the same thing: dispatch could not
say when a stop happened, so it could not say what a stop cost, so it could not
say whether the delivery side made money.

### The times are stamped by the taps, not by the close-out form
`time_in` / `time_out` are what everything downstream reads — hours on the pay
report, minutes per stop, cost against revenue. They used to be written **only**
when somebody filled in the finish form, which meant a driver who tapped Arrived
and then forgot to close out left NO time at all, and a stop closed out an hour
later at the depot recorded that hour as time on site.

- `setJobStatus` now stamps `time_in` on **arrived** and `time_out` on
  **done/failed**, both `COALESCE`d so a replayed tap off the offline queue can
  never move a time already recorded. `completeJob` corrects them; it no longer
  overwrites `time_out` with `now()` when the close-out doesn't state one (a
  completion replayed when the van found signal used to move the finish time).
- **The clock is visible to both people.** The board card shows a live
  "on site 42m" that ticks (`useTicking`, 30s) and turns red past 2½ hours; the
  driver's own stop shows "on site since 2:14pm". A driver who can see minutes
  ticking is a driver who taps Done; nothing on either screen showed them before,
  which is the whole reason the office was retyping times out of WhatsApp.
- **A driver who never closed out an earlier day is told so** — a banner on
  `/driver` over the stops it means.

### The times can be typed in
`setJobTimes` (PATCH `action: 'times'`) — "Set times" / "Fix times" on the job
card, and a `fix` on every row of the **Times** tab. This exists because the real
times ARE known: the drivers post them in the WhatsApp group as they go.

- Times are given as a driver would say them — `08:42`, Toronto local, on the
  stop's own day — and converted in Postgres
  (`($1::date + $2::time) AT TIME ZONE 'America/Toronto'`) so DST is never
  something anyone has to reason about. `''` clears a time; a field left out
  leaves it alone.
- A finish before the start rolls to the **next day** (a 22:40 stop that finished
  at 00:15 finished tomorrow); more than eighteen hours is refused.
- "and mark the stop done" closes it out at the time typed, not at the time the
  office noticed — which is exactly what was wrong with the old workaround.
- Every correction is a `job_events` row with the editor's name on it.
- **The office marking a stop Done now does what the driver's Done does**:
  `markOrderDeliveredForJob` runs from the board too. Only the phone ever called
  it, so a delivery closed out from the office left its Bargain Bay order sitting
  at "out for delivery" — no delivered email, no units in the sold ledger.

### `lib/dispatch-money.js` — the P&L
The **Profit** tab (admin only): daily / weekly / monthly, revenue against cost,
with the stops behind every number.

- **Revenue is what the client pays, whoever the client is.** For an RS Solutions
  job that's `charge_amount`; for a Bargain Bay delivery it's the **delivery fee
  on the order**, because Bargain Bay is just another client whose paperwork
  happens to live in the same database. A charge typed onto a BB job overrides
  the fee — explicit beats inferred.
- **That fee is derived, not stored**:
  `GREATEST(0, total − subtotal + discount − hst)`. The discount term is the
  landmine already documented under Coupons — leave it out and every order with a
  promo on it reports a fee short by the discount.
- **A stop that couldn't be completed earns nothing and is still counted**
  (`COUNTED = status IN ('done','failed')`), because it cost the same driver and
  the same fuel. Leaving failures out was the tidier query and the wrong number.
- **Nothing is invented.** A completed stop with no usable price counts as zero
  AND is reported as unpriced, so a short total can never be mistaken for a
  finished one. Same for unset pay.
- **A delivery fee of ZERO is not a price.** `REVENUE_KNOWN` requires an explicit
  charge or a fee that is actually greater than zero. Having an `order_id` is not
  enough: an **invoice-bridged Bargain Bay order carries its delivery as a line
  INSIDE the subtotal**, so `total − subtotal − hst` comes out at exactly 0 — and
  the first cut counted that as "known", which made every Bargain Bay delivery on
  the live board report revenue 0 with nothing flagged. Set the charge on the
  stop's card instead.
- **Only a duration that makes sense is summed** (`SANE`, and the same clamp in
  `payReport`). Live data had a stop clocked in at 20:28 and out at 17:30 — three
  NEGATIVE hours, one row of which dragged the whole period's total below zero.
  The Times tab flags a backwards clock, and a zero-length one: a close-out that
  happened before times were stamped by the taps wrote `time_in` and `time_out`
  at the same instant, so a real delivery reports zero minutes. Both are numbers
  to correct, never numbers to add up, and `missingTimes` covers both.
- `stopTimes` is the **Times** tab: every stop with its clock, plus the two flags
  worth chasing — finished with no times at all, and clocked in with the day over.

### `dispatch_expenses` — gas
Gas is the third number, and it was recorded nowhere. One dated row per cost
(`gas | tolls | parking | maintenance | rental | helper | other`), enterable from
the **board bar** on the day (⛽ Gas → dated to the board's day, not to `now()`)
and from the Profit tab for any date, because a receipt comes out of the glovebox
on Friday as often as it goes in at the pump.

**It is never split across the day's stops.** A tank goes into a van, not into a
delivery, and dividing it per stop would be a guess dressed up as a figure — so
it lands on the DAY, and the per-driver table says out loud that it is before
fuel.

## How a driver's name got erased off a stop (fixed 2026-08-26)
Ardy's name came off several of Ruban's stops. The stops ended up reading
"Ruban, second person: nobody", and nothing anywhere said Ardy had ever been on
them. The chain, in full, because every link is a rule somebody has to keep:

1. The stop was **Ardy primary, Ruban second**.
2. Ruban's column shows that card — a column holds the stops you own *and* the
   stops you ride on. Somebody tapped ▲ or ▼ in **Ruban's** column.
3. `resequence` ran `UPDATE jobs SET seq, driver_id, job_date` over **every id in
   that column**. The stop's `driver_id` became Ruban — while `driver2_id` was
   *already* Ruban. **One person in both seats**, a state `assignJob` explicitly
   forbids and `resequence` never asked about.
4. From that moment Ardy matched nothing: off the card, off his own column.
5. The next `assignJob` on that stop — the Day picker, either dropdown, anything
   — hit its `nextDrv2 === nextDrv` guard and wrote `driver2_id = NULL`. Ruban
   alone, nobody second, no trace in the columns.

**Three layers now, because one was clearly not enough:**
- **`normalizeCrew(driverId, driver2Id)` is the only place a crew is decided.**
  Same person in both seats → second seat empty; a second seat with nobody in the
  first → nobody. `createJob`, `updateJob` and `assignJob` all call it. Each of
  those had previously reimplemented some subset of the rule, and `resequence`
  had bypassed it entirely.
- **`jobs_crew_distinct`, a CHECK constraint**, is the version that cannot be
  talked out of it. Applied by `enforceCrewRule()` — deliberately its own
  best-effort step *after* the schema string, not another statement inside it,
  because every dispatch surface awaits `ensureJobSchema` and a safety net that
  fails to hang must not take the board down with it.
- **`updateJob` writes both seats or neither.** It used to write `driver2_id`
  alone with no rule attached, so changing the driver on the edit form saved the
  second seat and silently discarded the first.

**Putting the names back.** The columns lost the evidence; `job_events` never
did. `crewLost({from,to})` walks the **whole** trail of `assigned` events for
each stop and reports any driver who appears in it and is not on the job now. The
board banners those, names who is missing, and offers to put them back. It
**reports and offers; it never repairs by itself.**

**Restoring is ADDITIVE, never the old crew wholesale.** Most of what lands in
this list is an ordinary reassignment: a stop that moved from Ruban to Saieasan
reads here as "Ruban came off it", and a one-click "put the old crew back" would
quietly undo a decision somebody made on purpose — verified on the live board,
where two of the three rows found were exactly that. So the missing name goes
into a FREE seat beside whoever is on the stop today, and when both seats are
taken nothing is offered at all: a stop is one van with two names on it, and
there is no third seat.

**LANDMINE — do not "optimise" that to look at the last `assigned` event only.**
That was the first cut, on the reasoning that a deliberate removal writes its own
newer event and would mask itself. It could never fire: **the accidental drop
happens INSIDE `assignJob`** — the guard that empties a duplicate second seat
runs during an ordinary assign call — so the accident writes an `assigned` event
too and is indistinguishable from a decision. Verified against the live board:
RS-1023's trail reads `Ruban + Ardy` then `Ruban`, and the last-entry test
returned zero rows. The log cannot tell intent and the UI must not claim it can;
it says a name came off and leaves the judgement to somebody who knows who was in
the van.

Two things that keep that test honest and must not regress: `assignJob` now
records `#N came off the stop` when it empties a seat, and `mergeDrivers` writes
an `assigned` event on every stop it touches (without it, a merged account reads
as a driver who vanished, and the banner offers to restore an account that no
longer exists).

**Every stop now has a History button** on its card (`jobHistory`, GET
`view=history&jobId=`). `job_events` had recorded every assignment, status move,
payment and correction since dispatch was built and **nothing ever rendered it**,
which is why "his name got erased and I don't know how" had nowhere to look. Ids
are stored (a name would go stale) and swapped for names on the way out.

**LANDMINE — `mergeDrivers`' three UPDATEs are order-dependent** and the
constraint is what turns getting it wrong into an error instead of a silent
duplicate. Clear the second seat on any stop carrying BOTH accounts *first*, then
move the remaining second seats, then the primary seats. Promoting `driver_id`
before clearing the pairs writes the same id into both seats on the way past.

## A driver's phone number changes (fixed 2026-08-26)
This was a known gap with a written "don't do it" attached to it. Everything
about a driver hangs off `users.id` — their stops, their board column, their pay,
their signed PODs — but everything about SIGNING IN is looked up by phone number.
So re-adding somebody on a new number built a **second account**, and from that
moment the same human had two columns on the board, two rows on the pay report,
and half a history in each.

- **`changeDriverPhone` moves the number on the account they already have**
  ("change number" on the roster line). The person, their work and their history
  stay put; only the way in changes. The synthetic
  `driver-<digits>@drivers.bargainbay.ca` email follows the number — unless it is
  already taken, or unless the account has a real address of its own.
- **The old number's keys are torn down**: unused codes retired, live links
  expired. The number usually changes because the PHONE changed, and a link in a
  text on a lost phone is a working key to that driver's stop list. Their own
  signed-in session is deliberately NOT touched — a new SIM in the same hand is
  the ordinary case, and signing somebody out mid-run helps nobody.
- **Adding a name we already have is refused**, with the change-number button
  offered in its place (`DRIVER_NAME_TAKEN`, 409). `force: true` is how the
  office says "genuinely a different person with the same name".
- **`mergeDrivers` is the repair** for a duplicate that already happened: every
  stop (both seats), order and payment moves onto the account being kept, and the
  duplicate is switched off rather than deleted (a `users` row is referenced from
  places that have nothing to do with driving). Offered automatically when a
  number change collides with another driver.

## Shifts, the odometer, and fuel on the road (added 2026-08-27)
`lib/shifts.js`, tables `vehicles` / `driver_shifts`, plus fuel columns on
`dispatch_expenses`. Driver side: `components/DriverShift.jsx`,
`/api/driver/shift` + `/api/driver/fuel`. Office side: the Shifts panel on the
**Times** tab, Kilometres & fuel on **Profit**, vans under People & access.

- **Shift hours are NOT time on site, and the two must never be added.** A shift
  runs from picking the van up to parking it; `jobs.time_in`/`time_out` is the
  minutes spent at a customer's door. One is what a person is paid for, the other
  is what a delivery costs. Both screens say so out loud, because a number that
  looks like the other one is how payroll and costing quietly diverge.
- **One open shift per driver, enforced by a partial UNIQUE INDEX**
  (`idx_driver_shift_open ... WHERE ended_at IS NULL`). A phone replaying "start
  shift" off the offline queue must not open a second and double the hours; the
  `ref` check catches the ordinary replay and the index catches everything else.
- **`at` is the DEVICE's time**, same rule as a location ping: a driver clocking
  on in an underground loading bay posts it when they find signal, and stamping
  it on arrival would move the start of somebody's paid day.
- **An end reading BELOW the start is refused**, in the app and again on the
  server, naming the morning's figure and asking whether it's the trip meter.
  Recording a negative distance would quietly poison every average built on it.
- **A van is required for the odometer to mean anything** (`vehicles`). Two
  trucks' readings in one column is not a mileage figure. Staff-level to add —
  it's a name for a truck, not an access grant.
- **NOT EVERYBODY ON A SHIFT IS DRIVING** (`driver_shifts.driving` /
  `riding_with`). A second crew member rides with somebody else all day: on the
  clock, not responsible for a van, and unable to read an odometer from the
  passenger seat — so asking them for one gets a guess, and a guess in that
  column corrupts every mileage figure built on it. **Driving-or-riding is the
  FIRST question** the start form asks, because the answer decides whether the
  rest of the form exists; a rider gets "riding with <name>" and nothing else,
  and their end-of-shift is one tap. Enforced SERVER-side too (`startShift`
  nulls the van and the reading for a passenger regardless of what was posted),
  and `mileageReport` counts only `driving = true` shifts — otherwise "2 of 5
  shifts have both readings" on a day when every driver gave both and three
  people rode along. The **⛽ Add fuel** button is hidden from a passenger for
  the same reason: they'd be filing a fill against a van they aren't running.
- **Fuel a driver adds on the road lands in `dispatch_expenses`, the SAME table
  the office types gas into.** No second code path, no two sets of fuel figures
  to reconcile, and the Profit tab picks it up with no changes. Deduped on `ref`
  — a replayed fill would double the day's fuel AND halve the mileage built on
  it. The receipt goes to the private Blob store; **a failed photo upload must
  not fail the entry** (the amount is the record, the picture is evidence).
- **`mileageReport` reports L/100km ONLY when both halves are real** — distance
  from shift odometer readings, litres from the fills. A figure built on one of
  them looks authoritative and is invented, and somebody would price a delivery
  off it. The panel names what's missing instead: shifts with a reading at only
  one end, fills with no litres.
- **WHO PAYS FOR THE FUEL is a property of the TRUCK** (`vehicles.fuel_paid_by`
  = `us` | `carrier`), and it decides whether a driver's fill is a cost or only a
  mileage record. It is **DATA, per van — not a rule about what kind of truck it
  is.** Always read the van's own row, and do not infer it from the size or the
  name of the truck.

  **As of 2026-09-09 the owner confirms: WE pay for the fuel on our trucks, the
  20ft box truck included. The driver pays at the pump and is reimbursed after.
  That is `us`, and every van is correctly on it. Do NOT flip a van to `carrier`
  without asking the owner first.** This paragraph previously read as though the
  box truck's fuel came bundled into a carrier's invoice; a session acted on
  that, told the owner his P&L was double-counting diesel, and was wrong. The
  arrangement it described may never have applied to fuel — the carrier bills
  for the TRUCK. `carrier` is a mode the code supports, not a mode anything is
  currently in.

  The two modes:
  · a **carrier** truck is billed to us **fortnightly for the truck AND its
    diesel** — so a fill logged against it is already paid for inside that
    invoice;
  · a truck **we** fuel is pumped by the driver, who is **e-transferred** for
    it — so the driver's entry is the ONLY record of that money anywhere, and
    Plaid won't help (it drops `TRANSFER_OUT`, which is what an e-transfer is).
  **The setting is read when the Profit tab ADDS UP, not when the fill is
  logged** (`profitReport` joins `vehicles` — lib/dispatch-money.js:239), so
  correcting a van moves its PAST fills between the columns too. That is the
  right behaviour and it is not obvious; the van list says so out loud.
  A van added before this column existed defaults to `us`, and until 2026-09-09
  there was **no way to change it** — the who-pays selector was on the ADD form
  only. The van list now has a **"who pays the fuel"** control per row (PR #226).
  That gap was worth closing on its own; it is NOT evidence that anything was
  set wrong, which is how it got read the first time. Never fix a van by
  retiring it and adding it again: a second `vehicles` row orphans the odometer
  history and every fill already logged, the same way a re-added driver did.
  **LANDMINE — the double count.** Counting a carrier truck's fills as cost
  charges us for the same tank twice: once as the fill, again inside the
  carrier's invoice. `profitReport` therefore reports `carrierFuel` SEPARATELY
  and leaves it out of `cost`, the Profit table shows it in its own greyed
  column so the exclusion is never silent, and `EXPENSE_KINDS` gained
  **`carrier`** ("Carrier bill — truck + fuel") for the invoice itself. Same rule
  as the delivery fee: one representation at a time.
  **Litres are counted for EVERY truck**, whoever paid — that is how far it went
  on how much. So a carrier truck still gets its L/100km and simply has no cost
  per km. Both the driver's fuel form and the van list say which kind of truck
  it is, because a driver typing an amount deserves to know whether it is coming
  back to them.
- **The office can SEE the receipt** (`/api/admin/dispatch/receipt?id=`, same
  private-blob proxy shape as the POD). This is what makes the feature actually
  remove office work rather than move it: without it they'd be asking for the
  photo on WhatsApp, which is the job the driver's entry exists to delete. The
  expense list shows litres, odometer, van and driver beside the amount, so the
  office REVIEWS an entry instead of re-typing one.
- **`lib/driver-outbox.js` grew a `url`** so a shift or a fuel receipt rides the
  SAME queue as everything else. Two queues would drain in an order nobody
  controls and a fuel entry could land before the shift it belongs to.

## The Google review code (added 2026-08-27)
`components/ReviewQr.jsx` + `qrcode-generator`, setting `google_review_url`,
`jobs.review_asked_at`. The driver holds up a QR at the door; the customer scans
it and lands on the Google review page.

It replaces a **physical review card** — the owner's reason, in his words: a card
is "just one extra thing they have to keep". One more thing to carry, to run out
of, and to leave in the other van.

- **The code is generated ON THE PHONE, never fetched.** A QR that arrives as an
  image from a server is a QR that does not exist in a basement, on a rural road,
  or in the thirty seconds a customer will stand there — which is most of the
  doorsteps this is for. Hence a real encoder rather than an image URL.
- **The link ships with the stop list** (`/api/driver/jobs` returns `reviewUrl`),
  so it is on the handset before the driver is somewhere with one bar.
- **The setting takes a LINK, not an image, and the owner asked why.** A QR code
  IS a link — the existing review card has that same URL inside it. Storing the
  artwork would fix the size, carry whatever margin and branding the card had
  (both of which hurt scanning), and need an upload path for no gain. The setup
  copy says this and tells them the two ways to get the link: Google Business
  Profile → *Ask for reviews*, or point a phone camera at the card they already
  have and copy the address it offers to open.
- **`qrcode-generator` is a deliberate dependency** — the one place this repo
  takes a library where it wrote its own (`xlsx-lite`). The reasoning differs: a
  QR encoder is pure computation over OUR OWN url, not a parser eating untrusted
  files, and getting Reed-Solomon and mask scoring subtly wrong produces a code
  that fails to scan on a doorstep with nothing to debug it. It adds no audit
  findings (the repo's existing ones are next/sharp/postcss).
- **Error correction 'M', not 'L'.** A fingerprint on the screen and a phone held
  at an angle are the normal conditions here.
- **A screen wake lock is held while the code is up.** A screen that dims
  mid-scan is the single most likely way this fails.
- **`review_asked_at` records that the code was SHOWN**, `COALESCE`d so it only
  ever moves forward. Whether a review was left is something Google never tells
  us; "we asked on 12 of 15 deliveries" is a number the office can act on, and
  "we got 3 reviews" is not.
- Offered on a stop once it is **done** — the moment the appliance is in and the
  customer is pleased, not while a fridge is still on the trolley.
- The link is **admin-only** to set: it is the address customers are sent to, and
  a wrong one quietly sends a month of reviews somewhere else.
## Live driver tracking (phase 4, added 2026-08-27)
The **Live** tab on `/admin/dispatch`, `lib/driver-location.js`, `lib/driver-geo.js`,
`POST /api/driver/location`, table `driver_pings`.

**THE CONSTRAINT, first, because it decides everything else: a web app cannot
report location in the background.** `watchPosition` lives and dies with the
page; iOS Safari suspends JavaScript the moment the screen locks or the driver
switches apps, and a PWA on the home screen behaves identically. There is no web
API that changes this — Background Sync and Periodic Background Sync carry no
location and Periodic doesn't exist on iOS at all. Drivers spend the drive **in
Google Maps**, which means our page is not running for most of the road.

So what this gives is a position whenever the app is on screen — which is at
every stop, because that is when they tap — plus a trail of everything it managed
to sample in between. It is **not** a dot moving down the road. Always-on needs a
native app or a tracker in the van (which tracks the VEHICLE, usually the thing
actually wanted). Don't let the Live tab quietly imply otherwise; it says so on
the screen, and that notice is load-bearing.

- **"The app is still open in the background" is true and does not help.** The
  page stays in the tab list; it is not permitted to RUN. Backgrounded pages are
  suspended (iOS) or frozen and timer-throttled (Android Chrome), `watchPosition`
  callbacks stop being delivered, and the page may be evicted and reloaded on
  return. This is the OS, not a setting we haven't found — and **Safari offers a
  website no "Always" location option at all**; that choice exists only for
  native apps. Granting the most permissive web permission there is still does
  not produce a background fix.
- **What DOES close most of the gap: sample both ENDS of it.** `markNow()` takes
  an immediate fix on the **Navigate tap** (the instant they leave for Maps) and
  again on **returning to the app** (the instant they arrive). The drive itself
  stays invisible, but "no idea for 25 minutes" becomes "left the depot 9:04,
  at the customer's road 9:29" — most of what the office wanted, for one extra
  fix at each end.
- **`at` is the DEVICE's timestamp, never the server's.** A phone coming back
  into signal posts twenty minutes of history at once; stamped on arrival, the
  office would be told a driver is somewhere they left long ago. Position is the
  one thing where stale and wrong are the same thing.
- **Everything that reads a ping ages it.** `FRESH_MINUTES` (5) splits "here now"
  from "last known": fresh markers are solid and labelled, stale ones are hollow
  and grey and say how long ago. Never draw an old fix as a current one — somebody
  rings a customer on it.
- **Location does NOT go through `lib/driver-outbox.js`.** That queue replays
  forever until the server takes it, which is right for a completion and wrong
  for a position. `driver-geo.js` keeps its own small buffer (60 fixes), drops
  the OLDEST on overflow, and sends on a 45s timer or as soon as the van has
  moved 100m — sitting at a door for forty minutes shouldn't cost forty round
  trips. `stopSharing` flushes through `sendBeacon` so the last fix survives the
  tab closing.
- **It is announced on the driver's own screen**, always, in a chip that says the
  office can see them while the app is open — and turns red if they've denied
  permission, because a driver who thinks they're sharing and isn't is worse than
  one who knows they aren't. Tracking somebody who hasn't been told is a
  different thing from dispatching them, and the difference here is one line of
  UI. Don't remove it.
- Sharing starts on `visibilitychange` → visible and stops on hidden/`pagehide`,
  rather than pretending to run when the OS has already stopped it.
- **Staff-level, not admin** — knowing where a van is IS the dispatcher's job,
  and it's the same thing they'd get by ringing the driver.
- Pings are pruned after 30 days from the write path (2% of batches). Six drivers
  at a fix every 45s is ~100k rows a month and nobody asks where a van was in
  April.
- The map needs `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` (already set for Places
  autocomplete). **With no key the list still works** and every row opens the
  position in Google Maps — the list is what answers "where is Ruban", the map
  only makes it quicker.

## A tracker in the van (added 2026-09-23)
The other half of the section above, and the half that actually works while the
van is moving. `lib/paj-gps.js` (the vendor client, no app imports),
`lib/tracker-watch.js` (poll, backfill, alarm), `driver_pings.vehicle_id`,
`vehicles.tracker_device_id`, `/api/cron/tracker`, and a **Vans** list at the top
of the Live tab. Paired under People & access → the van's **tracker** button.

- **We poll THEIR cloud; the device cannot be pointed at us.** A Salind 20 is
  sealed, carries its own SIM and is locked to PAJ's FINDER portal — its manual
  documents no SMS server command, so the usual trick of aiming a tracker at a
  TCP listener of our own is not available. Don't go looking for it again.
  `PAJ_EMAIL` + `PAJ_PASSWORD`; unset, the whole feature is simply off and
  nobody is emailed about it.
- **A truck is NOT a driver.** `driver_pings.user_id` is nullable now and a
  `vehicle_id` sits beside it, with a CHECK that a ping belongs to one or the
  other. The shortcut was a `users` row called "Box truck"; it would also have
  put a phantom person in the roster, the Pay tab, both board columns,
  `mergeDrivers` and `crewLost`'s missing-name banner — the same family as the
  re-added driver and the second `vehicles` row.
- **The two lists are never merged.** A phone says where the PERSON is, a
  tracker says where the TRUCK is, and they disagree the moment a driver walks a
  fridge up a driveway. Both are correct; folding one into the other overwrites a
  real fix with a different real fix and leaves nobody able to tell which. The
  van row names who is on shift in it (read live off the open `driver_shifts`,
  `driving = true` only — a passenger is not responsible for a van), which
  ATTRIBUTES the truck without claiming the person is standing next to it. On the
  map a phone is a circle and a van is a rectangle: never colour alone.
- **`VAN_FRESH_MINUTES` is 15 where a phone's is 5**, and that is the same
  standard, not a weaker one. A phone samples every 45s while the app is open, so
  five minutes of silence means something; a tracker reports every few minutes by
  design and sleeps when parked, so five minutes would grey out a device that is
  working perfectly and teach the office to ignore the colour.
- **Two jobs, deliberately different.** `pollTrackers` is the DOT — last known
  position, run from the Live tab's own fetch so the dispatcher looking at the
  board is what pays for the call, throttled to once every 45s off a `settings`
  row (not memory: instances don't share one). `backfillTrackers` is the TRAIL —
  its own `vercel.json` entry every 20 minutes, asking `date_range` for
  everything since our newest ping, so the hours nobody had the board open are
  filled in properly rather than sampled into gaps. It is a separate cron entry
  on purpose; each scheduled invocation gets its own time budget.
- **The dedupe index is what makes both cheap.** `UNIQUE (vehicle_id, at) WHERE
  vehicle_id IS NOT NULL` plus `ON CONFLICT … DO NOTHING`, so re-polling the same
  fix and re-reading an overlapping window are free — which is why there is no
  cursor anywhere to get out of step. Duplicate instants WITHIN one batch are
  settled in JS first; the index cannot arbitrate those. Phone rows keep
  `vehicle_id` NULL and NULLs never collide, so nothing about that path changed.
- **Silence is the failure, and it is the one being defended against.** A van
  parked since Friday and a tracker that died in March look identical on a map —
  the exact shape of the CDA watcher reading nothing for months. So every give-up
  path mails the dispatch desk (throttled on the MESSAGE, 12h) and the Live tab
  banners it. **Check the env vars before debugging the code.**
- **A point that cannot be attributed is DROPPED**, never handed to the only van
  we happen to track: a dot on the wrong truck is worse than no dot, because
  somebody routes off it.
- **`upsertVehicle` writes `tracker_device_id` only when it is PASSED.** The fuel
  editor, the day-rate box and the retire button all post a partial van; writing
  the column unconditionally would mean retiring a van for the winter quietly
  unpairs its tracker. Same rule as `updateJob`.
- **LANDMINE — `Number(null)` is 0, and so is `Number('')`.** The shared `num()`
  in `lib/driver-location.js` used a bare `isFinite` test, so a ping carrying no
  position at all passed the lat/lng guard as **0,0** — a real coordinate in the
  Gulf of Guinea, drawn on the board as a fix rather than dropped as the absence
  it is. Found by testing the tracker path; it was latent on the phone path too.
  Empty is not zero.
- **Not built, on purpose:** no odometer (the Salind 20 is battery + magnet with
  no vehicle connection, so `driver_shifts.start_km/end_km` stays typed by hand —
  and distance is NOT derived from a trail that has sleep gaps in it, for the
  same reason `mileageReport` only reports L/100km when both halves are real); no
  geofence or tow alerts (they exist in PAJ's own portal and duplicating them is
  a second thing to keep in step); and nothing is billed off tracker data —
  `dispatch-money.js` still costs a stop from `time_in`/`time_out`.
- **Tell the crew the truck is tracked.** Unlike the phone, this reports at
  night and at weekends. The pairing screen says so; the driver app's existing
  "the office can see you while the app is open" chip does not cover it.
- **The request shapes come from PAJ's own OpenAPI document**, served as JSON at
  `https://connect.paj-gps.de/docs` (the Swagger page at `/api/documentation` is
  just a viewer over it) — fetch that, don't reason from the rendered page.
  Settled there, after a first cut got two of them wrong from a second-hand
  summary: **`date_range` is a GET with QUERY parameters**, not a POST with a
  body; **login takes JSON**, not form-encoding; `deviceIDs` is an array of
  INTEGER; a row is `{ id, lat, lng, direction, dateunix, battery, speed,
  iddevice, accuracy, … }` wrapped in `{ success: [...] }`. **`iddevice` is the
  device — `id` is the POINT's own id** and reading it as one would attribute
  every fix to a van that doesn't exist. **Speed is km/h**: the spec puts no unit
  on the field but documents the device's speed alarm as "threshold in km/h".
  Field names are still read through a candidate list, because a spec is a
  document and not the server.
- **No rate limit is documented anywhere in the spec** (nor any subscription or
  registration requirement). That is an absence of a statement, not a promise —
  the 45s poll throttle and the 20-minute backfill stand on their own merits.
- **What PAJ support actually confirmed** (ticket 76880153, 2026-09-24), because
  it is worth not asking twice: *"you must first register your device in the
  Finder Portal in order to use the API interface"* — i.e. the prerequisite is
  the ordinary activation and subscription every tracker needs anyway, and the
  API sits ALONGSIDE the portal rather than replacing it. They named **no API
  tier, no separate agreement and no extra fee**, and declined to answer on rate
  limits or field units, pointing at the documentation instead. So "is the API
  included in the plan" has no written yes — only the absence of any stated
  gate. Don't re-open the question by email; the cheapest way to settle it is
  one device on the basic plan, which is why nothing here breaks if the answer
  turns out to be no (unset credentials = the feature is simply off).

## Two businesses, one codebase — BRANDS
Bargain Bay is the consumer storefront. **RS Solutions is the delivery/service
company** whose clients are other businesses (Transource et al). A client must
never be able to tell they share a codebase — a Transource invoice arriving from
"Bargain Bay" is wrong in a way they notice immediately.

`lib/brands.js` holds the two identities (name, legal, address, HST, contact
email, sender). `invoices.brand` = `'bargain_bay'` (default) | `'rs_solutions'`,
and it drives three things:
- the **From** and **Reply-To** on every invoice email (`sendEmail({ brand })`),
- the **letterhead** in the email body,
- the **hosted invoice page** at `/invoice/[number]`.

Dispatch client invoices (`invoiceClientJobs`) are always `rs_solutions`.
Everything else defaults to `bargain_bay`, so existing behaviour is untouched.

**It is identity only — it must not fork any logic.** An invoice is an invoice;
both brands run the same code.

`rssolutions.ca` already carries a Resend DKIM record, so it sends today.
`RESEND_FROM_RS` overrides the sender if the verified mailbox differs from
`Service@rssolutions.ca`.

### dispatch.rssolutions.ca
`proxy.js` (Next 16's replacement for `middleware.js`) makes the RS host serve
**only dispatch**: `/admin`, `/driver`, `/api`, `/invoice`, `/login`, `/logout`
pass through; everything else redirects to `/admin/dispatch`. Without it the RS
Solutions hostname would happily serve the Bargain Bay storefront — the exact
confusion the separate domain exists to prevent. `bargainbay.ca` returns from the
proxy immediately and is unaffected. Hosts come from `DISPATCH_HOSTS`
(comma-separated, defaults to `dispatch.rssolutions.ca`).

**Do not narrow the allow-list without thinking**: dropping `/api` breaks the
board's own fetches, and dropping `/invoice` strands every RS client following a
link from their invoice email.

Invoice links in emails use `brandFor(invoice.brand).url()`, so an RS invoice
points at dispatch.rssolutions.ca and never at bargainbay.ca (`RS_SITE_URL`
overrides). DNS: CNAME `dispatch` → `c07d32108fe1e3a0.vercel-dns-017.com.` at
GoDaddy, plus a `_vercel` TXT that only existed for ownership verification and
can be deleted.

## The warehouse — where every unit is standing (added 2026-09-15)
`/admin/warehouse` (staff), `lib/locations.js`, `lib/location-codes.js`, tables
`warehouse_locations` / `unit_moves` / `location_audits`. Printable labels at
`/admin/warehouse/labels`. RS Ops reads and writes through `/api/ops/warehouse`.

**The layout is the owner's (2026-09-15)** and is seeded into an EMPTY table only:
racking round the perimeter — 7 sections on the left wall (`L1`–`L7`), 2 on the
back (`B1`–`B2`), 6 on the right (`R1`–`R6`), each 3 shelves high, so a rack spot
is `L3-2` (section 3, shelf 2 **counted up from the floor**). The front half of
the floor is 4 vertical lanes in two back-to-back pairs (`V1`–`V4`), the back half
6 horizontal lanes (`H1`–`H6`), plus `RECEIVING`, `DELIVERY-STAGING` and
`PICKUP-STAGING`. The racks hold overstock, units waiting for parts, and skids of
multiples. Admins add and retire spots on the Spots tab; after the first boot the
table IS the layout — do not "fix" it by editing `defaultLayout()`.

- **Areas are a table too** (`warehouse_areas`, added 2026-09-16 for a new parts
  area). They were the `AREAS` constant, which meant a new part of the building
  needed a deploy — and every screen that grouped spots by `AREAS` silently HID a
  spot in any area it didn't list. `AREAS` now only seeds an empty table and is the
  browser's fallback until the list loads. **Anything that groups spots by area
  must take the list from the server and give an unknown area its own heading**
  (`groupAreas` in `components/Warehouse.jsx`, and RS Ops' pickers do the same).
  A holding area is no longer forced into `zone`: it goes in the area it is given,
  so a named spot can live inside the parts room.
- **RS Ops admins set up the map** from RS Ops Admin → Locations (owner,
  2026-09-16), through `/api/ops/warehouse` actions `add_area` / `add_spots` /
  `set_active`. The key can't know who is admin, so **the admin check is RS Ops'**
  (its `/api/locations`). Same functions and rules as the Spots tab here —
  including refusing to retire a spot that still has something recorded in it.
- **A unit's location is its LATEST move, never a stored field.** "Where was it
  Tuesday" and "who moved it" are the questions asked the day it can't be found.
- **Never on `products`.** `upsertProducts` rewrites every column on every sync —
  same reason `unit_photos` is its own table.
- **Leaving is derived, not recorded.** A unit stops being in its spot when an
  order carrying it is `delivered`, or its salvage row `disposed`, AFTER its last
  move. Nothing hangs off the delivery or pickup paths, and a return scanned back
  into a spot is simply in stock again. `delivered_at` is stamped only by the
  driver app, so a pickup marked delivered from the board (no `delivered_at`)
  counts as gone immediately. "It left the warehouse…" on a unit writes a move
  with a NULL location for everything else (returned to vendor, scrapped).
- **Any SKU is accepted**, including ones the site has never seen: untested stock
  and units waiting for parts live only in the tracker, and they are exactly what
  sits in a lane for weeks. SKUs are stored in the site's own spelling
  (`canonicalSkus`, case-insensitive) so every join is plain equality.
- **Labels carry URLs** — `SITE_URL/w/u/<SKU>` and `SITE_URL/w/l/<CODE>` — not bare
  codes. A phone camera opens the right page with no app, and the scan screen can
  tell a spot from a SKU by what the label says rather than by its shape. The host
  is ignored when parsing, so stickers survive a domain change. Typed input and
  keyboard-wedge scanners resolve against the list of spots.
- **A count never invents a location.** Units found in a spot that were recorded
  elsewhere are moved there (`via: 'count'`); units recorded there and not found
  stay recorded there and are reported missing — putting them "somewhere" would
  send the next person to the wrong place.
- **The camera fires once per label.** `QrScanner` ignores the same payload for as
  long as it stays in view; scans are handled strictly in order.
- **Printing hides everything that is not the label sheet** (`:has()`), rather
  than depending on the site chrome — a roll of 1.25in stickers with a header on
  it is six blank stickers.
- **`/api/ops/warehouse` authenticates with `RSOPS_INTAKE_KEY`**, the secret both
  apps already hold for manifests. It cannot know which person scanned, so a move
  is recorded as `<name> (RS Ops)`.
- Locations are shown on the orders board (`lib/order-board.js`) and the packing
  slip. Both degrade to showing nothing if the tables can't be read. SKU stickers
  are offered straight after vendor drop-off intake and invoice intake.

## Parts — the shelf, and what came out of what (added 2026-09-15)
`/admin/parts` (staff), `lib/parts.js`, `lib/parts-labels.js` (no imports — the
screens need the labels and must not pull `./db` into the browser, same split as
`location-codes`), tables `parts` / `part_moves` / `part_requests`, plus
`salvage_units.disposal`.

- **On-hand is SUM(`part_moves.qty`), never a stored count** — the general
  ledger's rule. Two people cannot quietly disagree about stock, and "where did
  the last one go" is always answerable.
- **`parts` is a CATALOGUE row, not a piece.** A part NUMBER is the identity when
  there is one (unique index on `upper(part_number)`), so booking the same number
  in twice adds to one shelf record instead of splitting stock across two. A part
  with no number is named only.
- **Parts are always OURS** (owner, 2026-09-15), whichever machine they came out
  of — RS Ops refurbishes other companies' lots, but nothing here is keyed to a
  client.
- **Who may take one:** the refurb floor takes a part straight off the shelf and
  MARKS it (`usePart`); a service tech on the road **requests**, and an **admin**
  answers. Asking permission to fix the machine in front of you is friction
  nobody keeps up; a van emptying the shelf unseen is the thing the queue exists
  to stop. A request HOLDS the part from the moment it is asked for, so the same
  last igniter can't be promised twice, and **approving moves no stock** — the
  shelf changes when somebody physically picks it up (`pickRequest`).
- **Cost of a harvested part is decided when the unit is FINISHED**, not per part:
  until then nobody knows what else is coming off it. A **purchased** salvage
  unit's cost is spread across what came out of it, weighted by the estimated
  value the person cutting it out typed; with no estimates it splits evenly, and
  the last part carries the rounding so the pennies add to exactly the unit cost.
  A **haul-away** (cost 0) yields parts at zero cost — the owner's rule, and also
  just arithmetic.
- **`finishPartOut` disposes the unit** with `disposal = 'parted_out'`, which is
  why that column exists: an empty `invoice_number` on a disposed unit otherwise
  reads as a sale nobody invoiced.
- **More of an existing part goes on through the part's card** ("Put more on the
  shelf" → `receive`, or `count` for "Was already here"). **Book parts in** can
  only recognise an existing part by its NUMBER, so a no-number part booked in
  there twice becomes two catalogue rows with the stock split between them. The
  `count` reason is what keeps a shelf stocked from what was already lying about
  from reading as "bought in" in the history.
- **Stock cannot go negative.** `usePart` checks the shelf inside a transaction
  holding `pg_advisory_xact_lock(part_id)` — append-only rows cannot be locked
  against an insert that does not exist yet, and a count that can go negative is
  a count nobody believes.
- **The floor works in RS Ops; `/admin/parts` is the OFFICE's screen** (owner,
  2026-09-16: "what's the point of it being in Bargain Bay"). The records stay
  HERE — the spots they sit in, the salvage units they come out of and the books
  they are costed in are all here — and RS Ops' Parts tab reads and writes them
  through **`/api/ops/parts`**, on `RSOPS_INTAKE_KEY`, exactly like
  `/api/ops/warehouse`. Two floor screens for one shelf is how they drift.
  - `/admin/parts` and `/api/admin/parts` are **ADMIN only**: prices, answering a
    road tech's request, history. It used to be staff.
  - `/api/ops/parts` can find, book in (`bookInPart`), put more on and take off.
    It **never sends or accepts cost** and cannot answer a request. It requires a
    spot on every movement (the office screen does not): a piece with no spot is
    a piece nobody can find, and a take from no spot leaves every spot list
    overstating what is in the bin. New/Used is required, not defaulted.
  - Floor corrections are booked as `adjust`, not `use_unit` — "used on a repair"
    for a mistyped count is a history that lies.
  - **Pricing:** the floor books in with no cost, so `priceParts` prices the
    UNPRICED incoming pieces of a part in one go (`unpriced` on `describeParts`,
    admin-only like `valueAtCost`). It never touches a price already set, or a
    harvested piece — `finishPartOut` costs those from their unit.
- **Parts storage spots (added 2026-10-09):** drawers `PD1`–`PD8` (area `parts-drawers`) and shelf sections `P1-1`–`P4-4` (area `parts-shelves`) are created by `ensurePartsStorage` in `lib/locations.js`, once, guarded by the area row so a retired spot is not revived. Plain spots, not racks (a rack shows "shelf N from the floor"). RS Ops lists them from `/api/ops/warehouse` and `/api/ops/parts?spots=1` - nothing to build there.
- **Admin only, everywhere:** what a part COST (stripped server-side from every
  response, never hidden in the browser) and **answering a request** — the
  owner's instruction.
- Not built yet: photos per part, the driver app's own request screen, RS Ops
  taking a part against the unit on its bench, parting out a salvage unit from
  RS Ops, and the parts website.

### The parts label (added 2026-09-25)
A third scan payload — `<bargainbay>/w/p/<part id>` — beside the unit sticker and
the spot sign. `PART_PATH` / `partScanUrl` / `normPartId` in `lib/location-codes.js`,
`app/w/p/[id]` redirecting onto `/admin/parts?part=`, `type=parts&ids=` on
`/admin/warehouse/labels`, and RS Ops' own `/labels/parts` off `/api/ops/parts?ids=`.
Printed from BOTH parts screens: the office's `/admin/parts` and RS Ops' Parts tab,
because the floor is where a part is booked in and the office is where it is priced.

- **It carries the part's ID, not its part number.** A part number is allowed to
  be blank, to be spelled two ways, or to be corrected next week; `parts.id` is
  the row. It also keeps the payload SHORT — 29 QR modules against a SKU URL's
  ~33 — which is what makes 1 x 1 in genuinely readable for a part where it is
  marginal for a unit.
- **The part number is sized to FIT on one line** (`partNumSize`), not dropped
  through the SKU stickers' three fixed steps. Those were tuned on SKUs —
  `SS-117082` is nine characters — and part numbers are longer: `W10295370A`
  wrapped to `W10295370` / `A` at 11.5pt, and that is read out over the phone and
  typed into a supplier's site as two part numbers. Keep RS Ops' copy in step.
- **On-hand and the spot are deliberately NOT on it.** Both change the moment
  somebody takes one, and a printed count is a wrong count by the afternoon —
  the part's card answers both, live. Cost never goes on a label at all.
- **One label per KIND of part**: it goes on the bin, not on every piece. Both
  screens say so, and both offer "print the lot" off a search — a shelf is
  labelled a shelf at a time, not a part at a time.
- **The warehouse scan screen REFUSES a parts label**, by name (`kind: 'part'`).
  That screen moves units, and a part moves in quantities it has no box for; a
  bin label scanned at a rack used to fail as an unknown SKU.
- Like the unit sticker, it lands on an admin-only page. The floor works in RS
  Ops and `/admin/parts` says so when it turns somebody away — do not invent a
  second payload scheme for them: **a label already stuck on a bin cannot be
  edited**, which is what `test/scan-labels.test.mjs` pins.

### When to buy more of one (added 2026-09-28)
`lib/reorder.js`, `parts.reorder_point` / `reorder_qty` / `preferred_supplier_id`
and `purchase_order_lines.part_id` (migration 0010), the **To reorder** tab on
`/admin/parts`, `GET/POST /api/admin/parts` action `reorder`. ADMIN, like
everything else cost-adjacent on that screen — a level decides what gets bought
and names the supplier.

The shelf could always say it was empty. Nothing said it was ABOUT to be, so the
first anybody knew was a tech on a doorstep with a machine open and no igniter —
and the part then arrives in three days instead of having been there all along.

- **IT COMPARES WHAT IS AVAILABLE, NOT WHAT IS ON THE SHELF.** A part held by an
  open `part_requests` row is spoken for. Counting it as stock means the last
  igniter, already promised to a tech, reads as one in hand and **the reorder
  never fires** — which is exactly the case this feature exists for.
  `available = on_hand − held` is the number `describeParts` already shows, and
  the table prints "3 on the shelf, 1 promised" so the difference is never a
  silent one.
- **AT the level counts as below it.** The level is what you want LEFT when the
  order lands, not the point at which you are out.
- **NULL is not zero, and a part with no level is UNWATCHED.** It can never reach
  the buy list however empty the shelf gets, and it is counted and listed rather
  than hidden — on the day this shipped that is every part there is. Zero would
  say every part is fine; one would say every part is urgent. Same rule as
  `suppliers.terms_days` and `expenses.tax`. **A level of 0 is nonetheless a real
  setting** ("buy when it runs out"), which is why clearing one has to write NULL
  rather than 0.
- **Already on order comes OFF the buy list and into its own group.** A list that
  keeps shouting about something ordered last week is a list people stop reading;
  a part that silently vanished would be worse, because "did somebody order it"
  is the first question asked about a part that is out. This is what
  `purchase_order_lines.part_id` is for — additive, so every existing line stays
  an appliance line. Only the quantity still OWED counts, and a cancelled order
  counts for nothing.
- **Usage is measured from TAKES, and `adjust` is not a take.** A correction to a
  miscount is not demand; counting it would order more of something nobody used.
  `harvest` is stock arriving, not leaving.
- **A part nobody has ever used has NO rate and NO days of cover — null, never
  zero and never Infinity.** "We take two a week" and "we have never taken one"
  are different facts, and only the second means the level is untested.
- **A SUGGESTED level needs BOTH halves measured**: a rate off real takes and a
  lead time off real deliveries (`supplierLeadTimes` — ordered date to FIRST
  receipt, per supplier, from their own purchase orders). With either missing it
  says which one rather than printing a number. Same rule as `mileageReport`'s
  L/100km: a figure built on one real half looks authoritative and is invented,
  and somebody would set a shelf level from it.
- **Nothing orders anything.** It proposes; a person raises the purchase order.
- **With no quantity stated it refills to TWICE the level**, because refilling to
  the level puts the part straight back on this list the same afternoon.

**Migration 0010 carries `parts`, `part_moves` and `part_requests` VERBATIM**
before altering them — the same 0008 trap, since all three are created by
`ensurePartSchema()` at runtime and by no migration, so the ALTERs would have
had nothing to alter on a database built from migrations alone. Three more of
the 27 runtime-DDL tables are now covered. It is IF NOT EXISTS and a no-op
against the live database.

**Not built:** reorder points on APPLIANCES (`products` is rewritten wholesale by
every sync, so a level would have to live in its own table, and one-of-a-kind
stock does not reorder anyway), anything that emails a supplier, and raising the
purchase order from this screen — see the gap below.

**Raising the order** is on the On order panel — see "Raising one" above. Until
2026-09-28 it did not exist anywhere, which meant this list could not close its
own loop; a part below its level is now one of the lines that form offers, with
the quantity already worked out.

## RS Manager — the crew's AI assistant (added 2026-09-17)
`lib/assistant/` → `POST/GET /api/assistant` (signed-in drivers + staff, cookie
OR `Authorization: Bearer <session token>` for the native app) and
`/api/ops/assistant` (RS Ops, `x-rsops-key` + the person's name). The widget is
`components/TeamAssistant.jsx`, mounted once in `SiteChrome` on every portal and
`/driver` page; it renders nothing for anyone the endpoint refuses. Chat or voice,
in whatever language the person speaks (asked for: Tamil, Punjabi, Hindi/Urdu,
Spanish). Owner's decision on 2026-09-17: all three teams at once, "guide + safe
actions, confirmed", and a **native app with a wake word** as the hands-free door.

- **It is NOT Sarah.** Sarah runs on the owner's authority with a binary
  read-only switch; this runs on the crew's, with per-person identity. Same
  playbook sections (`delivery_dispatch`, `sales`, `technical_manager`), same
  library functions — a separate engine so Sarah's permission model is untouched.
- **Identity comes from the sign-in, never the conversation** (`people.js`).
  driver = `users.is_driver`; sales = `isSales`; warehouse = any staff, or RS Ops.
  A coordinator gets nothing yet — adding them is a decision, not a side effect.
  Tools are filtered per team AND re-checked server-side when called.
- **THE CONFIRMATION IS ENFORCED IN THE DATABASE, not the prompt.** A write tool
  only `prepare`s: it stores an `assistant_pending` row carrying the id of the
  request that proposed it, and `takeAction` refuses to run it from that same
  request. So nothing changes without a SECOND message from the person — the
  read-back has to be heard and answered. Also refused: another person's action,
  a replayed yes, and anything older than `PENDING_MINUTES`. A new proposal
  supersedes the old one, so "yes" only ever means the question just asked.
  Tested against real Postgres (PGlite) with the model scripted to try to
  confirm its own proposal.
- **Writes wrap the functions the screens already call** — `setJobStatus`,
  `moveUnits` (`via: 'assistant'`), `requestPart`, and a dispatch-desk email +
  `job_events` note. No second path, so the voice and the screens never disagree.
- **Deliberately not available by voice:** closing a stop (signature, photos
  and damage answers are a signed form), raising/editing/refunding an invoice
  (emails a customer, holds stock, lead source required — `price_sale` works a
  sale out and creates nothing), and anything that moves money. Cost is never in
  a non-admin tool result (`decorate()` strips it; part cost only for admin).
- **Cash read out of a client's notes is returned `certain: false`** — the voice
  has to say "check it before you ask", same as the run sheet.
- **Voice:** Scribe returns the language it heard (`transcribeWithLanguage`),
  the model answers in it, and TTS speaks it. **Punjabi is only in ElevenLabs
  `eleven_v3`**, so `synthesizeSpeech({ lang: 'pa' })` switches model; everything
  else stays on multilingual_v2. Scribe's Punjabi accuracy was not verified.
- **The web widget cannot listen while the phone is locked or another app is in
  front** — same OS rule as live tracking. "Conversation" mode keeps listening
  between replies only while the page is on screen. The wake word is the native
  app's job. Replies play through Web Audio, unlocked inside the tap, because
  iOS refuses an `<audio>` started after a network round trip.
- **The driver's version swears and takes the piss** (`BANTER` in engine.js,
  owner's call 2026-09-17). A driver is alone in a van for hours, and a manager
  that only recites addresses is one they stop talking to — which means they
  stop marking stops and asking questions too. Two limits are in the prompt
  because only the model can judge them in the moment: **never** at the expense
  of a customer, a colleague, or anyone's race/religion/sex/sexuality/body, and
  **the job is said straight** — an address, an amount, a safety step or a
  read-back gets no joke in the same breath. It also goes quiet once they have
  arrived: the reply is READ ALOUD with the customer three feet away. On by
  default, per driver, off from their own phone (`assistant_prefs.banter`);
  nobody else's prompt has it.
- Conversations live in `assistant_threads` / `assistant_messages` (text only,
  last 24 turns sent back; a thread idle 4h starts fresh). Rate limit counts rows
  in Postgres, not memory.

- **`delivery_stops` (2026-12-07)**: staff (sales/admin) can ask for any day's stops; same loader as the dispatch board, no charge or pay in the result. Drivers keep `my_stops`; RS Ops crew get neither (customer names).

- **Quiet unless asked (owner, 2026-12-07)**: `QUIET_RULE` (lib/manager-charter-text.js) is added to both rulebooks after the editable charter: answer only what was asked, speak up unasked only for a real problem. The assistant no longer runs the stock-photo duty when a chat starts (the sync already fixes photos). Do not add prompts that volunteer news.

- **Spoken commands (owner, 2026-12-07)**: lib/manager-tools-cmd.js — pending_approvals / decide_approval (rep approval requests; yes required) and dispatch_order (customer name to driver; same assignDelivery as the Orders screen). Anything he does on a screen should become a Manager tool; practice call scenario `commands` checks them.

- **Twenty more (owner, 2026-12-07: "build all 20")**: spoken commands in lib/manager-tools-f.js (invoice, quote, hold, delivery window, service call) and -g.js (finish stop, fix shift, gas, drop-off, part order); automatic jobs in lib/manager-auto*.js, cron /api/cron/manager-auto every 10 min, switches in setting `manager_auto`. The four jobs that message CUSTOMERS are OFF until switched on; preview first. Do not turn one on without the owner.

- **Forty more (owner, 2026-12-07)**: commands in lib/manager-tools-i.js / -j.js; automatic jobs in lib/manager-auto-money.js and -floor.js (same switches and cron). `part_arrived`, `listing_gaps` and every customer-facing job are OFF until switched on. That is a lot of tools for one phone prompt: watch first-word time.

- **Common sense about names (owner, 2026-12-08; lib/manager-likely.js)**: several matches are narrowed to the one with an unpaid invoice (nothing paid first), then a balance, then an open order, and the Manager goes with them and says who it picked. Only when that cannot tell them apart does it ask (lib/manager-which.js enforces it). Never used for destructive actions (block, scrap). `find_invoice` returns every unpaid match separately from the newest few.

- **Another batch (owner, 2026-12-08: "build all 40")**: commands in lib/manager-tools-k/-l/-m.js, jobs in lib/manager-auto-service.js and -risk.js (migration 0101; run Run schema migration). Giving a login by phone is OFF unless `MANAGER_VOICE_GRANTS=on` (caller ID can be faked): do not set it without the owner. Workshop-seat alert not built (that data is in rs-solutions).

- **The analysis layer (owner, 2026-12-08)**: lib/manager-brain-{buying,money,sales,ops,company}.js, one read tool and at most one gated write tool per area (`*_insight` / `*_record`), so 40 abilities add 9 tools. Add a report to an existing tool rather than a new tool. Migrations 0102-0105. Thresholds in those files were chosen by Claude, not the owner.

- **The next forty (2026-12-08)**: lib/manager-next-{money,phone,customer,team,stock}.js (`money_work`/`money_act`, `call_history`/`phone_option`, `customer_care`/`customer_message`, `team_insight`/`team_record`, `stock_insight`/`stock_record`). Migrations 0107-0109. A broken call is rung back once (`onCallStatusPH`, daytime only); for calls HE makes this also needs the Twilio number's "Call status changes" set to /api/manager/inbound?status=1. Staff calling is off (`MANAGER_STAFF_VOICE`). No screen takes a sticker photo yet.

- **Forty more (2026-12-08)**: lib/manager-more-{trust,ahead,customers,floor,owner}.js (`trust_check`/`trust_act`, `ahead_insight`/`ahead_record`, `sales_help`/`sales_help_act`, `floor_help`/`floor_record`, `owner_desk`/`owner_record`). Migrations 0110, 0112-0114. The voice PIN is off unless `MANAGER_VOICE_PIN` is set (he had a PIN removed on 12-05: do not set it without him). `line_test` needs `MANAGER_LINE_NUMBER` and is off. Unprompted summaries are off.

- **Forty more again (2026-12-08)**: lib/manager-third-{clients,web,aftersale,risk,team}.js. Migrations 0116-0120. The backup restore check needs `@electric-sql/pglite`, a dev dependency, so it is off and may not run on the server.

- **Vacation mode (2026-12-08)**: lib/manager-mandate.js is the ONLY place authority to act alone is written; every stand-in ability asks it. Off unless HE starts it by voice with dates; all limits start at zero; money needs a daily total too; over a limit is held. Never bank money, access, deletes, hiring/firing or buying. Modules lib/manager-vac-{decide,day,money,customers,people}.js, migrations 0121-0125. Its jobs are on by default but do nothing unless vacation mode is active; `vy_chase` (writes to customers) is switched with the chase_invoices permission and never runs while `payment_reminder` is on.

- **Forty more (2026-12-08)**: lib/manager-grow-{gaps,sales,clients,floor,self}.js, migrations 0126-0130. All new jobs are off. He can switch a rarely used tool off the offered list (`disabledToolsGH`).

- **Forty more again (2026-12-08)**: lib/manager-next40-{workshop,partners,selling,records,time}.js, migrations 0131-0135. All new jobs are off. The off-site database copy (docs/BACKUP.md) is off until he turns it on; it needs a Shared drive folder.

- **Close the loop (2026-12-08)**: lib/manager-five.js (close_loop / close_loop_do), migration 0136. He bills some clients from Google Sheets, so saved sheet lines (manager_fv_sheet_lines) keep those stops off any Manager-raised invoice, bill_client included; the app's own Billing tab does NOT know about them. needs_me now gives three things at most. Both jobs off.

- **Never hang up on him (2026-12-08).** The phone call dropped with ElevenLabs' "LLM response took too long": a cold server, nothing said for 8s. Fillers now start at 2s and repeat while quiet, the agent waits 15s (apply with `realtime_tune`), calls run to 20 minutes, and a model error asks him to repeat instead of saying goodbye. Keep the llm route fed with words.

### The live call (added 2026-12-05)
The 📞 button on the widget: the mic stays open, it answers sentence by sentence while still writing, and talking over it stops it.
`components/live-call.js` (the browser machine), `lib/live-voice-core.js` (NO imports: VAD, WAV, sentence chunker),
`lib/assistant/stream.js` (SSE reader), `runAssistantLive` in `engine.js`, `handleLiveTurn` in `http.js`,
`POST /api/assistant/live` and `/api/ops/assistant/live`, `test/live-voice.test.mjs`. The old walkie-talkie mic and typed chat are unchanged.

- **Streamed NDJSON, one event per line** (`heard`, `working`, `say` with that sentence's mp3, `done`, `error`). Each sentence is
  synthesised the moment it is complete, all in parallel, and SENT in order. The model, STT and TTS are still three round trips,
  not one speech-to-speech socket; first sound is roughly one sentence of model time plus one TTS call.
- **A faster model on a live call**: `ASSISTANT_LIVE_MODEL` (default `claude-sonnet-5-5`), `ASSISTANT_LIVE_EFFORT` (`low`), no extended
  thinking. Voice uses ElevenLabs Flash (`ELEVENLABS_MODEL_LIVE`) only for `ELEVENLABS_LIVE_LANGS` (en, es, hi, ta); Urdu and Punjabi keep
  the slower models that can speak them. **Not yet run against the live APIs** — check the first real call for model-id and `effort` errors.
- **Audio is raw PCM -> 16 kHz WAV built in the browser** (ScriptProcessor), not MediaRecorder, so a rolling pre-roll keeps the first
  syllable and iOS and Chrome send the same thing. The VAD runs in EVERY state; that is what makes barge-in work.
- **Barge-in needs longer (320ms) and louder than a normal start**, and the threshold rises with the speaker's own output level
  (`echoFactor`), because the assistant's voice leaking into the mic must not cut it off. A headset beats a loud van speaker. The
  "Stop talking" button is the fallback.
- **INTERRUPTING A READ-BACK CANCELS THE PENDING ACTION, IN THE DATABASE.** If the caller talks over an answer that was still playing,
  the next turn carries `cutOff=1` and `prepareTurn` cancels everything waiting for a yes, so a "yes" can never run a change whose
  read-back was not heard. The model is told it was cancelled and re-proposes. Hanging up mid-turn also stops any NEW tool call or
  proposal (`signal.aborted` is checked before each tool).
- Not built: speech-to-text streaming (Scribe is still one upload per utterance), a native wake word, and the RS Ops screen calling
  `/api/ops/assistant/live` (the route exists; the RS Ops app is another repo). A web page still cannot hear the mic once the phone locks.


## Instagram DM replies (added 2026-12-14)
`lib/instagram.js`, `lib/instagram-rules.js`, `/api/instagram/webhook`, `/admin/instagram` (staff), migration 0150.
Written after Meta's canned auto reply greeted the giveaway winner as a stranger. Default mode is **draft** (a person
presses Send); **auto** is admin-only to switch on and still hands winners, complaints, offers, orders, attachments and
any thread a person wrote in during the last 24h to a person. Draft replies may only quote prices and links found in
the fact sheet. Env: `IG_APP_SECRET`, `IG_ACCESS_TOKEN` (system-user token: `instagram_basic`, `instagram_manage_messages`,
`pages_manage_metadata`, `pages_show_list`, `business_management`). Meta only offers the Facebook-Page route to this
app, and delivers PUBLIC messages only after App Review; until then only people with a role on the app get through. Do not turn Meta's catch-all
"Auto reply" back on.

## Marketing consent — CASL (added 2026-09-24)
`lib/consent.js`, table `consent_events`, `/unsubscribe`, `/api/sms/inbound`.

The campaign email said to reply "UNSUBSCRIBE" and the SMS said "Reply STOP".
**Neither was connected to anything** — no suppression list, no consent record,
nothing reading inbound replies — and the privacy policy promised an unsubscribe
LINK the emails did not contain. Somebody who opted out stayed on the list, and
if anyone had asked why we emailed them there was no answer to give.

- **THIS DOES NOT TOUCH TRANSACTIONAL MAIL AND MUST NOT.** An order
  confirmation, an invoice, a delivery update, a password reset, a driver's
  sign-in code — none are commercial electronic messages and none need consent.
  Only `sendEmailCampaign` / `sendSmsCampaign` filter through the gate. Wiring
  this into `sendEmail` globally would stop order confirmations, which is a far
  worse outcome than the problem it solves.
- **Express consent is an EVENT; implied consent is a FACT about a
  relationship.** So `consent_events` holds only what a person did — said yes,
  or opted out — and implied consent is DERIVED at read time from orders and
  quotes. Storing it would be a second copy of what those tables already say,
  and the two would drift. Same rule as the journal, a part's stock and a unit's
  location.
- **The windows are statutory, not preferences.** 24 months from a purchase, 6
  from a quote request (`IMPLIED_PURCHASE_MONTHS` / `IMPLIED_INQUIRY_MONTHS`),
  and there is a test pinning both so changing one has to be a decision.
- **SMS marketing needs an express yes.** A purchase implies consent to be
  emailed; we do not stretch that to texts, which are more intrusive and which
  this business has never told anyone it would send.
- **Withdrawal wins and does not expire.** Specifically: a later purchase does
  NOT re-imply consent for somebody who opted out. Under the relationship rule
  it arguably could, and it would be indefensible to the person who pressed
  unsubscribe and then bought a fridge anyway.
- **`filterAudience` FAILS CLOSED** — the only gate in this codebase that does.
  Everything else degrades open because losing a real sale beats admitting a
  junk one; here the cost of wrongly sending is a statutory penalty and somebody
  who already asked us to stop, and the cost of wrongly not sending is one
  campaign going tomorrow instead. **If the consent table can't be read, nothing
  is sent**, and the composer says so.
- **The evidence is the WORDING THEY WERE SHOWN.** `consent_events.evidence`
  stores the actual sentence from `components/MarketingOptIn.jsx`, because what
  matters is not that a box was ticked but what it said. The box is **never
  pre-ticked** — a pre-ticked box is the specific thing the legislation was
  written about, and a record made from one looks like proof while being worth
  less than nothing.
- **GET SHOWS, POST ACTS** on `/unsubscribe`. Mail scanners and link-preview
  crawlers fetch every URL in a message — this repo has already had a one-time
  link burned exactly that way (the driver sign-in link). The emailed link lands
  on a page with one button.
- The unsubscribe token is an HMAC via `lib/links.js`, derived not stored, so it
  is valid forever with no table and no migration — which satisfies CASL's
  60-day minimum for free. It is also what stops anybody unsubscribing somebody
  else by editing the query string.
- **`List-Unsubscribe` + `List-Unsubscribe-Post`** (RFC 2369 / RFC 8058) are on
  every campaign email, which is what renders the native Unsubscribe button in
  Gmail and Outlook — by a distance the most-used opt-out there is, and the one
  that stops people reaching for the spam button instead, which is what actually
  damages the sending domain. `sendEmail` gained an optional `headers` param for
  it; transactional mail passes nothing and must keep passing nothing.
- **Twilio already blocks STOP at its end** on its own numbers. What it cannot
  do is put the opt-out in OUR records — without which we have no proof, the
  person still counts as a recipient in every campaign, and a number blocked at
  Twilio silently fails every send forever with nobody looking. Point the
  number's "A MESSAGE COMES IN" webhook at `/api/sms/inbound`.
- **The composer shows the real number before the message is written.** "412
  customers" and "412 people you may email" are different, and finding that out
  after pressing send is how the wrong thing gets sent.
- **NOT DONE YET:** `audience()` still reads `users`, so campaigns reach only
  people who made an ACCOUNT — every guest buyer and phone customer that
  `backfillCustomers` assembles is still invisible to marketing. That is Phase
  2.7 and it is a bigger change than this one. There is also no admin screen for
  the consent history (`consentHistory()` exists and nothing renders it), and no
  bounce/complaint handling.

### Marketing texts go out on their OWN number (added 2026-09-24)
`TWILIO_FROM` is the **operations** number — driver sign-in codes, sign-in
links, shift nudges, the outbound import-review call.
`TWILIO_MARKETING_FROM` carries Bargain Bay adverts and nothing else.

**They must be different numbers, and the reason is Twilio, not tidiness:
STOP blocks a NUMBER PAIR at carrier level, not a kind of message.** Once
somebody texts STOP to one of our numbers, every later send from that number to
them fails with error 21610 — and from the app's side it just fails.

The concrete failure on one shared number: `audience('all')` is
`SELECT ... FROM users` with **no filter**, and a driver is a `users` row with a
real mobile on it — so a marketing blast texted every driver. A driver who then
texts STOP (a liquidation-appliance advert is not why they gave us their number)
can no longer receive a sign-in code, their screen still says one was sent, and
the first anybody hears is a driver at a van at 7am.

- **The consent gate already stops the future case** — drivers are added by
  `addDriverByPhone`, never tick a box, so `filterAudience` excludes them.
  This fixes the other half: even if something did sweep them in, the advert
  is on a number whose loss costs them nothing.
- **`sendSms`'s `from` defaults to OPERATIONS.** A caller that says nothing can
  never put an advert on the sign-in number; marketing passes `marketingFrom()`
  explicitly. There is a test pinning exactly this.
- **Unset is safe but NOT silent.** `marketingFrom()` falls back to
  `TWILIO_FROM` so campaigns keep working before the second number is bought,
  and the composer says on screen that it did. A hard refusal would break
  marketing on deploy; a silent fallback would quietly restore the bug.
  `smsMarketingConfigured()` also rejects the two vars being the *same* number,
  which is the obvious way to think you have separated them without having.
- **21610 is named, not swallowed.** `sendSms` returns `optedOut`, and the two
  places it matters act on it: a campaign records the opt-out in
  `consent_events` (so it is never retried, and the fact leaves Twilio's console
  where nobody looks), and the driver sign-in path **emails the office** — that
  person is locked out and cannot be told why, because the sign-in reply must
  stay identical for an unknown number.
- **BOTH numbers point their "A MESSAGE COMES IN" webhook at
  `/api/sms/inbound`.** It records which one was texted; a STOP on the
  operations number is reported to Sentry as a lockout, not filed as an
  ordinary opt-out.
- Phase 4.2's customer delivery SMS lands on the same trap — opting out of
  adverts must not carrier-block "your driver is 20 minutes away". Send those
  from `TWILIO_FROM`.

## Staging, and what a non-production deploy may touch (added 2026-09-25)
`lib/environment.js` + `docs/STAGING.md`. **Production is unaffected — every
guard is a no-op when `VERCEL_ENV` is `production`, and a test says so.**

Nothing used to distinguish the two. Point a second deployment at the existing
environment variables — which is exactly what a staging environment IS — and it
would email real customers about orders they did not place, text real drivers
sign-in codes at whatever hour the cron ran, and **write "Sold" into the master
tracker**, which is the source of truth for the whole business and is not in
this repo.

- **Email and SMS are REDIRECTED** outside production (`STAGING_EMAIL_TO`,
  `STAGING_SMS_TO`), with the real recipient in the subject/body, because you
  still want to see that they work. **Unset means nothing is sent** — it fails
  closed, since falling through to the real recipient is the bug being fixed.
- **The tracker is REFUSED, never redirected.** There is no safe second
  spreadsheet. The block is in `sheetsClient()`, the one boundary every write
  passes through — gating the callers was tried first and does not work:
  `writebackEnabled()` guards the SOLD path and intake's `appendTrackerUnits`
  (vendor drop-offs, purchase-invoice manifests) never consulted it.
- **Outbound calls are REFUSED.** A phone rings a person.
- **`VERCEL_ENV`, never `NODE_ENV`.** NODE_ENV is `production` for ANY
  `next build`, preview included, so it cannot answer this and never could. With
  neither set it is `development` and outbound is off; outside Vercel,
  `NODE_ENV=production` counts as production so a self-hosted deploy works.
- `ALLOW_REAL_OUTBOUND=yes-i-mean-it` is the escape hatch, spelled exactly —
  `true` and `1` deliberately do not work — and it logs every time.
- Every non-production page carries a purple banner, so nobody reads a dashboard
  off staging and quotes the number in a meeting.
- **BLOCKER: every PR currently reports `Vercel — Canceled by Ignored Build
  Step`,** so no preview is built at all. Until Settings → Git → Ignored Build
  Step is changed there is no staging environment whatever the env vars say.
- Still NOT safe on a preview: Stripe (give it a test key or leave the key
  unset), Vercel Blob (shared store unless Preview gets its own token), and
  QuickBooks/Plaid (leave their tokens unset).

## Backups — and the two stores nothing backs up (added 2026-09-25)
`lib/backup.js`, `npm run backup`, `docs/BACKUP.md`.

**The business's state is in THREE stores and only one of them is backed up.**

- **Postgres** — Neon point-in-time restore (primary), plus `npm run backup` for
  anything older than Neon's retention or in case the account itself is lost.
- **The master tracker** — a Google Sheet, the source of truth for inventory,
  not in this repo, covered by nothing but Google's version history.
- **Vercel Blob** — proof-of-delivery SIGNATURES, delivery photos, unit photos,
  driver fuel receipts. **Nothing backs it up and there is no point-in-time
  restore.** Postgres holds only the PATHS, so restoring the database alone
  gives rows pointing at pictures that are gone — including the signed PODs that
  are the evidence in a damage claim.

Rules for the Postgres path, each with a test in `test/backup.test.mjs` that
performs a real dump and restore against a real Postgres (PGlite):

- **A restore does NOT build the schema.** Run the migrations first. A restore
  that built it could rebuild it WRONG — from whatever the dump happened to
  capture rather than from the migrations, which are the definition. It refuses
  and says so.
- **`schema_migrations` is excluded from a dump.** It describes the TARGET's
  schema history, not the source's data. Including it collided on a duplicate
  key, which is how this was found.
- **Sequences are moved past the restored ids.** Without it the first new order
  after a restore dies on a duplicate key — a failure that looks like corruption
  and is merely a counter.
- **`--truncate` is off by default**, so restoring into a populated database
  COLLIDES rather than silently interleaving two datasets. That is the safe
  outcome and is pinned.
- **numeric comes back as a STRING** and must go back as one. Parsing money into
  a Number is how $1,061.95 becomes $1,061.9499.
- An empty backup **exits non-zero**. A backup that reports success and holds
  nothing is worse than no backup.
- `backups/` is gitignored — a dump holds every customer's name, address, phone
  and order history.

## Is it running? Heartbeats, the health email, off-site backups (added 2026-10-09)
`lib/heartbeat.js`, `lib/health.js`, `lib/offsite-backup.js`, migration 0020,
`/api/cron/health` (daily 11:00 UTC), `/api/cron/backup-offsite` (hourly).

- **Every scheduled route is wrapped in `withHeartbeat(name, run)`**, which records
  its last run and last success in `cron_heartbeats`. Vercel only says a cron is
  registered, never that it ran. **A new cron must be wrapped AND added to
  `EXPECTED` in `lib/health.js`**, or it is invisible to the health email.
- A heartbeat records the HTTP status only. A job that returns 200 with
  `{ ok: false }` in the body still counts as a success - make failing jobs
  return a 5xx.
- **The health email is sent every day, all clear included**: a message that only
  arrives on failure cannot tell you the checker died. It also flags missing
  `SENTRY_DSN` / `CRON_SECRET` / `RESEND_API_KEY` / `BACKUP_DRIVE_FOLDER_ID`.
- Off-site backup copies the tracker (daily) and new Blob files to a Drive folder;
  setup is in `docs/BACKUP.md`. It only adds, never deletes. Production only.

## Who changed it, and who can get in (added 2026-10-09)
`lib/audit.js`, table `audit_log` (migration 0022), **Change log** on the reports hub
(`/admin/audit`, admin), `test/admin-access.test.mjs`.

- **The log is APPEND-ONLY and BEST-EFFORT.** `audit(session, { action, entity,
  entityId, summary, detail })` never throws into the action it describes (a refund
  with the customer at the counter must not fail over a log write); a failed write goes
  to `captureError`. The actor comes from the SESSION, never the request body, and no
  session is logged as `unknown` rather than dropped.
- **It covers** clearance markdowns, every invoice action (create, edit, payment,
  payment removed, mark paid, void, three kinds of refund, delete), order edits/refunds/
  status changes and coupons. **It does NOT yet cover** the tracker write-back, settings,
  the member list or price changes made in the tracker sheet itself, and nothing before
  2026-10-09 is in it. A new money-moving route should call `audit()`.
- **`test/admin-access.test.mjs` calls EVERY handler of EVERY `/api/admin/*` route** as
  nobody and as a signed-in customer on no staff list, and requires 401/403/redirect;
  a third pass proves an admin is let through, so a harness that never authenticates
  cannot pass for the wrong reason. A new admin route is covered automatically. The one
  allowed exception is `/api/admin/migrate` (503 with no database; it is deliberately
  open on a database with no `users` table). It checks "refused", not "refused the right
  ROLE": staff-versus-admin on a given route is still reviewed by eye.
- `test/stubs/next-headers.mjs` gained `__setTestCookies()` for this. With no jar set,
  `cookies()` still throws exactly as before. A test that installs a test database must
  reset it (`__useTestDatabase(null)`) or it leaks into every later file.

## Staff roles live in the database now (added 2026-09-25)
`lib/staff.js`, table `staff_access` (migration 0002), **Staff access** on
`/admin/operations`, `/api/admin/staff` (admin only).

Hiring or firing a rep used to mean editing `SALES_EMAILS` in Vercel and
redeploying. CLAUDE.md already made the argument for why that is wrong — it is
the reasoning behind `accountant_access` and `dispatch_access`, *"a hire starts
on a Monday and might be gone by Friday, and revoking has to be two clicks, not
a redeploy"* — and never applied it back to the two roles that matter most.

- **`ADMIN_EMAILS` / `SALES_EMAILS` REMAIN, and are checked FIRST.** They are
  read synchronously from the environment, cannot be broken by a database
  problem, and are what guarantees the owner can get in — including to fix the
  grants table. `staff_access` is a SECOND way in, never the only way in. The
  admin screen deliberately cannot edit them.
- **`isAdmin` / `isSales` STAYED SYNCHRONOUS, and that is the whole design.**
  `isAdmin` has 101 call sites and `isStaff` 28. An unawaited `isAdmin()`
  returns a **Promise, which is truthy** — so one missed `await` among 129 would
  be a silent authorisation bypass that reads like working code, in plain
  JavaScript with a linter that only checks `no-undef`. There is a test that
  asserts these return a boolean.
- **So the grants are read from a 30-second module cache** (`STAFF_TTL_MS`).
  The cost is precision on revocation: immediate on the instance that performed
  it, within the TTL everywhere else — serverless gives each instance its own
  memory, the same caveat `lib/antifraud` documents for rate limits. Thirty
  seconds of residual access is not the threat this fixes; somebody who left in
  March still having admin in June is.
- **THE CACHE IS LOADED, AWAITED, BEFORE ANY ROLE CHECK (fixed 2026-11-12).** The checks are synchronous and a serverless instance starts with an
  EMPTY cache, so the first request on every cold instance refused anybody granted in the TABLE (a rep on `staff_access`, not in the env lists): "Not authorized",
  a 404, a 403 on Mark paid, fine on the next click when a warm instance answered. The warm-up in `observe-node.js` is fire-and-forget (and may not even share the
  routes' module instance), so it never closed the gap. Now `sessionFromToken` in `lib/auth.js` does `await refreshStaff()` after verifying the token, so every
  session read (every page and route reads one before asking "is this person staff?") has current grants: one query per instance per `STAFF_TTL_MS`. A first load
  that FAILS retries in 2s, not 30s. `test/staff-cold-cache.test.mjs`. **Any new code that calls `isAdmin` / `isSales` / `isSalesRep` on a session NOT from
  `getSession` / `getRequestSession` must await `refreshStaff()` first.**
- **A failed load does NOT clear the cache.** A blip must not sign everybody
  out. A sustained outage lets it go stale and table-granted access eventually
  stops, which is the right way round — and the environment lists keep working
  throughout.
- The cache is warmed in `instrumentation.js`'s `register()`, so a cold instance
  does not refuse a table-granted user on their first request.
- **Revoking keeps the row** (`revoked_at` / `revoked_by`), same as the other
  two access tables. "Who had admin, between which dates, and who let them in"
  is what gets asked afterwards. The unique index is therefore PARTIAL
  (`WHERE revoked_at IS NULL`) or re-granting somebody would collide with their
  own history.
- **You cannot revoke your own admin** unless `ADMIN_EMAILS` would still let you
  in. Otherwise the last admin can lock the business out of its own admin
  screens and the only way back is a redeploy.

## A customer can be somebody with a phone and no email (added 2026-09-25)
`lib/customers.js`, migration `0003_customer_identity`.

`customers.email` was `text UNIQUE NOT NULL`, so `upsertCustomer` returned NULL
and did nothing for anybody without one. **That excluded walk-ins and phone
orders — the two lead sources the business most wants to measure — from the very
table the lead-source report exists to explain.** Sarah's own voice tool has
been passing `email: email || null` and silently creating no customer at all.

- **Identity is the email when there is one, and the phone only when there is
  not.** Both are partial unique indexes, not column constraints.
- **The phone is deliberately NOT an identity for a record that already has an
  email.** Two family members share a landline; merging them would be worse than
  the duplicate `mergeCustomers` exists to clean up. A hard unique constraint on
  phone would refuse the second of them outright, and losing a real customer is
  worse than holding a duplicate.
- **THE UPGRADE is the case the design turns on.** Somebody booked in at the
  counter with a number, who later buys online and gives an email, becomes the
  SAME customer: `upsertCustomer` fills the email into the phone-only row rather
  than creating a second one.
- **A row identified by neither is refused** (`customers_identifiable`, NOT VALID
  so it does not have to validate history). A name on its own is not a record
  anybody could find again.
- **`phone_key` is the E.164 form; `phone` keeps whatever they actually gave
  us**, because that is what a person reads back to them.
- **`phoneKey` in `lib/constants.js` is now the ONE phone normaliser.** There
  were already three — `lib/consent`'s `normPhone`, `lib/drivers`' `e164`,
  `lib/sarah-threads`' `normalizePhone` — each slightly different, and a fourth
  was about to be written. Two spellings of one number is how a suppression list
  gets holes and how a customer becomes two customers. consent re-exports it.
- **`ORDER_MATCH` is defined once** and used by both the list and the profile,
  or a customer's spend disagrees with their own order history.
- **STILL EMAIL-ONLY: `orders`, `invoices` and `quotes`.** This change made
  CUSTOMERS email-optional, not orders. So a walk-in's order carries whatever
  address the counter took, and the customer is matched to it on the PHONE.
  Making orders email-optional is a much larger blast radius — checkout,
  invoices, order emails, analytics, the fraud checks — and is its own job.

### Quotes expire, and say why they were lost (added 2026-09-28)
`expireStaleQuotes` / `setQuoteLostReason` / `quoteOutcomes` in `lib/quotes.js`,
`QUOTE_LOST_REASONS` in `lib/constants.js`, migration 0006, the **Won & lost**
panel on `/admin/quotes`.

**`expired` had been in the status CHECK and in the conversion logic since
quotes were built, and NOTHING HAD EVER SET IT.** Quotes sat `open` forever;
expiry was enforced only at the moment a customer tried to accept one — by which
point they have been told a price that is no longer offered. Any figure for
"open quote value" counted every quote ever written, and the list grew
monotonically.

- **The sweep runs in `runNightlyOps`**, not as its own `vercel.json` entry.
  It is cheap housekeeping, and CLAUDE.md's rule about separate scheduling is
  about the three jobs that each need their own time budget.
- **A quote due TODAY is still live.** Expiring on the day would take a price
  off the table while the customer is still looking at the email offering it.
- **A quote with NO expiry date is LEFT ALONE.** Somebody wrote it deliberately
  without one; guessing a date would close deals that are still live.
- **Expiring raises an UNASSIGNED follow-up** (2.4). A quote going stale is
  exactly the moment to ring somebody, and unowned means it shows on everyone's
  day rather than nobody's — the rep who wrote it may be off. A quote for
  somebody not on file still expires: the follow-up is a nicety, expiring the
  quote is the job.
- **The reason is recorded SEPARATELY from closing the quote**, because the
  answer arrives later than the decision — the sweep cannot ask anybody
  anything. `voidQuote` can carry one inline when a person is there.
- **A fixed list** (`QUOTE_LOST_REASONS`), same reasoning as `LEAD_SOURCES` and
  `jobs.services`: one reason spelled four ways is four buckets. `no_answer` is
  deliberately separate from `changed_mind` — a customer who went quiet and one
  who said no are different failures, and only the first is something the shop
  can act on.
- **UNRECORDED IS A ROW, NOT A GAP**, exactly as the lead-source panel does it.
  On the day this shipped every lost quote is unrecorded, and a report showing
  only the answered ones would read as a complete picture of the year from its
  first hour. Every reason is listed even at zero for the same reason.
- `winRate` is **null** rather than 0 when nothing has closed: no closed quotes
  is not a 0% win rate.

### What was said, and what happens next (added 2026-09-25)
`lib/crm.js`, tables `customer_activity` / `customer_tasks` (migration 0005),
`components/CustomerCrm.jsx` on a customer's page, `components/MyDay.jsx` on the
sales dashboard, `/api/admin/crm` (STAFF — this is the customer's sale, not the
business's books).

The CRM was a read-only history. It could say what somebody had bought and
nothing about the conversation, and **there was no way at all to write down
"call them Thursday"** — the single thing a salesperson needs a CRM for.
`customers.notes` remains for standing facts ("narrow staircase, side door");
it is one blob with no author and no date, so the second person to edit it
silently overwrites the first. Anything that HAPPENED goes in the timeline.

- **The activity log is APPEND-ONLY.** A log that can be edited is a log nobody
  can rely on when the question is what was actually promised. A correction is a
  new entry.
- **`at` is when it HAPPENED, not when it was typed.** A call logged the next
  morning still happened yesterday.
- **Who logged it is stamped from the SESSION, never the request body** —
  otherwise one rep could log a call in another's name. Same rule as
  `invoices.created_by`, and the name is snapshotted for the same reason.
- **`due_on` is a DATE.** Nobody says "call them at 14:32"; they say Thursday.
  A time would be precision this never has and would make "due today" depend on
  the hour.
- **MY DAY IS THREE BUCKETS, NEVER ONE LIST**: overdue, today, and nobody's.
  Lumped together the count means nothing — a run of overdue follow-ups reads
  the same as a quiet Tuesday. **Next week is deliberately absent**; a CRM that
  shows it beside today's work is a CRM people stop reading.
- **An UNOWNED follow-up is shown to everybody.** It is the one most likely to
  be forgotten, and a list scoped strictly to `me` would never show it to
  anyone at all. Unassigned is a real choice on the form, not a missing field.
- **Completing one writes a line on the timeline** — "we said we would ring them
  and we did" is exactly what it should show, and the one place a system-written
  entry beats a typed one. An `outcome` matters: a follow-up dropped on purpose
  and one that was forgotten look identical without it.
- **LANDMINE — bucket dates in SQL, not in JS.** The driver returns a `date`
  column as a Date object, and `String(thatDate)` is "Mon Sep 22 2026 …", not an
  ISO date. Slicing ten characters off it and comparing put every OVERDUE
  follow-up in the "today" bucket, silently, which defeats the only reason the
  buckets exist. Caught by a test.
- **LANDMINE — `mergeCustomers` must move both tables BEFORE the delete.** Both
  are `ON DELETE CASCADE`, so merging destroyed every note anybody had written
  and every follow-up still owed — and reported success. Same ordering trap as
  the aliases, one table further along.

### Marketing reads the CUSTOMER database now (added 2026-09-28)
`marketingAudience` in `lib/customers.js`; `lib/campaigns.js` calls it.

`audience()` read `users`, so it could only reach people who had created an
ACCOUNT. **Every guest checkout, invoiced client, phone lead and walk-in was
invisible to marketing** — while `backfillCustomers` was busy assembling exactly
those people into a table nothing marketed to. The CRM and the mailing list were
two different databases that did not speak.

- **It lives in `lib/customers` because `ORDER_MATCH` does.** "Has this person
  bought from us" has to be the same question the customer list and the profile
  ask, or a segment disagrees with the rollup on the screen beside it.
- **DRIVER ACCOUNTS ARE EXCLUDED.** `backfillCustomers` sweeps all of `users`,
  so the synthetic `driver-<digits>@drivers.bargainbay.ca` accounts are in the
  customer table. The consent gate already stops them being texted — they never
  tick a box — but they would inflate every audience count, and a count somebody
  trusts is worse than one they cannot get.
- A phone-only customer is reachable by text, their orders matched on the number
  exactly as the customer list matches them.

### The customer list is paged (added 2026-09-28)
`listCustomers({ q, limit, offset })` + `countCustomers`. It capped at 500 with
no offset, so customer 501 was unreachable from the screen — which on a growing
list is the same as not having them.

- **`ORDER BY … , c.id DESC` — the `id` is load-bearing.** OFFSET paging needs a
  TOTAL ordering, and every customer who has bought nothing ties on both spend
  and created_at. Without the tiebreaker Postgres may return ties in any order,
  so one person appears on two pages while another is never shown. Caught by a
  test; nobody would have noticed until a customer was reported twice.
- **One search predicate** (`CUSTOMER_SEARCH`), shared by the list and the
  count, or a page shows rows the count says are not there.
- **A phone number is matched on its DIGITS as well as literally**, because a
  number has as many spellings as people who type it: "488-8549" has to find a
  customer stored as "4374888549". Guarded at four digits — below that, strip
  the punctuation and "1" matches every number containing a 1.

### LANDMINE — ON CONFLICT against a PARTIAL unique index (2026-09-28)
2.1 made `customers.email` nullable and replaced the column's UNIQUE constraint
with a **partial** unique index (`WHERE email IS NOT NULL`). A conflict target
has to match that index's own predicate, so the backfill's bare
`ON CONFLICT (email)` stopped resolving: *"there is no unique or exclusion
constraint matching the ON CONFLICT specification"*.

`backfillCustomers` wraps each sweep in a catch-and-log, so **it failed silently
on every nightly run** between shipping 2.1 and finding it. The live path
(`upsertCustomer` on every checkout, invoice and quote) was unaffected, so the
damage was limited to historical convergence — but nothing said so. Every one of
those statements now reads `ON CONFLICT (email) WHERE email IS NOT NULL`, and a
test asserts the sweep actually returns rows.

### Merging two records that are one person (added 2026-09-25)
`mergeCustomers` / `customerAliases` / `duplicateCandidates`, table
`customer_aliases` (migration 0004), **Possible duplicates** on
`/admin/customers`.

**NOTHING MOVES, because nothing points at a customer.** A driver's work is
linked by a real foreign key (`jobs.driver_id`), so `mergeDrivers` is a handful
of UPDATEs. There is no `customer_id` anywhere — orders, invoices and quotes are
matched by EMAIL ADDRESS. So the survivor ABSORBS the other record's identities
and every lookup sees through them. Same shape as `client_aliases`, which
dispatch already uses to learn that "CDA" is Canadian Discount Appliances.

- **`upsertCustomer` consults the aliases**, or the next order from the absorbed
  address recreates the duplicate — the merge would last exactly until the
  customer next bought something.
- **THE ORDER OF THE MERGE IS LOAD-BEARING**, and getting it wrong is a
  unique-constraint violation rather than a silent mess (which is the good kind
  of wrong). Move the other record's own aliases FIRST — `customer_aliases` is
  `ON DELETE CASCADE`, so deleting first takes a previous merge's trail with it.
  Then DELETE, because `email` is uniquely indexed and giving the survivor an
  address the other record still holds violates it. Then fill blanks. Then
  record what was absorbed.
- **The two kinds of identity need aliases under DIFFERENT conditions.** An
  email the survivor now owns is findable by the ordinary email lookup and needs
  none. A phone is only an identity for a record with NO email (2.1's rule), so
  on a survivor that HAS an email the absorbed number is findable ONLY as an
  alias — skipping it there loses the number the merge was often performed
  because of.
- **The survivor's own values always win**; the other record only fills blanks.
  `created_at` takes the EARLIER of the two, so merging never makes a
  long-standing customer look new. Notes are joined rather than dropped.
- **The row is deleted, not marked.** Nothing references a customer, and a
  `merged_into` column would have to be filtered by every query forever. The
  alias rows are the trail, carrying who did it and which record it came from.
- **`duplicateCandidates` PROPOSES, never merges.** A household shares a phone
  and two people share a name; a merge cannot be undone. A name under four
  characters is not treated as evidence.
- **`ORDER_MATCH` and the profile's own `BY()` must BOTH know about aliases.**
  They are two copies of the same question, and when only one learned about
  merging, a merged customer's rollup and their order list disagreed — which is
  the exact bug `ORDER_MATCH` was extracted to prevent. Caught by a test.

### Testing anything that touches the database
`test/db.mjs` + `__useTestDatabase` in `lib/db.js`. PGlite is Postgres compiled
to WebAssembly, so the modules under test are the REAL ones running their real
SQL; only the connection underneath is swapped. `__useTestDatabase` is never
called in production, is not reachable from any route, and is named so nobody
mistakes it for configuration. The alternative was threading an optional
`client` through every function in every module, which is a large change to
production code made entirely for its tests.

## Purchase orders — what we ORDERED (added 2026-09-28)
`lib/purchase-orders.js`, tables `purchase_orders` / `purchase_order_lines` /
`purchase_order_receipts` (migration 0007), **On order** on
`/admin/operations`, `/api/admin/purchase-orders` (ADMIN — a PO carries cost).

Stock used to enter the system only when a supplier INVOICE was uploaded. There
was no record of what had been ordered, from whom, at what price, or when it was
due — so **nothing could be chased, nothing was ever late, and three-way
matching was impossible.**

That gap is what produced the 2026-09-17 mess: 64 of the 114 appliances RS Ops
held were not on the tracker, because nobody had uploaded the invoices that would
have put them there; they sold anyway on typed lines, so nothing marked them
sold. The NEEDS INVOICE rows, the fill requests and the Stock gaps screen all
exist to paper over an ordering record that did not exist.

**An appliance now exists in the system from the moment it is ORDERED.**

- **A received unit arrives WITH A COST**, taken from the PO line, so it is not
  a NEEDS INVOICE row waiting on an admin to approve a fill request. That is the
  whole gain over the old flow.
- **The supplier's own order number names the tracker lot**, so when their
  invoice turns up later it lands on the lot that is already there rather than
  opening a second one. Same rule as `lotForInvoice` — the owner does not want a
  lot renamed.
- **THE TRACKER APPEND HAPPENS INSIDE THE TRANSACTION.** A refused write (a
  duplicate SKU, a staging deployment, missing credentials) leaves NO receipt
  behind. The reverse order would record a receipt for stock that is not on the
  tracker — the exact invisibility this feature exists to end.
- **Receipts are cumulative and OVER-RECEIPT IS ALLOWED**, and visible. A
  supplier sends what they have and the rest follows; refusing an over-ship
  would leave an appliance that is physically here unbooked, which is the
  original sin.
- **Status is DERIVED from the lines**, never stored — same rule as a part's
  on-hand and a unit's location. `cancelled` is the exception, because that IS a
  decision somebody made.
- **LATE only applies to something still owed.** A fully received order whose
  date has passed is not late; it arrived.
### Raising one (added 2026-09-28)
`components/PurchaseOrderForm.jsx`, the **+ Raise a purchase order** button on
the On order panel, `GET /api/admin/purchase-orders?view=setup`.

**Until this shipped a purchase order could not be raised from any screen.**
`createPurchaseOrder` and `cancelPurchaseOrder` had been here since the ordering
feature went in, `/api/admin/purchase-orders` accepted both, and **nothing in
`components/` called either** — so On order rendered empty on the live site,
receiving had nothing to receive against, three-way matching had no orders to
match, and the whole feature was reachable only by posting JSON by hand. The
lesson is worth more than the fix: **a library function and an API case are not
a feature.** Check something on the screen calls them.

- **A known supplier is PICKED (a datalist), a new name is TYPED, and both
  work.** Picking one attaches the order to the supplier master, so it inherits
  their terms and counts towards their on-time record. A name that matches
  nothing still raises the order and turns up under "names nobody has
  identified" — refusing would mean a delivery could not be recorded because
  somebody new had not been added yet, which is how people go back to paper.
- **A line may name a PART instead of an appliance** (`part_id`, migration
  0010). `createPurchaseOrder` treats a line as usable if it carries a make, a
  model, a description **or** a part id — testing only the appliance fields
  silently dropped every line the reorder list raises. The parts offered are the
  ones currently below their level, with the quantity already worked out.
- **Cancel is on the row**, behind a confirm that says what it does: anything
  already received stays booked in. `cancelPurchaseOrder` had the same problem
  as create — callable, and called by nothing.
- Raising an order moves no stock and the form says so. The appliances reach the
  tracker, priced from the order, when they are **received**.

### Three-way matching (added 2026-09-28)
`matchPurchaseOrder` / `linkInvoiceToPurchaseOrder` /
`suggestPurchaseOrderForInvoice` / `matchingGaps`, migration 0008.

**HEADER LEVEL, and that is a real limitation stated rather than hidden.**
`purchase_invoices` records a vendor, a number, a date, a subtotal, a tax
figure, a total and a UNIT COUNT — there is no line-item table, because intake
parses the PDF's lines straight into tracker units and keeps only the header for
the HST credit. So this compares totals and counts, not line against line: it
cannot tell you that one fridge on a six-line invoice was priced wrong.

What it does catch, all of it money:
- **stock arrived that nobody billed us for** — its cost is not in the books and
  no input tax credit has been claimed on it;
- an invoice belonging to no order at all (bought outside the process, or an
  order was never raised);
- units invoiced ≠ units received;
- money invoiced ≠ what we agreed to pay.

- **The SUBTOTAL is compared, never the total.** We agreed a price for the
  goods; the tax on top is reclaimed, not spent. Comparing totals would flag
  every invoice in the country as 13% over.
- **Billed for MORE than arrived is high severity; fewer is low.** Being billed
  for stock that never came costs us money; being billed for less usually means
  an invoice is still on its way.
- **NOTHING LINKS AUTOMATICALLY.** It suggests — exact order number first,
  within the same supplier — and a person confirms. Matching on a number that
  "looks like" the order's is exactly how the S-ORD115612 / PS-INV116968 tangle
  happened. A link is reversible.
- **Still not built:** line-level matching (needs a `purchase_invoice_lines`
  table and a change to intake), and nothing yet retires a NEEDS INVOICE row
  when a PO receipt would have covered it.

**LANDMINE — `purchase_invoices` is created by `ensureFinanceSchema()` at
runtime and by no migration**, so migration 0008's `ALTER TABLE` had nothing to
alter on a database built from migrations alone. That is the 27-runtime-DDL
problem finally biting something. 0008 therefore carries a verbatim
`CREATE TABLE IF NOT EXISTS` copy first — a no-op against the live database. Any
migration that touches a table not in `db/migrations/` needs the same treatment
until those 27 are folded in.

**LANDMINE, and I walked into it twice in one week: never compare dates in JS
on this boundary.** The driver returns a `date` column as a Date object and
`String(thatDate)` is `"Mon Sep 23 2026 …"`, not an ISO date — so slicing ten
characters off it and comparing silently answers false for everything. It put
every overdue CRM follow-up in the "today" bucket on 2026-09-25 and made every
late purchase order read as on-time three days later. **Compare in SQL.**

## Who we buy from — the supplier master (added 2026-09-28)
`lib/suppliers.js`, tables `suppliers` / `supplier_aliases` (migration 0009),
**Suppliers** on `/admin/operations`, `/api/admin/suppliers` (ADMIN — every
figure here is cost- or payables-derived).

A supplier was a **string typed by hand** on every path that touches one. So
"SecondShop", "Second Shop" and "secondshop " were three suppliers on a report
and one company in the driveway, and there was nowhere at all to record their
terms, who to ring, or whether they turn up when they said they would. The
consequence that costs money: **with no terms there is no due date, so there was
no such thing as an overdue supplier invoice** — the payables side of the ledger
could say what was owed and never when.

- **THE NAME STILL GOVERNS.** `supplier_id` is additive on `purchase_orders` and
  `purchase_invoices`, and the vendor NAME is still written down beside it. The
  master tracker is the source of truth for stock, is not in this repo, and its
  Vendor column cannot carry a foreign key. Same shape as customers, where the
  email string is still on the order.
- **A name NEVER creates a supplier**, exactly like `client-match` and for the
  same reason: a list full of typos is a list nobody can raise a purchase order
  from. `resolveSupplier` returns null, `linkByVendorName` leaves `supplier_id`
  null, and the name turns up on **`unknownVendorNames`** — the working list,
  where each row is one of two answers (a new supplier, or another name for one
  we have).
- **Answering fixes the HISTORY too.** Creating a supplier or recording an alias
  runs `relinkAll` in the same request, so the orders and invoices already
  filed under that spelling come with it. A supplier added today is no use if
  four years of their paperwork stays unattached, and nobody would think to
  press a second button for it.
- **`createSupplier` RETURNS an existing supplier rather than erroring.** The
  caller is usually a PO form, and refusing sends somebody off to work out which
  of two near-identical names is the real one. `created: false` says which
  happened.
- **An alias is globally unique** (`supplier_aliases.alias_key`), and claiming
  one that belongs to another supplier is refused by name. Two suppliers
  answering to one spelling is worse than an unanswered row.
- `supplierKey` is in `lib/constants.js` — it was `lib/stock-vendors.js`'s
  private `keyOf`, and folding case and punctuation the same way in both places
  is the only reason the By-vendor tab and this agree about who a vendor is.

### What we spend with them (added 2026-09-28)
`supplierSpend` in `lib/suppliers.js`, `components/SupplierSpend.jsx`,
`/admin/reports/suppliers` (ADMIN), `GET /api/admin/suppliers?view=spend`.

"What did we spend with SecondShop in August against September" **had no answer
on any screen.** Nothing anywhere grouped `purchase_invoices` by period —
`date_trunc` appears in analytics, pnl, books, payroll and dispatch-money and in
none of the purchasing code — so the only supplier figure in the building was
one twelve-month ordered total, which is what we agreed to buy rather than what
we were charged.

- **It reads INVOICES, not orders.** An order is an intention; an invoice is the
  money. An order that was never filled is not spend.
- **The SUBTOTAL, never the total.** The HST on top is reclaimed as an input tax
  credit rather than spent — the same rule the three-way match and the P&L
  follow. Including it overstates every supplier by 13%.
- **Dated to the INVOICE date**, so a correction lands in the month of the
  purchase and not the month somebody typed it in.
- **A VENDOR NOBODY HAS IDENTIFIED IS STILL SPEND.** Rows with no `supplier_id`
  are grouped under the name as typed and flagged, never dropped — otherwise the
  report quietly understates the total by however much of the unknown-names list
  is outstanding, and the total is the one number nobody can check. The panel
  says what that unidentified share is worth, which is what makes answering the
  list feel worth doing.
- **A quiet month is a column of zero, not a missing column** — same rule as the
  HST panel's quarters. Periods come from the calendar AND from the rows, because
  a week boundary computed in JS and one computed by `date_trunc` can disagree,
  and money landing in a column the report did not draw would vanish from the
  table while staying in the total.

The page carries the same `Suppliers` component Operations does — one component,
so the two can never disagree — with this report above it.

### Terms, and why blank is not zero
`payablesAging` computes the due date **in SQL** from `suppliers.terms_days`,
and the buckets are `over30 / overdue / week / later / unknown`.

- **NULL TERMS ARE REPORTED AS UNKNOWN, never assumed to be due on receipt.**
  Assuming zero would show every unpaid invoice from a supplier nobody has set
  terms for as overdue, which is the fastest way to make an aging report
  ignored. The screen carries the unknown bucket with its own total and says in
  as many words that these are *not* overdue.
- **The buckets measure days past DUE, not days since the invoice.** An invoice
  raised 45 days ago on 30-day terms is fifteen days past due — `overdue`, not
  `over30`. That is an easy thing to misread and it is what the test fixture
  got wrong first; the test data now spells out the resulting position per row.
- Everything on the list is an unpaid purchase invoice (`paid_at IS NULL`), so
  marking one paid on the ledger takes it off with no second step.
- **`onTimePct` is `null`, not 0, when there is nothing to measure.** On-time is
  counted only over orders carrying BOTH an expected date and a receipt; a
  supplier whose orders have no dates on them has no record, and a percentage
  computed from nothing looks like a fact. The screen prints "no dated orders".

**Not built yet:** a supplier's own price list, minimum order quantities, and
anything that emails them. The performance figure counts orders, not lines — a
supplier who is reliably late on one SKU reads as on time.

## Every report has to be REACHABLE (added 2026-09-28)
`lib/reports.js` + `/admin/reports`, the **Reports** tab in `AdminNav`.

The owner's rule, in his words: *"Any ERP reporting we have needs to be within
dashboards, or be accessible with the click of a few buttons. I don't want to
have to enter a URL each time. Nor would any client we onboard."*

Two things were wrong, and both were invisible because the code was all present
and correct:

- **`/admin/reports/pnl`, `/admin/reports/ledger` and `/admin/financial` were in
  the ACCOUNTANT's nav and in nobody else's.** `AdminNav`'s `booksOnly` branch
  listed them; the owner's `all` array did not. So the person whose business
  they describe could only open the P&L by typing the URL.
- **Four fully-built dashboards were flagged `built: false`** in
  `lib/dashboards.js` and rendered greyed out with a **SOON** tag.
  `/admin/fulfilment`, `/admin/customers`, `/admin/financial` and
  `/admin/marketing` each have a real page calling a real function in
  `lib/analytics.js` — `fulfilmentDashboard`, `customersDashboard`,
  `financialDashboard`, `marketingDashboard`, all complete. The link worked; the
  tag told everybody not to bother clicking it. The flag is kept for the next
  dashboard, but **a page that renders real data must never carry it.**

**A HUB, not more tabs.** `AdminNav` was already sixteen items and four more
would make it unreadable, which is its own way of hiding something. A report is
something you go LOOKING for rather than work in all day, so one tab leads to a
page of cards: one click to the hub, one to the report.

- **Each card says WHAT QUESTION IT ANSWERS**, not what the report is called.
  "Profit & loss" is a name; "did we make money this period, and where did it
  go?" is why somebody clicks. This matters most for the client demo — a person
  who has never seen the system should be able to find the answer without being
  taught the vocabulary.
- `/admin/reports` used to be a **redirect** to the dashboard, left behind when
  the Reports tab was folded into it. It is a real page again.
- **`lib/reports.js` is the list, and a new report belongs in it.** A report
  added to a route and not to that file is reachable only by URL, which is the
  exact failure this section exists to stop.

## Model numbers on invoices, and the driver's load checklist (added 2026-11-27)
- **Invoices show `Model: X` under an appliance line** (hosted page, PDF, invoice / paid / re-sent emails, packing slip).
  `lib/line-models.js` looks it up AT RENDER TIME from the line's SKU (products, then the tracker), so old invoices
  get it too; nothing is stored and the description is never rewritten (other code matches on it). `modelNote`
  (lib/stock-match.js) hides it when the description already says it or the value is not a model ("Laundry Centre").
  A line with no SKU shows only what was typed. RS Solutions client invoices (delivery jobs) are unchanged.
- **Driver app -> "Load checklist"** (`components/DriverLoad.jsx`): every item on today's open stops (and tomorrow's),
  with picture, kind of appliance, model, serial, SKU, warehouse spot, and a tick. Ticks are `job_items.loaded_at /
  loaded_by / loaded_for` (migration 0087, also in `ensureJobSchema`), sent through the offline outbox
  (`PATCH /api/driver/jobs` action `load`). **A tick counts only while the stop is on the day it was made for.** Shared
  by both drivers; the dispatch card shows "N of M loaded". Ticking is optional: nothing refuses a finish without it.
- **Pictures** (`lib/load-list.js`, only when `driverJobs(..., { details: true })`): our own unit photos, then RS Ops'
  (`GET /api/intake/unit-photos` there, key-protected; sale photos, else intake ones), then the stock picture of the
  model. Each is captioned "This exact unit" or "Stock picture"; keep that. A typed line gets a model and stock picture
  from a model number in its text.
- **`updateJob` no longer rewrites items the form sends back unchanged** — doing so stripped every SKU on any edit.
- **A later change to the sale moves the stop's items** (`lib/stop-sync.js`): callers read `stopCargo(orderId)` before
  changing the order and call `syncStopItems(orderId, before)` after (invoice edit, refund, void/delete, order edit,
  order cancel/reopen, Stock gaps linking). **It applies the difference only**, so hand-typed stop items, split stops
  and ticks survive. Only delivery stops not done/cancelled (not return pickups). A unit removed after it was ticked
  loaded, or a cancelled sale, puts a bracketed instruction at the front of the stop notes. **A new path that changes
  `order_items` must call it.** Not covered: changes made before 2026-11-27, and a unit added after every stop on the
  order is finished (book a new stop).

## Coming soon stock — listed before it arrives (added 2026-11-28)
`lib/coming-soon.js` (+ `-rules.js`, no imports; `-publish.js`), `lib/rsops-incoming.js`, setting `coming_soon`
(`{SKU:{eta,lot,soon}}` — not on `products`, which every sync rewrites), `/api/admin/coming-soon` (ADMIN),
Operations fold "Coming soon stock", `test/coming-soon.test.mjs`.

- **Publish**: commit the units first (tracker + RS Ops manifest, status Untested), THEN `POST /api/admin/coming-soon
  {action:'publish', lot, eta, condition:'Refurbished', skip, dryRun}`. It flags, writes Tested Working + condition, syncs.
- **soon=true** = labelled on the site and sold as a **PRE-ORDER** (owner, 2026-11-28); left out of both ad feeds, photo
  queue, Facebook kit and partner posting. Order and invoice lines say "(Pre-order, due ...)"; `orders.preorder_eta`
  (migration 0088, also added by `ensureAbuseSchema`) makes the unpaid-order hold count from ARRIVAL, for the sweep and
  the reservation both. The price is whatever was ordered, even if it later grades higher.
- **RS Ops reports never overwrite a unit this site has sold** (`products.sold_at`; a refund clears it). A "not working"
  or salvage report on a pre-ordered unit emails sales and Service@.
- **While an entry exists, RS Ops's "Untested" stamp is HELD** (manifest, check-in, lot re-assert), or it would blank the
  condition and delist the unit. The first real report (cleaning, QA, repair, final grade) is written, the site synced,
  and the entry removed. QA's grade reprices it as usual; RS Ops sale photos join the gallery (stock photo still leads).
- `{action:'condition', lot, condition}` regrades a listed lot (used 2026-11-28: S-ORD116275 to Like New; the lot is
  also in RS Ops' `LIKE_NEW_LOTS` so a "Refurb" grade stays Like New).
- **"Mark arrived"** sells them as ordinary stock before processing; the hold stays until RS Ops looks at each one.

## LANDMINES (learned the hard way)
1. **`NEXT_PUBLIC_*` vars are inlined at BUILD time.** Adding/changing one requires a FRESH build — a "Redeploy" of an existing/older deployment will NOT pick it up, and Vercel sometimes promotes an out-of-order older build. Fix: push a trivial commit to force a new build that becomes Production. (This exact trap cost us an hour with the pixel.)
2. Don't mark `NEXT_PUBLIC_*` vars "Sensitive" — pointless; their value ships in the public browser bundle by design.
3. **qty-1 one-of-a-kind units** — the reservation lock is essential; never weaken it (double-sell risk).
4. Keep the ads catalog **owned, not Shopify partner-managed**, or you can't run ads from it.
5. `data/catalog.json` can lag; availability is sourced live from Postgres — don't "fix" by trusting the JSON for stock.
6. Some tracker rows have messy/mis-categorized titles (a few units land in a vague "Appliance" category); they render as-is. Clean at the sheet, not in code.
7. Product photos are manufacturer/dealer stock images (AJ Madison, authorized-dealer) — standard for resellers. Don't scrape copyrighted marketplace images.
8. **Card payments are OFF** until `CARD_PAYMENTS=on` (Clover, see below). This means an order is created with **no payment step at all** while still reserving a qty-1 unit — so anything that weakens the checks in `lib/antifraud.js` directly hands fake orders the power to strip real stock off the storefront. Note the stale references to Clover elsewhere in this file: checkout is on **Stripe** now (`lib/stripe.js`, `app/api/stripe-webhook`).

## Fake-order defences (added 2026-08-01)
Because there is no payment step, these stand in for it. All of them **degrade open** — a database error lets the order through, since losing a real sale is worse than admitting a junk one.
- `lib/antifraud.js` — honeypot (`components/HoneypotField.jsx`, an invisible `website` field on the checkout + signup forms), per-IP/per-email order rate limits, a cap on units held unpaid at once, disposable-domain rejection, and the owner's `blocklist` table. Rate limits **count rows in Postgres, not in memory**: serverless gives each instance its own memory, so the in-process counter in `/api/chat` only throttles a burst that lands on one instance.
- `lib/order-verify.js` — guest offline orders get a "confirm it's really you" email. The unit **is** held immediately (a real buyer must never lose a one-of-a-kind unit while they go find the email); not clicking within `ORDER_VERIFY_HOURS` is what releases it. Signed-in customers skip this and are stamped verified on creation.
- `lib/reservations.js` — the sweep in `expireReservations()` now has three clocks: card orders at 24h, offline orders at `OFFLINE_HOLD_DAYS` (**7**, was 60), unverified orders at 12h. The offline clock is deliberately scoped to orders carrying a `verify_token`/`verified_at` so it can never mass-cancel orders that predate this feature, and the whole thing is ANDed with main's manual-invoice guard — a deposit sale must never be swept.
- **LANDMINE — `CHECKOUT_HOLD_MINUTES` and `OFFLINE_HOLD_MINUTES` are two different holds, and merging them relists paid-for stock.** The short one (7 days) is the STOREFRONT offline order this feature is about. The long one (60 days) is what `holdInvoiceSkus` / `updateOrderItems` place when an INVOICE raises an order — deposit now, balance on delivery, and a delivery booked three weeks out. Cutting that to a week expires the reservation on a sale that is going perfectly well and puts the appliance back on the site underneath the customer. The order is safe either way (the sweep refuses anything carrying a manual invoice) but **an order and its reservation are separate things, and only the reservation keeps a unit off the storefront** — `unavailableSkus` does not treat `pending_payment` alone as unavailable. This split was not in the original branch: invoices only started raising their own orders on 2026-08-26, three weeks after it was written.
- `orders.ip` / `orders.user_agent` are recorded so a burst from one source is actually visible — before this there was no way to characterise the traffic at all.
- Admin: `/api/admin/blocklist` (POST with `cancelOrders: true` blocks an identifier *and* cancels+relists every unpaid order matching it in one call), and an **⚠ Email unconfirmed** badge on the order board.

## Sign in with Google / Microsoft (added 2026-10-08)
`lib/oauth.js`, `user_identities` (migration 0017), `/api/auth/oauth/[provider]` (+ `/callback`),
`components/OAuthButtons.jsx` on `/login` and `/signup`. Plain authorization-code flow, no library.
Dormant until env vars are set: `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` and
`MS_LOGIN_CLIENT_ID`/`MS_LOGIN_CLIENT_SECRET` (NOT `MS_CLIENT_ID` — that is the CDA watcher's app
with Files.Read.All). Register the redirect URI `<SITE_URL>/api/auth/oauth/<google|microsoft>/callback`.
Microsoft app must be "any org + personal accounts".

- **Email is trusted only if verified**: Google `email_verified`; Microsoft **personal accounts only**
  (tenant id check) because an org tenant admin controls the `email` claim (nOAuth). Work accounts are refused.
- **Match is by (provider, subject)**; email only attaches the identity to an existing account the first time.
- **First link to a password account resets its password and bumps `token_version`**: signup does not verify
  email, so that account may have been pre-registered by someone else. The owner uses "forgot password".
- Same abuse gates as password signup (blocklist, disposable domains, per-IP rate). OAuth signup grants NO
  marketing consent. `next` is validated to a local path; state is an httpOnly cookie checked in the callback.

## Abandoned carts — a to-do list for staff, never a mailing (added 2026-10-08)
`lib/abandoned-carts.js`, table `cart_sessions` (migration 0016), `components/CartCapture.jsx`
(mounted in `SiteChrome`), `components/AbandonedCarts.jsx` on the Sales dashboard under My Day,
`POST /api/cart-capture`, `GET /api/admin/abandoned-carts` (staff).

- **Stored only once identifiable**: signed in (session, never the body) or an email/phone in the
  `/checkout` boxes, typed or autofilled, read via `#co-name`/`#co-email`/`#co-phone` ids
  (`lib/checkout-watch.js`, 2026-11-25: every box is read on change/blur/input and when the page is
  hidden or left; half-typed values are skipped). Anonymous carts are never kept. Keep those input
  ids or capture silently stops.
- **NO automated email or text, ever, from this.** A typed checkout email is not marketing
  consent. Staff phone or personally email. Wanting automation means going through `filterAudience`.
- **"Bought" is derived at read time** (an order for the same email/phone after the cart began),
  so it holds for web, invoice and phone sales without a hook in checkout.
- Each unit is labelled available / sold / held / no longer listed (qty-1 stock). A cart with
  nothing left to sell raises no task.
- **One UNASSIGNED `customer_tasks` row per customer** (title starts "Abandoned cart"), raised by
  the nightly pass and by the first dashboard load; a cart is raised once (`tasked_at`).
- Everything degrades open to "nothing"; the capture endpoint always answers 200.

### Abandoned-cart notifications and reminders (added 2026-10-09)
`lib/abandoned-cart-emails.js`, migration 0020 (`abandoned_cart_emails`,
`cart_sessions.notified_at` / `generation`), `/api/cron/abandoned-carts` (hourly,
its own `vercel.json` entry; `runAbandonedCartPass` in `lib/cron-jobs.js`).

- **Staff digest — always on.** One email per pass listing every cart that has
  gone quiet 4h with a unit still for sale, to `ABANDONED_CART_NOTIFY_TO` else
  `SALES_EMAIL`, linking `/admin/dashboard`. Claimed with
  `UPDATE ... WHERE notified_at IS NULL` before sending; put back if the send
  fails. The My Day task is unchanged. It is an internal message, not CASL.
- **Customer reminders at 4h / 24h / 72h after the cart's LAST ACTIVITY — a
  commercial electronic message, so CASL applies, and the whole thing is OFF
  until `ABANDONED_CART_EMAILS=on`.** Every recipient goes through
  `filterAudience` (fails closed); each email carries the sender identity,
  unsubscribe link and `List-Unsubscribe` / `-Post` headers. **A shopper who only
  typed an email at checkout and never bought has NO consent and gets nothing.
  This is the point, not a bug**: implied consent is a purchase within 24 months
  or a quote within 6, and the existing checkout box (`MarketingOptIn`) records
  consent only when the order is SUBMITTED — which an abandoner never does.
  **OWNER DECISION (2026-10-09, final): option A — the unticked opt-in is asked
  BOTH at account creation AND beside the email field on /checkout, because we
  cannot know which order a shopper goes in.** Customer reminders reach only
  people who ticked it somewhere (plus existing implied consent); the number is
  small at first. Guest abandoners who never tick get no email; staff still get
  the digest and My Day task to phone them.
  - **Checkout**: `CartCapture` reports the `#co-marketing` checkbox the moment
    it changes (`marketingOptIn` true/false); `/api/cart-capture` grants consent
    with OUR wording (`lib/consent-text.js`, never the client's) as evidence, and
    withdraws if they untick. Keep the `#co-marketing` id. Typed emails are
    unverified, same as the existing submit-time box.
  - **All three account doors ask**: password signup, and Sign in with
    Google/Microsoft — the OAuth box sits above the buttons
    (`components/OAuthButtons.jsx`, unticked), rides the redirect as `?optin=1`
    in the httpOnly `bb_oauth` cookie, and `recordOAuthOptIn` (lib/oauth.js)
    grants consent in the callback ONLY for a newly created account that ticked
    it. Signing in again is never recorded as a yes.
  - Existing accounts that never saw a box have no express consent; do not
    assume it (a one-time prompt in /account is an unbuilt follow-up).
- **Idempotent**: `abandoned_cart_emails` is keyed `(cart_id, generation, step)`;
  a step is claimed by inserting its row. A failed send is recorded and NOT
  retried (a timeout can mean it was accepted; at-most-once beats eventually).
  A closed cart that refills bumps `generation`, i.e. a new sequence.
- **Only the highest due step is sent**; overtaken ones are recorded `skipped`.
  A cart older than 72h + 12h grace is over. Nothing goes 21:00–08:00 Toronto.
  One email per address per pass. Stops on: bought (`BOUGHT`), cart emptied, no
  unit still available, opt-out, no consent.
- **Honest copy**: stock is one-of-a-kind, so "someone else may buy it". The cart
  holds nothing (only checkout reserves) and the email says so. No countdowns.
- **Non-production sends nothing real and uses up no step**: `sendEmail` redirects
  or refuses (`lib/environment.js`), and the claim row / `notified_at` are handed
  back so a staging run on a shared database cannot burn a customer's reminders.

## The lead log (added 2026-11-15)
`lib/lead-log.js`, `/admin/lead-log` (STAFF, nav tab "Lead log", Reports hub under Selling), `components/LeadLog.jsx`, `/api/admin/lead-log`,
migration `0075_lead_log` (**run Run schema migration after deploy**; `ensureLeadLogSchema` is the safety net), `test/lead-log.test.mjs`.
Asked for by the owner: inbound leads (phone, Facebook, partners, lead-generation teams) were not tracked, so "our conversion is low
because we lacked stock" was a claim nobody could evidence. 10-20 leads a day are expected.
- **Built on the Sales Hub's `leads` table, not beside it.** Same duplicate blocking, ownership, stages and activity log. Added only
  `wanted`, `wanted_category`, `source_detail` (which partner or team), the sources `phone` / `social` / `lead_team` / `partner`, and the
  lost reasons `no_stock` ("We did not have what they wanted") and `timing` (`lib/lead-rules.js`). `WANTED_CATEGORIES` is a fixed list so
  "what did we not have" can be counted.
- **BOUGHT IS DERIVED, NEVER TYPED.** A lead is bought when it is linked to a customer or a non-cancelled order exists for its email or phone
  placed AFTER the lead was logged (same logic as abandoned carts). A lead marked lost that later buys is BOUGHT. The log has no "won"
  button, which keeps "Won is never set by hand" true and stops the conversion figure being flattered.
- **UNRECORDED IS A ROW.** A lead with no source is counted under "Not recorded". Every lost reason is listed even at zero.
- **Out of the funnel:** RS Solutions leads (`side = 'rs'`) and imported lists (`source = 'imported'`): different funnel, thousands of rows.
  Partner leads ARE in it (source `referral`, partner shown from `partner_email`).
- **Scoping is inside the query:** a non-admin sees only leads they own; an admin sees everyone's. `conversionPct` is of ALL leads in the
  window, so recent days read low (open leads may still buy); `decidedPct` is bought / (bought + lost).
- **The number the investor asks about** is "Lost: no stock" and the list under it of what people asked for and we did not have (also the
  list to buy against). Nothing there is estimated; until leads are logged it is empty.
- Not built: a lead auto-created from the website chat or form, a per-source cost (cost per lead), and importing last month's leads.

## The sales team scorecard and quotas (added 2026-10-08)
`repScorecard` in `lib/analytics.js`, `lib/rep-match.js` (no imports), `lib/quotas.js`,
table `sales_quotas` (migration 0015), `components/RepScorecard.jsx`,
`components/QuotaEditor.jsx`, `POST /api/admin/quotas` (ADMIN). It replaced the
old "By salesperson" panel on `/admin/dashboard`.

- **Closer vs sender — two different credits, and a sale can be both.**
  `orders.sales_rep` is who CLOSED it, `orders.lead_by` who SENT it. **Closed
  revenue** goes to the closer. **Lead revenue** goes to the SENDER, whoever closed
  it: a sale Roushi sent and Bishakha closed is Bishakha's closed revenue and
  Roushi's lead revenue, and is none of Bishakha's lead revenue. (The first cut
  counted only leads a rep both sent AND closed — wrong, per the owner, 2026-10-08:
  a lead number is what a person's leads produced.) `leadOwner` resolves a sent-by
  name to a rep: exact folded match, or a one-word name equal to the first name of
  exactly ONE rep; two reps sharing a first name credit neither. Quota and metric
  keys are still `ownRevenue`/`ownSales` and DB columns `own_*`; they mean LEAD
  revenue/sales. A sale with no closing rep still credits its sender.
- **"Your quota" card** (added 2026-10-08, `components/MyQuota.jsx`): the first thing
  on the sales dashboard for any signed-in person who resolves to a rep. Total
  revenue and lead revenue as `$have of $target`, a bar with a tick where it
  should be by today, what is left and what that is per day over the days
  remaining (today counts), and sales-count targets underneath when set. Always
  this calendar month. **The login is matched to a rep by NAME** (`resolveViewerRep`
  in `lib/analytics.js`): the account name exactly, then as an unambiguous first
  name, then whatever name their own invoices were stamped with. **No match shows
  no card** — somebody else's quota is worse than none. If a rep's card is missing,
  their account name and the name on their invoices disagree.
- **Revenue is pre-tax** (with the HST-inclusive figure printed beneath it, because invoices are quoted with tax and a total that can't be matched to an invoice looks wrong), so reps + "No rep recorded" add up to the Revenue KPI.
  The old panel summed the taxed `total`, which is why it never agreed with it.
  **Unassigned is a row, not a gap** (storefront orders, pre-rep invoices).
- **Quotas are monthly, judged against THIS calendar month whatever period the
  page shows**, with four optional targets per rep: revenue, sales, own-lead
  revenue, own-lead sales. NULL = no target, which is not zero. A row **carries
  forward** to later months until changed; a **past month cannot be edited** (it
  would rewrite how someone's month was judged). Setting them is admin; staff see
  progress. Pace = day-of-month / days-in-month.
- **Lead senders** (Sai, Ravi, Ruban…) are listed with sales, revenue and who
  closed them. **Only leads that became a sale are counted** — a lead that never
  bought is recorded nowhere, so cannot be reported.
- Reps are grouped on the folded `sales_rep`, so "Roushi" and "Roushi Sharma" are
  two reps until the team list and the invoice names agree; the panel lists names
  it found that are not on the team list.
- **Trends and comparisons** (added 2026-10-08): `components/RepTrends.jsx`,
  `lib/rep-periods.js` (no imports), `repDaily` in `lib/analytics.js`,
  `GET /api/admin/rep-daily` (staff). The server returns ONE feed of daily rows per
  closing rep (own-lead already resolved); day/week/month grouping, the measure,
  the rep filter and every period comparison are arithmetic on those rows in the
  browser, so filters are instant and cannot disagree. It refetches only when a
  chosen month reaches back past what was loaded. It replaced the Today/week/month
  table.
  - **"Same number of days" is ON by default, and that is the point.** This week on
    a Thursday set against a finished week reads as a 40% collapse; both are cut to
    the shorter elapsed length and the screen says so. Unticking shows full periods.
  - Ranges are half-open `[from, to)`, weeks start Monday, and "today" comes from
    the SERVER in Toronto time (`repDaily().today`), never the browser's clock.
  - Charts are hand-drawn SVG: stacked bars over time, grouped bars per rep for the
    two periods, and a running-total line by day number. Each series is in a legend
    and the tooltip, so colour is never the only signal.

## Rep commission and the gross-profit card (added 2026-10-26)
`lib/commission-rules.js` (no imports), `repProfit` at the foot of `lib/analytics.js`,
`components/MyProfit.jsx` (the rep's card, top of the Sales dashboard, refreshes every
60s), `components/TeamProfit.jsx` (admin-only table), `GET /api/admin/rep-profit` (staff),
`test/rep-profit.test.mjs`.

- **The plan (owner):** a rep earns **10% of the day's gross profit on any day that reaches
  $3,000** — a CLIFF, not a marginal rate ($2,999 pays $0, $3,000 pays $300, $4,200 pays
  $420). Base is $1,000/wk after a 2-week paid training period at $20/hr. It is in
  `REP_COMMISSION_PCT` / `REP_COMMISSION_THRESHOLD` and nowhere else.
- **Gross profit = the Daily P&L's product profit**, per order: unit lines at price less
  cost, plus credit lines (discounts, trade-ins), less a checkout coupon. Credited to whoever
  CLOSED it (`orders.sales_rep`), on the Toronto day of the order/invoice (same `SALE`
  predicate as the revenue dashboards). A unit with no cost counts as ZERO profit and is
  reported (`missingCost`, "cost missing" pill) rather than as pure profit.
- **THE ONE PLACE A SALES LOGIN SEES A COST-DERIVED FIGURE** — owner's instruction. Narrowly:
  the rep's OWN sales and the profit on each; never a unit's cost, never anyone else's
  numbers. The viewer comes from the session; the team table (`all: true`) is computed for
  an admin only. The Profit KPI and the per-line cost input stay hidden from sales as before.
  A one-unit order's profit does reveal its cost by subtraction; that was accepted.
- **No card for a login that matches no rep** (`resolveViewerRep`), same as the quota card.
- Commission shown here is what to PAY; nothing pays it automatically.

## Sales by day, and today's sales in detail (added 2026-11-26)
`monthDays` / `profitRows` / `saleDetails` in `lib/analytics.js`, `lib/month-sales.js` (no imports),
`components/MonthSales.jsx` (Sales dashboard, under the gross-profit card), `components/SalesDetail.jsx`
(inside that card, admin), `GET /api/admin/month-days?months=YYYY-MM,...` (staff; max 6), `test/month-sales.test.mjs`.
- **`profitRows` is the one per-sale query** behind the commission cards, the company card and the chart. Change gross profit there only.
- A day still to come is NULL, not zero. When a chosen month is still running, the change compares the same days of each month.
- Gross profit is computed and sent for an admin only; sales staff get sales, with-tax and count.
- Today's table: customer, delivery/pickup, lead, payment/owing, before and with tax, cost, profit, margin, every line. A service line is "not counted" in profit.

## Day by day on the Sales dashboard: net profit and restock money (added 2026-11-27)
`lib/day-money.js`, `lib/day-money-math.js` (pure), `components/DayMoney.jsx`, `GET /api/admin/day-money` (ADMIN;
`?day=` returns that day's sales via `ordersOnDay`), `test/day-money.test.mjs`. The company cards also carry net
profit and "keep aside for product" (`withNet`, soft-fails to hiding them).

- **Built on `dailyPnl()`** and split with `cash-split-math`, so net agrees with the Daily P&L and "Where the money
  goes". The ONE difference: it costs people still clocked in up to now (`asOf`), so today can read lower here than
  on the Daily P&L until everyone has clocked out.
- **Keep aside for product = product cost + the tax inside consigned units' costs** (`vendorTax` on each dailyPnl
  row). Profit counts a drop-off unit at cost / 1.13 (owner, 2026-11-10), but the vendor is paid the full figure.
- **TWO net profits (owner, 2026-11-27).** *Proposed* = our own numbers (clock-ins, dispatch costs, cost list), as above.
  *Actual* = the same gross profit and delivery income less every running-cost payment in `expenses` (bank, cash, own
  pocket; amount + tax; recurring templates excluded), dated the day it was paid, filtered by `notOperatingCost` (the
  P&L's rule: stock, owner draws, loan repayment, receipt payback, passed on are not costs). Money out still unsorted in
  `bank_activity` is NOT counted and is shown beside it. Null (not zero) before the bank feed begins. Opening a day also
  lists its payments (`spendLines`).
- Net profit does not take off rep commission, and is only as complete as the cost list, fuel entries and clock-ins;
  the panel says so (`notes`). Sales logins get none of it.
- **The bank dates a line when it POSTS** (TD gives no send date), so weekend e-transfers show on Monday. Fix by
  changing the line's date; a changed date sets `expenses.date_set` (migration 0090) and the feed never moves it back.

## The flat sales plan (added 2026-11-28)
`lib/flat-commission-rules.js` (no imports), `lib/flat-plan.js` (who is on it), `lib/flat-commission.js`
(figures), `lib/flat-discount.js`, `/api/admin/flat-commission`, `components/FlatCommission.jsx`
(Sales dashboard and /admin/sales-commission), `test/flat-commission.test.mjs`. Owner's rules for new reps:
own leads pay **$25 / $50 / $100 / $150 / $200 / $250 per sale** (under $1k, then each $1k, capped at $5k+) to
whoever BROUGHT the lead; the CLOSER gets the **day tiers already set for John** (`getTiers()`, % of the whole
day's total) on everything they close, company leads included; **$1,000** when own-lead sales reach $100,000 in
a month. Before tax (order total less HST and sellers' items, so delivery counts), **only once paid in full**,
on the day paid off; refunded/cancelled excluded. Same customer + same day = one sale. The $800/week base is
not calculated anywhere here.
- **Nobody is on it until an admin adds them** (name as on their invoices + start date; setting
  `flat_commission_reps`). Roushi and John are NOT added. From the start date an enrolled rep loses the old
  gross-profit card and table row (`repProfit`), so no cost-derived figure reaches them.
- **No ITEM more than 10% under its website price** (owner, 2026-11-28; every enrolled rep, per-sale-only too,
  from their start date): invoice create/edit, quote create/edit/convert, order edit. Each unit judged alone,
  discount lines spread over units, trade-ins and delivery excluded. Only an admin can allow it (invoice
  approval request). Degrades open. A trade-in line is not checked.
- Figures are derived on every read: no approved-statement lock, so a later refund changes a past month.
- **Per sale only** (John, 2026-11-28): enrolment can carry `email` + `perSaleOnly`. They get the per-sale amounts
  and the monthly bonus here, no daily from this plan (their daily shown is read from their Sales Hub plan).
- **Whose lead:** the "sent by" name; if nobody is named, the customer account's `owner_email`. The invoice form
  makes an enrolled rep choose "My lead" or "Company lead". The panel (dashboard, /sales) refreshes every 15s and
  lists each sale as entered. Self-declared: check the live list.

## The 10% discount limit (widened 2027-01-01)
No sales login may sell an item more than 10% under the website price without the owner's OK (`lib/flat-discount.js`),
whether or not they are on a commission plan. Admins are exempt. The rep gets an "Ask the owner" button.

## Affiliates (added 2026-10-26)
`lib/affiliates.js`, migration `0037_affiliates`, `/affiliate` (public pitch + application +
the affiliate's own dashboard), `/admin/affiliates` (ADMIN), `/api/affiliate`,
`/api/admin/affiliates`, `components/RefCapture.jsx` (in `SiteChrome`),
`test/affiliates.test.mjs`. Owner's rule: **5% of the goods on every sale made with their
code** (a $10,000 stove pays $500). Landing/ads page to link: `/affiliate`.

- **THE CODE IS A COUPON.** Approval creates a `coupons` row (affiliate name + `commission_pct`)
  so the checkout, the redemption booking inside its transaction and the abandoned-order
  release all just work. The coupon system will not hold a code that takes nothing off, so
  the customer gets `AFFILIATE_CUSTOMER_PCT` (3%) off by default, editable at approval.
  `affiliates` is the PERSON: approval, payout address, terms version. `affiliate_payouts` is
  the money that left.
- **WHAT IS EARNED IS NEVER STORED.** Read off `coupon_redemptions` + the order each time
  (`affiliateSales`), so a cancelled/refunded order takes its commission with it. The rate is
  snapshotted on `coupon_redemptions.commission_pct` at redemption — changing an affiliate's
  rate never rewrites an old sale. (`ensureCouponSchema` also adds that column: the checkout
  INSERT names it and a missing column would LOSE THE ORDER.)
- **Base** = `subtotal − vendor_subtotal − discount` (goods, pre-tax, no delivery, no seller
  lines). **Payable only when the order is `delivered` and `AFFILIATE_HOLD_DAYS` (14, the
  returns policy's change-of-mind window) have passed since `delivered_at`.**
  `updateOrderStatus` now stamps `delivered_at` (first time only) because a pickup marked
  delivered from the board never had one and its commission could not mature.
- **Void, never paid:** cancelled/refunded orders, and any order placed with the affiliate's own
  email or payout email (`own`).
- **Balance = payable − paid and CAN GO NEGATIVE** (a refund after a payout). It is shown, and
  nets off the next payment. `recordPayout` records an e-transfer a person has ALREADY sent —
  it moves no money — capped at the balance, under an advisory lock, and a repeated reference
  is refused.
- **An automatic promotion that beats the code does not cut the affiliate out**: checkout keeps
  the code as a second, zero-discount redemption (`attributeTo`).
- **Link tracking is browser-local**: `/?ref=CODE` is kept 30 days in localStorage (`bb_ref`)
  and `CheckoutClient` tries it once as a typed code. A code that does not hold is dropped
  silently. There is NO click tracking and no cookie.
- **THE AGREEMENT IS ACCEPTED BY SCROLLING TO THE END AND PRESSING ACCEPT** (owner, 2026-10-27: no separate
  forms, no signing). `lib/affiliate-terms.js` is the one text (`AFFILIATE_TERMS`, `AFFILIATE_TERMS_VERSION`),
  rendered in a scroll box by `components/AffiliateApply.jsx`; the Accept button stays disabled until the box
  has been scrolled to the bottom. That is a UI guard, not proof of reading. What is recorded is the VERSION
  shown (`affiliates.terms_version`) and the time (`terms_accepted_at`); `applyAsAffiliate` refuses a missing or
  stale version, so a page left open across a change must be reloaded. **Changing the wording means a new
  version AND a new pinned hash in `test/affiliate-terms.test.mjs`** — the test fails otherwise, which is what
  keeps "what did they accept" answerable. The figures in the text come from `lib/commission-rules.js`. The
  longer Word-style agreement in Drive (Agreements folder) is the reference copy; the web text is the binding one.
- **THE SAME AGREEMENT FORMAT FOR AFFILIATES, MEMBERS AND SELLERS (owner, 2026-10-27: "as effortless as possible").**
  `components/AgreementScroll.jsx` is the one component: the agreement in a scroll box, Accept dead until the end is
  reached, and the parent sends the VERSION it showed. Sections use the marketplace-policy format
  (`{ h, body: [string | {p, lead?, list?} | {list} | {steps} | {table}] }`), so a seller's policies render in it unchanged.
  - **Affiliates:** `lib/affiliate-terms.js`, version recorded in `affiliates.terms_version`.
  - **Members:** `lib/member-terms.js` (MEMBER_TERMS, version-pinned by `test/member-terms.test.mjs`), shown in
    `app/account/MemberRequest.jsx`; `/api/account/membership` refuses a missing or stale version;
    `users.member_terms_version/_accepted_at` (migration 0041, and `requestMembership` adds the columns itself if the
    migration has not been run). Members approved before this have NULLs and are NOT asked retroactively.
    **The member text is a first draft of terms nobody had written down; it promises no discount figure** (a test
    fails if a percentage appears) because the price is whatever `lib/pricing.js` says.
  - **Sellers:** the application form (`/marketplace/sell`) shows EVERY required published marketplace policy in one
    scroll box and sends `acceptedPolicies`; `submitPublicApplication` refuses anything but the current versions and
    records them in `policy_acceptances` against the vendor row the application creates (`accepted_by` = the applicant's
    email, `at: 'application'` in the event), so approved sellers are not asked again. `/vendor/policies` uses the same
    box for any policy that changes later. This replaced the old tick-box that linked to the policies page.
- **An affiliate sees no customer detail** — date, product titles, goods, commission, status.
  An affiliate's identity is the signed-in account's email; ids/emails are never read from a
  request. They are independent contractors: don't give them hours, targets or training.
- **Emails** (`lib/affiliate-mail.js`, transactional, awaited, never throw): the office on a new
  application; the affiliate on approval (ONCE — only when they move into `approved`, so editing a rate
  does not resend) and when a payout is recorded (to their PAYOUT address). A mail failure never undoes
  the approval or the payment.
- **Visits** (`affiliate_clicks`, migration 0038): `RefCapture` pings `/api/affiliate/click` once a day per
  code per browser with a random id kept in localStorage — no IP, no shared cookie. One row per
  affiliate+visitor+day (UNIQUE), bots ignored, 300/hour/code cap, approved codes only. "Visitors" is a
  distinct count; it is NOT a conversion rate (typed-code sales have no visit).
- **THE PAYOUT RUN PROPOSES; A PERSON SENDS THE MONEY.** `payoutRun()` = balance ≥ $50 with a payout
  address; `/api/cron/affiliate-payouts` (Mondays 13:00 UTC, heartbeat + `EXPECTED`) emails the office
  the list only when somebody is owed; the admin page offers a CSV and **Record all as sent**, which
  records each row with reference `RUN-<date>-<id>` (a second press records nothing). There is NO bank
  payment rail in this system, so the e-transfers themselves are sent from the bank by hand. Wiring a
  real payments API would be a separate, deliberate change.
- **Not built:** commission on phone/walk-in/invoice sales (they carry no code), and a one-time prompt
  for existing customers. Commission is a % of the PRICE, not of profit, so on a thin-margin unit it can
  exceed what the sale made — watch it.

### Flat affiliate tiers are the standard pay (2026-12-10)
**$25 on a purchase under $1,000, $50 from $1,000 to under $2,000, $100 at $2,000 or more** (goods, same base as the old %).
This replaced 5% on `/affiliate`, in the agreement and as the default at approval (screen and Manager). A percentage is still
selectable per affiliate, and anyone approved on one keeps it. `flat_small`/`flat_mid`/`flat_big` (migrations 0138, 0139) on
`affiliates`, `coupons` and, snapshotted per sale, `coupon_redemptions`; NULL big = percentage. `affiliatePay` /
`earnsCommission` in `lib/commission-rules.js` are the one definition.

## Daily P&L, the cost list, and everyone's clock (added 2026-10-08)
`lib/daily-pnl.js`, `lib/daily-cost-math.js` (no imports), `lib/team-clock.js`,
migration 0018 (`employees`, `staff_shifts`, `recurring_costs`), pages
`/admin/daily-pnl`, `/admin/costs`, `/admin/team-clock` (ADMIN) and `/clock`
(any employee). Linked from the Reports hub and the nav.

- **Did we make or lose money today** = product profit (unit lines, price - cost,
  less coupons and credit lines) + delivery income, less delivery costs, staff
  wages and overhead. The delivery lines are `profitReport()`'s own buckets, so
  this page agrees to the cent with the dispatch Profit tab.
- **The `expenses` ledger (bank/QuickBooks) is DELIBERATELY NOT read.** It holds
  the same rent and hydro the cost list does; using both counts every bill
  twice. The cost list is the day-by-day view, the P&L report stays the accountant's.
- **A bill is spread over the period it covers** (`dailyShare`): monthly / days in
  that month, quarterly / days in that quarter, annual / 365 or 366, so a month's
  days add back to exactly the bill. Amounts are PRE-TAX. Do not put wages, truck
  day rates or fuel in the cost list - they are already counted from clock-ins and dispatch.
- **Everyone who is not driving clocks in at `/clock`.** `employees` is a grant by
  email (like `dispatch_access`): they sign up with that address, any order.
  Drivers keep `driver_shifts`; adding a driver as an employee as well counts
  their hours twice. `staff_shifts.rate` is SNAPSHOTTED at clock-in, so a raise
  never rewrites last month. One open shift per person is a partial unique index.
- **Unclosed, over-long (`MAX_SHIFT_HOURS`) and rate-less shifts are left out of
  the money and NAMED in the page's warnings**, never estimated - same rule as
  `profitReport`. An office "Fix times" on Team clock repairs a forgotten clock-out.
- **Not built:** an xlsx/Sheet export of the daily table, service-line revenue
  (haul-aways etc.) in the daily income, and a clock-out reminder text for staff.
### The Daily and Weekly report emails (added 2026-10-26)
`lib/pnl-email.js`, `/api/cron/daily-report` (02:00 UTC, i.e. 9-10pm Toronto) and `/api/cron/weekly-report`
(Sunday 9-10pm Toronto = Monday 02:00 UTC; covers the Mon-Sun week ending that night). They mail `SERVICE_EMAIL` the Daily P&L table from
`dailyPnl()` itself, so the email, the page and the dispatch Profit tab cannot disagree. Net is shown after
overhead (the page's number) AND before it. Both crons are in `EXPECTED`; `?dry=1` builds without sending.
- **Service calls and pickups** (owner, 2026-10-26): in-house = $0; an external one counts only if a charge is
  typed on it. `JOB_REVENUE` in `lib/dispatch-money.js` never applies the order fee to them and they are never
  "unpriced" (nothing to chase). They still cost
  driver time. Client invoicing (`invoiceClientJobs`) reads `charge_amount` separately and is unchanged.

## The marketplace (started 2026-10-08)
Plan and every owner decision: `docs/marketplace/PLAN.md` (read §2 first — it overrides the rest).
Built so far (Phase 1, slices 1–9): `db/migrations/0016_marketplace_foundation` (vendors, strikes,
commission), `0017_marketplace_listings` (listings, photos, events) and `0018_marketplace_payouts` (bank
accounts, ledger, payouts); `lib/marketplace-rules.js` (clocks, strikes, commission, payout maths, in
INTEGER CENTS), `lib/listing-rules.js` (what a listing must contain; shared with the browser),
`lib/image-checks.js` (photo pipeline, `sharp`), `lib/vendors.js`, `lib/marketplace-listings.js`,
`lib/vendor-session.js`; APIs `app/api/vendor/*` and `app/api/admin/marketplace/*`; tests
`test/marketplace*.test.mjs`. **No screens yet and nothing on the storefront** — a `live` listing is
not shown anywhere until the storefront slice.

- **A vendor-facing caller learns its vendor from the session** (`vendorAccess(email)`), never from
  a request parameter. Vendor access is DATABASE-backed (`vendor_users`) and a vendor is on no staff
  list. Never put one in `SALES_EMAILS`.
- **Vendor listings must NOT live in `products`**: `upsertProducts` rewrites every column and
  deactivates anything absent from the tracker import, so they would be delisted on the next sync.
- **Strikes never expire on a timer.** They come off only by a management revision (`reviseStrike`,
  reason required, row kept). Revising does NOT reinstate a restricted vendor — `reinstateVendor` is
  a separate decision. `strikesAwaitingReview` is the 90-day review queue.
- **Clocks start at payment confirmation** (we confirm the e-transfer; the vendor is told only then):
  24h accept, 72h ready, calendar hours, off server timestamps only.
- **Commission is a rate with a start date** (10% default is code, not a seeded row — a migration that
  seeds data makes a fresh database non-empty and breaks the backup restore tests).
- **Photos are decoded and RE-ENCODED, never stored as uploaded** (EXIF/GPS gone). Vendors upload
  files; the server never fetches a vendor-supplied URL. The rating plate is private `evidence`, never
  public. A picture matching another vendor's is flagged for staff, not told to the vendor.
- **The serial number is guarded by a partial UNIQUE index** across all vendors while a unit is in
  review/for sale; a duplicate is refused without saying who holds it.
- **A live listing can only have its price lowered**; any other change goes pause → reopen → review.
- **Condition is the existing four labels** (`INTAKE_CONDITIONS`). "Used" is refused — a pre-owned unit
  is Refurbished, and the warranty column's CHECK refuses under 12 months.
- **sharp's `.stats()` reads the INPUT, not the pipeline** — measure filtered pixels yourself (that
  bug made every photo look sharp). Don't run `next build` with a symlinked `node_modules` under
  Turbopack; `next build --webpack` works.
- **Bank details are encrypted and the owner alone can change them** (`lib/secret-box.js`,
  `lib/vendor-bank.js`, env `BANK_ENCRYPTION_KEY` — unset means nothing can be saved, on purpose, and
  the key must NOT be changed once accounts exist). The ciphertext is bound to the vendor id, so
  swapping blobs between rows will not decrypt. A vendor can only ever read the last four digits; the
  full number leaves the database only in `payoutFile`, one logged reveal per row. An admin verifies an
  account and attests the name matches; replacing an account in use starts a 5-day cooling-off during
  which the OLD account keeps being paid.
- **A vendor's balance is never stored** — it is `SUM(vendor_ledger.amount_cents)`, and the table is
  append-only (a trigger refuses UPDATE/DELETE; a CHECK keeps each kind on its side of zero). An
  order's settlement is a set of keyed rows (`recordOrderSettlement`), idempotent per order; all of
  them share one `available_at` = delivery + the tier's hold. Nothing calls it yet — the checkout
  slice will.
- **Payouts: proposed → approved (admin) → paid.** The ledger debit is written at approval inside a
  transaction that re-checks the balance, so a refund landing in between cancels the proposal rather
  than overpaying. Eligibility FAILS CLOSED. The weekly run reports every vendor it skipped and why.
  At/above $2,000 the approver must not be the proposer (the system's own proposals don't count).
- **A `Date` is not a date string**: `String(new Date())` is "Sat Oct 03 …". Use `toISOString()`.
  (This bit `commissionBpsFor` again in the ledger; see the CRM and purchase-order landmines.)
- Migrations `0016` and `0017` each exist twice on main (`cart_sessions` / `user_identities` merged
  alongside the marketplace ones). The runner keys on the full filename so it works; pick the next
  free number when adding one.
- **The screens (slice 4).** Vendor portal at `/vendor` (home with standing + strike meter + balances,
- **The DAILY report waits for the clocks (owner, 2026-11-17: "otherwise these reports are BS").** `/api/cron/daily-report` now fires at :01/:15/:30/:45 from 01:00-05:59 UTC
  and `sendDailyReportWhenReady` (lib/pnl-email.js) decides in Toronto time: from 9pm it sends the first time nobody is clocked in (`staff_shifts` AND `driver_shifts`
  both checked); if anyone is STILL clocked in at midnight it sends at 12:01am for the day just ended, costing each open shift as ending at midnight (`asOf` on
  `dailyPnl` / `profitReport` / `staffLabourByDay`; nothing is written to the shift, it is costed properly when they clock out). Once per day, claimed in the
  `daily_report_sent` setting. **Weekly, monthly and quarterly reports (2026-11-17, owner: "do the same")** use the same wait/force rule through `sendReportWhenReady({ kind })`: the same cron schedule runs every night and each skips unless `reportDay` is the last day of its period (Sunday / month end / Mar-Jun-Sep-Dec end), once per period via `<kind>_report_sent`. Routes `/api/cron/{weekly,monthly,quarterly}-report`, all in `EXPECTED`. Monthly and quarterly tables fold days into Monday-Sunday weeks.
  listings and the listing editor with photo upload, payouts with the bank form, performance with the
  rules); public application at `/marketplace/sell`; staff/admin at `/admin/marketplace` (Applications,
  Listings to review, Vendors; and for admins only Bank accounts, Payouts, Strike review — those tabs'
  data is not even sent to a staff browser). Vendor pages gate with `lib/vendor-page.js` `vendorGate`
  and take the vendor id from the SESSION; another vendor's listing id is a plain 404. Onboarding
  (approve/reject, a staff-role login) is staff; the OWNER login, tiers, strikes, commission, balances
  and bank are admin. A vendor signs up at /signup with the email that was approved.
- Order countdowns and the order scorecard are NOT on the dashboard yet — they need the checkout slice;
  the home page says so rather than showing invented zeros.
- **Vendor units on the storefront (slice 5), behind two flags, both OFF.** `MARKETPLACE_STOREFRONT=1`
  makes them visible; `MARKETPLACE_ORDERING=1` is reserved for the checkout slice (until then a visible
  unit shows "Ordering opens soon" — the cart and checkout cannot buy one). They are read by
  `lib/marketplace-storefront.js` and merged by `lib/inventory.js` **only when the caller passes
  `{ marketplace: true }`** — the shop, home page and product page do; the Meta/Google feeds, sitemap,
  Sarah, the voice agent, the invoice/quote/order pickers, analytics and checkout do NOT, on purpose:
  a vendor unit appearing in any of those by accident would be advertised, quoted or sold as ours.
  Never make it the default. Only `live` units from an `approved` vendor appear; a restricted vendor's
  units come off the shelf. `decorate()` returns a vendor unit at the vendor's price — no clearance, no
  member tier, no promo (a cost of 0 would otherwise read as "floors nothing" and sell it at 55% of
  retail). Grouping is WITHIN a vendor (`modelKey` includes the vendor id). Copy is the seller's
  (`marketplaceConditionCopy`): the shop's `conditionCopy` says "our technicians tested it", which is
  false for a vendor's unit. Photos are served by `/api/mp-photo/<id>` — a public photo of a live
  listing only, never the rating plate.
- **The checkout split (slice 6), behind a DOUBLE interlock.** Ordering needs BOTH
  `MARKETPLACE_ORDERING=1` and `MARKETPLACE_BOOKS_READY=1` (`orderingOn()`). The books are now built (slice 7,
  below); the second switch means **your accountant has confirmed the HST treatment** the code implements.
  The mechanics:
  one customer order and one web invoice as always; `vendor_orders` (migration 0019, one per vendor+lane) is the
  vendor's part. Created INSIDE the checkout transaction (`createVendorOrdersTx`, which re-verifies every unit is
  still live). **The vendor hears nothing, and no clock runs, until `updateOrderStatus(id,'confirmed')`** — that
  is when we confirm the e-transfer (`onOrderStatus` -> `confirmVendorOrders`): 24h to accept, 72h in total to be
  ready, units marked `sold`. Lanes A/B must choose insurance at accept (no default). A seller's cancellation is
  a refund (through the invoice refund path) plus a strike, every time. `sweepVendorOrders` (cron, every 30 min)
  lapses/strikes/reminds idempotently. Delivery: the order going `delivered` settles Lane A/B to the vendor's
  ledger; Lane C is settled by STAFF once the carrier confirms. Delivery fee is per SHIPMENT (everything we move
  is one; each self-shipping seller another), and Lane B/C units are not warehouse pickups. Promo codes and
  automatic promotions never touch a seller's unit. `markUnitsSold`/`reverseTrackerSale` skip `MP-` SKUs so they
  never reach the tracker. The delivery-service rates (`delivery_service_rates`) are UNSET until an admin sets
  them on Admin -> Marketplace -> Orders; unset means $0. Insurance premium (1.5%) is a placeholder until the
  broker confirms our cover reaches vendors' goods.
- **THE BOOKS (slice 7, migration 0020): a seller's sale is not our revenue.** The seller is the seller of
  record; we are the agent. The customer's order and invoice carry the seller's items, but
  `orders.vendor_subtotal` (their item prices + the delivery fee a self-shipping seller keeps most of) and
  `orders.vendor_hst` (the HST on those) remember how much of it is theirs, and EVERY revenue figure subtracts
  them: the analytics dashboards, the HST remittance, the P&L (`lib/pnl.js`), the weekly report, the daily P&L,
  the records pack (`lib/books.js`). A seller's order lines are also left out of units sold, category revenue and
  cost of goods (`oi.vendor_id IS NULL`). **What IS revenue is commission + delivery-service fee + insurance
  premium, recognised when the sale settles (delivery)** — `lib/marketplace-revenue.js` reads it from
  `vendor_ledger` and the P&L/dashboards show it on its own line, with GMV (the sellers' sales) shown separately
  so nobody mistakes it for revenue. The general ledger (`lib/ledger.js`): the invoice credits Sales/HST only for
  OUR part and **2160 "Owed to marketplace vendors"** for the rest (carved out from `vendor_orders`, read in its
  own section so a missing table can't take the invoices out); settlement draws 2160 down into **4300 commission /
  4310 fees / 2000 HST**; a refund whose reason is `VENDOR_REFUND_REASON` ("Seller could not fulfil") draws 2160
  down, not Sales; a paid payout is Dr 2160 / Cr 1000; a cancelled seller's delivery share becomes ours.
  **Invariant (tested): 2160 = every seller's ledger balance + their warranty reserve.** Not journalled yet: the
  `refund`/`guarantee_claim`/`chargeback`/`adjustment` ledger kinds (nothing creates them from a screen).
  Seller ledger kinds `hst_on_sale` (+, passed to the seller) and `hst_on_fees` (−, 13% of commission +
  delivery service; insurance treated as exempt). **Only HST-registered sellers are orderable** (a small supplier
  has no HST to remit). `trialBalance(asAt)` is EXCLUSIVE of `asAt`.
- **The written policies (slice 8): `lib/marketplace-policies.js`.** Twelve documents (Seller Code of Conduct,
  Prohibited Items, Listing & Photo Standards, Condition Grading, Fulfilment & Delivery, Returns/Warranty/Guarantee,
  Fees & Payouts, Enforcement & Appeals; and the Vendor Agreement, IP/Takedown, Buyer Protection and Marketplace
  Terms) served at `/marketplace/policies[/slug]`. **Every number in them is imported from the code that enforces
  it** (the 24/72 hours, three strikes, 10%, hold days, photo counts…), so a policy can't say one thing while the
  system does another — `test/marketplace-policies.test.mjs` pins it. **If you change a rule, change it where it is
  enforced and the pages follow; if you write a sentence that promises a feature, check it exists** (the test greps
  for phrases we removed because they promised unbuilt things). Each document is `published` or `draft`: the four
  legal/customer-facing ones are DRAFTS pending a lawyer/the owner (banner, noindex, not required of anyone).
  Publishing a draft or bumping `version` asks every seller to accept it again. **Acceptance** (`policy_acceptances`,
  migration 0021, `lib/policy-acceptance.js`): the account OWNER accepts the current version of every published
  `acceptRequired` document; the versions shown travel with the click so a changed policy is refused, not silently
  accepted; until then `createDraft` and `submitListing` refuse — but nothing about an order already paid for
  ever checks it. The Vendor Agreement is a skeleton with `[Lawyer: …]` placeholders; it needs a real lawyer.
- **The seller guides (slice 9): `lib/marketplace-guides.js`** — Getting Started, Photo Shot Guide, Packing &
  Handover Checklist (printable: `.doc-print` hides the site chrome in print), at `/marketplace/guides`. They are
  HOW-TOs, not rules: they never add a rule, and any deadline/limit/fee/count in them is imported from the code
  that enforces it (same discipline as the policies; `test/marketplace-guides.test.mjs` pins it and greps for
  phrases that once promised unbuilt things — e.g. a driver-phone SIGNATURE at handover is NOT built; the crew
  checks the unit and photographs it). `components/DocBody.jsx` renders both policies and guides. The vendor home
  shows **live onboarding progress** (`lib/onboarding.js`): policies accepted → bank VERIFIED (submitted isn't
  enough) → first listing → submitted → on sale → first order delivered → first payout, all computed from what is
  on record, never a tick box. **Known gap:** a Lane B order does not yet create a dispatch pickup job — staff
  schedule the collection by hand (the policies say "our crew collects it", which is true only once somebody
  books the stop). **Test gotcha:** a test that installs a database with `__useTestDatabase` MUST release it
  (`done()` / `__useTestDatabase(null)`) — `test/partial.test.mjs` depends on there being none, and a leak makes it
  fail three tests in a different file.
- **Bulk upload of listings (`lib/listing-bulk.js`, no migration).** "Bulk upload" on `/vendor/listings` ->
  `/vendor/listings/bulk`; `GET .../bulk/template` (CSV, every column + a worked example row), `POST .../bulk/preview`
  (CSV / .xlsx file or pasted text; WRITES NOTHING), `POST .../bulk/confirm`. Cap `BULK_MAX_ROWS` = 100 per upload.
  - **No second rulebook.** Every row goes through `normalizeFields` / `validateForSubmit` / `tierProblem` — the single
    path's own functions — minus the `photos` problems (photos cannot ride a spreadsheet; a draft with none still cannot be
    submitted). Add a field to a listing -> add it to `BULK_COLUMNS` too, or the sheet cannot set it.
  - **Confirm creates DRAFTS only, per row, not all-or-nothing**, and reports created / already-created / failed-with-reasons.
    A row with any problem is skipped, not half-imported. The server re-parses and re-checks everything at confirm; the
    browser sends the TEXT back (an .xlsx is turned into tab text at preview), never parsed rows.
  - **Token = sha256(vendor id + every row's normalised input).** A confirm whose file differs from the previewed one, or
    belongs to another vendor, is refused. **Replay safety is a `bulk_row` event** (`{batch,row}` in `listing_events`) checked
    inside `createDraft`'s SKU lock (`{ bulk }` option) — no new table. Rows an earlier confirm made are reported as
    "already created" and are NOT re-checked, or their own serials would read as clashes with themselves.
  - **Serials:** duplicates inside the file name the other row; against another vendor only an in-review/for-sale listing
    counts (their drafts do not) and the message never says who; against the vendor's OWN non-closed listings the message
    names their own SKU. A re-upload after fixing a failed row therefore does not duplicate the good ones.
  - **Parser:** `parseGrid` is a whole-text state machine (quoted line breaks work) with the stop importer's quote-only-
    at-field-start rule (`36"`), delimiter sniffing and Excel error blanking (`sniffDelimiter` / `cell` are now exported
    from `lib/stop-import.js`). Leading `= + @` on text cells is stripped with a warning (CSV injection). The template's
    example row carries `EXAMPLE_SERIAL` and is blocked until deleted, so uploading the blank template creates nothing.
  - Not verified: two simultaneous confirms of one batch — PGlite is one connection, so the advisory lock is untestable;
    the per-row marker plus the SKU unique index mean the worst case is a failed row, never a duplicate.
- **Test gotcha:** the checkout route's runtime-DDL helpers (`ensureAttributionColumns` etc.) memoise "done" in
  module scope, so a second FRESH test database never gets their columns. Every test file that drives the real
  route uses `test/shared-checkout-db.mjs` (one database, re-installed on each call).
- **Seller legitimacy gate (added 2026-10-26, migration 0042, `lib/business-ids.js`, `recordIdentityCheck` / `decideApplication` in `lib/vendors.js`).**
  Business Number AND HST number are mandatory on `/marketplace/sell` (browser + `submitPublicApplication`). They must be well-formed
  (9-digit BN with Luhn check digit; HST = BN + `RT` + 4 digits), the HST must be the BN's own, and neither may sit on another
  non-rejected vendor. **Approval is refused until a person has looked the HST account up in the CRA GST/HST registry and recorded
  the registry's name (must match the legal/trading name) and that it is active** — the format checks prove coherence, only the
  registry proves existence, and there is no automatic CRA lookup (the CRA web service needs enrolment). Small-supplier (no HST)
  sellers are no longer accepted. Tests that are about something else approve via `test/approved-vendor.mjs`.
- Card payments stay OFF; vendors are paid by direct deposit/wire from a ledger, 2% held 12 months.
- **Warranty claims and seller deductions (`lib/warranty-claims.js`, migration 0025).** The customer contacts
  US; staff open a claim on a DELIVERED vendor order inside its 12 months (Admin > Marketplace > Claims). The
  seller has `CLAIM_RESPOND_HOURS` (48) to respond and `CLAIM_RESOLVE_DAYS` (7) to resolve, on their Claims page.
  Photos (migration 0026): staff attach the fault, the seller attaches the repair; each side sees all of a
  claim's photos, max 12, private Blob store, re-encoded (no EXIF/GPS) through `processListingImage(…,
  { lenient: true })` — a customer's phone picture of a fault is accepted small or soft, with a warning.
  - **No customer contact is stored on a claim**, so a seller can never be shown it; internal notes are
    flagged and never sent to the seller. Every seller call takes the vendor id from the session.
  - **ONE strike per claim, whichever deadline is missed first** (`warranty_response`). The sweep marks the row
    (`strike_pending_at`) BEFORE issuing the strike, so overlapping sweeps cannot both strike, and a strike
    that fails to issue clears the mark. Runs inside the half-hourly `sweepVendorOrders` (result under
    `claims`), which now also calls `releaseWarrantyReserves` with `openClaimRefs()` as `blocked` — until this,
    nothing in production released a reserve at all.
  - **Seller "refund" means "we refund, and I accept the charge"**: their deadline is met (`vendor_done_at`) but
    the claim stays `awaiting_refund` until staff act. Money out is ADMIN only (`chargeClaim`, and the cost
    figures are stripped from the staff browser by `claimsForViewer`).
  - **The reserve pays first, per ORDER** (`deduct` with `drawReserve`): a `warranty_release` of exactly what is
    drawn, then the full deduction; one transaction, idempotent by key. `releaseWarrantyReserves` now releases
    what REMAINS (hold less releases) — a partial draw must not be released again. A claim bigger than reserve
    + balance leaves the balance negative: a debt, which payout eligibility will not pay out.
  - **Journal (`lib/ledger.js` 5g) — cash or not decides the other side:** refund / guarantee_claim (we paid a
    customer) = Dr 2160 / Cr 1000; chargeback and adjustment (between us and the seller) = 2160 against new
    income account 4320, never cash. A refund recorded `booked-elsewhere` (already through the invoice refund
    path, which debits 2160 itself) reduces the seller's ledger but is not journalled again. The reserve draw
    is not journalled (2160 is balance + reserve). Amounts are gross; whose HST that is stays with the seller.
    **Ask the accountant to confirm 4320 and the gross treatment.** The 2160 == ledger invariant is tested with
    every kind in `test/marketplace-books.test.mjs`.
  - Admin > Marketplace > Vendors > a vendor has a "Take money off this seller" form (`/api/admin/marketplace/ledger`,
    admin only): fixed reasons, an adjustment needs a written reason, and the form's key makes a double click
    record once.
- **Lane B collection is a dispatch job, booked automatically (`lib/vendor-pickup.js`, migration 0024).** The
  moment the vendor marks a Lane B order READY, `ensurePickupJob` creates ONE `type='pickup'` job: the vendor's
  dock (listing pickup address; vendor name/contact as the pickup company/person) to our warehouse
  (`PICKUP_ADDRESS`), dated today or tomorrow after 14:00 Toronto, landing in To assign. It is a **two-leg**
  model on purpose (collect, then the ordinary customer delivery from the warehouse): it works with the delivery
  job the pull already makes and lets the crew inspect before a day is promised. **Open owner question:**
  collecting and delivering in one trip when the order is only that unit.
  - **`jobs.vendor_order_id`, NEVER `jobs.order_id`.** order_id would make the board think the customer's order
    is already on it, and completing the collection would run `markOrderDeliveredForJob` on the CUSTOMER'S
    order. A partial unique index (one live job per vendor order) is the idempotency; `createJob` takes the
    column in its INSERT so a lost race rolls back instead of leaving an orphan job.
  - **The job carries model, serial, size class/staffing, handover notes and packing expectations in its notes
    and item line, and nothing of the customer** (no name, phone, email, address). The serial is private: it
    is on staff/driver surfaces only; the vendor's order shape and the vendor portal never include it.
  - **Completing the stop sets `vendor_orders.collected_at` and nothing else.** `ready_by` / `ready_strike_id`
    are judged on the vendor marking ready, never on our crew arriving; the vendor order stays `ready` until
    the customer delivery settles it. Hooked from `setJobStatus`, `completeJob` and `setJobTimes` via
    `pickupHook` (lazy import; a marketplace hiccup never fails a stop).
  - **Not as described:** the driver's reasons for a collection include "Unit does not match the listing"
    (fail reason `not_as_described`). That records `mismatch_*` on the vendor order and emails the office; it
    does NOT strike. An ADMIN decides on Admin > Marketplace > Orders (`resolveMismatch`): strike only, strike
    + cancel + refund, or dismiss (crew was wrong; reopen/rebook from the board). Decided once, strike once.
  - **Cancelled paths:** vendor cancel/lapse (`afterCancel`) and a cancelled customer order
    (`onOrderStatus`) cancel an uncollected pickup job. Lanes A and C never create one. Staff can book (or
    rebook) from the Orders tab (`book_pickup`, staff). The delivery job made by the pull says "NOT YET
    COLLECTED FROM THE SELLER" while a collection is outstanding.
  - `npm test -- <word>` now runs only the test files whose name contains the word.
- **Vendor team roles and two-factor sign-in (migration 0034, `lib/vendor-permissions.js`, `lib/vendor-session.js`,
  `lib/vendor-mfa.js`, `lib/vendor-mfa-marker.js`, `lib/totp.js`, `lib/vendor-team.js`; pages `/vendor/team`,
  `/vendor/security`, `/vendor/mfa`).**
  - **ONE permission table, ONE gate.** Roles: owner, manager, listings, fulfilment, viewer (the old `staff` is
    `manager`; the word is still accepted). `can(role, action)` in `lib/vendor-permissions.js` (no imports) is the
    only table; `requireVendor('<action>')` / `checkVendor` in `lib/vendor-session.js` is the only door, and pages use
    `vendorGate(next, '<action>')`. **An action is required: calling the gate with none REFUSES**, and an action
    nobody lists is allowed to nobody. `test/vendor-mfa-team.test.mjs` scans every `app/api/vendor/**/route.js`
    handler and every `app/vendor/**/page.jsx`, fails on one that names no valid action, and calls every handler
    as every role. **A new vendor route or page must name its action (add it to ACTIONS first).** Only owners see
    money, bank, team and accept policies; hidden nav is a courtesy, never the permission.
  - **Team = `vendor_users`, by email, owner-managed** (revoke keeps the row; partial unique index; the LAST owner
    cannot be removed or demoted, checked under a lock on the vendor row). Team members are never on a staff list.
    Inviting, changing a role and removing need **step-up** (below), so a stolen owner session cannot seat itself.
  - **TOTP (RFC 6238) in `node:crypto`**, vectors in the test. Secret encrypted with `secret-box` and the user id as
    AAD (no `BANK_ENCRYPTION_KEY` = nobody can enrol, and then the "must enrol" rule is NOT enforced, because it
    cannot be met). A code works once (`vendor_mfa.last_step`, one conditional UPDATE), window +-1 step. Recovery
    codes: 10, single use, salted SHA-256, shown once. Attempts are counted in Postgres: 5 wrong in a row locks for
    1 minute, doubling to an hour; attempts made while locked are refused and NOT recorded. Enrolment is
    confirmed by a first code; an enrolled user cannot re-enrol (admin reset is the way back).
  - **The second factor guards the vendor portal only.** After the normal session, vendor surfaces need a signed
    httpOnly `bb_vmfa` cookie bound to the user and their `token_version` (key derived from AUTH_SECRET, 12 h).
    Customers, staff and drivers sign in as before. An ENROLLED user (any role) needs the cookie; an OWNER who is not
    enrolled has 14 days from the grant (`mfa_grace_until`), then is sent to `/vendor/security` until enrolled.
    **Step-up:** `bank.edit` and `team.manage` need enrolment outright and a code typed within 10 minutes.
    The marker fails CLOSED on any database error (unlike `bb_session`'s own token_version check).
  - **Admin reset** (Admin > Marketplace > Vendors > a vendor > Reset 2FA; ADMIN only, reason required): wipes the
    factor, bumps `token_version`, writes `vendor_events` and `audit_log`. Staff cannot.
  - Not covered: an invitation email (the owner tells them), enforcement of MFA for non-owner roles (optional for
    them), and the CSRF posture is just `SameSite=Lax` on a JSON-only API.

- **Seller messaging (`lib/vendor-messages.js`, `lib/contact-guard.js`, migration 0033).** Threads belong to ONE vendor
  and may be tied to one of THAT vendor's orders, listings or warranty claims (each id is validated against the
  thread's vendor). Seller: `/vendor/messages` (inbox, thread, new message; nav item + unread on the home page),
  `/api/vendor/messages`, vendor id from `requireVendor()` only, another seller's thread is a 404. Staff: the
  **Messages** tab on `/admin/marketplace`, `/api/admin/marketplace/messages`, **STAFF-level** (dealing with a seller,
  not the books).
  - **Append-only**: a trigger refuses UPDATE/DELETE on `vendor_messages`; a correction is a new message. Author is the
    session's email, name snapshotted, never from the body.
  - **Internal staff notes** are rows with `internal = true` (CHECK: staff side only). Every seller-side query filters them
    out IN SQL, they never move unread state or "who spoke last", and they email nobody. A staff member's email address
    is not shown to the seller either. Do not add a seller query without `NOT internal`.
  - **No customer contact to a seller**: a tie-in shows only order number / listing sku / claim, nothing about the
    customer. A seller-VISIBLE staff message matching an email/phone pattern is refused (409 `needsConfirm`) until the
    sender confirms (`confirmContact`); the composer warns first using the same `contactDetailsIn`. Internal notes are exempt.
  - **Read state is a per-side marker on the thread** (`vendor_read_at` / `staff_read_at`, one per side not per user);
    writing a message counts as having read. Awaiting-us / awaiting-seller come from `last_public_side`.
  - **Email**: best-effort, awaited, one per side per thread per 15 minutes (conditional UPDATE claims the slot; a failed
    send hands it back). `sendEmail` RETURNS failure, so the result is checked. The email never carries the message text.
  - **Limits** counted from rows under a per-vendor advisory lock: 20 messages/hour, 10 new threads/day, 4000 characters.
    A reply from either side reopens a closed thread. **Text only: no attachments in this slice.**
  - Thread open/close/reopen go to `vendor_events` via `logVendorEvent`.

- **Lane B collection fee is zone x size (`lib/pickup-zones.js`, migration 0032).** Zones are the customer shipping
  policy's bands from Pickering (0-50 / 51-100 / 101-150 km; beyond that we do not collect, so no Lane B). The distance
  is on the LISTING (`pickup_km`), looked up by `lib/pickup-distance.js` (Google Routes, needs a SERVER key
  `GOOGLE_MAPS_SERVER_KEY`, NOT the browser one) when staff open the listing, or typed by staff; **approving a Lane B
  listing needs a distance in range**, and editing the pickup address clears it. The fee is copied onto the vendor order
  at accept with an itemised `delivery_service_detail`. Cells with no saved row use a STARTER schedule (the customer zone
  fee x 0.75 / 1 / 1.5) that the admin screen labels as a guess until each cell is confirmed. Lane A keeps the flat
  per-size handling rate. A pre-existing listing with no distance is charged zone 1 and flagged, never struck.
- **Dashboard countdowns and the order scorecard** (`components/VendorCountdowns.jsx`, `lib/vendor-scorecard.js`):
  rolling 90 days, judged on server timestamps; a rate is null (shown as a dash) with nothing to measure.
- **A refund of a seller's unit must be booked the seller's way** (`lib/seller-refund-guard.js`, called from
  `refundInvoice` / `refundInvoiceItems` / `refundInvoiceAmount`). The ledger credits Sales/HST only with OUR part of such
  an invoice, so an ordinary refund would debit Sales for money never credited and leave 2160 owing the seller. Seller lines
  refund under the reason `Seller could not fulfil` and only seller lines together; whole-invoice and money-only refunds are
  refused while a live seller order is on the invoice. The seller's share is then taken off them with the 'Take money off
  this seller' form. Invoice EDITS (`updateInvoice`) on an invoice carrying a seller's unit are NOT guarded yet.
- **Collect AND deliver in one trip is the dispatcher's choice** (`combineTrip`, Orders tab "One trip"): the customer's
  delivery stop becomes a transfer from the seller's dock and carries `vendor_order_id`, so finishing it marks the unit
  collected. The separate collection job is cancelled. Two legs stays the default.
- **Payments in** (`lib/deposit-match.js`, `bank_deposits` migration 0036, `/admin/payments-in`, staff): incoming e-transfers
  from the Plaid feed are kept and RANKED against unpaid e-transfer orders / manual invoices. It proposes; a person
  confirms (confirming starts a seller's clocks). 'Sure' needs an exact amount AND the reference or the whole name AND no
  close rival. An order is only confirmed at its exact total.
- **Monthly seller statements** (`monthlyStatement`, `/api/vendor/statement`, owner only): Toronto-time months, closing =
  opening + the month's entries, CSV cells neutralised against formulas.
- Migration numbers 0033 exist twice on disk (vendor messages here; `workshop_applications` from another session). The
  runner keys on the filename so both apply; pick the next free number.

## The General Manager: the business review (added 2026-11-26)
`lib/exec-rules.js` (pure judgement), `lib/exec-data.js` + `lib/exec-sql.js` (read-only facts), `lib/exec.js`
(memory, brief, targets), `/admin/manager` (`components/ManagerCommand.jsx`, `/api/admin/manager-exec`, ADMIN),
`/api/cron/exec-brief` (every 30 min, 11:00-01:30 UTC), migrations `0084_manager_assignments` + `0085_manager_pushes` (also created at runtime),
RS Ops `GET /api/intake/floor` (`lib/floor-report.js` there), `test/exec.test.mjs`.
- **Owner: the manager must be a manager, not an alert list.** Money by revenue line against the same days last
  month, ranked money moves (each says what its dollar figure IS; estimates say estimate), the refurb bottleneck,
  finished units not on the website, each person's paid hours against recorded output, one checkable target per
  person per day judged next morning, and a written judgement (`MANAGER_BRAIN_MODEL`, default claude-opus-5-5;
  optional, the brief goes without it and says so).
- **A source that cannot be read is named in `blind`, never counted as zero**, and nobody is judged or flagged off it.
- **"Nothing recorded" is never "did nothing"** — keep that wording. Driver-clock days are never flagged.
- **Texting staff is two switches on the page, both switched on by the owner 2026-11-26.** The target goes once
  when they clock in (one text however many targets); then a push every 2-3 hours (`PUSH_GAP_MIN`, max
  `MAX_PUSHES`) with progress and encouragement, stopping once they have been told they hit it. Own number only,
  only while clocked in, 7am-8pm. An unreadable source sends no count, never "nothing recorded". Driver pushes
  never ask anyone to hurry. **It is the operations number: a STOP reply also blocks that person's sign-in
  codes.** No money, price or customer action exists in any of this.
- **Client delivery work up to 2026-11-25 is billed and paid** (owner, 2026-11-26), set as `billedThrough`.
- The phone Manager reads the STORED review (`company_scoreboard`, `people_review`, `floor_flow`, `todays_plan`);
  it never rebuilds one mid-call. The issue scan raises bottleneck / unlisted units / people / unbilled work from it.
- **Not covered:** workshop course revenue (lives in rs-solutions, only its Board calls are read), ad return,
  marketing, and any work no system records.

## Parts bought for a unit, and what a unit COSTS (added 2026-10-13)
`lib/part-costs.js`, `lib/tracker-cost.js`, migration 0030 (`unit_part_costs`),
`/admin/part-costs` (ADMIN; linked from the Reports hub and the Parts page),
`/api/admin/part-costs`.

- **A unit's cost is the tracker's TOTAL COST = Cost of Product + Parts Cost +
  Labour Cost**, which is also what `products.cost` holds after a sync. Anything
  that reads "the cost of a unit" from the tracker must read Total Cost
  (`costFromRow`), never Cost of Product alone. It falls back to Cost of Product
  only when the Total Cost formula is empty (an API-appended row can be born
  without it).
- **Why the parts record exists:** the tracker's Parts Cost cell had been typed
  for 1 unit of 935, so repaired units were costed at nothing. An admin records
  each part actually BOUGHT against a SKU; the unit's lines are SUMMED and written
  to the Parts Cost cell, and the sheet's own formula raises Total Cost.
- **The tracker write is inside the database transaction**, so a refused write
  (staging, no credentials, a Google error) saves nothing. The cell is written as
  an ABSOLUTE sum, never an increment.
- **A Parts Cost typed by hand on the tracker is never overwritten silently.** If
  the cell disagrees with what is recorded, the save is refused and the admin is
  asked to keep it: it is adopted as its own `tracker` line.
- **Rows are voided, never deleted.** Amounts are PRE-TAX.
- After the cell changes, `products.cost` follows, and so do invoice / order
  lines carrying the OLD total as a snapshot (an exact match). A cost typed on a
  line that differs is left alone.
- **RS Ops posts a part when it is marked ORDERED with a price**
  (`POST /api/ops/part-costs`, shared `RSOPS_INTAKE_KEY`, `upsertRsopsPartCost` /
  `voidRsopsPartCost`). One row per part (`source = 'rsops'`, `source_ref =
  <unit id>:<part id>`): posting twice is one row, a changed price UPDATES it,
  un-ordering VOIDS it. It goes through the same guard, transaction and tracker
  write as a part typed here. **It never adopts a hand-typed Parts Cost**: that is
  a 409 with the reason, shown next to the part in RS Ops, for a person to resolve.
  **The response never carries cost**: only whether it was recorded.
- **Only OUR units post** (RS Ops checks the lot is its own stock). A client's
  parts are quoted to the client and never reach our tracker.
- Parts typed on `/admin/part-costs` are for parts that are not in RS Ops (any SKU,
  any time). If a part is in RS Ops, RS Ops is where its price lives, or it would
  be counted twice.

## Vesta Kitchen's range (added 2026-10-26)
`lib/vesta.js`, migration 0039 (`vesta_products`), `/api/cron/vesta` (daily) + `/api/admin/vesta` (sync now).
**Since 2026-12-04 orderable, pictured Vesta units ARE in the Meta feed and the Google product feed, and Vesta
pages are in the sitemap (owner). They stay out of the local-inventory feed: they are not in our warehouse.**
Mirrors ca.vesta.kitchen's public `/products.json` into its OWN table and merges it into the storefront readers
that pass `{ marketplace: true }`, exactly like seller units: never the feeds, Sarah, pickers or the tracker.
SKUs are `VS-<shopify id>`; they are NOT one-of-a-kind so reservations skip them.
- **Invoices and quotes CAN pick them** (2026-12-03): `stockForInvoicing` appends the mirror. They are not
  one-of-a-kind (repeatable on lines, never held or written to the tracker), and we hold no cost, so the
  cost box shows on a Vesta line (kept through edits).
- **Imported:** each product's base variant, every image Vesta publishes, Vesta's price and compare-at.
  **Not imported:** the 63 `warranty` add-ons and placeholder prices (under $5 or $9,000+).
- **Browsing is on** (`VESTA_STOREFRONT=off` hides it); **buying is ON since 2026-12-04** (owner; `VESTA_ORDERING=1` in
  Vercel Production), and only in-stock items are orderable. **Orderable items are also in the Meta feed** (not Google's);
  they leave it if ordering is switched off. Nothing tells Vesta about an order: the team orders it from them by hand. We hold no cost for these, so no member price, clearance or promo applies.
- A feed that returns under half of what we hold retires nothing (a partial read must not delist the range).

## Facebook Marketplace listing kit (added 2026-11-05)
`/admin/fb-listings` (staff, nav tab "Facebook"), `lib/fb-kit.js` (title, caption, photo list; pure), `components/FbListings.jsx`,
`GET /api/admin/fb-listings/zip?sku=` (photos as a zip, `lib/zip-lite.js`), `test/fb-kit.test.mjs`. The owner posts to his personal
Marketplace BY HAND from the phone; this only prepares title / caption / price / photos. **Nothing logs into or calls Facebook**
(Meta forbids scripting it), no table, no migration. The caption always ends with "Check out my profile ... other listings" and
"Message me for more info". Same prices as the site (`decorate`), own stock only, no cost anywhere. The zip is built server-side
because manufacturer CDNs send no CORS headers; a photo a CDN refuses is reported, not silently dropped. "Posted" ticks live in
the browser's localStorage only. A unit that sells must be taken down on Facebook by hand. The bigger design (per-account queue,
AI copy, retail screenshots, Mac Mini) was deliberately NOT built.
Caption rules (owner, 2026-11-05): a description + features block comes BEFORE the condition (`fbDescription`: `data/fb-features.json`
by model, hand-checked facts only, then `data/specs.json`, then only what the title states); a Refurbished unit says a 3-MONTH warranty
here (`fbWarrantyMonths`, Facebook captions only, the site is unchanged); no pickup address in the caption.

## Refurbished = 3-month warranty (added 2026-11-05, owner)
`REFURBISHED_WARRANTY_MONTHS` in `lib/constants.js`. `decorate()` (lib/pricing.js) and `applyClearance` (lib/clearance.js) cap a unit whose
condition is `Refurbished` at 3 months, whatever the clearance row says; the product page, `withWarranty`, the Meta feed and the Facebook kit all
follow. Every other condition keeps its own (default 12). Policy text updated on /policies/returns, /policies/terms, /refurbished and the footer.
**Not changed:** the home/layout meta descriptions, order emails and the marketplace/affiliate pages still say "one-year" generically; the
marketplace sellers' own warranty rules are untouched.

## The live bankroll, receipts, and Pull now that actually asks the bank (added 2026-11-08)
`lib/bankroll.js`, `lib/receipts.js`, `lib/receipt-read.js`, `lib/bankroll-load.js`, migrations `0053_bankroll` + `0054_receipts` (**run Run schema migration
after deploy**), `components/Bankroll.jsx` + `components/Receipts.jsx`, `/api/admin/{bankroll,receipts,receipts/photo,receipts/read}`, tests
`test/bankroll.test.mjs` + `test/receipts.test.mjs`. **The bankroll is the FIRST section of `/admin/financial`** (admin or a granted accountant);
`/admin/bankroll` only redirects there. The WhatsApp ledger, kept here: **bankroll = bank available + cash in the till + money on its way.**
- **The bank figure carries its age** (`bank_balance_snapshot`, written by `liveBalances()`); older than `STALE_MINUTES` (120) it is shown as old.
  Cached `/accounts/get` has no timestamp and was $3,900 out when the real balance was $45. **Pull now / Get live balance** call
  `refreshFromBank()` (`/transactions/refresh`), sync, then `liveBalances()` (`/accounts/balance/get`, billed per call) and say what each did.
- **If the bank feed is down, TYPE the balance** (`kind = 'bank'`, "Save bank balance" on the bankroll card, migration 0080). `chooseBank` uses the typed figure only while it is NEWER than the feed's last reading, so a working feed takes over again by itself; the card says "typed in by …". It is a balance as of when it was typed (the TD app's figure); money you already moved that the app doesn't show stays under "on its way".
- **CASH is a count plus what moved since, never typed sales.** `cashOnHand` = last `count` entry + cash payments on invoices since (`invoice_payments`
  method `cash`, already in the system) + other cash entries − cash receipts (`expenses.source = 'cash'`). No count = UNKNOWN, not zero. "Since" is
  compared INSIDE the database against the count row (a JS Date round-trip lost microseconds and flipped the answer in tests).
- **Adding an expense = snapping a receipt** (`receipts`, photo private in Blob via `/api/admin/receipts/photo`, optional). `readReceipt` (Claude vision,
  `INTAKE_MODEL`) pre-fills the form and a person ALWAYS confirms. **The cost is booked exactly once, by how it was paid:**
  `cash` creates an expense (source `cash`) and lowers the till; `personal` creates an expense (source `personal`), no bank/cash movement, owed back
  until reimbursed; `bank` creates NOTHING (the bank feed already has the cost) and LINKS to the matching Plaid line, handing it the category and HST
  (`cat_source` manual). Linking is automatic only on exactly ONE same-amount line within -3/+10 days; two or more are a person's pick. Receipts are typed
  by a person, so their expense is already reviewed and never lands in the bank's To-review queue. Voided, never deleted.
- **Paying back a personal receipt**: by bank picks the e-transfer line of the exact amount and REMOVES it from expenses (the cost is already booked from
  the receipt; paying somebody back is not a second cost), recorded on the receipt, and such a receipt can no longer be voided; by cash writes a cash-out entry.
- **Other money in or out** (the odd scrap-yard / invoice-less cash sale, cash taken out to deposit, a transfer not showing yet) is a collapsed form;
  `pending` entries count until cleared, with a looks-cleared HINT on an exact outgoing amount, never an automatic clear.
- **Live transactions** (second section): one list of every movement, Today / 7 / 30 days, newest first, **every row opens to its detail**
  (our note, the memo the bank carries, the bank description, who it was sent to or came from, account, category, HST, receipt photo). A cash sale reads
  `INV-1359 · Joan Grant` with a link to open the invoice (`/invoice/<n>`) and to find it in Invoices. A bank line can be re-categorised in place; **Wages /
  salary** takes no HST and offers "paid to…", which counts it as a payment on that person's payroll balance. The page re-reads itself every 5 minutes while open.
- **`bank_activity` (migration 0056) holds every bank line that is NOT an expense row**: pending lines (a pending line is never an expense — Plaid
  re-issues it as a new posted line and retracts the pending id, which deletes the row), money in of any kind, and money out that is not a cost. This is what
  makes today's activity visible. `DETAILS_V = 3` makes each linked bank re-send its history once to fill it. A line that is an expense is never also here.
- **TD passes lines to Plaid one business day at a time** (checked 2026-11-08, a Sunday: the newest line was Friday's, and the live balance came back
  identical every time, `asOf` empty). The page says so ("Newest line TD has sent us: …") and the fix for the gap is the **Sent or received through the bank — not
  showing yet** form, which counts straight away and, when the bank shows the line, hands the entry's category and name to it ("Bank shows it").
- **Every TD e-transfer SENT arrives as Plaid category TRANSFER_OUT, which is skipped from expenses** (and always was), so they sit in `bank_activity` as
  "Bank out (transfer)". A person sorts each one from its dropdown (`promoteActivity`): that turns just that line into an expense (Wages: no HST). It is per line, by
  a person, never in bulk, because an e-transfer may be a salary, a draw, or a supplier payment for stock that is already costed through its purchase invoice, and
  there is no "stock purchase" category yet (counting those as expenses would double-count COGS). A line sorted this way is never deleted by the bank re-sending it.
- **Incoming e-transfers are named too** (`parseInteracReceived`, same job as the outgoing ones, no guessing): Interac's "You've received $X from NAME and it has
  been automatically deposited" email names the `bank_activity` line (`who_override`) and `bank_deposits.sender`. Email window: 3 days before to 1.5 after the line.
- **`/api/cron/bank-refresh` every 30 minutes, 08:00-21:00 Toronto** (heartbeat `bank-refresh`): `/transactions/refresh`, sync, `/accounts/balance/get`, then the
  Interac naming. Plaid bills the refresh and the live balance per call, which is why it stays inside business hours; `?force=1` runs it outside them.
- **ONE Payroll tab** (`/admin/payroll`, admin; `/admin/team-clock` redirects there; `lib/payroll-week.js`, migration `0058_pay_ledger_source`,
  `components/PayrollHub.jsx`): the top is one table, per person: **total hours since Oct 19, earned, paid, we owe**. There is no post button: loading the page runs
  `syncOwedFromClock`, which writes ONE `source = 'hours'` owed line per person and week (Monday to Sunday, Toronto; hours x the rate each shift carried, plus any
  older piece-rate pay) and UPDATES it when the hours change (never doubles; unique index). **A week that already has an owed line typed by hand is left alone**
  (Roushi's Oct 19-25 $1,080), so the clock never doubles a figure the office entered; weeks before `PAY_TRACKING_START` are not touched. Below it: owed and paid with balances and payments, then People and hours (add someone, a missed shift, Fix times), then the older piece-rate log
  folded away. **A shift longer than `REVIEW_HOURS` (14) is not paid until it is fixed** (a forgotten clock-out, e.g. 19h22m) and the row says so; a person still
  clocked in cannot be posted. Two employee rows with one name are one person. Pay figures stay admin-only.
- **Money IN can be labelled too** (migration `0059_bank_income_category`, `sortIncome` in `lib/bank-activity.js`, action `sort_income`): a "What was it?" select on
  every incoming bank line (Product sale, Service sale, Deposit on an order, Refund or credit received, Loan or owner money in, Scrap or other sale, or "Other (write it in)" for any text up to 60 characters). It is a LABEL on the
  `bank_activity` row and never an expense; money out cannot take one. **Run Run schema migration after deploy.**
- **A transfer can be SPLIT** (`splitActivity`, action `split`, "Split into several…" in the Sort this select): $3,000 sent as $2,000 interest + $1,000 owner
  dividend. Two or more parts, each a category and an amount, which must add up to the cent. Each part is its own expense (`ext_id` = `<bank id>#1`, `#2`...);
  `hasExpense` / `isDecidedExpense` match the `#` suffix so the bank re-sending the original adds nothing. Loan interest is "Interest charges", a dividend "Owner draw".
- **Categories can be added** (`addCustomCategory` / `getCustomCategories` in `lib/finance.js`, settings key `custom_expense_categories`, action `add_category`): every category
  select on the Financial page ends with "+ Add a category…". Kept once, case-insensitive, shared by everybody. **A name containing loan / repayment / owner / draw / wage /
  payroll / subcontract is refused**, because the ledger routes a category by those words and the new one would be booked somewhere unintended. Not yet offered on
  `/admin/categorize`, the rules screens or Sarah's tools.
- **Owner draws are per owner** (owner, 2026-11-09): the dropdowns offer **Owner draw - Ravi** and **Owner draw - Sai** (the plain "Owner draw" stays valid for rows
  already saved). The ledger routes any category containing "owner"/"draw" to equity, so both go to 3000 with no ledger change.
- **Sent transfers are named from Interac's emails BEFORE they are sorted** (fixed 2026-11-09): the naming pass only looked at `expenses` rows, but a sent e-transfer sits in
  `bank_activity` until a person sorts it, so the Live list said "Not known" for exactly those lines. It now also names unsorted `bank_activity` money-out lines
  (`who_override`), pairing them with the same emails and the same never-guess rule (one email, one line). It also reads the second Interac wording,
  "NAME has accepted your transfer of $X" (recipient accepted by hand; NAME is the contact name as typed, often a first name).
- **A cash sale that was not cash** (`changeInvoicePaymentMethod`, action `payment_method`, the "Not cash?…" select on a Cash sale row): relabels one payment's
  METHOD only (e-transfer / card / cheque / other). Amount, date, invoice status and units are untouched, so it works on a settled invoice, which the payment-remove
  button cannot. It then leaves the cash list and the till total. Store-credit payments cannot be relabelled. Audited.
- **Advertising, fuel and delivery are broken down** (owner, 2026-11-09): built-in categories Advertising - Google, Advertising - Facebook / Instagram, Advertising - Other,
  **Fuel** (what we pay at the pump) and **Delivery (carriers we pay)** (paying somebody to move something). The old "Advertising" and "Fuel / delivery" stay valid for rows
  already saved. **Fuel per truck:** `getVehicleFuelCategories` offers "Fuel - <vehicle name>" for every ACTIVE row of the dispatch `vehicles` list, so a truck added in
  Dispatch -> People & access appears in the dropdowns with no second list. Only the Financial page, receipts and split box offer the per-truck ones; `/admin/categorize`
  and the rules screens still show the built-in list (+ the new built-ins).
- **An older "through the bank" entry that should not deduct**: press **Bank shows it** on it (Not at the bank yet list). With no bank line to match, that simply stops it
  counting in the bankroll; the entry stays in the Live list greyed as "Through the bank (in the bank figure)" with its category and who it was paid to. (The list now shows the
  entry's category and payee; before, a cleared entry showed neither.) It does NOT create an expense: only a matched bank line does.
  **On the Live list itself** an open through-the-bank entry carries **Already in the bank: don't deduct, count in books** (clear + `entry_to_books` in one press) and
  **Stop deducting** beside its category, so nobody has to find the separate "Not at the bank yet" panel.
  **To count it in a category's total** (Ravi's owner draw): **Count in the books** on that greyed row (`recordEntryAsExpense`, action `entry_to_books`) writes ONE expense
  (`ext_id` `bankroll-entry:<id>`, source `manual`) in its category, dated to the entry. Refused while the entry is still open (it would be counted twice) and never written
  twice. It moves the bankroll by nothing, because the bankroll is the bank + the till + open entries and never reads expenses.
- **The Financial page folds like Operations** (owner, 2026-11-09): `OpsSection` takes a `scope` (default `ops`, so Operations' saved choices are untouched; Financial is `fin`,
  stored as `fin-fold:<id>` in the browser), and `FinFoldBar` gives Open all / Close all. Folded: through-the-bank, Live transactions, Receipts, On its way, profit trend,
  receivable + collections, patterns, sorting rules, bank feed, HST to confirm, QuickBooks, operating expenses. The Bankroll headline stays open. Everything starts OPEN (a page that
  hides money on first load is worse); each fold remembers itself. **A new Financial section must be added to `IDS` in `FinFoldBar.jsx`** or Open all / Close all will not reach it.
- **Taking cash to the bank only lowers the till** ("Took cash to the bank: $ / date / Record deposit", under the till count; `addCashDeposit`, action `cash_deposit`):
  one cash-OUT entry, and NO bank-side entry (owner, 2026-11-19: it shows up by itself when the bank feed updates). The bankroll total therefore dips by the
  deposit until TD passes the "TD ATM DEP" line on (it lags a business day); that dip is expected, not a bug.
- **A till count can be for a past day** ("yesterday's till was $1,970"): a count dated before the day it was entered is that day's CLOSING figure, so everything
  from the start of the next day (cash sales, receipts, entries) is added to it; a count made today is the till right now.
- **Payroll — owed and paid** (`lib/pay-ledger.js`, migration `0055_pay_ledger`, `/api/admin/pay`, `components/Payroll.jsx`): per person, owed (typed from the
  payroll figure for a period) minus paid = balance. A **cash** payment books a Wages expense (source `cash`, no HST) and lowers the till; a **bank** payment
  marks the existing e-transfer line as Wages, no HST, named for the person (no second cost) and, recorded before the bank shows it, links itself later when
  exactly one same-amount line fits. Voided, never deleted. Paying a consignment vendor (Abi) is NOT wages: record it as other cash out ("Other money").
- `DashboardFilters` stays on its own page (`usePathname`); it was hard-coded to the Sales dashboard.
- **"Patterns worth a rule" reads vendor + bank description only, never the note** ("TD Canada Trust · account", identical on every row, made "trust" a
  pattern); bank and account words are also in `DESCRIPTOR_NOISE`.

## The owner view on the Financial dashboard (added 2026-11-25)
`lib/finance-insights.js` (server), `lib/finance-insights-math.js` (no imports; the forecast re-runs in the browser),
`components/{FinInsights,CashForecast,FinanceTargets}.jsx`, `POST /api/admin/finance-targets` (admin), `test/finance-insights.test.mjs`.
Above it, **Open supplier invoices** and **Consignment units to pay** reuse the ledger page's `PayablesList` / `ConsignmentOwed`
(Mark paid is admin only, `/api/admin/ledger`).
Ten folds under the cards: true net profit, 13-week cash forecast, net worth, 12-month trend, targets, break-even and
runway, stock aging, returns by supplier/brand/category/lot, cash cycle, ad return.
- **Wages are the Labor line** (`isWageCategory`): they were always inside operating costs, so net profit did not change
  when they moved. Do NOT add clock-in wages on top of the ledger's wage payments; that counts them twice.
- Forecast, break-even and runway run on the LAST 28 DAYS of real money (never reaching before the first bank-feed line).
  Old supplier/consignment balances are NOT scheduled unless a weekly pay-down is typed in.
  Money out includes UNSORTED e-transfers (`bank_activity`): they are never an expense until sorted, so profit and
  break-even exclude them and say so, but the forecast spends them.
- Stock figures come from the TRACKER (untested and in-repair included), not `products`.
- A block that cannot be read shows "not loaded", never zero. Net worth is saved monthly (setting `net_worth_history`)
  only when every line is known, by the page and the nightly pass.

## A supplier payment is counted ONCE (owner, 2026-11-25)
`lib/supplier-payments.js`, `test/supplier-payments.test.mjs`. **The books never count a supplier payment twice, and
money is matched only where a person connects an e-transfer to what we owe ("Mark paid").** A bank line filed as
"Supplier Payment ..." is a label: it is NOT an expense (ledger, P&L statement, weekly brief, dashboard), NOT journalled,
and its HST is NOT an input tax credit (that comes from the supplier invoice). The ledger records the money when the
invoice or consigned unit is marked paid. Do not add name/amount guessing that nets bank lines against invoices.
**Three more categories are money moving, not costs** (`NOT_COST_CATEGORIES`, same treatment): `Refund (already off sales)`,
`Receipt payback`, `Passed on (not ours)`. The plain `Refund` category still counts as a cost.
**Owner draws are not a cost on the P&L statement or weekly brief** (`isOwnerDraw`, owner 2026-11-25); the Financial
dashboard still SHOWS them under net profit.
Consequence: until marked, the books' bank figure still includes that money; direct stock purchases with no invoice
claim no HST until the invoice is uploaded.

## Monthly P&L by week (added 2026-12-02)
`/admin/monthly-pnl` (ADMIN; nav tab and Reports hub), `lib/monthly-pnl.js`, `lib/monthly-pnl-math.js` (no imports),
`/api/admin/monthly-pnl`, migration `0091_expense_for_month` (the table also creates itself), `test/monthly-pnl.test.mjs`.
- **The owner's layout:** Profit 1 = product revenue - cost of goods + delivery income - delivery costs; Profit 2 = less
  labour; Profit 3 = less everything else, plus bank money labelled "Scrap or other sale". Weeks are Monday-Sunday cut to
  the month, shown once started. Read live; nothing is stored or refreshed.
- Sales and delivery income come from `dailyPnl()`; **costs are what was really paid** (`expenses`, HST included, recurring
  templates left out, `notOperatingCost` categories excluded). Unsorted bank money is NOT in it and is warned about.
- **A late bill is moved with `expense_for_month`**, never by changing the expense's date. It leaves the paid month
  ("Paid this month for other months") and counts in its own ("Paid outside the month" column).
- Dividend check: $2,500 a week each; tax 12.2% (accountant to confirm) and $221.80/week loan principal come off.
  `MONTH_TARGETS` holds the agreed December 2026 targets; add a month there or it shows no target column.

## Build your own package, and "goes well with this" (added 2026-12-02)
`lib/build-bundle-rules.js` (pure), `lib/build-bundle.js`, `/bundle` (the builder; the old quote request is a fold under it),
`components/{PackageBuilder,PairPrompt,PairSuggestions,SaveLadder,BuildRulesPanel}.jsx`, `/api/build-quote` (public preview),
`/api/admin/build-bundle` (ADMIN; panel on `/admin/bundles`), `test/build-bundle.test.mjs`. No migration (settings key `build_bundle`).
- **Defaults (editable): 2 pieces 5%, 3 8%, 4 10%, 5+ 12%, matching brand +3%, a unit counts from $200.** A "piece" is a DIFFERENT
  kind of appliance; one unit per kind (the dearest) is discounted. Accessories and small appliances never count.
- **One discount per order**: competes with a typed code, automatic promotion and curated package, in `/api/checkout` and
  `/api/coupon` (order code `BUILD-<pieces>`). Floors are cost, cost + 20% consigned; member prices, accepted offers, sellers',
  Vesta and (unless switched on) clearance units earn nothing.
- The builder's package IS the cart. The prompt opens off the `bb_added` event from `AddToCartButton`; the cart shows
  "complete your kitchen/laundry" and now shows the automatic discount in its total.
- Unreadable rules = no discount (never the defaults).

## Christmas 2026 look and the 12 Days promo (added 2026-12-04)
`app/christmas.css` + `components/ChristmasSeason.jsx` (switch) + `components/TwelveArt.jsx`. Every colour change is keyed on
`:root:has(.xmas-lights)`, and that element renders only in the SHOP header (not `/invoice`, never admin/driver/client pages)
between the `CHRISTMAS` dates in `lib/deals-config.js` (Dec 4 to Jan 1, Toronto), so it switches itself off. The
`twelve-days` deal (Dec 4-24) is the banner's second link while New Arrivals runs and takes the homepage hero from Dec 9.
The home slideshow gets a 12 Days slide first (`giveawaySlide`) and seasonal colours.
Product cards, product pages and the shop title are dressed there too; in season EVERY card of our own stock carries a "Holiday season price" banner (`.season-banner` in `ProductCard`,
not sellers' or Vesta units) and the "Clearance" pill is hidden. 3D: `components/SeasonFx.jsx` writes `--px`/`--py`
for card tilt and the hero stage; `TwelveArt` is pure CSS 3D. The giveaway hero carries the reel (`components/GiveawayReel.jsx`,
`public/giveaway/reel-12days.mp4`, a 540x960 re-encode of the posted reel with "Christmas Eve" painted over as
"December 24"): starts muted (browsers require it), has a sound button, and holds the slideshow while sound is on. Say "holiday season" in anything customers see, not "Christmas" (owner).
The holiday season PRICES are clearance rows with no end date and are NOT removed by any of this.

## French privacy and returns pages (added 2026-12-04)
`/policies/privacy/fr` and `/policies/returns/fr` translate the English pages (Meta asks for French versions to show the full shop in Canada). **Change an English policy, change its French page**; `test/policies-fr.test.mjs` only catches added or removed sections and bullets, not reworded text. Not reviewed by a lawyer or a native translator.

## Online card payment — Clover (added 2026-12-08)
`lib/clover.js`, `lib/card-pay.js`, `lib/card-schema.js`, table `card_checkouts` (migration 0126), `/api/clover-webhook`,
`/api/invoice-pay`, `test/card-pay.test.mjs`. Replaces the Stripe checkout path. Owner's call: use the RS Solutions Clover
account; the card step says "Bargain Bay, powered by RS Solutions".

- **OFF until `CARD_PAYMENTS=on`** with `CLOVER_ENV`, `CLOVER_MERCHANT_ID`, `CLOVER_PRIVATE_TOKEN`, `CLOVER_WEBHOOK_SECRET`
  (optional `CLOVER_PAGE_CONFIG_ID` for a Bargain Bay named page). **Never regenerate the token or webhook secret**:
  rssolutions.ca's workshop payments use the same ones.
- **Clover has one webhook address, on rssolutions.ca**, which forwards anything that is not a workshop session to
  `/api/clover-webhook` with body and signature untouched (rs-solutions `src/app/api/clover/webhook/route.ts`).
- A payment is recorded only when read back from Clover for the exact amount; otherwise `review` + email to the office.
- Card at checkout, and "Pay by card" on a Bargain Bay invoice. Unpaid card orders are cancelled after 2 hours.
  Store credit cannot be combined with card.
- **Fraud settings (owner: "extremely tight", 2026-12-08).** Clover: 3-D Secure on all cards, CVV void, AVS void on postal or
  street mismatch, 3 per card / 5 per IP a day. Ours: typed card puts a "see ID" note on the order, a payment id is used once,
  5 card pages an hour per invoice, blocklist applies,
  and no online card payment over $5,000 (`CARD_MAX_ONLINE`; site only, Clover itself has no amount rule). Never loosen these without the owner. Not yet run against the live Clover account.

## Card payments that did not go through (added 2027-01-01)
`/admin/card-payments` (staff, Sell menu), `cardAttempts` / `recordCardEvent` in `lib/card-pay.js`, table `card_events` (migration 0157).
Declines from Clover's notice, our own blocks and a card page that would not open are recorded; an opened page with no notice after 30
minutes shows "Not finished" (Clover often sends nothing, and gives no reason for a bank refusal).

## What is NOT in this repo
The master tracker sheet/xlsx, Meta/Shopify/Clover/Vercel cloud config, Google Drive image folders, and the broader RS Solutions business docs (policies, brand assets, prospect lists, social calendar, labor tracking) live in the connected "RS Solutions Complete Tracker" folder and external services — not here.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## The Agent village (added 2026-11-02)
`/admin/agent-floor` (admin; its own **Village** tab in `AdminNav`), `lib/agent-floor.js`, `lib/agent-levels.js`, `lib/agent-wake.js`,
`components/AgentFloor.jsx` + `components/agent-village-scene.js` (three.js, lazy-loaded), migration `0049_cron_daily`
(**run Run schema migration after deploy**), `/api/admin/agent-floor`, `test/agent-floor.test.mjs`.

A Clash-of-Clans style village: a castle (the tracker + database), four buildings (Call tower, Garage, Market, Treasury), a minion
per scheduled job or assistant. **Nothing is simulated.**
- **State** comes from `cron_heartbeats` judged against `EXPECTED` in `lib/health.js`, so the village and the daily health email cannot
  disagree. Sarah and RS Manager are awake while a message was stored in the last 3 min. Christina and the import caller leave no record
  here and show as UNKNOWN, never healthy. A job with no heartbeat wrapper (`abandoned-carts`) is unknown too. Angela is paused by decision.
- **Wake** runs the job's own cron route once (same code, same heartbeat). Only the jobs in `WAKEABLE` can be woken. Deliberately NOT:
  `shift-nudge` (texts drivers), the reports, `health`, `inventory-gaps`, `affiliate-payouts` (emails), `vendor-orders` (strikes sellers).
  A wake of `health` or a report would also record a success heartbeat that masks a real failure. A new cron is NOT wakeable until it is
  added to `WAKEABLE` and `LOADERS` (a test keeps the two in step). 60 s cooldown; every wake is in the change log (`agent.wake`).
- **Levels.** Buildings level from RELIABILITY (minion XP = 10 per successful run + 5 per clean day in a row, from `cron_daily`, written by
  `recordHeartbeat`; history starts the day 0049 is applied, and until then the lifetime run count stands in). The castle levels from BUSINESS
  RESULTS (10 per order placed, stop delivered and invoice paid, 1 per customer message). Each building also shows its own business figure.
  Level n needs base * n * (n - 1) / 2 XP. A streak counts days since the last failure, so weekly jobs keep theirs.

## The Sales Hub (/sales) — PR 1 (added 2026-11-08)
For John Tobias (Business Development Manager, starts 2026-11-09). Plan: three PRs; this is the first.
`app/sales/*` (Home, Leads, Catalog, Resources), `app/api/sales/leads`, `lib/leads.js`, `lib/lead-rules.js` (no imports),
`lib/sales-access.js` (`hubViewer`: a rep or an admin, built from the SESSION), `lib/sales-page.js`, `lib/sales-content.js`
(the Drive toolkit as data), migrations `0053_sales_rep_role` + `0054_leads` (**run Run schema migration after deploy**),
`test/sales-role.test.mjs`, `test/leads.test.mjs`.
- **`sales_rep` is its own role** (`SALES_REP_EMAILS` or a `staff_access` grant, "Business development rep" on Staff access).
  A rep is also `isSales` (shared selling pages open) but never admin. **`canSeeCost(session)`** is the ONE place
  cost visibility is decided. Since 2026-11-30 (owner) it is **every sales login** and admins, plain `sales` included.
- **A rep sees only their own leads**; the pool and everyone else's are admin's. A duplicate (email / phone / folded company name)
  is blocked and names the owner. First real touch (not a note) stops the 24h clock; 60 days from the last activity returns
  the lead to the pool (nightly, `returnStaleLeads`). **Won is never set by hand** — it will come from a recorded payment (PR 3).
- The Bargain Bay | RS Solutions | All toggle is a cookie (`bb_hub_side`) and a FILTER, not a permission.
- `/sales` is in `proxy.js`'s allow-list and in the admin-MFA protected paths (affects only ADMIN_EMAILS admins). `/admin` sends a
  rep to `/sales`. The quota card needs the rep's name on the team list (`lib/reps.js`) to match their invoices.
- NOT yet built (PR 2/3, see the plan): live profit on quotes, services catalog, rep holds, In-house/Mobile day, accounts, pipeline
  board, payment attribution and the 1% / 1.5% / 2% daily commission. Lead auto-reply/parsers (Addendum 2) need decisions first.

### RS Ops' leads moved into the Sales Hub (added 2026-11-12)
`lib/rsops-lead-map.js` (PURE), `lib/rsops-leads.js`, `/api/admin/rsops-leads` (ADMIN), `components/RsopsLeadImport.jsx` on `/sales/team`,
migration `0066_leads_rsops_id` (**run Run schema migration after deploy**), `test/rsops-leads.test.mjs`. RS Ops' half: `GET/POST /api/intake/leads`
(RSOPS_INTAKE_KEY) and `lib/leads-moved.js` there. Owner's decisions: a ONE-TIME move, OPEN leads only, ALL assigned to the rep chosen (John).
- Won / lost / archived / closed stay in RS Ops. Do not contact comes across `lost`, UNASSIGNED, so the duplicate rule blocks re-adding it.
- The Hub's duplicate rule still applies (a firm the Hub has stays with its owner, and is reported). `leads.rsops_id` (partial unique) makes a re-run add nothing.
- History becomes `lead_activities` with `by_email NULL` and `by_name '<person> (RS Ops)'`, so it never counts toward a rep's daily targets. Consent (CASL),
  unsubscribes, no-solicitation notices, extra contacts, notes and open tasks go into one summary note: the Hub has no consent field.
- `first_touch_at` is set from RS Ops' real touches (an already-worked lead is not an SLA breach); `last_activity_at` is NOT backdated, so the 60-day
  ownership clock starts at the move rather than returning old leads to the pool the same night.
- Committed in batches of `BATCH` (the screen loops). RS Ops is told to lock only after the last batch, and only if nothing failed; once locked, RS Ops'
  lead write routes (incl. sending lead emails) answer 410. Unsubscribe links and reply checking still work there. "Unlock RS Ops lead screens" undoes the lock.
- Known: the imported leads arrive assigned-but-not-accepted, so the rep's "assigned to you" list shows the newest 50 until they accept them.
- **They go to the POOL first and are DEALT OUT** (owner, 2026-11-12: "100-200 at a time, 20-40 per category"). The import's default is the pool;
  "Give a rep a batch" (`dealRsopsLeads`, POST `action: 'deal'`) assigns up to N per category (max 50) and at most 200 per press, round-robin across
  categories, warmest first (stage, dated next step, already spoken to). Restoration is left out unless ticked (its pitch is on hold). Only RS Ops
  leads still unowned are dealt; pressing again gives the next batch. Giving one rep all 3,000+ at once would flood the 24h and 5-day flags and
  hand back most of them after 60 days.

### Sales Hub phase 2 (added 2026-11-08): live profit, services, holds, pipeline
`lib/quote-profit.js` (PURE, no imports), `lib/sales-services.js`, `lib/rep-holds.js`, `components/ProfitPanel.jsx`,
`ServicesEditor.jsx`, `PipelineBoard.jsx`, `HoldControls.jsx`, `/admin/sales-services` (ADMIN), `/sales/pipeline`,
`/api/sales/{profit,holds}`, `/api/admin/sales-services`, migration `0055_services_and_holds` (**run Run schema migration**),
tests `quote-profit`, `sales-phase2`, `sales-api-access`.
- **Profit = price (ex-HST) − unit costs − internal cost of EVERY service included, charged or free.** CHARGED adds a real line to
  the quote (price in revenue, cost off); INCLUDED is not a line, only its cost comes off. Yellow under the low-profit setting
  (`low_profit_threshold`, default $100), red under $0, never blocks. A cost nobody entered is NULL, counted as $0 and REPORTED.
- **The spec's worked example prints the wrong profits** (Addendum 1 section B: "$2,000 sold, $1,550 cost -> $350"; it is $450). The owner confirmed the
  cost is $1,550 (2026-11-08), so the correct figures are 450 -> 355 (delivery and haul-away included) -> 455 (delivery charged at $100). The test pins those.
- **Cost is shown only to `canSeeCost`** (admin or rep): `/api/sales/profit` is the one route that returns a cost, and the quote pages
  pass `profit` to the builder only for those logins (services' internal costs are not even sent to anyone else). A plain sales
  associate sees the quote builder exactly as before.
- **No services are seeded by the migration** (it would make a fresh database non-empty and break the restore tests): the editor has
  "Add the starting list" (delivery zones $95/$140/$225 at $75 internal, haul-away $20/unit, gas range/dryer install $250; every
  other cost blank until the owner enters it).
- **A rep hold is a `reservations` row with no order** (`held_by`, `hold_note`): the storefront, checkout and invoices already honour
  it, `expireReservations` already clears it. Max 48 hours; claimed with the same only-steal-if-expired upsert as checkout; a rep
  releases only their own, an admin any, and an ORDER's reservation is never touched by this code.
- Pipeline board moves cards with arrows or drag; **Won is not a column you can drop on** (payment-driven, PR 3); Lost asks why.
- Known gap: a CHARGED service is an untied line on the quote, so at conversion it is counted as a line with no unit.

## Delivery is priced by distance (added 2026-11-08)
`lib/delivery-zones.js` (PURE: zones, `deliveryFeeForKm`, `deliveryTotal`), `lib/delivery-fee.js` (catalog prices + cached distance lookup),
`POST /api/delivery-quote` (the checkout preview), wired into `app/api/checkout/route.js` and `app/checkout/CheckoutClient.jsx`,
`test/delivery-zones.test.mjs` and the "delivery priced by distance" tests in `test/addons.test.mjs`. It replaced the flat $79.
- **Zones are the 2026 rate sheet**: A 0-50 km $95, B 51-100 km $140, C 101-150 km $225, and past 150 km Zone C plus $2 per km begun beyond 150.
  Edges: 50.0 is Zone A. The owner changes a price by editing the service named "Delivery – Zone A/B/C" in `/admin/sales-services`; a blank
  price keeps the sheet's, and switching a zone off does NOT make delivery free (it still charges the sheet price).
- **The server measures, never the browser.** `/api/checkout` calls `quoteDelivery` for the typed address (driving km from Pickering through
  `drivingKm`, Google Routes, needs `GOOGLE_MAPS_SERVER_KEY` — the SERVER key, not the browser one). The page's figure comes from
  `/api/delivery-quote` and is only shown. Lookups are cached 10 minutes per address; failures are never cached.
- **An address that cannot be measured is charged Zone A and FLAGGED**, never given an invented distance: the web invoice memo says
  "DELIVERY DISTANCE NOT VERIFIED — charged Zone A; check the address". **With no `GOOGLE_MAPS_SERVER_KEY` every order is in that state**, which
  is why the key matters. Staff correct the fee by hand if the address is farther.
- **Our shipment is distance-priced; a marketplace seller's own shipment (lane C) stays the flat `DELIVERY_FEE` ($95 since 2026-11-30; also what the assistant's `price_sale` adds)** — it does not ship
  from Pickering. `createVendorOrdersTx` still receives the flat fee in `feeCents`.
- `/policies/shipping` reads the same `DELIVERY_ZONES`, so it shows the standard rate sheet; checkout shows the live (catalog) price.
- **Free local delivery over $5,000 is APPLIED now** (`FREE_DELIVERY_OVER`, `freeDeliveryApplies`): goods after any discount, before tax and
  add-ons, strictly over $5,000, to an address within 150 km (or one we could not measure, which is flagged anyway). It waives OUR shipment's
  zone fee only; past 150 km the per-km charge stays and a seller's own shipment stays the flat fee. **A free order still SHOWS a $95
  "Delivery — included" line, and the same $95 comes off the dearest appliance (owner, 2026-11-30), so the total is unchanged**: staff
  invoices (`applyFreeDelivery`, idempotent; a tax-in price loses $95 plus HST) and web orders (the unit price on the order itself). A
  seller's unit is never repriced; with none of ours the line is $0. The browser's "free" is display only; the server decides.
- **Every delivery invoice carries a delivery line (owner, 2026-11-30; `lib/delivery-line.js`, pure).** The staff invoice route (create and
  edit, sales dated from 2026-11-30), the approval request and Sarah's `create_invoice` REFUSE a delivery with no priced delivery service line
  (or the free one). Picking Delivery on either invoice screen adds the `DELIVERY_FEE` line; going back to Pickup removes it if untouched.
  It is never added silently on the server, which would charge more than was quoted. Pickups, client billing and salvage are unaffected.

## Online-order add-ons: installation and haul-away (added 2026-11-08)
`lib/addons.js` (PURE, no imports: the rate-sheet definitions, eligibility, `priceAddons`), `lib/addon-prices.js` (reads the owner's
overrides from the `services` catalog), `components/CheckoutAddOns.jsx`, wired into `app/api/checkout/route.js`,
`app/checkout/{page,CheckoutClient}.jsx`, `test/addons.test.mjs`. Prices are the "RS Solutions Delivery Rate Sheet 2026": haul-away
$20, laundry install $40, stacking/pedestal $75, dishwasher $120, electric wall oven $175, fridge waterline existing $25 / new $150,
gas dryer or range $250, OTR microwave or range hood $125.
- **The server prices them; the browser's figure is never used.** A selection that does not hold (unknown add-on, unit not in the
  cart, wrong kind of appliance, two alternatives from one group, a pickup order) is DROPPED, never charged, and the sale still goes
  through. Only on DELIVERY orders and only on OUR units (not a marketplace seller's, not Vesta's).
- **They ride INSIDE `orders.subtotal` as `order_items` of kind `service`.** The delivery fee is inferred everywhere as
  total − subtotal − hst; add-ons left outside the subtotal would become an inflated "delivery fee". HST applies to them; a promo
  never discounts them; they are on the web invoice and the Stripe line items.
- **Dispatch reads them with no new code**: every add-on name says "installation" or "Haul-away", which is what
  `isInstallLine` / `isHaulAwayLine` look for, so the stop is tagged `install` / `haul_away` and the packing slip lists them
  (a test pins that every add-on name is recognised).
- **The price catalog (`/admin/sales-services`) is the owner's control**: a service with the add-on's NAME overrides its price, and
  switching it off (not active) removes it from checkout. No row, or a failed read = the rate-sheet price. Do not rename those
  services without changing `ADDONS` in `lib/addons.js`.
- The starting list is now the whole rate sheet (delivery zones $95/$140/$225 at $75 internal cost, accessorials, installs, haul-away at
  $20 internal cost). "Add the starting list" fills a still-blank price on a row that exists, never overwrites an edit, and switches off
  the two names the earlier list used. Not loaded: the completion-status percentages and the $2/km charge past Zone C (billing rules,
  no per-km unit in the catalog).
- Haul-away internal cost is $0 (owner, 2026-11-08), so the $20 is all margin. The code default is 0 (a real zero, not blank); a row already in the live catalog keeps its saved cost until edited on /admin/sales-services.

### Sales Hub phase 3 (added 2026-11-08): Collected Sales and the rep's daily commission
`lib/commission-tiers.js` (PURE), `lib/sales-commission.js`, migration `0056_sales_commission` (**run Run schema migration**),
`/sales/performance` (rep, read-only), `/admin/sales-commission` (ADMIN), `/api/sales/{clock,commission}`,
`/api/admin/sales-commission`, `components/{RepClock,RepTodayCard,StatementView,SalesCommissionAdmin}.jsx`,
tests `commission-tiers`, `sales-commission`. Set up per rep on the admin screen (email, start date, quota, quota days);
**a person with no plan earns nothing and sees no tracker**, so the old reps are untouched. This is SEPARATE from the
older gross-profit plan (`lib/commission-rules.js`, `MyProfit`); do not mix them.
- **Nothing derivable is stored.** Collected Sales and commission are recomputed from `invoice_payments` / `invoice_refunds`
  on every read. Only an APPROVED statement is stored (`commission_statements.snapshot`), so a signed-off week cannot move; the
  owner sees `drift` if the live figures changed afterwards. A week can only be approved once it is OVER.
- **What counts** (agreement 4.4, Addendum 1): a payment actually received, BEFORE HST (`amount × invoice.subtotal/total`), on the
  Toronto day it arrived; parts and third-party costs are not deducted. (a) **Employee Account** = `customers.owner_email` is the rep,
  any day, for life; (b) on an **In-house day** (a row in `rep_shifts` started that Toronto day) a deal the rep **personally closed
  that day** (`invoices.created_by` is the rep AND the invoice was raised the same Toronto day as the payment); (c) a liquidation
  partner's sale counts only RS's cut (`vendor_ledger` kind `commission`, partners with `vendors.sourced_by_email` = the rep).
  (b) is the LITERAL reading of "closed that day": a balance paid weeks later on a Mobile Day for somebody else's customer does not count.
- **`rep_shifts` is NOT `staff_shifts`.** `staff_shifts` is payroll labour cost (the daily P&L multiplies it by an hourly rate); a
  salaried rep in it would be counted twice or raise "no rate" warnings.
- **Ownership:** converting a lead makes the rep the owner ONLY if the customer is NEW. A lead whose email or phone is already a customer
  is linked but not credited (Addendum 1 rule 4); the owner assigns it with a written reason (`setCustomerOwner`, audit-logged).
- **Tiers** are a setting (`rep_commission_tiers`); the code DEFAULT (used until one is saved) is the owner's of 2026-11-10: over $5,000 → 1%, over $10,000 → 2%, over $20,000 → 3% (the figures first told to the rep; an earlier 1.5% / 2% / 3% four-tier version lasted a few hours and was signed by nobody we know of), of the WHOLE day (a cliff), in cents. "Over" is the reading of every line; the owner wrote "at $5,000", so if a day of exactly $5,000 should pay, tick "or more" on that tier on `/admin/sales-commission` (`inclusive`). The old agreement paid a $30,000 day 1.5% by its rule and 2% by its example; the agreement's example now uses a day clear of every line ($25,000 → $750). **A tier SAVED in the database beats the default**, so check `/admin/sales-commission` shows the three lines you expect. The agreement version is `2026-11-10.2`; the unique index is per version, so a rep who signed the first text can sign this one.
- **Refunds** land on the Toronto day of the invoice's latest eligible payment at or before the refund, and the change in that day's
  commission (it is a cliff) is a negative ADJUSTMENT dated the refund's own day — never a rewrite of an earlier week.
- Not built: tracking-code attribution at checkout (`?rep=` is only on catalog share links so far), commission on marketplace
  refunds, a PDF (the screen has CSV and Print / Save as PDF).

### The Sales Hub's Bargain Bay | RS Solutions | All toggle (2026-11-08)
The side is the `bb_hub_side` cookie and a FILTER, never a permission. **Leads, Pipeline and Home's lead lists** narrow by `leads.side` (a lead
marked Both shows under All ONLY, so the two sides never repeat each other; a NEW lead starts on the side being viewed and under All the rep must
choose; an import with no Side column defaults to the side being viewed); **Catalog**: Bargain Bay shows appliances plus the add-on services marked Bargain Bay or Both, RS Solutions shows the
service price list (marked RS or Both), All shows both. **Collected Sales, commission, the daily counters and Performance are NEVER narrowed**:
the 40/10/3/1 targets and John's statement are for the whole job, and a filtered figure beside the real one would only confuse. The chosen side
tints the toggle, the active tab and a bar across the top, with a line saying what is being shown. A service's margin is only flagged when it is a loss.

### The owner's Team view (`/sales/team`, 2026-11-08)
Admin only (`teamOverview` in `lib/leads.js`, `components/TeamBoard.jsx`; a Team tab appears for an admin). Per rep: last activity, at the shop since,
collected today and the quota (reps on the commission plan), today against the 40/10/3/1 targets, the lead funnel by stage with counts and value
(each stage links to that rep's leads), and **"Needs a hand"**: open leads that are overdue (next step before today), stale (no activity for
`STALE_DAYS` = 5), untouched (assigned over 24h ago, never contacted) or unaccepted, each with the reason. Plus the unassigned pool and the latest
activity of every rep. It covers BOTH businesses and ignores the side toggle. It is read-only; acting on a lead happens on the Leads page, which
accepts `?owner=<email>` / `?owner=pool` (and Pipeline too) **for an admin only** — `listLeads` ignores `owner` for anyone else, so a rep asking for
another rep's leads still gets only their own (tested).

### Every sales login sees the same sales portal (owner, 2026-11-30)
A business-development rep (`sales_rep`) gets the SAME `AdminNav` and sales dashboard as a plain `sales` associate (dashboard,
orders, dispatch, intake, Facebook and the rest). `/admin` lands them on `/admin/dashboard`, not `/sales`. Their extra is a
**Sales Hub** tab (`components/HubLink.jsx`), and the Hub's header carries a **Sales portal** tab back. The earlier
`PortalNav`, which gave a rep only the Hub menu on Quotes and Invoices, is removed. The sales dashboard now shows the
portal menu for any non-admin. Never hide staff tabs from a rep again; cost visibility is still decided only by `canSeeCost`.
**Unit costs** (same day): all sales logins see cost on typed invoice lines, the quote profit panel and the **Unit costs** tab
(`/sales/catalog`, `catalogViewer`; a plain associate gets the list only, no holds or other Hub pages). The sales dashboard's
Profit KPI, the below-floor override, the order editor and the warehouse By vendor costs stay admin-only. Older "sales stay
cost-blind" wording elsewhere in this file is superseded for those surfaces.

## Referral partners are ORGANISATIONS with two links (SecondShop, added 2026-11-09)
Migration `0063_partner_org` (**run Run schema migration after deploy**). Owner: "set up his portal as if it is a SecondShop portal":
anyone at SecondShop can sign in, send clients, and track the sales; 10% of margin on every sale whichever link.
- **Team logins** (`partner_members`): `getPartner(email)` resolves a teammate to the ORGANISATION's primary row, so everything
  keyed by `partner.email` (clients, payments, statement) is shared. Admin: Team logins on `/admin/referral-partners`; any
  teammate can add/remove logins on `/partner` (`/api/partner/team`, organisation read from the SESSION). Removal keeps the row.
  A teammate cannot also be a partner, or on two teams. Revoke the organisation and every login loses access.
- **Two links.** `/join/<code>` = RESELLER link (account + reseller application). `/join/<code>/shop` = END-USER link: sets the same
  `bb_partner` cookie and opens `/shop?ref=<CODE5>` so RefCapture/checkout apply the code. Both put the buyer under the partner.
- **The end-user code** (`ensureCustomerCoupon`, e.g. `SECONDSHOP5`) is a plain percent coupon, `commission_pct` 0 (the partner is
  paid by `lib/referral-partners.js`, NOT the coupon/affiliate system), made lazily and kept in step with
  `referral_partners.customer_pct` (default 5; 0 switches it off; max 30). Same checkout floors as any typed code.
- **Attribution at checkout** (`attachPartnerForOrder`, after `upsertCustomer`): the applied code, or the partner cookie, puts the
  buyer under the partner if they have none (`partner_set_by = 'order link'`). Never moves a customer already under a partner.
  Commission is 10% of profit AFTER the 5%, because profit already subtracts the coupon.
- **"Member" is now "Reseller" in everything a customer or the owner reads** (application, agreement, emails, admin labels).
  Plain accounts need no approval; resellers are approved by hand. The agreement text changed, so `MEMBER_TERMS_VERSION` is
  2026-11-09 with a new pinned hash. Internal names (`role=member`, `/account/member`, `/admin/member-pricing`) are unchanged.
- **Two commission rates (owner, 2026-11-09): 20% of profit on reseller sales, 15% on sales made with the end-user code.** The retail rate is DERIVED, `commission_pct - customer_pct`, because the customer's discount comes out of the partner's share. An order counts as retail when its `coupon_code` is the partner's end-user code (current or an old alias, e.g. SECONDSHOP5). Everything else, including manual invoices, earns the full rate. SecondShop is set to 20%.
- **Transparency (owner, 2026-11-09):** each order on `/partner`, the statement and its CSV shows sale price, discount, PROFIT, rate and commission, and the page spells out how profit is worked out. The unit cost is never sent, but on a one-unit order profit reveals it by subtraction, which was accepted. `docs/partner-program/` holds the overview PDF given to Jayson.
- **A partner is paid on PROFIT (default) or on PRICE** (`referral_partners.commission_basis`, migration 0065, set on `/admin/referral-partners`). Price basis = `price_pct` (8) of the sale price on reseller orders, `price_pct_retail` (6) on end-user-code orders, price being `subtotal - vendor_subtotal - discount`, and capped per order at `price_cap_pct` (35) of that order's PROFIT, so a thin sale never pays more than it made. The overview PDF offers both as Option A / B; set the basis when SecondShop chooses.
- **The link code can be changed** (`setPartnerCode`, "Link code" on `/admin/referral-partners`, migration 0064). The old code is kept in `partner_code_aliases` so links already sent still work; the end-user discount code follows (JAYSON5 -> SECONDSHOP5; the old discount code stops working). Refused if the new code, or its discount code, is taken.
- Not built: visit counts per link (one count for both), commission paid to individual teammates.

## Lead generators inside a partner organisation (Aljo Systems, phase 1 added 2026-11-12)
Design and the two guides for Aljo and their generators: `docs/partner-program/aljo/` (DESIGN.md is the plan; build in 6 PRs).
Phase 1 = migration `0067_partner_roles` (**run Run schema migration after deploy**), `test/partner-generators.test.mjs`.
- **`partner_members.role`**: `admin` (default, so SecondShop is unchanged) or `affiliate` (a lead generator). **`getPartner()` is
  admin-only on purpose**: every existing partner screen and route (clients, money, statement, request, team) asks it, so a generator
  is refused by all of them without any of them knowing generators exist. Generators are read with `getPartnerSeat()` instead
  (`{ org, role, name }`; `org` is a scoping key, never sent to a browser). **Any new partner-facing route must use one or the other
  deliberately.** The test calls the real routes as a generator and requires 403.
- **`referral_partners.generators`** is the switch (OFF by default; `addTeamMember(..., role:'affiliate')` is refused until an admin turns it on at
  `/admin/referral-partners`). **`lead_pct`** (default 10) = % of PROFIT when our reps close a sale from the partner's leads.
- A generator's invite email says nothing about commission. Only admin logins may add or remove logins.
- Owner decisions 2026-11-12: **no consent tick on leads** (the person contacted the generator, which is the inquiry); commission is a % of OUR PROFIT
  (reseller 15, code sales 10 = 15 less the 5% customer discount, leads we close 10 — editable per partner); everything else per DESIGN.md section 9.
- **Generators are ON for every organisation by default** (owner, 2026-11-12: "organisations add generators automatically, no extra work for me"): `referral_partners.generators` defaults true and is only a KILL SWITCH. Guard rails instead of a gate: max `MAX_GENERATORS` (100) per organisation and 30 added per hour. Adding one creates their login and emails them a set-password link.

### Phase 2 — leads (added 2026-11-13; migration `0068_partner_leads`, also created idempotently at runtime by `ensurePartnerLeadSchema`, so nothing has to be pressed)
`lib/partner-leads.js`, `lib/partner-lead-rules.js` (no imports; also used by the browser form), `lib/partner-attribution.js`, `components/PartnerLeadDesk.jsx` (`/partner`, both roles),
`/api/partner/leads`, `/admin/partner-leads` + `components/PartnerLeadQueue.jsx` + `/api/admin/partner-leads` (STAFF: sales, reps, admin), `/api/cron/partner-leads` (hourly, heartbeat + `EXPECTED`), `test/partner-leads.test.mjs`.
- A partner lead is an ordinary `leads` row (`partner_email`, `partner_member_email`, `source='referral'`, warm, owner NULL). **Consent: no tick** (owner); the generator picks how the person reached them.
- **FIRST IN TIME WINS**: advisory lock on phone + email, check, insert, in ONE transaction, with partial unique indexes under it; refused if the person is any lead, any customer, or a partner login. The second sender gets one fixed sentence (`DUP_OTHER`) and a saved notice: **never who, when, which organisation, or that they are a customer**. Only an organisation's own admin sees who sent a duplicate, and only inside that organisation (`partner_dup_attempts`).
- **The sender sees a derived status, never a note, rep or number** (`partnerStatus`): Sent, With our team, Called, In conversation, Quote sent, Sold, Completed, Not interested, Couldn't reach, Wrong number, Not counted. **Sold/Completed need a real counted order for the customer the lead became** (`SALE` predicate, so a cancelled order takes it back).
- **Our team claims** from `/admin/partner-leads` (conditional UPDATE, so two reps cannot both get it), then works it with the Sales Hub's own `logLeadActivity` / `setLeadStage` / `convertLead`. A rep is NOT made the owner of a partner's customer (`convertLead`): the customer is stamped `partner_email` + `partner_member_email` instead, so no account earns on two plans. New lost reasons: `wrong_number`, `junk`.
- New-lead email is batched (one per 10 minutes, to `PARTNER_LEAD_NOTIFY_TO` else `SALES_EMAIL`) and AWAITED; unclaimed after 2 hours is chased hourly. Ceilings: 10 leads per 10 minutes, 40 a day per login.
- **The owner's backend: `/admin/partner-portfolio`** (admin; Reports hub entry + a "Partners" tab; `lib/partner-portfolio.js`, `/api/admin/partner-portfolio`): every organisation with generators, leads sent/reached/sold/completed, duplicates, orders, earned/pending/paid/owed, per-generator rows, flags (owed, missing costs, no leads in 14 days, idle generators, quality) and the change log. Read-only, recomputed from the same sources the partners' own pages use.

### Phase 3 — each generator's own code, and who gets credit (added 2026-11-13; migration `0069_partner_generator_codes`, also created at runtime)
`ensureGeneratorCode` / `syncGeneratorCodes` / `generatorLink` / `partnerByCouponCode` in `lib/referral-partners.js`, `attachFromLeadForOrder` + `reconcilePartnerLeads` in `lib/partner-attribution.js`, `test/partner-codes.test.mjs`.
- **A generator's code is a coupon** (`ALJO-ANNA`, then `ALJO-ANNAB`...), made the moment they are added, same discount as the organisation's `customer_pct`, `commission_pct` 0. **The code does NOT carry the percentage**, so changing the discount edits the coupon in place and posted links keep working. `customer_pct` 0 = no coupon. Removing a generator switches their coupon off for NEW orders; sales already credited keep their credit. Link = `/?ref=CODE` (RefCapture + checkout apply it).
- `partnerByCouponCode` resolves a generator code to the ORGANISATION with `member_email` set. `customers.partner_member_email` is who is credited.
- **Credit order at checkout (`attachPartnerForOrder`): 1. a creditable lead for this buyer (first in time wins, whatever code they type), 2. a code, 3. the partner cookie.** A lead is creditable for `LEAD_CREDIT_DAYS` (90) unless it was marked junk or wrong number. A customer already under a partner is NEVER moved. The partner's own team (primary or member) buying earns nothing (`own`, commission forced to $0 in `partnerReport`).
- **The safety net** (`reconcilePartnerLeads`, in the hourly partner-leads cron): a creditable lead whose person became a customer AFTER it was sent is linked and the customer stamped, for the rep who forgot to press Convert.
- **Commission classes in `partnerReport`**: an order with a code (organisation's or a generator's) earns the retail rate (pct less the customer discount); an order from a lead-sourced customer (`partner_set_by = 'lead'`) earns `lead_pct`; everything else the reseller rate. Each order carries `source` (`code` / `lead` / `reseller`) and the partner page says which. Price-basis partners ignore `lead_pct`.
- Generators see their code, link, discount and a COUNT of orders from their customers (and how many delivered), never money. Organisation admins see each generator's code and order count.
- Not built: per-generator link visit counts (visits are per organisation link only), and an email to a generator when someone uses their code.

### Phase 4 — the screenshot reader (added 2026-11-13; migration `0070_partner_screenshots`, also created at runtime)
`lib/lead-screenshot.js`, `/api/partner/leads/screenshot` (upload + read), `/api/partner/screenshot?id=` (view), `components/PartnerLeadDesk.jsx` ("Fill it in from a screenshot"), `test/partner-screenshots.test.mjs`.
- **The reader proposes, the generator confirms.** The result only fills the lead form; their Send creates the lead through the same duplicate rule as any other. Same discipline as `lib/pdf-stops.js`. Model: `LEAD_READ_MODEL`, else `INTAKE_MODEL`, else `claude-sonnet-5`; needs `ANTHROPIC_API_KEY`. The reader is given no tools; its reply is parsed as JSON and **every field is checked and capped (`cleanCandidates`), unknown keys dropped, so text inside a screenshot can steer nothing.** A phone that fails `validPhone` is flagged "looks incomplete", never corrected. Up to 5 people per picture; the form asks which.
- **It is optional.** No key, a failing call, nonsense back, or nobody in the picture: the generator is told in plain words to fill the form by hand and the picture stays attached. **No user-facing text says how it was read** (owner's rule: nothing is labelled AI); a test greps for it.
- **The picture is private and short-lived.** Real type decided by magic bytes (PNG/JPEG/WebP only; an SVG is refused), 4.4MB max (the phone shrinks to 2200px first: text needs more pixels than a photo), private Blob store `partner-leads/…`, `partner_screenshots` row per upload (hash flags a repeat). **Readable only by our staff, the sender and that organisation's admins**, everyone else gets the same 404. Deleted after `SCREENSHOT_KEEP_DAYS` (90) from upload, a never-used one after 7 days, by the hourly partner-leads cron (`purgeOldScreenshots`); the lead stays. **30 uploads a day per login, 400 per organisation.**
- A screenshot can be attached once, only by the login that uploaded it (`leads.screenshot_id`, `intake='screenshot'`); the rep's first line says the details came from a screenshot and the queue card links to it.

### Phase 5 — the posting kit and the nightly take-down email (added 2026-11-13; migration `0071_partner_posting`, also created at runtime)
`lib/partner-posting.js`, `components/PartnerPostingKit.jsx` (on `/partner`, both roles), `/api/partner/posting` (+ `/zip`), `/api/cron/partner-digest` (23:00 and 00:30 UTC, heartbeat + `EXPECTED`), `lib/photo-zip.js`, `fbCaption(u, partner)` in `lib/fb-kit.js`, `test/partner-posting.test.mjs`.
- **The kit** = the staff Facebook kit (`lib/fb-kit.js`) with the generator's own link (`/product/<sku>?ref=CODE`) and code in the caption. **Public prices only** (units decorated with NO session); the listing shape is a whitelist, so cost, member price and clearance floor cannot reach a generator. Our own stock only. Nothing talks to Facebook: they copy, save photos, post by hand.
- **"I posted this" is a database row per login and unit** (`affiliate_posts`), not browser storage. `gone_at` = first seen no longer for sale; `taken_down_at` = they said they took it down. The organisation's admins see per generator: listings up, sold-but-still-up, and LATE (over a day); the portfolio flags late ones.
- **"Gone" = sold, delisted, or held for a customer for longer than a card checkout** (`goneSkus`: a reservation expiring more than `RESERVATION_MINUTES + 5` minutes from now). **A 30-minute checkout hold is NOT gone** (`unavailableSkus` counts it, which would tell twenty people to delete a listing whenever somebody opened checkout). A unit that comes back clears `gone_at`.
- **An untrusted stock read says nothing** (`readStock`): `getAll({ strict: true })` failing, empty, or under half of last night's snapshot returns `ok: false`; the kit pauses, `setPosted` refuses, and the digest sends NOTHING (the cron answers 503 so the health email names it). Otherwise every posted unit would read as sold.
- **New = not in last night's snapshot** (`stock_daily`, written by the digest; `products` has no arrival date). No earlier snapshot = nothing is new.
- **The nightly email** (generators: their take-down list + new items; each organisation's admins: a roll-up of who still has sold listings up). A service message about their own work, not marketing. **Each recipient's row for the day is claimed BEFORE sending and given back if the send fails or is skipped** (staging, no mail key), so it cannot go twice and a failure is retried by the second cron run. `?dry=1` counts without sending or recording a snapshot.
- Not built: Facebook account checks, a per-generator "late" nudge email, and unit photos for units still in cleaning (stock photo only until RS Ops lists real ones).

## Referral partners (added 2026-11-09)
`lib/referral-partners.js`, migration `0060_referral_partners` (**run Run schema migration after deploy**), `/partner` (the partner's own page),
`/admin/referral-partners` (ADMIN; on the Reports hub), `/api/admin/referral-partners`, `test/referral-partners.test.mjs`. Owner's rule: **Jayson
(jdriver13@live.ca) earns 10% of the PROFIT on every order his clients place.** A partner is NOT a staff role and NOT a rep: no `isSales`/`isAdmin`
path, so every other surface refuses them. Their clients live in `customers.partner_email`, deliberately separate from `owner_email` (the rep's
Employee Account on the tiered collected-sales plan) so one account never earns on two plans.
- **Nothing derivable is stored.** Orders, profit and commission are recomputed per read: the customer's orders via `ORDER_MATCH` (email, phone, merge
  aliases), `SALE` predicate (cancelled/refunded drop out), profit as the Daily P&L's (unit price less cost, plus discount/trade-in lines, less coupon;
  seller lines out). **Per order, floored at $0** (a loss earns nothing and claws nothing back). A unit with no cost counts as zero profit and is reported.
- **Basis is the ORDER (accrual), not money collected**, and the owner did not specify otherwise; unpaid invoice-backed orders already count in `SALE`.
  Confirm with the owner if commission should wait for payment or delivery.
- The partner sees client name, order number, date, items, pre-tax total, live status and commission. **Never a cost or a profit figure** (commission at 10%
  does imply profit). The partner is read from the SESSION; only an admin may preview with `?as=<email>`.
- **The owner creates the partner's login** (2026-11-09): saving a partner makes the `users` row if there is none (password nobody knows) and emails a 7-day single-use
  set-your-password link (`invitePartner`, a reset token with `expires: '7d'`); "Send sign-in email" sends another, and the link is shown to the owner if the email fails.
- **The sign-up link** (2026-11-09, migration `0061_partner_code`): each partner has a `code` made from their first name (`jayson`, `jayson2`...), link `<SITE_URL>/join/<code>`
  shown with a Copy button on `/partner`. `/join/<code>` sets an httpOnly 30-day cookie `bb_partner` (active partners only) and redirects to `/resellers`. The account that then
  signs up (password or Google/Microsoft) or an existing signed-in one that applies for membership is put under the partner (`attachPartnerFromCookie`). **An account already
  under a partner is never moved**, and the attach never throws into signup. It links the CUSTOMER record on first sight; it does not approve membership.
- **Part 2** (2026-11-09, migration `0062_partner_features`, **run Run schema migration**): (1) **Payments:** `partner_payments`, recorded by an admin on
  `/admin/referral-partners` ("Record a payment" = money ALREADY sent; it moves nothing), voided never deleted; balance = EARNED less payments, can go negative
  after a refund. (2) **Earned vs pending:** earned = order `delivered` AND no open/partial invoice; everything else counted is pending. (3) **Alerts:** a signup
  through the link emails the owner and the partner (best effort, awaited, never throws into signup); the page shows opened / signed up / applied / approved.
  (4) **Contact details** of his own clients (email, phone) on his page. (5) **Statement:** `/partner/statement?month=` (print) and
  `/api/partner/statement` (CSV), cut from `partnerReport` so they cannot disagree; CSV cells are neutralised against formulas. (6) **Ask for a quote or order**
  (`/api/partner/request`): an UNASSIGNED customer follow-up + email to the owner; only for the partner's own clients, 10/hour. (7) **Visits:** `/join` records one
  row per random browser id (`bb_pv`) per day, bots ignored. Member pricing is NOT automatic: his clients still need approval on the Resellers page.
- Clients are put under a partner by an admin (search customers, reason required, audit-logged). **Not built:** auto-assigning a client who signs up online
  naming the partner (the signup "Referred by" box is not on main yet), and a payout/statement record (nothing records that commission was paid).

### The pitches are written against the rate sheet (2026-11-09)
`lib/sales-content.js` (all of John's scripts), `/sales/resources`, printable `/sales/resources/leave-behind/<segment>`, `test/sales-content.test.mjs`.
- **Every price comes from `lib/addons.js` / `ZONES`**, and the test fails if a script quotes one that differs. **Every promise is one the
  rate sheet allows**: orders in by 3 p.m. the day before, scheduling within 2-3 days, same-floor moves, photos + signed POD. The test fails on
  "same day", "next day", "emergency", "24-hour". Insured is confirmed and may be claimed.
- **Restoration is ON HOLD** (`hold` on its pitch; no leave-behind): it waits for the owner to confirm WSIB / compliance paperwork. WSIB is
  never named in anything a rep says. Remove `hold` only when the owner confirms.
- Three segments are marked start-here (property management, retailer, contractor); the Hub's lead `SEGMENTS` list carries all eight so a lead
  can be filed under the segment its script is for (`segmentKey` in `lib/leads.js` maps free-text to them).
- The leave-behind prints the COMPANY's contact details, never the rep's login address.

## The rep's agreements are signed in the Sales Hub (added 2026-11-10)
`lib/employment-terms.js` (the text, PURE), `lib/rep-agreements.js`, migration `0065_rep_agreements` (**run Run schema migration**; the table is also created on
first use), `/sales/agreement` (+ `/sales/agreement/copy`), `/api/sales/agreement`, `/api/admin/rep-agreement`, `components/RepAgreement.jsx` +
`RepAgreementAdmin.jsx` (card on `/admin/sales-commission`), `test/rep-agreements.test.mjs`. Source: the Drive drafts "Employment Agreement – John Tobias
(DRAFT v2)" and "Confidentiality & Non-Solicitation Agreement".
- **Section 4.2 is BUILT from the tiers in force** (`getTiers()`), never typed, so what a rep signs can never promise a rate the system does not pay. Changing a tier
  changes the text and the page's hash, so a page opened before the change refuses to sign ("reload and read it again").
- **Signing = reads both to the end, types full legal name + home address, ticks the box, presses Sign.** Stored per document (`rep_agreements`): the exact text
  (with name and address), its sha256, time, IP, browser. One signature per document per version (unique index); both documents or neither (one transaction).
  Identity is the SESSION; only a rep signs (an admin may read). The signed copy is `/sales/agreement/copy` (Print / Save as PDF), a downloadable .html, and an
  email to the rep and `SERVICE_EMAIL` (a mail failure never undoes a signature).
- **SIGNING STAYS CLOSED until an admin opens it AND no [bracket] is left in the text.** The drafts carry decisions only the owner can make (company registered
  address, normal hours, days commission is paid after employment, benefits, mileage): `FIELD_DEFS`, filled on `/admin/sales-commission`
  (`rep_agreement_fields`). Both documents say in Drive that they are drafts for an Ontario employment lawyer; the "[Lawyer to confirm wording]" note on the
  probation / no-notice clause is NOT in the signed text, so that review is still the owner's to get. Changing wording means a new `EMPLOYMENT_TERMS_VERSION`.
- **The company countersignature is a separate admin act** (typed name, `countersign`); until then every copy says "Awaiting the company's countersignature".
- Not built: a PDF generated server-side (the browser's Save as PDF is used), a drawn signature, signing by anyone but the rep.

## Offers on units (added 2026-11-14)
`lib/member-offers.js`, `lib/member-offer-rules.js` (pure), migration `0074_member_offers` (**run Run schema migration**; table also created on first use), `/admin/offers` (ADMIN, nav "Offers"),
`/api/offers` (anyone), `/api/account/offers` (approved members), `/api/offers/respond` + `/offer/<id>?t=` (a guest's emailed link), `components/{MakeOffer,MemberOffers,OfferStatus,AdminOffers}.jsx`, `test/member-offers.test.mjs`.
- **An offer is a request.** Nothing changes until an admin ACCEPTS or COUNTERS. Accepting holds the unit for the buyer (a `reservations` row with no order, like a rep hold): **4 hours for a reseller, 24 hours for a retail customer** (`OFFER_HOLD_HOURS` / `PUBLIC_HOLD_HOURS`, owner 2026-11-15, retail changed 2026-11-16). **Once the offer is checked out, the order must be PAID within `OFFER_PAYMENT_HOURS` (12)**: `cancelUnpaidOfferOrders` (lib/reservations.js, run hourly by `/api/cron/offer-orders` and inside `expireReservations`) cancels an unpaid `pending_payment` order linked from `member_offers.order_id`, which voids its web invoice, frees the unit and emails the customer. A manual invoice's order is never swept. An admin marks the order confirmed when the e-transfer lands, so that has to happen inside 12 hours.
- **An expired accepted offer can be REACTIVATED by an admin** (`reactivateOffer`, "Reactivate" on the Expired tab, 2026-11-16): the agreed price stands, the unit is held again for the full hold (24h retail / 4h reseller) if it is still available, status goes back to `accepted`, the buyer is emailed ("you have N hours to confirm the order and pay") and it is audited (`offer.reactivate`). Refused if the unit sold or another buyer holds it. The 12-hour pay-after-checkout sweep still applies once they check out.
- **Floors, checked on submit AND on accept/counter, never shown to the buyer ("too low" only):** member = max(cost, cost+10%/$200 member floor, consignment floor); **public = max(cost, cost + 25%, consignment floor)** (`PUBLIC_MARGIN_PCT`). Must be below what the buyer pays today.
- **Public offers need name, email, phone**; the offer waits until the guest presses Confirm on the emailed link (GET shows, POST acts), and **admin cannot accept an unconfirmed one**. Honeypot, `isBlocked`, disposable-domain refusal, 5 live offers / 15 a day per email, 10 a day per IP. An unconfirmed offer lapses after 3 days.
- **Everything goes through the admin queue** (owner's choice, 2026-11-14); there is no auto-accept. Admin only because the queue shows cost and margin.
- **The agreed price is applied in `decorate()`** (so cart, product page and `/api/checkout` agree), only while accepted and unexpired, and only ever lowers a price. The buyer is a signed-in member (by email) or a browser holding the `bb_offers` cookie set from the emailed link (a bearer link, like a coupon). `offerScope` returns null (no DB hit) for everyone else.
- Checkout and `/api/availability` treat a unit held for the buyer's own accepted offer as available to them; the order transaction marks the offer `purchased` and clears the hold before the normal reservation.
- Not built: auto-accept thresholds, an offer history for staff on the customer page, and SMS.

## The manager runs the BUSINESS, and acts before it reports (added 2026-11-16)
`lib/manager-business.js` (the business checks), `lib/manager-actions.js` (what it does, and the log), migration `0076_manager_actions`
(also created on first use), `test/manager-business.test.mjs`. Extends the Voice Manager above: that was a TECH-health scanner (photos,
backups, sync) with no view of sales, deliveries or money, which is why it sounded like a reminder bot. Owner's instruction: **act, report after.**

- **The scan now carries the business**: invoices past due (dollars, oldest/largest first), quotes expiring within two days, stops today and
  tomorrow with no driver, confirmed delivery orders not on the board, web orders unpaid over two days, overdue customer follow-ups, supplier
  bills unpaid over 30 days. Each is read-only, a check that fails degrades to "nothing found" and never throws, and an issue may name a
  `fix` (the remedy that clears it). Add a check to `BUSINESS_CHECKS`.
- **It acts on its own, within a fixed line** (`REMEDIES` in manager-actions.js, run by `runManagerPass` BEFORE it decides to ring, then the
  scan is re-run so it only rings about what is left): raise ONE unassigned follow-up per expiring quote / overdue invoice (never doubled),
  put confirmed delivery orders on the dispatch board, email the dispatch desk once a day about tomorrow's unassigned stops, refresh stale stock.
- **By voice it can also** put a named driver on a stop, raise a follow-up for a named customer, pull orders, say how the day is going
  (`business_snapshot`: counts only) and list what it did. Names are MATCHED, never guessed: no match or several is a question back.
  These run immediately; the four older fixes (photo copy, sync, close stale stops, backup) STILL need the second-turn yes.
- **EVERYTHING IT DOES IS LOGGED AND REPORTED** (`manager_actions`): the next call opens with "While you were away I did N things",
  and when no call is placed the pass emails `SERVICE_EMAIL` the same list. Reported means SAID (marked only when the call is answered).
  /admin/manager lists them. A dedupe key means a once-a-day action cannot repeat.
- **SUPERSEDED 2026-11-17 (owner): see 'The Manager team' below. The autonomous passes (`manager-actions.js`) still have NO money tools, and a test still enforces it; the VOICE tools now include pricing, invoices and the tracker behind a gate.**
- **HARD LIMITS, enforced by test:** no tool or import for money in or out, refunds, invoices, prices, coupons, store credit, cost, or
  anything sent to a CUSTOMER. A voice request for those gets "that needs you on the screen" plus an offer of a follow-up task so the sales team rings.
- **Not built:** inbound calls, texting the team (SUPERSEDED 2026-11-18: see 'The Tech Manager, and texting staff'), choosing a driver itself (it only assigns when told),
  per-rep nudges, quota pacing, and acting on a recommendation it was not asked about beyond the list above.


## The Manager team — a General Manager plus Delivery and Sales managers, answered by phone (added 2026-11-17)
`lib/manager-policy.js` (pure: callers, departments, tiers, stale-stock and payment-matching rules, day report),
`lib/manager-tools.js` (the tools), `lib/manager-payments.js` (e-transfer scan), `lib/manager-report.js` (per-task and end-of-day email),
`lib/delivery-rates.js` (rate sheet as code), `lib/route-plan.js` (route with an end base), `POST /api/manager/inbound`,
`/api/cron/manager-payments` (every 30 min), `/api/cron/manager-report` (01:00 UTC = 8/9pm Toronto), migration `0078_manager_team`
(**Run schema migration after deploy**), `test/manager-team.test.mjs`. Owner's decisions, 2026-11-17:

- **Reports to the owner. One voice, three hats.** `manager_calls.dept` = gm | delivery | sales; the GM has every tool, the department
  managers a subset (`DEPTS` in the policy file), and `switch_department` changes hat mid-call. A department's work rolls up into the GM's
  end-of-day report. Every action carries `detail.dept`.
- **Inbound calls (owner or Ravi only).** Point a Twilio number's "A call comes in" webhook at `/api/manager/inbound` (`?dept=delivery|sales`
  optional). Twilio signature AND caller ID on the allow-list (`callers()` in `lib/manager-policy.js`, read from env `MANAGER_CALLERS` = `Owner:<10 digits>,Ravi:<10 digits>`; **numbers are NOT in the source** (public repo, caller ID is spoofable) and unset refuses everybody); anyone else hears
  "private line" before any row is written. **Ravi has the same authority as the owner on a call** (owner named him); his name is on the call and
  in the notifications. Caller ID can be spoofed, so money still needs the read-back and a later-turn yes.
- **Tiers (`TOOL_TIER`).** `act`: done now, emailed after (assign drivers, windows, run order, non-price tracker cells, follow-ups, payments it can verify).
  `gated`: pricing and financials, read back and run only on a later turn after his yes (list price, reseller price, back-to-tracker price, stop
  charge/pay, tracker retail/condition/status, mark paid, record payment). `owner`: refund, discount, void: ONLY on his instruction, refused on a line with
  no recognised caller. Anything over $50 is read back as such (`OWNER_APPROVAL_OVER`). Refund by voice is MONEY-ONLY (`refundInvoiceAmount`); whole-invoice and
  per-line refunds stay on the screen.
- **It proposes price cuts itself.** `checkStaleStock` (a business check) finds units 90+ days on the tracker's Date Received with margin >= $150 and >= 20% of price;
  `stalePricing` suggests a lower price (never under cost + 10%, rounded to $10). The Manager rings with it; he answers yes / no / his own list AND reseller number.
- **Payments from service@rssolutions.ca.** `scanPayments` reads Interac "you've received" emails, matches each to ONE open invoice on exact balance, a date not
  before the invoice, and a name that agrees, and marks it paid itself (a web sale is confirmed through its ORDER, as the orders board does). A different name, several
  fits, an earlier date or no fit is stored in `manager_payments` as `flag_*`, announced once, listed by `payments_to_review`, and applied only by
  `match_flagged_payment` on his word. One row per Gmail message id, so a payment is never applied twice.
- **Notifications are email** (his choice): one per finished task (`notifyDone`, awaited, best-effort) and the end-of-day report. The report hour is a guess (8/9pm); change `vercel.json`.
- **Delivery pricing.** All CDA deliveries are WHITE GLOVE (full zone rate); only a stop that says threshold gets 80%. A CDA exchange = two haul-aways ($40). A washer/dryer install
  is priced as stacking only if the stop says stacked; otherwise it is not guessed — the Manager verifies from the crew's photos at end of day, THEN calls to confirm (`needsVerification`).
  The reissued sheet (A $95 / B $140 / C $225) is the default; the sheet's 200% exchange rule is not used.
- **Not built / limits:** it never sends money out of the bank, changes access, deletes, or contacts a customer (a test checks tool names). It cannot yet: whole-invoice or per-line
  refunds, store credit, quotes, coupons, reseller approvals, campaigns, ads, or the other ~70 tasks on the proposed list; they are added the same way (tool + tier + department). Prices/charges are not
  yet cross-checked against `lib/pricing.js` floors by the Manager itself (clearance refuses consigned stock under its floor). `delivery_board`/`price_stop` need a driving km: `plan_run` supplies it only with `GOOGLE_MAPS_SERVER_KEY`.
  Untested against a real phone call or the real mailbox.

- **HARD LIMITS, enforced by test:** no tool or import for money in or out, refunds, creating/editing/voiding invoices, prices, coupons, store credit, cost, or
  anything sent to a CUSTOMER. **ONE exception, added 2026-11-17 on the owner's instruction: it can RECORD that a payment already arrived** (below). A voice request for those gets "that needs you on the screen" plus an offer of a follow-up task so the sales team rings.
- **Not built:** inbound calls, texting the team (SUPERSEDED 2026-11-18: see 'The Tech Manager, and texting staff'), choosing a driver itself (it only assigns when told),
  per-rep nudges, quota pacing, and acting on a recommendation it was not asked about beyond the list above.

### The manager works a list itself, and can record "it was paid on Aug 20th" (added 2026-11-17)
`nextOverdueInvoice` / `searchOverdueInvoices` / `resolveInvoice` in `lib/manager-actions.js`; tools `next_overdue_invoice`,
`find_overdue_invoice`, `resolve_invoice`. The first call went badly: told there were 18 late invoices it asked the owner to check them, and
it answered a mis-heard name ("Roger") with "there is no Roger" and moved on. It now DRIVES: oldest first, "N of 18", "is it still open?",
and the prompt forbids telling him to go and look anything up.
- **paid** records the payment dated the day he says (`paid_on`, never future, max two years back - `normalizeBackdate`), for the full balance
  unless a part amount is given, through `recordInvoicePayment` (the ordinary path: invoice paid, payment ledger, order, stock). Method defaults to Other.
  **Revenue is booked on the INVOICE date, so this does not touch today's sales or any accrual sales figure**; the date moves the payment ledger and
  the cash-basis books (`finance-report`, ledger) to Aug 20th. To move the SALE itself use Edit invoice.
- **THE CUSTOMER IS NEVER EMAILED.** `markInvoicePaid` / `recordInvoicePayment` gained `{ silent }` (default false, nothing else changed): normally
  they send a "payment received, wait for pickup/delivery" receipt, which for an old sale is wrong. The manager always passes it; a test pins it.
- **still_owing** keeps it open, raises one unassigned follow-up (optionally due on a promised date) and is not asked again for two days. **skip** the same, no task.
  "Answered" lives in `manager_actions` (`invoice_review`), so a second call carries on where the first stopped.
- `find_overdue_invoice` searches EVERY late invoice (answered or not) by name, email or number, tolerant of speech errors (`nameScore`, edit distance;
  a substring only counts when the shorter side is 3+ letters, or a lone "t" in an email matches everyone).
- Every payment is in `audit_log` (`invoice.payment`, by "Manager (AI)") and in `manager_actions`. Refunds, voids, creating or editing an invoice stay with a person.
## The Tech Manager, and texting staff (added 2026-11-18)
`lib/tech-manager.js` (the pass), `lib/tech-manager-rules.js` (no imports: config, window, cooldown, wording, prompts), `lib/staff-texts.js`
(the ONE gate and log for texting staff), `/api/cron/tech-manager` (every 30 min, heartbeat + `EXPECTED`), `/api/admin/tech-manager` (ADMIN),
migration `0079_staff_texts` (**Run schema migration after deploy**), `test/tech-manager.test.mjs`. Owner's instruction: the managers can text
employees, and a Tech Manager manages the tech department, talks Tamil to the people who want it, and may swear at Dinesh (friends, both fine with it).

- **Texting staff = `staff-texts.js`, from every door.** The Manager team (`text_employee`, in the GM, Delivery and Tech hats, tier `act`: done now, logged, emailed after),
  the RS Manager assistant (`text_employee`, **admin only** through a new `manager` team in `people.js`, and a normal CONFIRMED write: read back, second message to
  carry it out) and the Tech Manager's own nudges. **Only an active employee (`employees.phone`) or a driver (`users.phone`) can be found**, by name / email / number
  from those two tables; the number is never taken from a request or a model, and a customer cannot be resolved, so cannot be texted. From the OPERATIONS number
  (`sendSms`'s default), never the marketing one. **Refused outside production** (`isProduction()`, stricter than sendSms's redirect). Every attempt, including refused and
  failed ones, is a `staff_texts` row (who sent, to whom, the text, status, reason, Twilio sid) and an `audit_log` row.
- **The Tech Manager only looks after the people on its list** (setting `tech_manager`, `people[]`), and does nothing until `enabled` is switched on. Three nudges:
  `shift_open` (a `staff_shifts` or `driver_shifts` row still open past `shiftLimitHours`, default 10), `no_parts` (a unit in repair with no parts marked after
  `partsGraceMinutes`, default 60) and `long_on_unit` (one tech on one unit past `unitLimitHours`, **default 3, a setting**). Send window 07:00-22:30 Toronto, a per-subject
  cooldown (`cooldownMinutes` 180) and a daily cap (`maxPerPersonPerDay` 4), counted from `staff_texts`. A failed or STOP-blocked send counts toward the cooldown so it is not retried every 30 minutes.
- **THE TONE IS A PER-PERSON SETTING, OFF BY DEFAULT.** `people[].banter` / `.lang` ('en' | 'ta'). With banter on, the prompt (`TECH_BANTER`) allows swearing and taking the piss, in Tamil
  street slang for a Tamil speaker, and keeps the driver assistant's limits: **never at anyone's race, religion, caste, sex, sexuality, body, disability or family, never about a
  customer or colleague, the instruction is said plainly, safety wins**. The text is also CHECKED after the model writes it (`messageOk`): a unit nudge must name the unit and a shift nudge
  must say clock out, or the plain template (English, or Tamil for a Tamil person) goes instead. **The same persona is added to the live RS Manager assistant** for anyone the config matches (by
  email or, for RS Ops crew who arrive by name, by name), replacing the drivers' road banter. Turn Dinesh's on or off with `set_person` on `/api/admin/tech-manager`; nobody else has it
  until the owner sets it. Dinesh is `din.dinesh4@gmail.com` (names `Dinesh`, `dinesh din`); **he is NOT on the list until somebody posts him** (a migration that seeds data would break the backup restore tests).
- **BENCH CONTRACT — the parts and time-on-unit nudges need ONE new route in RS Ops, which is a different repo and is NOT built.** `GET /api/intake/bench` (`x-rsops-key`) returning
  `{ units: [{ id, model, stage, assignedToName, assignedToEmail?, workingSince, partsMarked }] }` for our own lots' units in repair (`partsMarked` true when the parts-needed list has anything OR
  the tech marked "no parts needed"; waiting-for-a-part is excluded, it is a reason not a stall; no cost or price). Until it exists the pass reports `benchError` and the shift nudges still go.
  A silent half-check is the failure this is built against, so the dry run and the cron response both say it.
- **Dry run:** `GET /api/cron/tech-manager?dry=1` (cron secret) or `GET /api/admin/tech-manager?dry=1` (admin) lists who would be texted and the composed text, writes nothing and sends nothing,
  even when switched off or outside production (and says so in `notes`).
- **Env vars:** none new are required. It uses `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM` (operations number), `ANTHROPIC_API_KEY` (without it the plain templates go),
  `RSOPS_INTAKE_KEY` (+ optional `RSOPS_BASE_URL`) for the bench, `CRON_SECRET`. Optional `TECH_MANAGER_MODEL` (default `claude-sonnet-5-5`).
- **Not built:** the RS Ops bench route (above); replies to a nudge by SMS (an inbound text goes to `/api/sms/inbound`, which only records STOP; the conversation is through the RS Manager widget/voice);
  push notifications (a web page cannot reach a locked phone, same OS limit as live tracking, so nudges are SMS); a screen for the settings (the admin route is the interface for now).

## Meta lead forms -> boards, pulled by the Manager (added 2026-11-19)
`lib/meta-leads.js`, `lib/meta-leads-rules.js` (no imports), `/api/cron/meta-leads` (every 15 min, heartbeat + `EXPECTED`),
migration `0081_meta_leads_seen` (**run Run schema migration after deploy**), `test/meta-leads.test.mjs`. rs-solutions side:
`POST/GET /api/ops/meta-leads` + `src/lib/workshopMetaLeads.ts`.

- **Routing is by PAGE and FORM:** RS Solutions page (`656416010891883`, the default) + a form with "workshop" in its name -> the RS Solutions workshop
  Board (New column, tag "Meta lead"); any other RS form -> Sales Hub lead board, side RS; a page marked `bb` in `META_LEAD_PAGES` (`id:side,id:side`) -> Sales Hub,
  side Bargain Bay. Hub leads: source `social`, `created_by = meta-leads@system`, unassigned pool.
- **Dormant until configured, and LOUD about it.** Needs `META_LEADS_ACCESS_TOKEN` (or `META_ADS_ACCESS_TOKEN` if it carries `leads_retrieval` and the Pages are assigned to it)
  and `META_LEADS_KEY` (shared secret, set on BOTH this project and rs-solutions; at least 16 chars). The Manager's "Meta leads" check
  (`checkMetaLeads` in `lib/manager-business.js`) raises a high issue when the token is missing or the last pull failed, and when leads are untouched after 4 hours (both boards).
- **A lead is remembered (`meta_leads_seen`) only AFTER it landed on its board**; both destinations also dedupe on email/phone, so a repeat is harmless. An unreachable lead
  (no email and no 10-digit phone) is remembered and skipped. It never emails the person who filled the form; the office gets one "New Meta leads" email per pass that added any.
- Workshop-board leads are hidden from Dispatch, the chase cron and the voice agent until they pay (`workshop.metaLead` inside `isUnpaidApplication`), take no seat, and cannot use a pay link.
- **It is the Manager's chore, not just a cron it watches (2026-11-19).** Every pull that brings leads in is logged as `pull_meta_leads` in `manager_actions` (shows under "What the Manager did", read back on the next call). A failing pull's issue carries `fix: 'pull_meta_leads'`, so the unattended pass retries it. By voice: the `pull_meta_leads` tool (Sales Manager and General Manager; internal, no confirm needed). `test/manager.test.mjs` pins the Manager's tool list, so a new tool must be added there on purpose.
- Not built: Bargain Bay's Page id and a BB lead form (its Meta ad account is disabled for payment), lead-ad webhooks (this polls), auto-assigning pulled leads to a rep.

## The Manager's growth view and morning brief (added 2026-11-20)
`lib/manager-growth.js` (sales queue, lost demand, listing quality, pricing watch; pure scorers + read-only readers), `lib/manager-brief.js`,
`/admin/manager/brief` + `/api/admin/manager-brief` (ADMIN; on the Reports hub and linked from the Manager page), `test/manager-growth.test.mjs`.
Built because the Manager's unattended work was housekeeping only; nothing looked at how SALES were going.
- **READ-ONLY, and a test greps the file for writes, email, text, payment and photo-setting calls.** It ranks and reports; staff act. It never contacts a customer.
- **Sales queue:** Bargain Bay's open leads (not RS, not imported, not bought) plus abandoned carts with a unit still for sale, scored by heat, value, how long nobody has called, and a overdue next step. The score is a heuristic (`scoreLead` / `scoreCart`), not a measurement: change the weights deliberately.
- **Lost demand** reads `lost_reason = 'no_stock'` leads (the lead log) and sets each wanted category against what is live now (`matchesWanted`). It is only as good as reps marking leads; the page says so when empty.
- **Listing quality** only REPORTS (no price, above retail, no model, vague category, thin title, no condition, no cost). Fix at the tracker row: the sync overwrites site edits. Not auto-fixed on purpose: guessing a category or title is how a wrong listing goes live.
- **Pricing watch** is advice (stale 90+ days with margin, priced under cost + 10%, above retail). Changing a price still goes through Clearance / the tracker with the usual floors. `staleStockHits` moved here from `manager-business.js`.
- **Four new scan issues** (`biz-sales-queue`, `biz-lost-demand`, `biz-listing-quality` via `GROWTH_CHECKS`, spread into `BUSINESS_CHECKS`) so the call and the unattended pass can mention them. The voice `morning_brief` tool now includes a trimmed `growth` section (no new tool, so the tool-list tests are unchanged).
- **Not built:** the Manager does not raise tasks from the queue (abandoned carts already raise theirs), no scheduled email of the brief, and no automatic listing fixes.

## Uncalled leads are the rep's, and the rep's day is in the owner's report (added 2026-11-25)
`lib/lead-chaser.js`, `lib/rep-day.js`, `test/lead-chaser.test.mjs`; rs-solutions `GET /api/ops/activity?date=` (`src/lib/dayActivity.ts`).

- **Who is chased is a setting** (`lead_chaser.rep`, Voice Manager page -> Uncalled Facebook leads). Never hard-code it: this repo is public.
- The meta-leads cron texts that rep (operations number, via `sendStaffText`, kind `lead_chase`; EMAIL if no mobile is on file) only while CLOCKED IN, 10:00-19:00 Toronto,
  3h apart, 3 a day at most. An unreadable text log sends nothing.
- With a rep set, `biz-meta-leads-uncalled` reaches the owner ONLY if the last reminder failed to send.
- The 8pm report opens with the rep's day: calls (portal `call` activities + workshop Board spoke/tried notes), entries in both systems, hours.
- **RS Solutions admin has one shared password**: an entry counts for the rep only when it carries their typed name. Unnamed ones
  (sign-ups, payments, older card moves) are counted separately and credited to nobody. An unreadable source is said, never shown as zero.
- A workshop lead with a "tried" note no longer counts as "nobody has called".

## The Team board — chat and posts for the whole crew (added 2026-11-17)
`/team` (every crew member; nav tab "Team" with an unread badge, "💬 Team" on the driver app and a link on `/clock`),
`lib/team-board.js`, `lib/team-board-rules.js` (no imports), `components/TeamChat.jsx` (not `TeamBoard.jsx`, which is the Sales Hub owner view), `/api/team`, `/api/ops/team`,
migration `0077_team_board` (**run Run schema migration after deploy**), `test/team-board.test.mjs`.
Four fixed channels, each with **Chat** (running conversation) and **Posts** (titled notices, pinnable, "Got it" ticks): General, Sales, Warehouse, Delivery.

- **Who sees what comes from the SIGN-IN** (`memberFromSession`), never the request: driver -> General + Delivery; dispatch coordinator -> General + Delivery + Warehouse (moderates General and Delivery only);
  `/clock` employee (refurb, cleaners, techs) -> General + Warehouse; staff (admin/sales) -> all four; RS Ops crew -> General + Warehouse.
  One table of rights in `lib/team-board-rules.js`; a person in two groups gets the union.
- **RS Ops crew have no account here**, so `/api/ops/team` takes `RSOPS_INTAKE_KEY` + the person's NAME and ROLE from RS Ops' PIN session. Floor roles
  (associate, cleaner, tech, QA) get General + Warehouse; RS Ops `sales` / `admin` get all four like office staff here. **Same board, same identity on both
  doors:** a name matching exactly one active RS Solutions employee whose email has an account here becomes that account's key (`user:<id>`), so their own
  messages, "You" and unread counts agree whichever app they use; otherwise they are `rsops:<name>` shown as "<name> (RS Ops)". The match picks the key
  and display name only, never the account's groups. RS Ops' side: Team tab, `/api/team` proxy (name and role from the session, never the body).
- **General's Posts are the office's** (admin, staff, dispatcher post there); every other channel lets its own members post. Moderators (office, plus dispatch in Delivery)
  can pin, remove anyone's, and see who has ticked "Got it". Anyone removes their own.
- **Messages are never edited or truly deleted** (`deleted_at`, `deleted_by`); the author is stamped from the session. 20 messages a minute per person.
- **Chat messages can carry one photo** (`lib/team-photos.js`, migration 0140, also self-applied on first upload). Re-encoded (no GPS), private Blob `team/…`, served only by
  `/api/team?photo=<id>` to someone who can see that channel; a removed message's photo stops being served. No caption = body `📷 Photo`. `/api/ops/team` takes the same
  multipart send and `?photo=`; the RS Ops screen does not draw photos yet. Posts have no photos.
- **Search (added 2026-12-22):** one box over every channel the person can see, chat and posts, title / text / author, every word must match, newest 50, removed messages excluded
  (`searchMessages`, `GET ?search=` on both routes; the RS Ops screen does not call it yet). Tapping a chat result opens the page ending at that message.
- **Updates by polling (5s) while the page is open. No push, SMS or email** — a phone cannot be reached in the background by a web page (same OS limit as live tracking).
  Not built: other attachments, @mentions, direct messages, notifications.
- `/team` is in `proxy.js`'s allow-list so drivers (signed in on the dispatch host) can open it.
- **Drivers get the board INSIDE the driver app** at `/driver/team` (`app/driver/team/page.jsx`, same `TeamChat`), because the installed app's manifest scope and
  service worker only cover `/driver`; `/team` would open in a browser overlay. The stop list's "💬 Team" button (`components/DriverTeamLink.jsx`) carries the unread count,
  and `/team` redirects a driver-only login to `/driver/team`. No offline board: it needs a signal (the stop list itself still works without one).

### Manager batch 2 — 46 more tools (added 2026-11-17)
`lib/manager-tools-b.js` (listed beside the first batch by `lib/manager-tools.js`; **it must not import that file**), tiers and hats in
`lib/manager-policy.js` (`GM_ONLY` = the books and buying, held by the General Manager alone). Same rule as batch 1: every tool wraps the
function the admin screen calls, and `TOOL_TIER` decides when it runs.
- **Reads (22, done at once, trimmed by `brief()` to the top rows because it is a phone call):** customers, quotes, sales report, HST, payables, stock gaps,
  reorder list, abandoned carts, reseller applications, coupons, store-credit balance, unit location, loose ends, money at the door, follow-ups,
  affiliate payout run, vans, late stops, duplicate customers, open purchase orders, fill requests, health check, and `morning_brief`.
- **Acts at once (10):** customer note, complete a follow-up, move a stop to another day, reopen a stop, move a unit to a spot, post to the Team board
  (as "Manager (AI)"), record why a quote was lost, set a reorder level, raise cart follow-ups, book a revisit.
- **Gated (12, read-back and a yes on a later turn):** resend an invoice (reaches a CUSTOMER), convert / void a quote, coupon on or off, approve or reject a
  reseller, cancel a stop, confirm / reject door money, approve / reject fill requests (writes cost to the tracker), mark a supplier bill paid, record an
  affiliate payout already sent.
- **Owner-only:** issue store credit, apply store credit.
- **DELIBERATELY NOT TOOLS, whatever the owner asks by voice:** replying to or texting customers, campaigns and ads, moving money out of the bank,
  granting or revoking access, deleting or merging records, payroll runs. These break the standing guardrails (never contact a customer itself, never
  move money out, never change who has access, never delete). Merging duplicates is on the screen; `duplicate_customers` only lists them.
- **Not built, as no function exists to wrap:** a driver-on-the-way text, reviewing proof-of-delivery photos, forgotten clock-outs, expense sorting rules.

## Everybody's hours on the Payroll tab, drivers included (added 2026-11-17)
`lib/hours.js`, `components/HoursPanel.jsx` (top of the Payroll page, under the totals table), `GET /api/admin/hours?range=today|yesterday|this_week|last_week|two_weeks_ago|this_month|last_month` (or `from`/`to`; ADMIN),
`test/hours.test.mjs`. Reads BOTH clocks (`staff_shifts` and `driver_shifts`) in one shape: who is clocked in now, every shift with in/out times, per-person totals.
- Same rules as the Daily P&L / Profit tab: an open shift or one over `MAX_SHIFT_HOURS` is LISTED, never added into hours or money, and named in a warning. Staff cost = the rate on the shift; driver cost = `users.hourly_rate`; `paid_as_owner` is hours only. A day is the Toronto day the shift STARTED; weeks run Monday-Sunday.
- **Drivers and ride-along assistants appear under People and hours on the Payroll page** as soon as they are created in Dispatch (`listDriversForOffice`, "Drivers and assistants" table in `TeamClockAdmin`), with an hourly-rate box that calls the same `driver_rate` action as the Dispatch roster. A driver's rate is read live from `users.hourly_rate`, so it applies to all of their hours, shifts already clocked included (unlike staff, whose rate is snapshotted per shift).
- **Drivers are paid by the hour (owner, 2026-11-17), so their `driver_shifts` DO count in Earned / We owe** (`payrollWeek` in `lib/payroll-week.js`): hours x `users.hourly_rate`, same open / too-long / no-rate rules. An owner paid as owner is left out, and a driver shift that overlaps the same person's `/clock` shift is skipped so nobody is paid twice for the same time. Because `syncOwedFromClock` posts every week since Oct 19, this added driver hours retroactively to what is owed; anyone already paid outside the system for those weeks will show as owed until a payment is recorded.
- Someone on BOTH clocks (an employee row and a driver account with the same email) is warned about: their hours count twice.
- **Riders can add fuel** (owner, 2026-11-16: the assistant often pays and the driver forgets). `DriverShift` shows "Add fuel" to a rider; `/api/driver/fuel` files it against the van of the driver they ride with (that driver's open shift) and neither asks for nor stores an odometer reading from a rider.

## Sign-up chooses the account type, and records who referred you (added 2026-11-06)
`app/signup/SignupForm.jsx` (`ACCOUNT_TYPES`), `app/api/auth/signup/route.js`, migration `0051_signup_type_referral` (**run Run schema migration after deploy**).
Customer / Member-Reseller / Affiliate / Marketplace seller, each with a one-line description. Member and reseller are the same programme here.
It creates the same plain account for all four; the type only decides where they land next (`/resellers#apply`, `/affiliate`, `/marketplace/sell`),
because each of those is still approved by us. Nothing is granted by choosing one. `users.signup_type` / `users.referred_by` are written in a
separate best-effort UPDATE so a missing column can never cost a signup. Referral link: `/signup?ref=NAME-OR-CODE` (optionally `&type=seller`)
prefills the optional "Referred by" box; `RefCapture` also keeps it for affiliate checkout attribution. Google/Microsoft sign-up keeps the type
(via `next`) but not the referred-by text.

- **LANDMINE — an e-transfer staff already entered must never be entered again (INV-1410, 2026-11-17).** The scan matched on 'amount equals what the invoice still owes' only, and its only memory was the Gmail message id it had itself processed. A $550 invoice with one $275 deposit entered by hand still owed $275, so the same bank email matched exactly and was applied a second time, marking it paid. `matchPayment` now takes `recorded` (every payment a PERSON put on the ledger in the last 45 days, the Manager's own excluded) and flags `already_recorded` when one of the same amount lies within 3 days of the email; the apply step re-reads the invoice and the ledger at the last moment. Flagged, never applied: he says which invoice, if any.

- **THE RULE, for people as well as the Manager (owner, 2026-11-17): a second payment needs a second e-transfer.** `withPaymentCheck` / `vetEtransfer` in `lib/manager-payments.js` run in front of every place a PERSON records an e-transfer: the invoice screen (record a payment, Mark paid, and a quick sale taken as paid), Sarah's `mark_invoice_paid` / `record_invoice_payment`, the dispatch board's record-payment, and the door-money confirm. Other methods (cash, cheque, card, credit) are not checked. **A new payment-entry path must call it** (`recordInvoicePayment` itself is deliberately unchanged, so the Manager's own backed entries, bank-deposit matching and store credit are not checked twice).
  - **Refused (409, nothing recorded) only for a double:** a same-amount e-transfer already on the ledger within 3 days and no unused bank email for it (or, with the mailbox unreadable, the same amount again on the SAME invoice). One bank email backs one entry, across all invoices. The owner (admin) can record it anyway by typing a reason (>= 5 characters), which is written on the payment's note and in the audit log; staff, Sarah and dispatch cannot.
  - **Everything else is let through WITH a warning**, shown on screen and stamped on the payment ("NOT verified against a bank e-transfer email"): no bank email found, an email from a different name than the invoice, an email that predates the invoice, a typo'd amount (an unused email from the same person for another amount is named). Refusing those would stop real sales (late or other-mailbox e-transfers); staying silent is what let INV-1410 through.
  - **The bank email is claimed BEFORE the payment is recorded** (atomic insert into `manager_payments`, status `applying`), so two people clicking at once cannot both use it; a failed record gives it back. A staff payment is linked to its email by `manager_payments.note = 'payment:<id>'`, which is how the pairing in `pairStaffEntries` knows not to pair the same entry with a SECOND genuine email (this was a bug in the first version of the scan: it would have swallowed the second of two same-amount e-transfers). Voiding the payment gives its email back (`claimedIds`, `claimEmail`).
  - `unbackedEtransfers()` (Manager tool `unbacked_payments`, and a count in `morning_brief`) lists e-transfer entries of the last 10 days that no bank email backs, so a typo or a payment that never arrived is looked at rather than discovered at month end.
  - **Not covered:** a web order confirmed on the orders board (the order leads, the invoice mirrors it), and the Gmail lookback is 14 days, so a payment entered more than two weeks after the e-transfer reads as unverified. `__useTestBankEmails` is the test seam for the mailbox; never call it in production code.

## The Black Friday hero is a campaign, built from the live catalogue (changed 2026-11-17)
`components/BlackFridayHero.jsx`, `components/BfCountdown.jsx` (client), `lib/bf-hero.js`, `.bfh-*` in `app/globals.css`,
`test/bf-hero.test.mjs`. Replaces the one-unit 3D stage ("ONE UNIT. ONE CHANCE.", a "1/1 LEFT" badge on a placeholder dishwasher the
owner called cheesy, and which made a claim about a unit that was not actually a doorbuster). `app/page.jsx` uses it when the running
deal's hero has `scene: 'blackfriday'`; every other promotion still goes through the generic hero.
- **Every figure is a fact about stock we hold NOW**: "up to X% off retail" is the deepest markdown among the live slides, and "units on
  sale" is their count. Nothing is typed in. **Do not hand-write units or percentages into this hero.**
- **The slideshow shows EVERY unit still carrying the Black Friday banner** (2026-11-28, owner: "everything we have left on sale"), whatever
  its condition, one slide per model, biggest dollar saving first, with a thumbnail strip (`components/BfSlides.jsx`). `onSlides` in
  `lib/bf-lots.js` is the rule: own stock, clearance note "Black Friday", not coming soon. This replaced four auto-picked doorbusters, and it
  includes refurbished units that carry the banner. `bf-daily` (the email) still uses `inSale` / `pickDoorbusters`.
- **A sold model keeps its slide with a red SOLD OUT stamp.** Each model shown is snapshotted into setting `bf_lots_2026_all` (kept in step
  while it is live, new deals appended). A unit still listed but without the banner is dropped, not stamped. An empty catalogue read draws
  nothing; an unreadable setting writes nothing.
- **Slide names are short** (`lib/short-name.js`: width + kind, e.g. 33" Side-by-Side Fridge). The product page keeps the full title.
- **Lots are saved at the PUBLIC price (`clientPrice`)**, whoever renders first — never snapshot a viewer's price.
- "Sold" means "no longer available", so a 30-minute checkout hold also stamps a slide until it lapses.
- **No "one of a kind" / "one unit each" wording in anything customers see (owner).** Versioned legal documents were left as they are.
- **Refurbished = 3 months.** Any sentence that covers mixed stock uses `WARRANTY_SUMMARY` (lib/constants); feed text goes through
  `listedWarrantyMonths` (lib/specs). Never write a bare "one-year warranty" over a list that can hold refurbished units.
- **No code is mentioned unless one is live**: `promo.code` comes from the `BLACKFRIDAY` coupon (lib/deals.js); with none the hero names no code.
- The countdown ends 23:59:59 Toronto on `promo.ends` (`endOfTorontoDayMs`, DST-safe). The server renders the plain end date; digits appear
  after mount, so the cached HTML never shows a stale clock.
- **`.bfs-photo` needs `min-height: 0` and an absolutely positioned image** or the source file's height beats `aspect-ratio`
  (same trap as `.thumb`).
- Local preview note: a symlinked `node_modules` breaks Turbopack AND webpack dev here; `cp -Rc` (APFS clone) works instantly.

## The hours key — fixing hours without the owner's two-step code (added 2026-11-18)
`app/api/hours-agent/route.js`, env `HOURS_AGENT_KEY` (32+ chars, Production; unset = off = revoked), `test/hours-agent.test.mjs`.
The admin two-factor gate (`proxy.js`) covers every `/api/admin` route, so the AI manager (RS Manager / Claude in a session) could not
add or fix a shift unless the owner entered a code. **This is NOT a second way into admin.** Bearer-key route outside `/api/admin` that does
exactly three things: `GET` the hours report, `POST {action:'shift_create'}` and `{action:'shift_times'}` (same payloads as
`/api/admin/dispatch`). Nothing else (rates, payroll payments, invoices, bank) is reachable; any other action is a 400. Every write is an
`audit_log` row by `hours-agent` and the shift is stamped "edited by AI manager". Key lives in `~/.claude/secrets/hours-agent.key` on the owner's
Mac, never in the repo. Rotate: new value in Vercel + redeploy. Staff-clock (`staff_shifts`) edits are NOT covered; only driver shifts.
- **REFURBISHED units are NOT in the Black Friday sale (owner, 2026-11-18).** `inSale` in `lib/bf-hero.js` excludes them from the cards, from `topOffPct` (the headline can never be a refurbished unit's discount) and from the hero's "units marked down" count. They stay on `/clearance` and `/refurbished` like any other day.

## Where the money goes — the running split of the bankroll (added 2026-11-20)
`/admin/cash-split` (ADMIN; nav tab "Where the money goes", Reports hub, `lib/cash-split.js`, `lib/cash-split-math.js` (no imports), `test/cash-split.test.mjs`).
Owner's ask: after past cash erosion, a running total of how much of what we take in must go back into product, how much is set aside for labour
(for the day it was worked) and how much is profit. Built on `dailyPnl()` (which gained `productCost` = cost of units sold) so it agrees with the Daily P&L.
- **Four piles that add back to the sales to the cent**: product (cost of units sold), labour (staff wages + driver pay + driver hours), running costs
  (overhead, truck, fuel, other delivery costs), profit. A negative profit is shown as "eating into the bankroll", never hidden.
- **Stock still to put back = product sold less supplier-invoice subtotals in the same period** (`purchase_invoices`, null if unreadable). Only counts
  invoices that were recorded; POs received with no invoice yet are not in it.
- **Bankroll shown for comparison; only the stock still owed is taken off it.** Wages paid and bills paid are not tracked against these days, so labour and
  running costs are shown as accrued, not netted.
- Sales are on the invoice date (same SALE basis); units with no cost on file count as zero product, so product reads low until costs are entered.

## Shift editing
- **Fix times keeps an untouched box's exact seconds** (`keepRecorded`, both editors), a staff Out at or before the In means
  past midnight, and payroll judges a driver/staff overlap on the same quarter hours it pays; a shift it will not pay for
  overlapping is named on the Payroll page.
- **A shift over 14h is paid (up to 20h) once the office has fixed or typed its times** (owner, 2026-11-25): `edited_at`
  on a driver shift, `edited_by` on a staff one. `clockOut` clears a staff shift's `edited_by` and a rate backfill no longer
  sets it, so the mark means somebody checked the times. Saving Fix times unchanged confirms a real long day.

## The daily call list, and the daily Black Friday email (added 2026-11-25)
- **Call list** (`lib/lead-daily.js`, `/api/cron/daily-leads` 11:30 UTC, panel on `/sales/team`, setting `lead_daily`): each rep
  listed is topped up to N new leads a day (owner: 20), due that day, dealt in turn, warm then property managers / contractors /
  builders first, closest to Pickering first. Never a partner's lead, an owned one, or one without a phone. Emails Service@ when
  fewer than two days remain. Rep emails live in the setting, never in code.
- **A sales associate ON that list** may open `/sales/leads` for their own leads only (`leadViewer`, "My leads" tab): no import,
  no convert, no other Hub page, no cost.
- **Black Friday email** (`lib/bf-daily.js`, `/api/cron/bf-email` 15:00 UTC, panel on `/admin/campaigns`, setting `bf_daily`):
  OFF until switched on, Nov 26 to the chosen last day (default Nov 30). Designed email from live Black Friday units (see
  "Campaign emails are designed"), goes through `sendEmailCampaign` (consent gate and unsubscribe unchanged). Once per day.

## Campaign emails are designed (owner, 2026-11-29)
`lib/campaign-design.js` (pure), `lib/campaign-compose.js`, `emailHtml` in `lib/campaigns.js`, `test/campaign-design.test.mjs`.
- **Never send a plain, letter-style campaign** (the owner has said so twice). Banner, product photos, prices, buttons. The daily
  email and every `/admin/campaigns` email use it: subject = banner, typed message under it, 7 deals from live stock, with a Preview
  button. No stock with photos = nothing is sent. A Black Friday / Cyber Monday campaign shows only the marked units.
- **Price through `decorate(…, null)`.** The daily email first read `getAvailable()` raw and mailed pre-sale prices.
- **Photos only from our own domain and AJ Madison** (`emailImage`): square, and other manufacturer CDNs refuse mail image fetchers.
- Over 30% off retail prints "Final sale" on the card. Refurbished / Like New are not featured (the `inSale` rule).
- **Gmail tab:** it will normally be Promotions and no sender can force Primary (two plain tests on 11-25 landed there too). Do not
  strip the unsubscribe headers or write plain letters to chase it. Instead the email carries Gmail's Promotions markup
  (`promoAnnotations`: DiscountOffer + PromotionCard JSON-LD in `<head>`; Google decides whether to show it) and a line asking
  readers to drag it to Primary. SPF, DKIM and DMARC records exist for bargainbay.ca.

## Payroll: the double-count warning (added 2026-11-25)
`addPayment` (`lib/pay-ledger.js`) returns `needsConfirm` (route: 409, nothing written) when a bank line is counted as pay
while the person has a typed bank payment still waiting (10 days either side), or a bank payment is typed within 6 days of
transfers already counted. Amounts need not match: one week was typed as $725 and also counted as the two transfers that
made it up. Both screens ask, then resend `confirmDouble: true`. A new caller of `addPayment` must handle `needsConfirm`.

## Phone layout (2026-12-02)
The block at the end of `app/globals.css` ("Phones: header, menus and filters"). At <=760px `.header-actions` is
`display: contents` and the staff/vendor buttons (`.hdr-portals`) take their own row: in one row they squeezed the
logo to zero width and pushed the cart and menu off screen. **Test the header SIGNED IN as staff at 375px.**
`components/AdminNavShell.jsx` folds the portal tabs behind one button on phones; `/shop` filters sit behind
"Filters & sort".
Portal and dashboard tables (`table.admin` with a `<thead>`) become one card per row under 700px
(`components/StackTables.jsx` labels the cells; `data-nostack` opts out). Product pages pin price + Add to cart
to the bottom on phones (`.buy-bar` in `ProductBuyPanel`).

## Descriptions, features and size, by model (added 2026-12-02)
`data/model-specs.json` (by MODEL, spelled as the tracker spells it) + `lib/model-specs.js` (`specFor`, `dimensions`,
`productName`), `test/model-specs.test.mjs`. Feeds the product page (description, Features, Size and dimensions), its
meta title/description and Product + Breadcrumb JSON-LD, the Google feed, the website chat, shop search and the FB captions.
- **Only confirmed facts; every size keeps its `source_url`.** No size on file -> the page asks the shopper to call. Never
  copy a similar model's dimensions: a wrong width sends a fridge back from the doorway.
- Copy is by model: never price, condition or warranty in it.
- **A new model needs an entry.** The sync buttons name models with no size (`report.noSpecs`).
- The Google feed uses the PAGE's public price (`decorate`), and page `itemCondition` must match the feed's `g:condition`.
- Merchant Center (account 5585026654, bargain.bay.save@gmail.com) fetches `/api/merchant-feed` daily ("PRODUCTS SOURCE 2").
  `/api/merchant-local-inventory` (store code `GOOGLE_STORE_CODE`) is fetched daily too (local inventory source, connected
  2026-12-02 after removing the old Shopify data provider). Free local listings still needs Google's inventory verification.

  `/api/merchant-local-inventory` (store code `GOOGLE_STORE_CODE`) is built; connecting it in Merchant Center is a separate step.

## Shop growth features (added 2026-12-02)
- **Width filter** ("Fits up to N in. wide", /shop, `?width=`): `lib/widths.js`. A width is only one somebody STATED: title,
  `data/model-specs.json`, `data/specs.json` (looked up per model, source kept). Never read off a model number. Units with
  none are left out of the filter and counted on screen. New models go in `data/model-specs.json`.
- **Arrival alerts** ("Alert me", /shop, product and local pages): `lib/stock-alerts.js`, `/api/cron/stock-alerts` (hourly,
  9am-8pm Toronto). New = a SKU not seen when they asked. One message per contact per 20h, 6 months, unsubscribe/STOP wins,
  nothing sent or marked outside production. Texts go from the marketing number.
- **Delivery cost by postal code** on product pages: `components/DeliveryCheck.jsx` -> `/api/delivery-quote` (postal alone).
- **Local pages** `/appliances/<town>` (`lib/local-areas.js`; give each true, specific text) and **guides** `/guides`
  (`lib/guides.js`; no rule lives only there).
- **Review follow-up**: one email 3-10 days after delivery, `lib/review-reminders.js`, `/api/cron/review-reminders`.
  **OFF until `REVIEW_REMINDERS=on`.** Everyone is asked alike (no review gating).
- Migration `0091_stock_alerts` (also created at runtime by `lib/growth-schema.js`).

## Every member is a referral partner (added 2026-12-02)
`ensureMemberPartner` / `endMemberPartner` / `syncMemberPartners` at the foot of `lib/referral-partners.js`, `test/member-codes.test.mjs`. No migration.
- An approved member gets a `referral_partners` row marked `granted_by = 'member-programme'`: made on approval, on their first visit to `/account/member`, and by the nightly pass. Own code from the business name, `/join/<code>/shop` link (5% off), `/partner` page.
- **Deal (owner chose 2026-12-02):** 6% of sale price on a client's purchases, 8% when the client is an approved reseller, capped at 35% of profit. `generators` off, no team panel. **Members are never shown profit or cost** (page, statement, CSV).
- Ending membership revokes only a programme-made grant; a hand-made partner is never touched, and one the owner revoked by hand stays off.
- An approved member signed in cannot apply ANY member's client code on top of reseller pricing. A typed partner code still credits the partner when an automatic promotion beats it.
- No owner "first sign-in" email for members; the partner portfolio hides members with no clients.

## Set-only units (added 2026-12-03)
`lib/set-only.js` `SOLD_WITH` maps a SKU that may not be bought on its own to the partner it needs (first: Electrolux
washer S-ORD116266-023 with dryer S-ORD116266-024). The cart adds the partner, removing the partner removes both, checkout
refuses the unit alone, and it is left out of the ad feeds. The Electrolux pair is listed in both directions, so neither sells alone. Price is the two units'
prices (use `/admin/bundles` for a set discount). Staff cannot sell them apart either (owner, 2026-12-03): `setProblem` refuses an
invoice (create or edit, so quote conversion and Sarah too), a quote and an order edit carrying only one of them.

## Permanent search pages (added 2026-12-03)
`lib/seo-pages.js` (pure), `/category/<collection>` (the shop grid; `/shop?collection=` canonicals to it), `/brands`, `/brands/<make>`,
`/models/<make-model>` (built from `getCatalogueHistory()`, sold units included; noindex when no stock and no confirmed spec).
Page titles: the layout adds "| Bargain Bay", so **never put the brand in a page's own title**. A new public page sets `alternates.canonical`.
Product offers carry `lib/return-schema.js`, derived from `lib/return-rules` (final sale = no returns). Delivery is NOT in structured data: it is priced by distance.

## Who sees offers and abandoned carts (added 2026-12-03)
Sales logins have both tabs. On `/admin/offers` they accept, counter and decline (owner, 2026-12-03; floors still enforced in `decideOffer`);
cost, tracker price and IP are stripped server-side (`offersForSales`). Force open/closed and reactivating a lapsed offer stay ADMIN. `/admin/abandoned-carts` is the dashboard's carts panel on its own page (staff).

## Sign-up codes for rssolutions.ca (added 2026-12-03)
`POST /api/ops/rs-signup-code` (header `x-meta-leads-key` = `META_LEADS_KEY`) texts a six-digit code from the OPERATIONS
number for the workshop sign-up form on rssolutions.ca, which has no Twilio. Canadian/US `+1` numbers only; the wording is
fixed here, so the key cannot send arbitrary texts. 422 = the number cannot receive it; 503 = our fault (the website then
accepts the sign-up marked unverified).

## Price stickers, 4 x 6 (added 2026-12-04)
`/admin/price-stickers` (staff, nav "Price stickers"), `lib/price-tag.js`, `components/{PriceTag,PriceTags}.jsx`, `public/bargain-bay-logo-print.png`
(1-bit black logo). Replaces the hand-written floor sticker: PUBLIC price and retail from the same read the site uses (no session), model, condition,
SKU; the Sold to / Invoice / Delivery lines stay blank. No retail on file = blank box. Printer: Zebra ZD421, 4x6 direct thermal. `?skus=A,B` pre-ticks.
Not tried on the real printer when shipped.

## Sort money — the one sorting list (added 2026-12-04)
`/admin/categorize` is the to-do list (`components/SortInbox.jsx`, `lib/sort-queue.js`, `lib/sort-suggest.js`,
`/api/admin/sort-queue`); `?view=all` is the old searchable table. It holds BOTH queues: unsorted bank transfers
(`bank_activity`, in no profit figure) and expense rows nobody has confirmed. Cards are one per named payee, or one per
sender tag (SALA/SUPP/EXP) when unnamed. A suggestion needs 70% agreement in the payee's history; nothing is applied
without a press. Undo puts a transfer back into `bank_activity`. Filing a supplier payment marks no invoice paid.

## The Manager by text, marketing and chased tasks (added 2026-12-05)
- **Texting**: a text to the operations number from a number in `CALLERS` is a Manager conversation (`lib/manager-text.js`,
  `manager_calls` trigger `text`, never counted as a call). A bare STOP keyword still opts out. A staff member's
  `DONE <n>` closes their own task.
- **Missed call**: an outbound call nobody spoke on becomes one text a day with the top three decisions.
- **No spoken PIN** (owner, 2026-12-05: built, then removed). Money actions need the read-back and a later yes.
  Migration 0094's `pin_*` columns are unused; the migration is applied, so leave it.
- **A yes expires after 30 minutes.** Stored arguments are compared ignoring key order (jsonb reorders keys, which had
  stopped a confirmed action from running).
- **Marketing** (`lib/manager-marketing.js`): spend/leads/sales report and a post list he approves by voice, text or on the
  page. Approval publishes nothing.
- **Tasks** (`lib/manager-chase.js`): staff only, texted while clocked in, 2 a day, behind the "text each person" switch;
  late ones appear in the end-of-day report. Migration 0094 (also created at first use).

## The Manager's ten habits (added 2026-12-05)
`lib/elite.js` (+ `elite-rules.js`, no imports), `lib/manager-tools-d.js`, `components/ManagerHabits.jsx` on
`/admin/manager`, `/api/admin/manager-elite`, `/api/cron/lead-speed` (every 5 min), migration 0095 (also created at
first use), `test/manager-elite.test.mjs`. Monday's brief carries the week; other days only decisions due and failures
with no cause.
- **Scorecard** last 7 days against his target, else the weekly average of the 28 before. No target is invented.
- **Cash** 13 weeks from the bankroll figure and 8 weeks of settled bank lines (own-account transfers dropped). No bank
  balance = no forecast. Unpaid bills and receivables are shown, not added.
- **Aging** ladder 45/60/90/120 days = 5/10/20/30% off tracker price, floored at cost + 10%. Proposals only.
- **Leads**: 5 min texts the lead's owner (else the chaser's rep), 30 min texts him; once each, 9am-8pm, leads under 4h
  old, only while "text each person" is on.
- **Customer pulse is OFF until switched on**: one text the day after our own delivery, once a month per number, never
  after STOP; 1-3 emails and texts him.
- Decision log, causes of failed stops/refunds, one-on-ones, one test at a time. All records; none moves money or price.

## Realtime voice for the Manager (trial, added 2026-12-05)
`lib/realtime.js`, `/api/manager/llm/v1/chat/completions`. ElevenLabs Agents holds the audio; the brain is our
`managerTurn`. Twilio stays ours (register-call returns the TwiML). **Hard cap US$25** (`CAP_USD`, counted at a generous
US$0.13/min, 10 min per call); at the cap, switched off, or on any error, calls use the ordinary Gather voice. A repeated
request never counts as a new turn, and revised words clear any pending action. Set up / on / off on `/admin/manager`.
The turn-by-turn voice is Twilio speech recognition + ElevenLabs speech (Polly fallback) + Claude. Wispr Flow is not used.

### The Manager talks like a person, and "it's done" means done (2026-12-05)
- Greeting raises ONE thing, no counts, no verdict figures. The HOW YOU TALK block in `SYSTEM` (lib/manager-call.js) is the voice.
- `mark_handled` removes something from the list for good (`{done: count}` in `manager_snoozes`; returns only if the count grows). For e-transfers it runs `clearFlagged`.
- E-transfer flags are raised only when an invoice still owes that exact amount (`owingFlags`).
- Realtime voice settings are `voiceSettings()` (lib/realtime.js); apply to the live agent with `realtime_tune` on /api/admin/manager-elite.
- **The realtime brain must NEVER answer with nothing.** ElevenLabs asks again for the same words while the first answer is still
  being worked out; an empty reply ends the call ("custom_llm generation failed"). A repeat now waits for the first answer, and the
  route sends a silent "... " at 1.2s and a spoken filler at 5s.

## Applying supplier payments (added 2026-12-07)
`lib/payment-apply.js`, `/admin/apply-payments` (ADMIN; Reports hub), migration 0098, `test/payment-apply.test.mjs`.
A bank line filed as "Supplier Payment ..." is tied to supplier invoices and sold consigned units, each link with an amount.
Something is marked paid only when its links cover it, dated to the latest of those bank lines (same `paid_at` / `paid_on`
as "Mark paid", so the ledger needs nothing new). Sorting a supplier payment opens the picker. A line that is undone,
refiled or deleted releases what it paid (`releaseOrphans`). A part-paid item stays owing in the books until covered.

## The finance team's door into Jarvis (added 2026-12-07)
The finance team is Claude Code agents in `~/Claude/finance-team` (not in this repo). `lib/finance-team.js` +
`/api/admin/finance-team` (ADMIN): `GET` is a read-only data pack (all sums in code, no customer names, a part
that fails is listed in `notRead`, never zero); `POST` files the team's report (setting `manager_finance_brief`).
Jarvis reads it with `finance_team_report` (General Manager only, **caller must be Owner**, not Ravi), it is in the
owner's call memory and in the 7am brief email. Nothing here posts, pays, sorts or edits the books.

## The Manager's charter and learned rules (added 2026-12-07)
`lib/manager-charter.js`, `lib/manager-charter-text.js` (NO imports: the defaults), edited on `/admin/agent`, `test/manager-charter.test.mjs`.
- Three playbook sections: `manager_charter` (role, definition of good, routines as look at / do / hand back; the default applies until saved),
  `manager_rules` (owner only) and `team_rules` (everyone).
- Read by the phone/text Manager (with the company playbook, which it did not read before), the morning review, and the crew widget.
  **The crew widget gets `TEAM_CHARTER` and `team_rules` only**; owner rules reach it only for an admin.
- `remember_rule` (every department hat) saves a correction. It cannot loosen anything: money approvals and limits are enforced in code.
- The call memory now carries the team roster, the saved sales target and how closed decisions turned out.
- **Figure check** (`lib/figure-check.js`, no imports; phone, text, crew widget and live call): after a turn, every dollar amount and percentage
  said is looked for in the facts, tool results and what the person said. A miss appends "Hang on, I can't match ... to the records" and logs
  `figure_check` in the call's actions. Rounded "about" figures and ones it calls its own arithmetic pass. It cannot tell a right number attached
  to the wrong thing, and the words are already spoken when the correction follows.
- The default charter carries the standing rules (money, people, customers, safety and law, itself). A charter saved on `/admin/agent` REPLACES it.
- Not done: rehearsals are still run by hand, and the phone prompt is still one piece.
- Not done: no runtime check of spoken figures against tool results, rehearsals are still run by hand, and the phone prompt is still one piece.

## One profit figure (added 2026-12-07)
`lib/profit.js` (`costBook`, `incomeBook`), `lib/profit-notes.js`, `test/profit.test.mjs`. November read -$594 on the
Financial page and +$6,294 on the Monthly P&L; both were wrong. **Every screen that shows net profit reads this file**
(Financial, Sales dashboard, Monthly P&L, `/admin/reports/pnl`, finance report). Never write another net-profit query.
- net = invoiced sales before HST + scrap income - cost of units sold - costs BEFORE HST - labour.
- A bill counts in the month it is FOR (`expense_for_month`), rent by the day, recurring templates not counted.
- **Wages count when EARNED (`wagesEarned`, lib/payroll-week.js), not when sent**; contractor / commission when
  paid. Somebody who never clocks counts when paid.
- Carrier bills (`carrier` lines) are left out of a day or week. `ad_spend` is NOT added (ads are in the bank).
- Drop-off units costed before tax (owner's rule, 2026-11-10); the dollar effect is shown as a note.
- Still different on purpose / not yet moved: Daily P&L page and its report emails (cost-list estimate).
- **Pages:** `/admin/financial` is read-only (headlines, "Needs you" by dollars, breakdown); the working tools and
  bankroll are on `/admin/bookkeeping`. `/admin/dashboard` has Today (`?view=today`) and Performance tabs.

## Sorting bank lines on a Manager call (added 2026-12-07)
`lib/manager-tools-e.js`: `bank_lines_to_sort`, `sort_bank_line` (gated: read back, yes on a later turn; line AND amount must match),
`undo_bank_sort` (last day), `record_cash_deposit` (gated). Same functions as Sort money (`lib/sort-queue.js`). GM line only.
Card-in-transit now recognises TD's "... MSP" payout. **Till cash still only drops when a cash deposit is recorded**: ATM lines do not
reduce it by themselves, so unrecorded deposits count twice in bank + cash.

## Emailing a paid invoice (added 2026-12-08)
**The office gets a copy only when a NEW invoice is sent** (owner, 2026-12-08). `resendInvoice` (resend buttons, "Save & email", the manager) passes `resend: true` and mails the customer only. Payment-received notices are unchanged.
The invoice list offers **Email invoice** on `paid` invoices: `resendInvoice` sends the same document marked PAID (`settled`), with no due date or e-transfer box. Void and refunded invoices cannot be emailed. A send the mail service refuses is now reported instead of showing "Sent". The orders board has the same button (`components/EmailInvoice.jsx`; `loadOrders` attaches the order's newest open/part-paid/paid invoice).

## Recorded delivery calls (added 2026-12-08)
`lib/delivery-calls.js`, migration `0106_delivery_calls`, `/api/delivery-calls/[step]` (Twilio, signature + token),
`/api/driver/call`, `/admin/delivery-calls` (owner + dispatch coordinator; on the Reports hub), `test/delivery-calls.test.mjs`.
- **OFF until a number is saved** on `/admin/delivery-calls` (setting `delivery_call_number`). Off = the driver app dials as before.
- The number's Twilio **"A call comes in" webhook must be** `https://dispatch.rssolutions.ca/api/delivery-calls/inbound` (POST).
  Use a number of its own: not the sign-in number, not the Manager's.
- Out: Twilio rings the driver, **press 1** (or their voicemail answers the bridge), client is dialled and told it is recorded.
- Back: a client ringing the number reaches the driver who rang them in the last 3 days (press 1), else the office
  (`delivery_call_office`, default the sales line). **Keep both "this call is recorded" notices.**
- Recordings stay in Twilio and are streamed through us. If the app cannot place a call the driver is offered their own
  dialler, labelled not recorded. The paper run sheet still prints numbers, so not every call can be forced through this.

- **RingCentral path (2026-12-08), for the caller NAME.** Twilio cannot set a name on Canadian calls. With `RC_CLIENT_ID` / `RC_CLIENT_SECRET` / `RC_JWT` set AND a RingCentral number saved on /admin/delivery-calls, driver calls go out by RingOut (`lib/ringcentral.js`) from that number ((647) 256-6989, caller ID name "APPLIANCES DEL.", set in RingCentral, owner saw it on a phone). Recordings come from RingCentral's automatic recording and are matched from its call log when the calls page is opened (`call_sid` / `recording_sid` prefixed `rc:`). The recording announcement on this path is a RingCentral account setting, not our code.
- **Match window is -60s/+120s, closest pair first** (`syncRingCentralRecordings`). A 5-minute window let an abandoned attempt take the next call's recording. RingCentral keeps no recording for very short calls (11-12s seen), and an attempt the driver never presses 1 on is logged under the driver's own number.

## Supplier serial sheets — "fill in Barb's serials" (added 2026-12-08)
`lib/serial-sheet.js`, `lib/manager-tools-n.js` (Manager tools `fill_supplier_serials` / `send_supplier_serials`, General Manager only), RS Ops `GET /api/intake/serials`, `test/serial-sheet.test.mjs`.
SecondShop sends BOL / MODEL / SERIAL with serials blank. The Manager fills it from RS Ops, adds a NOTES column, mails HIM the file to check, and sends only that checked file, only to a secondshop address, once, after his yes.
- Barb writes to bargain.bay.save@gmail.com, which the server cannot read: the email must be forwarded to a connected company inbox.
- Loads are matched by model list, oldest first with rising invoice numbers; the sheet carries no invoice number.
- An incomplete serial (Midea = 22 characters starting 541) is left blank and listed, never guessed. Units not checked in carry SecondShop's placeholder number, which is never sent. The Manager does not read label photos.

## An accepted offer's price follows its buyer (2026-12-08)
`offerScope(session, guestEmail)` in `lib/member-offers.js` knows the buyer three ways: signed in with the offer's email,
the `bb_offers` cookie (set whenever their emailed offer link is opened, 14 days), or, at checkout only, the typed email
(RETAIL offers only). The listed price never changes for anyone else. Not tied to IP address, on purpose (shared and
changing). The product page must not call a unit "sold" to the person it is held for. The cart and checkout summary
show the agreed price only for the first two; a typed email alone is applied when the order is placed. Staff invoices
still do not pick up an agreed price.

## Quantity on quotes (builders)
`quote_items.qty` (migration 0139; also added at runtime by `lib/quotes.js`). `amount` and `retail` are PER UNIT. A line tied to a stock SKU must be qty 1 (a unit is one machine; Vesta `VS-` SKUs excepted) - the builder unties it when qty goes above 1.
Converting to an invoice raises ONE LINE PER APPLIANCE, so stock, cost, warranty and refunds keep reading a line as one unit. The invoice page, PDF and emails SHOW identical lines as one "20 × …" (`lib/group-lines.js`, display only). `test/quote-qty.test.mjs`.
`quote_items.cost` (migration 0140) is OUR cost per unit, typed in the builder by a `canSeeCost` login; it feeds the profit panel and the invoice line. Keep it out of `getQuoteByNumber` (the customer's page reads that).

## The Manager's 100 ideas (added 2026-12-12)
`lib/manager-hundred.js` merges five packs (`lib/manager-h-{flow,stock,road,people,boss}.js`; tools `flow_*`, `stockroom_*`, `road_*`, `people_*`,
`boss_*`, owner line only; every `_do` waits for his yes; every new job starts OFF). Each pack's `IDEAS` says how each number is done
('report', 'action', 'job' or 'existing'); `test/manager-hundred.test.mjs` requires 1-100. Shared memory is the table `manager_hundred` (0144).
Clock-in staff (`employees`) now get the team assistant's warehouse tools. Idea 71 stays dormant until `MARKETING_REPORT_FOLDER_ID` is set
(owner decides: anyone who can edit that Drive folder could put text in front of the Manager).

## Staff text replies and "ring your customers" (added 2026-12-12)
`lib/staff-replies.js` (table `staff_replies`, migration 0148, also made at runtime): any text from a number on the employee
or driver records to the operations number is kept, forwarded to the owner by text (40 an hour at most) and readable with the
Manager's `staff_replies`. DONE, STOP and the other carrier words keep their own handling. Before this every reply but DONE
was dropped. `lib/call-list.js`: Manager `text_call_list` (one driver or all) and job `driver_call_list` (7-11am, OFF) text
drivers who to ring about delivery times. The Manager still cannot phone staff.

## What the Manager can see about the system itself (added 2026-12-14)
It texted the owner "Lead not called" and then knew nothing about it: nothing recorded what was sent.
- `lib/system-messages.js` + migration `0149_system_messages` (**run Run schema migration after deploy**): every `sendSms` / `sendEmail`
  is recorded (60 days), sign-in codes and private links removed first. Never bypass those two functions to send.
- `lib/manager-tools-o.js`: `system_messages`, `leads_and_visits`, `whats_new` (GM line, read only). Texts to the owner from the last two days are also in the call's memory.
- **`lib/whats-new.js`: add a line with any change that messages somebody, adds a public form, or changes what staff must do.** The Manager reads it and the daily health email lists it.
- `lib/pitch-screen.js`: the visit form's message is read before it becomes a lead; a sales pitch is filed as done (`web:pitch`), not queued, and only the office is emailed. Any doubt means customer.
- Service-call tech briefs (`techBriefs`, lib/rx-service.js) are TEXTED to the assigned driver/tech only, never posted to the team board.
- The missed-email alert skips a short thank-you that follows our reply (`isThanksOnly`).

## Truckloads and wholesale lots (added 2026-12-14)
`/lots` (APPROVED RESELLERS and staff only, page and API, owner 2026-12-14; linked from the reseller dashboard only, noindex), `lib/lot-rules.js` (rates and terms, no imports), `lib/lots.js`, `POST /api/lot-request`,
`components/LotBuilder.jsx`, `test/lots.test.mjs`. Owner's rules: 10-49 units 50% of retail (was 55% until 2026-12-15, which gave resellers nothing over their single-unit price), 50+ 42%, both from the floor; tested working,
7-day swap or credit, pickup or delivery, paid in full. Per unit: the rate, never above what that buyer pays for it on its own (their member price), never under cost. Own stock only
(no consignment, sellers, Vesta or coming-soon units). A request saves an UNSENT quote in /admin/quotes and emails the office; nothing is
reserved or charged. An invoice raised from it still prints the usual warranty field: set it to match the 7-day lot terms.

## In-store signature — what the customer agreed to (added 2026-12-15)
`/admin/sign` (the tablet's home, staff), `/admin/sign/<INV>` (the customer's full-screen view: items, one tick per statement,
name, finger signature), `lib/signoff-rules.js` (the statements, built from the invoice), `lib/signoff.js`, table
`invoice_signoffs` (migration 0151, **run Run schema migration**), `/api/admin/signoff`.
- The server rebuilds the statements and refuses a signature if the invoice changed while it was on screen. A later edit
  flags the signature as stale. Signing never blocks payment; an unsigned invoice just says so.
- Shown on the invoice page and PDF. **The crew sees it** (`lib/door-scope.js`, `components/DoorScope.jsx`) on the driver app,
  board, run sheet and packing slip: PAID, DO IT / NOT PAID, DON'T DO IT, read live from the invoice, signed or not.
- A new extra service needs a row in `EXTRAS` (signoff-rules) and `SHORT` (door-scope).

## New items at our own price (added 2026-12-18)
`/admin/intake` > "New items at our price" (staff): `components/NewStockForm.jsx`, `addNewStock` in `lib/intake.js`,
`mode: 'new_stock'` on `/api/admin/intake`. For brand-new stock with no retail: the selling price (pre-tax) is typed
into Suggested Sale Price and the sync uses it because Retail is blank. Condition New in Box, Status Tested Working,
one SKU per piece (`NS-…-001`).

## Profit 2 and 3 on the Sales dashboard (added 2026-12-20)
Performance tab, admin only: tiles and the "Where the money goes" table (`components/ProfitSteps.jsx`,
`profitStepsFor` in `lib/analytics.js`, `profitSteps` in `lib/monthly-pnl-math.js`). Same books and the same
three steps as `/admin/monthly-pnl` (`lib/profit.js`), so Profit 3 is the Financial page's net profit. The
Orders / Units sold / Avg order tiles show to sales logins only. A dividend tile (`dividendCheck`, the Monthly
P&L's own figures, pro-rated to the days elapsed) and a "Gaps that could move these figures" list
(`profitNotes`) sit with them.

## Who booked a job (added 2026-12-20)
`service@` and `dispatch@` are shared logins (`lib/shared-login.js`). On Dispatch, Orders and Operations they are asked
"Who is booking?" (cookie `bb_who`, 2h); dispatch and scheduling writes save that name (`lib/actor.js`), and each stop card
shows "Booked by". It is what the person typed, not proof. Jobs booked before this cannot be attributed.

## Drivers text the client from the stop (added 2026-12-21)
`lib/driver-texts.js`, `components/DriverText.jsx`, `POST /api/driver/text`, migration `0152_driver_texts` (**run Run schema migration after deploy**;
the table is also created at runtime). "Text client" on the driver's stop, with On my way / 15 min / outside presets, editable.
Sent from the delivery line through RingCentral (needs the app's SMS permission), so replies reach the driver via `lib/client-texts.js`.
If RingCentral refuses, it goes from the Twilio operations number and `relayClientReply` (in `/api/sms/inbound`) passes replies to the driver.
The number comes off the job; opted-out numbers are refused; each text is a `client_text` job event.

## Price asks are approvals (added 2026-12-24)
"Ask the owner" (`/api/admin/price-ask`) files a row in `invoice_approval_requests` as well as emailing. An invoice edit is stored whole and approving it saves it through `lib/invoice-edit.js` (the same rules as the edit screen) and emails the customer; refused if the invoice changed since. Quote/order asks are notes the owner marks done. The owner nav shows "Approvals N". The Manager never answers these on its own.

## Animated Boxing banners (added 2026-12-25)
`components/BoxingBanner.jsx`, `lib/boxing-banners.js` (which products are on which board), CSS `.bx-*`, cut-outs in
`public/banners/cut/`. CSS motion only, wide and phone layouts. **Every price is read from the units on sale**: to change a
banner price, change the unit's price; a sold-out product drops off, and a board with nothing left falls back to the old JPG.

## The CRM (added 2026-12-28)
`/admin/crm` (staff; nav "CRM") is the one front door for leads. Plan and gap list: `docs/crm/PLAN.md`. Built ON the Sales Hub's
`leads` table (`lib/leads.js`), not beside it. `lib/lead-capture.js` (`captureLead`, the only intake path), `lib/lead-pull.js`
(cron `lead-capture`, every 10 min: receptionist/visit/cart follow-ups, open quotes, bookings, Instagram, RingCentral calls and
texts; it only READS those), `lib/lead-import.js` + `lead-read.js` + `lead-sheet.js` (paste, WhatsApp export, screenshots,
spreadsheet, vCard, Facebook download; preview writes nothing), `lib/crm-hub.js` (views, person timeline, bulk, merge, export),
`lib/crm-rules.js` (no imports), `POST /api/leads/capture` (phone shortcut; personal key = `linkToken('capture', email)`).
- A repeat enquiry is logged on the existing lead, never refused. Match is phone, email or account id, never a name.
- `lead_inbox.external_key` makes every source safe to re-run. "Not a lead" is remembered there (outcome `ignored`).
- `leads.inbound_at` later than `last_activity_at` = "waiting on us". Outbound RingCentral calls to a lead are logged by themselves.
- Admin sees all; everyone else only the leads they own. It never emails or texts anybody on its own.
- Personal Facebook and WhatsApp groups have no API: files and screenshots only. Do not script either account.

## Site-down alert (added 2026-12-30)
`lib/site-watch.js`, `/api/cron/site-watch` (every 5 min). Texts (`ALERT_SMS_TO`, else `MANAGER_CALL_TO`) and emails
`SERVICE_EMAIL` when /shop shows no products or the database refuses; repeats hourly; says when it is back.
**It must not depend on the database** (its memory is a Blob file). A Vercel-wide outage stops it too.
The Neon plan is per installation, so never create a database with `--plan`: that is what took the site down on 2026-12-28.

`lib/balance-watch.js` (`/api/cron/balance-watch`, every 3 h) warns by the same text and email when Twilio is under $10,
ElevenLabs under 20,000 credits, or Claude refuses for billing. Once a day per problem.

## Command board (added 2027-01-01)
`/admin/command` (ADMIN), `lib/work-board.js` (+ `-math.js`), `/api/admin/command` (monthly target, setting `work_board_target`).
An app-style screen (`components/WorkOS.jsx`: dock, command bar). Figures are read-only over real data; goals and to-dos are the
setting `work_board_plan`; "Done" on a follow-up goes through `/api/admin/crm`. Sources: sales = `monthDays()` (same as the Sales dashboard), unpaid invoices, open unexpired quotes, CRM
follow-ups. A source that cannot be read is named, never shown as zero. "Called" ticks live in the browser only.
