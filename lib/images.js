// Resolve the catalogue image for a unit. Server-side only (uses fs).
// Priority:
//   1) explicit `image` field from the sheet/catalog
//   2) manufacturer photo by MODEL from data/images.json (AJ Madison CDN)
//   3) a real photo dropped into public/images/<UID>/main.jpg
//   4) IMAGES_BASE_URL/<UID>/main.jpg if that env is set (remote photo store)
//   5) branded per-category placeholder in /public/stock
import fs from 'fs';
import path from 'path';
import modelImages from '../data/images.json';
import modelGalleries from '../data/model-galleries.json';
import { TRACKER_PHOTOS_ENABLED } from './constants';
import { fitImg } from './photo-fit';

// Normalize AJ Madison (Cloudinary) images to a uniform square: e_trim removes
// the baked-in white border, then c_pad re-pads every product to an identical
// 1000x1000 canvas — so all cards render at the same size regardless of source.
export function normalizeImg(url) {
  if (!url || url.indexOf('assets.ajmadison.com') === -1) return url;
  return url.replace(
    /\/image\/upload\/[^/]+\/v1\//,
    '/image/upload/e_trim:10/c_pad,w_1000,h_1000,b_white/f_jpg,q_auto/v1/'
  );
}


const BASE = process.env.IMAGES_BASE_URL || '';
const localCache = new Map(); // uid -> boolean (photo exists in public/images)

function hasLocalPhoto(uid) {
  if (localCache.has(uid)) return localCache.get(uid);
  let exists = false;
  try {
    exists = fs.existsSync(path.join(process.cwd(), 'public', 'images', uid, 'main.jpg'));
  } catch {}
  localCache.set(uid, exists);
  return exists;
}

export function slug(category) {
  return (category || 'appliance').toLowerCase().replace(/\//g, '-').replace(/\s+/g, '-');
}

export function stockImage(category) {
  return `/stock/${slug(category)}.svg`;
}

// Manufacturer image for a model (or null). Exported for the merchant feed.
// A row in model_photos (managed at /admin/photos, loaded by lib/model-photos)
// wins over the file. Kept as a plain in-process map so this stays synchronous.
let overrides = new Map();
export function setModelOverrides(map) { overrides = map || new Map(); }

export function modelImage(model) {
  const own = overrides.get(model);
  if (own) return fitImg(normalizeImg(own));
  return normalizeImg(modelImages[model] || null);
}

// A unit's photo by its model, else by "Make Model". The second is for rows with
// no real model number ("Laundry Centre"): a bare key like that would put one
// brand's appliance on every other brand's listing.
export function unitModelImage(unit) {
  return modelImage(unit.model) || modelImage(`${unit.make} ${unit.model}`);
}

// The manufacturer's other pictures of a model (sides, back, inside, feature
// close-ups) for the product page gallery, after the lead photo. The checked set
// is data/model-galleries.json, keyed exactly like images.json; models that
// arrive later are filled in by lib/gallery-finder.js (a settings row, loaded by
// warmModelPhotos). Cards, the OG tag and the feed still use the one lead photo.
let autoGalleries = {};
export function setAutoGalleries(saved) { autoGalleries = saved || {}; }
export const hasGallery = (model) => Boolean(modelGalleries[model]?.length);

// The lead photo again at another size (AJ Madison and Best Buy name each file
// uniquely) is recognised and shown once.
const sameFile = (a, b) => {
  const name = (u) => String(u || '').match(/\/(?:ajmadison\/images|multimedia\/products\/\d+x\d+)(\/.+)$/)?.[1];
  return a === b || (!!name(a) && name(a) === name(b));
};

export function modelGallery(unit) {
  const list = modelGalleries[unit.model] || modelGalleries[`${unit.make} ${unit.model}`]
    || autoGalleries[unit.model]?.urls || [];
  return list.map((url) => ({ url: normalizeImg(url), thumb: thumbImg(url) }))
    .filter((p) => !sameFile(p.url, unit.image));
}

// A small version for the thumbnail strip where the host can serve one, so a page
// with a dozen pictures doesn't download a dozen full-size files up front.
export function thumbImg(url) {
  if (url.startsWith('/')) return url;
  if (url.includes('/cdn/shop/') || url.includes('cdn.shopify.com')) {
    const u = new URL(url);
    u.searchParams.set('width', '200');
    return u.toString();
  }
  if (url.includes('bbycastatic.ca')) return url.replace('/1500x1500/', '/500x500/');
  return normalizeImg(url).replace('c_pad,w_1000,h_1000,', 'c_pad,w_200,h_200,');
}

// A per-unit photo URL from the master tracker. Accepts a direct image URL or a
// Google Drive share link (which we convert to a renderable thumbnail URL).
export function photoUrl(raw) {
  const u = String(raw || '').trim();
  if (!/^https?:\/\//i.test(u)) return null;
  const drive = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=|thumbnail\?id=)([\w-]{20,})/);
  if (drive) return `https://drive.google.com/thumbnail?id=${drive[1]}&sz=w1000`;
  return u;
}

export function imageFor(unit) {
  // A vendor's unit: the same stock-first rule as ours when we have a manufacturer photo for the
  // model; otherwise the vendor's own front photo rather than a category placeholder. (/feed does
  // not carry vendor units, so the placeholder-skips-the-feed rule never meets this branch.)
  if (unit.vesta) return fitImg(unit.vestaImages && unit.vestaImages[0]) || stockImage(unit.category);
  if (unit.marketplace) return unitModelImage(unit) || unit.vendorCover || stockImage(unit.category);
  // OUR OWN photos of the unit are deliberately NOT consulted here — the same
  // rule RS Ops's gallery has always followed (lib/rsops.js). Every card, every
  // buy panel, the OG tag and the Meta feed lead with the STOCK picture, and the
  // real photographs of the machine come after it on the product page.
  //
  // That is the owner's call and it is about how the shop reads: a wall of
  // studio shots at a consistent angle on a consistent background is what makes
  // a listing page look like a shop, and a phone photo taken at the loading bay
  // next to eleven of them looks like a mistake. The real pictures are what
  // close the sale, and they are one scroll down where a buyer is already
  // looking for them.
  //
  // The cost is stated rather than hidden: a unit with no manufacturer photo
  // falls through to the branded category placeholder, and `hasRealImage` is
  // false for a placeholder, so `/feed` skips it. See CLAUDE.md.
  if (TRACKER_PHOTOS_ENABLED) {
    const tracker = photoUrl(unit.imageUrl); // real per-unit photo from the tracker
    if (tracker) return tracker;
  }
  if (unit.image) return unit.image; // explicit override from the sheet
  const m = unitModelImage(unit);
  if (m) return m;
  if (hasLocalPhoto(unit.id)) return `/images/${unit.id}/main.jpg`;
  if (BASE) return `${BASE.replace(/\/$/, '')}/${unit.id}/main.jpg`;
  return stockImage(unit.category);
}

// True when the resolved image is real product photography (not placeholder
// SVG art). The merchant feed skips units without a real image.
export function hasRealImage(unit) {
  const img = imageFor(unit);
  return Boolean(img) && !img.endsWith('.svg');
}

// Models with no manufacturer photo, for a set of units: the ones that will show
// the branded category placeholder AND be skipped by /feed (so can't be
// advertised). Grouped by model because one `data/images.json` entry fixes every
// unit of it. A unit with an explicit `image` override is fine and not listed.
export function modelsWithoutStockPhoto(units) {
  const byModel = new Map();
  for (const u of units || []) {
    if (!u || u.image || unitModelImage(u)) continue;
    const key = String(u.model || '').trim() || `(no model) ${u.id}`;
    const row = byModel.get(key) || { model: key, make: u.make || '', title: u.title || '', category: u.category || '', skus: [] };
    row.skus.push(u.id);
    byModel.set(key, row);
  }
  return [...byModel.values()].sort((a, b) => b.skus.length - a.skus.length);
}
