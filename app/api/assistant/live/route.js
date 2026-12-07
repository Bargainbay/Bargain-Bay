// The live two-way voice call for the crew's AI manager: the same sign-in and
// the same rules as /api/assistant, but the answer streams back sentence by
// sentence (see handleLiveTurn) and stops when the caller talks over it.
import { NextResponse } from 'next/server';
import { getRequestSession } from '../../../../lib/auth';
import { hasDb } from '../../../../lib/db';
import { personFromSession } from '../../../../lib/assistant/people';
import { readTurn, handleLiveTurn, failure } from '../../../../lib/assistant/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req) {
  try {
    if (!hasDb()) return NextResponse.json({ error: 'Database not configured.' }, { status: 503 });
    const session = await getRequestSession(req);
    if (!session) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
    const channel = req.headers.get('x-assistant-channel') === 'app' ? 'app' : 'web';
    const person = await personFromSession(session, { channel });
    if (!person) return NextResponse.json({ error: 'The assistant is for drivers, sales and warehouse staff.' }, { status: 403 });
    return await handleLiveTurn(person, await readTurn(req), req.signal);
  } catch (e) {
    return failure(e);
  }
}
