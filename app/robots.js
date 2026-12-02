import { SITE_URL } from '../lib/site';

export default function robots() {
  return {
    rules: [
      {
        userAgent: '*',
        // Product photos are served under /api/, which stays closed otherwise: Google must be able to fetch them.
        allow: ['/', '/api/photo/', '/api/mp-photo/'],
        disallow: ['/admin', '/api/', '/account', '/cart', '/checkout', '/login', '/signup', '/order/']
      }
    ],
    sitemap: `${SITE_URL}/sitemap.xml`
  };
}
