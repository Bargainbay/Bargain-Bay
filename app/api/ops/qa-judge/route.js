// RS Ops asks for the Manager's opinion on a unit waiting at QA. Same shared key as the other /api/ops routes.
import { NextResponse } from 'next/server';
import { judgeUnit } from '../../../../lib/unit-qa';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 90;

export async function POST(req) {
  const key = process.env.RSOPS_INTAKE_KEY;
  if (!key) return NextResponse.json({ error: 'Not switched on here — set RSOPS_INTAKE_KEY.' }, { status: 503 });
  const sent = req.headers.get('x-rsops-key') || '';
  if (sent.length !== key.length || sent !== key) return NextResponse.json({ error: 'Bad or missing key' }, { status: 401 });
  let b; try { b = await req.json(); } catch { b = {}; }
  try {
    return NextResponse.json(await judgeUnit(b));
  } catch (e) {
    console.error('qa judge failed', e?.message);
    return NextResponse.json({ error: e?.message || 'Could not check that unit.' }, { status: 502 });
  }
}
