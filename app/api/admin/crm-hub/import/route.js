// Bringing people in: a file or pasted text is READ here (nothing written), and only the ticked rows are saved.
import { NextResponse } from 'next/server';
import { getSession, isAdmin, isStaff } from '../../../../../lib/auth';
import { LeadError } from '../../../../../lib/leads';
import { readFile, readPasted, preview, commit } from '../../../../../lib/lead-import';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req) {
  const s = await getSession();
  if (!s || !isStaff(s)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const viewer = { email: s.email, name: s.name || '', admin: isAdmin(s) };
  try {
    if ((req.headers.get('content-type') || '').includes('multipart/form-data')) {
      const file = (await req.formData()).get('file');
      if (!file || typeof file === 'string') throw new LeadError('Pick a file.');
      const read = await readFile({ name: file.name, buf: Buffer.from(await file.arrayBuffer()) });
      return NextResponse.json({ ...read, candidates: await preview(read.candidates) });
    }
    const b = await req.json().catch(() => ({}));
    if (b.action === 'commit') return NextResponse.json(await commit(b.candidates, b, viewer));
    // Facebook download: already read on the device; only needs marking against what we have.
    if (b.action === 'check') return NextResponse.json({ candidates: await preview(Array.isArray(b.candidates) ? b.candidates : []) });
    const read = await readPasted(b.text);
    return NextResponse.json({ ...read, candidates: await preview(read.candidates) });
  } catch (e) {
    if (!(e instanceof LeadError)) console.error('crm import failed', e?.message || e);
    return NextResponse.json({ error: e?.message || 'That could not be read.' }, { status: 400 });
  }
}
