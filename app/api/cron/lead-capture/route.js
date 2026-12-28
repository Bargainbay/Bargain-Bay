// Every 10 minutes: put new calls, texts, Instagram messages, quote requests, visit requests, bookings and
// left-behind carts into the CRM.
import { NextResponse } from 'next/server';
import { pullLeads } from '../../../../lib/lead-pull';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  try {
    const r = await pullLeads();
    return NextResponse.json(r, { status: r.ok ? 200 : 502 });
  } catch (e) {
    console.error('cron lead-capture failed', e?.message || e);
    return NextResponse.json({ ok: false, error: e?.message || 'failed' }, { status: 500 });
  }
}

const beat = withHeartbeat('lead-capture', run);
export const GET = beat;
export const POST = beat;
