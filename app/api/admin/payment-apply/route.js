// What each supplier payment paid for (lib/payment-apply.js). ADMIN: applying marks things paid, like "Mark paid".
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { audit } from '../../../../lib/audit';
import { supplierPayments, paymentDetail, applyPayment, unapplyPayment, releaseOrphans } from '../../../../lib/payment-apply';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req) {
  const s = await getSession();
  if (!(s && isAdmin(s))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  try {
    const id = new URL(req.url).searchParams.get('id');
    await releaseOrphans();
    return NextResponse.json(id ? { ok: true, ...(await paymentDetail(id)) } : { ok: true, payments: await supplierPayments() });
  } catch (e) { return NextResponse.json({ error: e?.message || 'Could not load.' }, { status: 400 }); }
}

export async function POST(req) {
  const s = await getSession();
  if (!(s && isAdmin(s))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  let b; try { b = await req.json(); } catch { b = {}; }
  try {
    let out;
    if (b.action === 'apply') {
      out = await applyPayment({ expenseId: b.expenseId, picks: b.picks, by: s.email || '' });
      await audit(s, { action: 'supplier_payment.apply', entity: 'expense', entityId: String(b.expenseId), summary: `Applied a supplier payment to ${out.applied} item${out.applied === 1 ? '' : 's'}`, detail: { picks: b.picks } });
    } else if (b.action === 'unapply') {
      out = await unapplyPayment(b.applicationId);
      await audit(s, { action: 'supplier_payment.unapply', entity: 'expense', entityId: String(b.applicationId), summary: 'Took a supplier payment off an item' });
    } else return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
    return NextResponse.json({ ok: true, ...out });
  } catch (e) { return NextResponse.json({ error: e?.message || 'Could not save.' }, { status: 400 }); }
}
