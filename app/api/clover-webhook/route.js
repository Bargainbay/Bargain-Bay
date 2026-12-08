import { NextResponse } from 'next/server';
import { handleCloverWebhook } from '../../../lib/card-pay';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

// Clover allows one webhook address per account and it points at rssolutions.ca, which passes on
// anything that is not a workshop payment with the body and Clover-Signature header untouched.
export async function POST(req) {
  try {
    const r = await handleCloverWebhook(await req.text(), req.headers.get('clover-signature'));
    return NextResponse.json({ ok: r.status === 200, matched: r.matched, note: r.note }, { status: r.status });
  } catch (e) {
    console.error('clover webhook failed', e);
    return NextResponse.json({ ok: false, matched: true }, { status: 502 });
  }
}
