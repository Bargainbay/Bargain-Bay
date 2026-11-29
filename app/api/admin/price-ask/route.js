// "This price is over my limit — ask the owner." For the screens where there is
// no invoice to approve (quotes, quote conversion, invoice and order edits): it
// emails the owner what was refused. It changes nothing; the owner makes the
// change. New invoices use the approvals flow instead.
import { NextResponse } from 'next/server';
import { getSession, isStaff } from '../../../../lib/auth';
import { sendEmail, esc } from '../../../../lib/email';
import { approvalsNotifyTo } from '../../../../lib/invoice-approvals';
import { DISCOUNT_REASON } from '../../../../lib/flat-discount';
import { audit } from '../../../../lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  const s = await getSession();
  if (!(s && isStaff(s))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const reason = String(b.reason || '').slice(0, 600);
  if (!reason.startsWith(DISCOUNT_REASON)) return NextResponse.json({ error: 'Nothing to ask about.' }, { status: 400 });
  const what = String(b.what || '').slice(0, 400);
  const note = String(b.note || '').trim().slice(0, 500);
  const rep = s.name || s.email;
  const sent = await sendEmail({
    to: approvalsNotifyTo(),
    subject: `Price OK needed: ${rep}`,
    html: `<p><b>${esc(rep)}</b> wants to give more than 10% off and is asking you.</p>
      <p>${esc(what)}</p><p style="color:#a00">${esc(reason)}</p>${note ? `<p>Their note: ${esc(note)}</p>` : ''}
      <p style="color:#666;font-size:12px">Nothing has been changed. If you agree, make this change yourself while signed in, then tell them.</p>`
  });
  if (sent && sent.ok === false) return NextResponse.json({ error: 'The email did not send. Call the owner instead.' }, { status: 502 });
  await audit(s, { action: 'price.ask_owner', entity: 'sale', entityId: what.slice(0, 120), summary: `Asked the owner to allow a price: ${what}`, detail: { reason, note } });
  return NextResponse.json({ ok: true });
}
