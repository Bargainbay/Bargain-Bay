import { NextResponse } from 'next/server';
import { createStockAlert } from '../../../lib/stock-alerts';
import { clientIp, honeypotTripped, isBlocked } from '../../../lib/antifraud';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  let body; try { body = await req.json(); } catch { body = {}; }
  if (honeypotTripped(body)) return NextResponse.json({ ok: true });
  if (body.agree !== true) return NextResponse.json({ error: 'Press the button to agree to alerts.' }, { status: 400 });
  const ip = clientIp(req);
  try {
    const who = String(body.contact || '');
    if (await isBlocked(who.includes('@') ? { email: who.trim(), ip } : { phone: who, ip }).catch(() => false)) return NextResponse.json({ ok: true });
    const r = await createStockAlert(body, { ip });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
    return NextResponse.json({ ok: true, already: !!r.already });
  } catch (e) {
    console.error('stock alert signup failed', e.message);
    return NextResponse.json({ error: 'Could not save your alert. Please try again.' }, { status: 500 });
  }
}
