// The door for anything outside the site: an iPhone Shortcut ("share to CRM"), Zapier, another website.
//
// Signed in by a personal key (an HMAC of the person's own email), and only while that person is still staff, so
// taking away their access switches the key off. It can only ADD enquiries; it reads nothing back but counts.
import { NextResponse } from 'next/server';
import { isAdmin, isStaff } from '../../../../lib/auth';
import { verifyLinkToken } from '../../../../lib/links';
import { refreshStaff } from '../../../../lib/staff';
import { CHANNELS } from '../../../../lib/crm-rules';
import { readFile, readPasted, commit } from '../../../../lib/lead-import';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req) {
  const email = String(req.headers.get('x-crm-user') || '').trim().toLowerCase();
  const key = String(req.headers.get('x-crm-key') || '');
  if (!email || !key || !verifyLinkToken('capture', email, key)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  await Promise.resolve(refreshStaff()).catch(() => {});
  const session = { email };
  if (!isStaff(session)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const viewer = { email, admin: isAdmin(session) };
  try {
    let candidates, b = {};
    if ((req.headers.get('content-type') || '').includes('multipart/form-data')) {
      const form = await req.formData();
      const file = form.get('file');
      b = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === 'string'));
      if (file && typeof file !== 'string') candidates = (await readFile({ name: file.name, buf: Buffer.from(await file.arrayBuffer()) })).candidates;
    } else b = await req.json().catch(() => ({}));
    if (!candidates) candidates = b.phone || b.email ? [{ name: b.name, phone: b.phone, email: b.email, message: b.message || b.text }] : (await readPasted(b.text)).candidates;
    if (!candidates.length) return NextResponse.json({ created: 0, repeat: 0, message: 'No phone number or email found.' });
    const r = await commit(candidates, { channel: CHANNELS[b.channel] ? b.channel : 'messenger', side: b.side, sourceDetail: b.sourceDetail }, viewer);
    return NextResponse.json({ ...r, message: `${r.created} new, ${r.repeat} already known.` });
  } catch (e) {
    console.error('lead capture failed', e?.message || e);
    return NextResponse.json({ error: e?.message || 'failed' }, { status: 400 });
  }
}
