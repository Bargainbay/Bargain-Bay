// Where the other drivers and tracked vans are now, for the map in the driver app. Signed-in
// drivers only. See crewPositions for exactly what is shared.
import { NextResponse } from 'next/server';
import { getSession } from '../../../../lib/auth';
import { hasDb } from '../../../../lib/db';
import { isDriver } from '../../../../lib/drivers';
import { crewPositions } from '../../../../lib/driver-location';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const s = await getSession();
  if (!s || !hasDb() || !(await isDriver(s))) return NextResponse.json({ error: 'Not a driver account.' }, { status: 403 });
  try {
    return NextResponse.json({ people: await crewPositions(s.userId) });
  } catch (e) {
    console.error('driver live positions failed:', e.message);
    return NextResponse.json({ error: 'Could not load positions.' }, { status: 500 });
  }
}
