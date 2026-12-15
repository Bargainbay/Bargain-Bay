// Admin only: the dated holiday prices (lib/stage-prices.js). POST { prices: { SKU: [pre, boxingDay, boxingWeek] } }
// replaces the whole list; an empty object switches the stage prices off.
import { NextResponse } from 'next/server';
import { audit } from '../../../../lib/audit';
import { getSession, isAdmin } from '../../../../lib/auth';
import { hasDb } from '../../../../lib/db';
import { getSetting, setSetting } from '../../../../lib/settings';
import { STAGES, STAGE_KEY, clearStageCache } from '../../../../lib/stage-prices';

export const dynamic = 'force-dynamic';

async function admin() {
  const session = await getSession();
  return session && isAdmin(session) ? session : null;
}

export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  return NextResponse.json({ stages: STAGES, prices: await getSetting(STAGE_KEY, {}) });
}

export async function POST(req) {
  const session = await admin();
  if (!session) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  let body; try { body = await req.json(); } catch { body = {}; }
  const prices = body.prices;
  if (!prices || typeof prices !== 'object' || Array.isArray(prices)) return NextResponse.json({ error: 'prices required' }, { status: 400 });
  const clean = {};
  for (const [sku, list] of Object.entries(prices)) {
    if (!Array.isArray(list) || list.length !== STAGES.length || !list.every((n) => Number(n) > 0)) {
      return NextResponse.json({ error: `${sku}: needs ${STAGES.length} prices above zero` }, { status: 400 });
    }
    clean[String(sku).trim().toUpperCase()] = list.map(Number);
  }
  await setSetting(STAGE_KEY, clean);
  clearStageCache();
  await audit(session, { action: 'stage_prices.save', entity: 'settings', entityId: STAGE_KEY, summary: `Holiday stage prices saved for ${Object.keys(clean).length} units` });
  return NextResponse.json({ ok: true, saved: Object.keys(clean).length });
}
