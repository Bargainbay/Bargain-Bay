// "This price is over my limit — ask the owner." For the screens where there is no
// new invoice to approve (quotes, quote conversion, invoice and order edits). It
// goes on the owner's approvals list and emails him. It changes nothing by itself.
import { NextResponse } from 'next/server';
import { getSession, isStaff } from '../../../../lib/auth';
import { sendEmail, esc } from '../../../../lib/email';
import { approvalsNotifyTo, requestAsk } from '../../../../lib/invoice-approvals';
import { SITE_URL } from '../../../../lib/site';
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
  // On the owner's approvals list first: an email alone is easy to miss.
  let filed;
  try {
    filed = await requestAsk(s, { reason, what: String(b.what || '').slice(0, 1000), note, edit: b.edit });
  } catch (e) {
    console.error('price ask failed', e?.message || e);
    return NextResponse.json({ error: 'Could not send it. Call the owner instead.' }, { status: 500 });
  }
  const sent = await sendEmail({
    to: approvalsNotifyTo(),
    subject: `Price OK needed: ${rep}`,
    html: `<p><b>${esc(rep)}</b> wants to give more than 10% off and is asking you.</p>
      <p>${esc(what)}</p><p style="color:#a00">${esc(reason)}</p>${note ? `<p>Their note: ${esc(note)}</p>` : ''}
      <p><a href="${SITE_URL}/admin/dashboard?view=today#approvals">Answer it on your dashboard →</a></p>
      <p style="color:#666;font-size:12px">Nothing has been changed yet.</p>`
  });
  if (sent && sent.ok === false) console.error('price ask email failed; it is on the approvals list', filed.id);
  await audit(s, { action: 'price.ask_owner', entity: 'sale', entityId: what.slice(0, 120), summary: `Asked the owner to allow a price: ${what}`, detail: { reason, note } });
  return NextResponse.json({ ok: true });
}
