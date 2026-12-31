import { modelUrl, COLLECTIONS, collectionFilter } from '../lib/constants';
import { categoryPath, brandList, modelList } from '../lib/seo-pages';
import { specFor } from '../lib/model-specs';
import { LOCAL_AREAS } from '../lib/local-areas';
import { GUIDES } from '../lib/guides';
import { getAll, getCatalogueHistory } from '../lib/inventory';
import { SITE_URL } from '../lib/site';
import { vestaUnits } from '../lib/vesta';

export default async function sitemap() {
  const now = new Date();
  const staticPages = ['', '/shop', '/deals', '/black-friday', '/bundles', '/clearance', '/like-new', '/new-arrivals', '/refurbished', '/premium', '/vesta', '/giveaway', '/affiliate', '/resellers', '/contact', '/careers', '/track', '/policies/returns', '/policies/returns/fr', '/policies/privacy/fr', '/policies/shipping', '/policies/privacy', '/policies/terms', '/visit', '/brands'].map((p) => ({
    url: `${SITE_URL}${p}`,
    lastModified: now,
    changeFrequency: p === '' || p === '/shop' ? 'daily' : 'monthly',
    priority: p === '' ? 1 : p === '/shop' ? 0.9 : 0.4
  }));
  const content = ['/appliances', '/guides', ...LOCAL_AREAS.map((a) => `/appliances/${a.slug}`), ...GUIDES.map((g) => `/guides/${g.slug}`)].map((p) => ({
    url: `${SITE_URL}${p}`,
    lastModified: now,
    changeFrequency: 'weekly',
    priority: 0.6
  }));
  const units = await getAll();
  const collections = COLLECTIONS.filter((c) => units.some(collectionFilter(c.slug))).map((c) => ({
    url: `${SITE_URL}${categoryPath(c.slug)}`,
    lastModified: now,
    changeFrequency: 'daily',
    priority: 0.7
  }));
  const brands = brandList(units).map((b) => `/brands/${b.slug}`);
  // In stock, or sold out with confirmed facts: the same rule the model page uses to be indexed.
  const stocked = new Set(modelList(units).map((m) => m.slug));
  const models = modelList(await getCatalogueHistory())
    .filter((m) => stocked.has(m.slug) || specFor(m.units[0]))
    .map((m) => `/models/${m.slug}`);
  const lasting = [...brands, ...models].map((p) => ({ url: `${SITE_URL}${p}`, lastModified: now, changeFrequency: 'weekly', priority: 0.6 }));
  // Vesta's pages are added to the product list only: they do not shape our brand, model or category pages.
  const vesta = (await vestaUnits()).filter((u) => u.vestaImages.length).map((u) => ({ id: u.id, image: u.vestaImages[0] }));
  const pages = new Map([...units, ...vesta].map((u) => [modelUrl(u), u]));
  const products = [...pages].map(([path, u]) => ({
    url: `${SITE_URL}${path}`,
    lastModified: now,
    changeFrequency: 'weekly',
    priority: 0.8,
    ...(u.image && !u.image.endsWith('.svg')
      ? { images: [(u.image.startsWith('http') ? u.image : `${SITE_URL}${u.image}`).replace(/&/g, '&amp;')] }
      : {})
  }));
  return [...staticPages, ...content, ...collections, ...lasting, ...products];
}
