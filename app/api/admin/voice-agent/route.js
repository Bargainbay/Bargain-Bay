// Admin only: how the phone receptionist is set up to sound, and its latest calls.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { readAgent, tuneAgent } from '../../../../lib/voice-agent';
import { audit } from '../../../../lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

async function admin() {
  const s = await getSession();
  return s && isAdmin(s) ? s : null;
}

export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  try { return NextResponse.json(await readAgent()); } catch (e) { return NextResponse.json({ error: e.message }, { status: 502 }); }
}

export async function POST(req) {
  const s = await admin();
  if (!s) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  try {
    const r = await tuneAgent(await req.json().catch(() => ({})));
    await audit(s, { action: 'voice.agent', entity: 'agent', entityId: 'receptionist', summary: `Changed how the receptionist sounds: ${Object.keys(r.changed).join(', ')}`, detail: { changed: r.changed, before: r.before } });
    return NextResponse.json(r);
  } catch (e) { return NextResponse.json({ error: e.message }, { status: 502 }); }
}
