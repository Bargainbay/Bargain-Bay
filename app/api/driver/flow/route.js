// The crew's one-tap buttons. Ownership of the stop is checked inside each action.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { hasDb } from '../../../../lib/db';
import { isDriver } from '../../../../lib/drivers';
import { actionFor } from '../../../../lib/flow-registry';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const no = (error, status = 403) => NextResponse.json({ error }, { status });

export async function POST(req) {
  const s = await getSession();
  if (!s || !hasDb() || !(await isDriver(s))) return no('Not a driver account.');
  let body = {};
  try { body = await req.json(); } catch { /* empty */ }
  const action = actionFor(String(body?.action || ''));
  if (!action || action.who !== 'driver') return no('Unknown action.', 400);
  try {
    return NextResponse.json(await action.handler(body, { email: s.email, name: s.name || s.email, admin: isAdmin(s) }));
  } catch (e) {
    return no(e?.message || 'That did not work.', 400);
  }
}
