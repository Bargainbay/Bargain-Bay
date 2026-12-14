// lib/visit-requests.js — "book a time to come in", from the public site.
//
// A request, not a confirmed appointment: it lands as an unassigned follow-up in My Day (due on the
// day asked for) and an email to sales, and a person confirms it by text or phone. It does not hold a
// unit and it does not claim a pickup slot on any order.
import { hasDb, query } from './db';
import { phoneKey, SALES_EMAIL, SERVICE_EMAIL, publicSku } from './constants';
import { availableSlots, pickupLabel } from './pickup';
import { upsertCustomer } from './customers';
import { addTask } from './crm';
import { isBlocked, honeypotTripped } from './antifraud';
import { sendEmail } from './email';
import { looksLikePitch } from './pitch-screen';

export const VISIT_SOURCE = 'web:visit';
export const PITCH_SOURCE = 'web:pitch';
export const MAX_PER_CUSTOMER_HOUR = 3;
export const MAX_ALL_HOUR = 30;

const clean = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Pure: the row to keep, or what to tell the person at the form.
export function validateVisit(body = {}, slots = []) {
  const name = clean(body.name, 120);
  const phone = clean(body.phone, 40);
  const email = clean(body.email, 200).toLowerCase();
  const slot = clean(body.slot, 20);
  if (name.length < 2) return { ok: false, error: 'Please enter your name.' };
  if (phone.replace(/\D/g, '').length < 10 || !phoneKey(phone)) return { ok: false, error: 'Enter a phone number we can text or call.' };
  if (email && !EMAIL.test(email)) return { ok: false, error: 'That email address does not look right. You can also leave it blank.' };
  if (!slots.some((s) => s.value === slot)) return { ok: false, error: 'Pick one of the listed times.' };
  return { ok: true, value: { name, phone, email: email || null, slot, sku: clean(body.sku, 80), note: clean(body.note, 500) } };
}

const FAILED = 'We could not save that. Please call or text us instead.';

export async function requestVisit({ body, ip } = {}, { send = sendEmail, slots, screen = looksLikePitch } = {}) {
  // A bot filled the hidden field: say thanks, keep nothing.
  if (honeypotTripped(body)) return { ok: true };
  const v = validateVisit(body, slots || (await availableSlots()));
  if (!v.ok) return v;
  if (!hasDb()) return { ok: false, error: FAILED };
  const { name, phone, email, slot, sku, note } = v.value;
  if (await isBlocked({ email, ip, phone })) return { ok: false, error: FAILED };

  try {
    // Somebody already on file is used as they are: a public form never rewrites a customer record.
    const { rows: known } = await query(
      `SELECT id FROM customers WHERE ($1::text IS NOT NULL AND email = $1) OR phone_key = $2
        ORDER BY (email = $1) DESC NULLS LAST LIMIT 1`, [email, phoneKey(phone)]
    ).catch(() => ({ rows: [] }));
    const customerId = known[0]?.id || (await upsertCustomer({ email, name, phone }));
    if (!customerId) return { ok: false, error: FAILED };

    const { rows: recent } = await query(
      `SELECT count(*)::int AS everyone, count(*) FILTER (WHERE customer_id = $2)::int AS theirs
         FROM customer_tasks WHERE created_by = ANY($1::text[]) AND created_at > now() - interval '1 hour'`,
      [[VISIT_SOURCE, PITCH_SOURCE], customerId]
    ).catch(() => ({ rows: [] }));
    if (recent[0] && (recent[0].theirs >= MAX_PER_CUSTOMER_HOUR || recent[0].everyone >= MAX_ALL_HOUR)) {
      return { ok: false, error: 'We already have your request. Call or text us if you need to change it.' };
    }

    const when = pickupLabel(slot);
    const detail = [`${name} · ${phone}${email ? ` · ${email}` : ''}`, sku && `Unit: ${publicSku(sku)}`, note && `Note: ${note}`].filter(Boolean).join('\n');
    // Somebody selling to us is not a lead: no rep, no queue, no team post. The record is
    // filed as done and only the office is told, so a wrong call is still seen.
    if (await screen({ name, email, note })) {
      const filed = await addTask({ customerId, title: `Sales pitch, not a customer: ${name}`, note: detail, dueOn: slot.slice(0, 10), ownerEmail: null, createdBy: PITCH_SOURCE });
      await query('UPDATE customer_tasks SET done_at = now() WHERE id = $1', [filed?.id ?? filed]).catch((e) => console.error('pitch filing failed:', e.message));
      await Promise.resolve(send({
        to: SERVICE_EMAIL,
        subject: `Not sent to sales, looks like a pitch: ${name}`,
        html: `<p>This came through the visit form and was not given to a rep. If it is a real customer, call them.</p><p>${esc(detail).replace(/\n/g, '<br/>')}</p>`
      })).catch((e) => console.error('pitch email failed:', e.message));
      return { ok: true, when };
    }
    await addTask({
      customerId,
      title: `Visit request: ${when}, ${name}`,
      note: `${detail}\nText or call to confirm. Nothing is held until you do.`,
      dueOn: slot.slice(0, 10),
      ownerEmail: null,
      createdBy: VISIT_SOURCE
    });
    // The follow-up is the record; a mail problem must not fail a request already saved.
    await Promise.resolve(send({
      to: SALES_EMAIL,
      subject: `Visit request: ${when}, ${name}`,
      html: `<p>Somebody asked to come in on <b>${esc(when)}</b>. Text or call them to confirm.</p><p>${esc(detail).replace(/\n/g, '<br/>')}</p>`
    })).catch((e) => console.error('visit request email failed:', e.message));
    return { ok: true, when };
  } catch (e) {
    console.error('visit request failed:', e.message);
    return { ok: false, error: FAILED };
  }
}
