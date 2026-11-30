// The signed-in driver's own run for a day, ready to draw. Only stops they drive or ride on.
import { NextResponse } from 'next/server';
import { getSession } from '../../../../lib/auth';
import { hasDb } from '../../../../lib/db';
import { isDriver } from '../../../../lib/drivers';
import { dayRoutes } from '../../../../lib/route-map';
import { torontoToday } from '../../../../lib/constants';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req) {
  const s = await getSession();
  if (!s || !hasDb() || !(await isDriver(s))) return NextResponse.json({ error: 'Not a driver account.' }, { status: 403 });
  const date = new URL(req.url).searchParams.get('date') || torontoToday();
  try {
    return NextResponse.json(await dayRoutes(date, { userId: s.userId }));
  } catch (e) {
    console.error('driver route failed:', e.message);
    return NextResponse.json({ error: 'Could not load the route.' }, { status: 500 });
  }
}
