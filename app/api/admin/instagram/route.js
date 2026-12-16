// Instagram replies: staff read the drafts and send them. Only an admin changes
// whether the assistant may send on its own.
import { NextResponse } from 'next/server';
import { getSession, isAdmin, isStaff } from '../../../../lib/auth';
import { inbox, getMode, setMode, sendByPerson, dismiss, checkConnection, respond } from '../../../../lib/instagram';
import { audit } from '../../../../lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const no = () => NextResponse.json({ error: 'Not authorized' }, { status: 403 });

export async function GET() {
  const s = await getSession();
  if (!s || !isStaff(s)) return no();
  return NextResponse.json({ ...(await checkConnection()), mode: await getMode(), admin: isAdmin(s), threads: await inbox() });
}

export async function POST(req) {
  const s = await getSession();
  if (!s || !isStaff(s)) return no();
  const b = await req.json().catch(() => ({}));
  try {
    if (b.action === 'mode') {
      if (!isAdmin(s)) return no();
      const mode = await setMode(b.mode);
      await audit(s, { action: 'instagram.mode', entity: 'settings', entityId: 'instagram_mode', summary: `Instagram replies set to "${mode}"` });
    } else if (b.action === 'redraft') {
      return NextResponse.json({ ok: true, ...(await respond(String(b.igsid))) });
    } else if (b.action === 'send') {
      await sendByPerson({ igsid: String(b.igsid), draftId: b.draftId || null, text: b.text, by: s.email });
    } else if (b.action === 'dismiss') {
      await dismiss({ igsid: String(b.igsid), by: s.email });
    } else return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
