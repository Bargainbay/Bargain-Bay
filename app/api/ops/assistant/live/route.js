// The live call for the RS Ops crew. Same key and same person-by-name as
// /api/ops/assistant; the answer streams (see handleLiveTurn).
import { NextResponse } from 'next/server';
import { hasDb } from '../../../../../lib/db';
import { personFromRsops } from '../../../../../lib/assistant/people';
import { readTurn, handleLiveTurn, failure } from '../../../../../lib/assistant/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req) {
  const key = process.env.RSOPS_INTAKE_KEY;
  if (!key) return NextResponse.json({ error: 'RS Ops is not connected here — set RSOPS_INTAKE_KEY.' }, { status: 503 });
  const sent = req.headers.get('x-rsops-key') || '';
  if (sent.length !== key.length || sent !== key) return NextResponse.json({ error: 'Bad or missing key' }, { status: 401 });
  if (!hasDb()) return NextResponse.json({ error: 'Database not configured (POSTGRES_URL).' }, { status: 503 });
  try {
    const turn = await readTurn(req);
    const person = personFromRsops({ name: turn.name, role: turn.role });
    if (!person) return NextResponse.json({ error: 'Say who is asking (name).' }, { status: 400 });
    return await handleLiveTurn(person, turn, req.signal);
  } catch (e) {
    return failure(e);
  }
}
