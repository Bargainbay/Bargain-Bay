// One door for the speed-to-client screens. Each action says who may call it;
// the dispatch coordinator reaches only the delivery and office ones.
import { NextResponse } from 'next/server';
import { isAdmin } from '../../../../lib/auth';
import { dispatchAccess } from '../../../../lib/dispatch-access';
import { hasDb } from '../../../../lib/db';
import { actionFor } from '../../../../lib/flow-registry';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const no = (error, status = 403) => NextResponse.json({ error }, { status });

export async function POST(req) {
  const access = await dispatchAccess();
  if (!access.allowed) return no('Not authorized');
  if (!hasDb()) return no('No database.', 503);
  let body = {};
  try { body = await req.json(); } catch { /* empty */ }
  const name = String(body?.action || '');
  const action = actionFor(name);
  if (!action || !['staff', 'admin'].includes(action.who)) return no('Unknown action.', 400);
  const admin = isAdmin(access.session);
  if (action.who === 'admin' && !admin) return no('Admins only.');
  if (access.coordinator && !/^(delivery|office)_/.test(name)) return no('Not authorized');
  const actor = { email: access.session.email, name: access.session.name || access.session.email, admin };
  try {
    return NextResponse.json(await action.handler(body, actor));
  } catch (e) {
    return no(e?.message || 'That did not work.', 400);
  }
}
