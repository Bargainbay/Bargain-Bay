import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { saveCallSettings } from '../../../../lib/delivery-calls';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  const s = await getSession();
  if (!s || !isAdmin(s)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const form = await req.formData();
  const back = new URL('/admin/delivery-calls', req.url);
  try {
    await saveCallSettings({ number: form.get('number'), office: form.get('office'), rcNumber: form.get('rcNumber') });
    back.searchParams.set('saved', '1');
  } catch (e) {
    back.searchParams.set('error', e.message);
  }
  return NextResponse.redirect(back, 303);
}
