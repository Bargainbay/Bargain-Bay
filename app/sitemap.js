import { productPath } from '../lib/constants';
import { LOCAL_AREAS } from '../lib/local-areas';
import { GUIDES } from '../lib/guides';
import { getAll } from '../lib/inventory';
import { SITE_URL } from '../lib/site';

export default async function sitemap() {
  const now = new Date();
  const staticPages = ['', '/shop', '/deals', '/black-friday', '/bundles', '/clearance', '/like-new', '/new-arrivals', '/refurbished', '/premium', '/vesta', '/giveaway', '/affiliate', '/resellers', '/contact', '/track', '/policies/returns', '/policies/shipping', '/policies/privacy', '/policies/terms', '/policies/contact'].map((p) => ({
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
  const collections = ['refrigerators', 'washers-dryers', 'dishwashers', 'ranges-ovens', 'microwaves-hoods', 'under-500'].map((c) => ({
    url: `${SITE_URL}/shop?collection=${c}`,
    lastModified: now,
    changeFrequency: 'daily',
    priority: 0.7
  }));
  const products = (await getAll()).map((u) => ({
    url: `${SITE_URL}${productPath(u.id)}`,
    lastModified: now,
    changeFrequency: 'weekly',
    priority: 0.8,
    ...(u.image && !u.image.endsWith('.svg')
      ? { images: [(u.image.startsWith('http') ? u.image : `${SITE_URL}${u.image}`).replace(/&/g, '&amp;')] }
      : {})
  }));
  return [...staticPages, ...content, ...collections, ...products];
}
