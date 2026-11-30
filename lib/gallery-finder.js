// The extra product-page pictures (sides, back, inside, feature close-ups) for a
// model that arrived after data/model-galleries.json was collected, so new stock
// does not sit on one picture until somebody notices.
//
// ONE source, Best Buy Canada's public product data, and the EXACT model only,
// sold by Best Buy itself (a marketplace seller may photograph their own used
// machine). Nobody looks at these before they publish, so there is no "close
// enough" model here (a suffix is often the colour). The collected file was
// checked by eye; this path is deliberately narrower than that was.
//
// Stored in one settings row, { MODEL: { at, urls } }. An empty list means we
// looked and found nothing, and is asked again after RETRY_MS. A refusal
// (403 / 429) ends the run and records nothing: it says nothing about the model.
import { getSetting, setSetting } from './settings';
import { hasGallery, setAutoGalleries } from './images';
import { hasModelNumber } from './stock-photo-finder';

export const GALLERY_KEY = 'model_galleries';
const UA = 'Mozilla/5.0 (compatible; BargainBayCatalog/1.0)';
const API = 'https://www.bestbuy.ca/api/v2/json';
const RETRY_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PER_RUN = 4;
const MAX_PHOTOS = 20;
const NOT_OURS = /open[\s-]?box|scratch|dent|\bused\b|refurb|pre[\s-]?owned/i;

const fold = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// The model as a whole word of a product name, never part of a longer one.
export const namesModel = (text, model) => String(text || '').split(/[^A-Za-z0-9\/-]+/)
  .some((w) => fold(w) === fold(model) || fold(w.split('/')[0]) === fold(model));

// The pictures of one product, or [] when it is not this model sold by Best Buy.
export function productPhotos(product, model) {
  if (!product || product.isMarketplace || NOT_OURS.test(product.name || '')) return [];
  if (product.modelNumber ? !namesModel(product.modelNumber, model) : !namesModel(product.name, model)) return [];
  const urls = (product.additionalMedia || [])
    .filter((m) => m?.mimeType === 'Image' && /^https:\/\/multimedia\.bbycastatic\.ca\//.test(m.url || ''))
    .map((m) => m.url);
  return [...new Set(urls)].slice(0, MAX_PHOTOS);
}

async function getJson(url) {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (res.status === 404) return null;
  if (res.status !== 200) throw new Error(`bestbuy.ca answered ${res.status}`);
  return res.json();
}

async function lookUp(model) {
  const search = await getJson(`${API}/search?query=${encodeURIComponent(model)}&lang=en-CA`);
  // Names often leave the model out; the product record's own model number
  // decides (productPhotos). Those that do name it are looked at first.
  const hits = (search?.products || []).filter((p) => !NOT_OURS.test(p.name || ''))
    .sort((a, b) => namesModel(b.name, model) - namesModel(a.name, model)).slice(0, 5);
  for (const hit of hits) {
    const urls = productPhotos(await getJson(`${API}/product/${encodeURIComponent(hit.sku)}?lang=en-CA`), model);
    if (urls.length) return urls;
  }
  return [];
}

// models: every listed model name. Returns { filled: [model], looked, error }.
export async function fillGalleries(models, { max = MAX_PER_RUN, pause = 2500, now = Date.now() } = {}) {
  const saved = (await getSetting(GALLERY_KEY, {})) || {};
  const due = [...new Set(models || [])].filter((m) => hasModelNumber(m) && /^[A-Za-z0-9-]{4,24}$/.test(m)
    && !hasGallery(m) && (!saved[m] || (!saved[m].urls?.length && now - saved[m].at > RETRY_MS)));
  const out = { filled: [], looked: 0, error: null };
  for (const model of due.slice(0, max)) {
    if (out.looked && pause) await new Promise((r) => setTimeout(r, pause));
    out.looked += 1;
    try {
      const urls = await lookUp(model);
      saved[model] = { at: now, urls };
      if (urls.length) out.filled.push(model);
    } catch (e) {
      out.error = e?.message || 'failed';
      break;
    }
  }
  if (out.looked) {
    await setSetting(GALLERY_KEY, saved);
    setAutoGalleries(saved);
  }
  return out;
}
