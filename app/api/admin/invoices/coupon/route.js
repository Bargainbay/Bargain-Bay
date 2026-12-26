import { NextResponse } from 'next/server';
import { getSession, isStaff } from '../../../../../lib/auth';
import { hasDb, query } from '../../../../../lib/db';
import { applyInvoiceCoupon } from '../../../../../lib/invoice-coupon';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// What a promo code takes off the lines on the invoice form. Books nothing:
// creating the invoice checks it again and records the use.
export async function POST(req) {
  const s = await getSession();
  if (!s || !isStaff(s)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return NextResponse.json({ ok: false, error: 'Database not configured.' }, { status: 503 });
  let body;
  try { body = await req.json(); } catch { body = {}; }
  try {
    // Editing a sale: its own booking of this code must not count against it.
    const invoiceId = Number(body.invoiceId);
    const orderId = invoiceId ? (await query('SELECT order_id FROM invoices WHERE id = $1', [invoiceId])).rows[0]?.order_id || null : null;
    const r = await applyInvoiceCoupon(Array.isArray(body.items) ? body.items : [], String(body.code || ''), {
      email: body.email, addHst: !!body.addHst, taxInclusive: !!body.taxInclusive, onDate: body.invoiceDate || null, orderId
    });
    return NextResponse.json(r.ok ? { ok: true, code: r.coupon.code, amount: r.amount } : { ok: false, error: r.error });
  } catch (e) {
    console.error('invoice coupon check failed', e?.message || e);
    return NextResponse.json({ ok: false, error: 'Could not check that code — try again.' });
  }
}
