// Admin only: how the phone receptionist is set up to sound, and its latest calls.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { readAgent, tuneAgent, readTools, addToolFields, readHistory } from '../../../../lib/voice-agent';
import { audit } from '../../../../lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

async function admin() {
  const s = await getSession();
  return s && isAdmin(s) ? s : null;
}

export async function GET(req) {
  if (!(await admin())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  try {
    const q = new URL(req.url).searchParams;
    if (q.get('view') === 'tools') return NextResponse.json(await readTools());
    if (q.get('view') === 'history') return NextResponse.json(await readHistory({ days: q.get('days'), cursor: q.get('cursor') || '', size: q.get('size') }));
    if (q.get('view') === 'team-calls') return NextResponse.json(await (await import('../../../../lib/call-study')).studyPage({ from: q.get('from'), to: q.get('to'), page: Number(q.get('page')) || 1 }));
    return NextResponse.json(await readAgent());
  } catch (e) { return NextResponse.json({ error: e.message }, { status: 502 }); }
}

export async function POST(req) {
  const s = await admin();
  if (!s) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  try {
    const body = await req.json().catch(() => ({}));
    // Check RingCentral now instead of at the next five-minute pass.
    if (body.teamCalls) return NextResponse.json(await (await import('../../../../lib/team-calls')).sweepTeamCalls({ force: true }));
    if (body.digest) return NextResponse.json({ text: await (await import('../../../../lib/call-study')).studyDigest(body.digest) });
    if (body.transcribe) return NextResponse.json(await (await import('../../../../lib/call-study')).studyTranscript(body.transcribe));
    // What the manager would be told about one person.
    if (body.whatHappened) return NextResponse.json(await (await import('../../../../lib/happened')).whatHappened(body.whatHappened));
    if (body.tool) {
      const t = await addToolFields(body.tool);
      await audit(s, { action: 'voice.agent', entity: 'tool', entityId: t.id, summary: 'Changed a receptionist tool', detail: body.tool });
      return NextResponse.json(t);
    }
    const r = await tuneAgent(body);
    await audit(s, { action: 'voice.agent', entity: 'agent', entityId: 'receptionist', summary: `Changed how the receptionist sounds: ${Object.keys(r.changed).join(', ')}`, detail: { changed: r.changed, before: r.before } });
    return NextResponse.json(r);
  } catch (e) { return NextResponse.json({ error: e.message }, { status: 502 }); }
}
