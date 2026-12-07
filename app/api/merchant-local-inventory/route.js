// Google local inventory feed: which products are standing in the Pickering warehouse, for
// free local listings and local inventory ads. Ids are the product feed's ids. Connect in
// Merchant Center as a local inventory source (scheduled fetch of <SITE_URL>/api/merchant-local-inventory).
import { getAvailable } from '../../../lib/inventory';
import { decorate } from '../../../lib/pricing';
import { GOOGLE_STORE_CODE } from '../../../lib/constants';
import { partnerOf } from '../../../lib/set-only';
import { availableSets } from '../../../lib/google-sets';

export const dynamic = 'force-dynamic';

export async function GET() {
  // Coming soon stock is not here yet. Sellers' and Vesta units are never in this read.
  const available = await getAvailable();
  const units = [
    ...await decorate(available.filter((u) => !u.comingSoon && !partnerOf(u.id)), null),
    ...(await availableSets(available)).map((s) => ({ id: s.a.id, price: s.price }))
  ];
  const clean = (v) => String(v).replace(/[\t\r\n]+/g, ' ');
  const rows = units.map((u) => [u.id, GOOGLE_STORE_CODE, 'in_stock', 1, `${Number(u.price).toFixed(2)} CAD`].map(clean).join('\t'));
  return new Response(['id\tstore_code\tavailability\tquantity\tprice', ...rows].join('\n') + '\n', {
    headers: {
      'Content-Type': 'text/tab-separated-values; charset=utf-8',
      'Cache-Control': 's-maxage=3600, stale-while-revalidate=86400'
    }
  });
}
