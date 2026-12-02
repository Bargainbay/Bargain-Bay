import { NextResponse } from 'next/server';
import { getAvailable } from '../../../lib/inventory';
import { decorate } from '../../../lib/pricing';
import { getSession } from '../../../lib/auth';
import { hasDb, query } from '../../../lib/db';
import { buildQuote } from '../../../lib/build-bundle';
import { bestBundleDiscount } from '../../../lib/bundles';
import { bestAutoCoupon } from '../../../lib/coupons';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// "What does this set save, and what goes with it?" A preview only: nothing is reserved, and
// /api/checkout works the discount out again from its own prices. Cost never leaves the server.
export async function POST(req) {
  let body;
  try { body = await req.json(); } catch { body = {}; }
  const skus = [...new Set((Array.isArray(body.skus) ? body.skus : []).filter((s) => typeof s === 'string'))].slice(0, 30);
  const anchor = typeof body.anchor === 'string' ? body.anchor : null;
  if (!skus.length && !anchor) return NextResponse.json({ ok: false });
  try {
    const raw = await getAvailable();
    const costs = new Map(raw.map((u) => [u.id, u.cost]));
    const units = await decorate(raw, await getSession());
    const result = await buildQuote(units, { skus, anchor, costs });

    // Checkout gives the single best discount, so say so when something else beats the package.
    let better = null;
    const items = raw.filter((u) => skus.includes(u.id));
    if (items.length && hasDb()) {
      const priced = new Map(units.map((u) => [u.id, u]));
      const [auto, pkg] = await Promise.all([bestAutoCoupon(items, priced).catch(() => null), bestBundleDiscount(items, priced)]);
      const other = Math.max(auto?.discount || 0, pkg?.discount || 0);
      if (other > result.quote.discount) better = { discount: other };
    }
    return NextResponse.json({ ok: true, ...result, better });
  } catch (e) {
    console.error('build quote failed', e?.message || e);
    return NextResponse.json({ ok: false });
  }
}
