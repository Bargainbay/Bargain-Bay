// Webhook the phone sales agent ("Bay on the phone") calls mid-conversation.
// One POST endpoint, an `action` per tool, so the voice platform only needs a
// single URL. Auth: shared secret in x-voice-secret (VOICE_AGENT_SECRET).
//
// Live transfer policy lives here, not in the prompt, so the agent can never
// promise a human outside staffed hours: TRANSFER_HOURS (10:00–20:00 Toronto,
// 7 days) gates `request_human`.
import { NextResponse } from 'next/server';
import { getAvailable } from '../../../../lib/inventory';
import { decorate } from '../../../../lib/pricing';
import { availableSlots } from '../../../../lib/pickup';
import { PICKUP_ADDRESS, BUSINESS_HOURS, SALES_EMAIL, DELIVERY_FEE, money } from '../../../../lib/constants';
import { hasDb } from '../../../../lib/db';
import { specFor } from '../../../../lib/model-specs';
import { modelsMatch } from '../../../../lib/stock-match';
import { returnsPolicyBrief } from '../../../../lib/return-rules';
import { handleCall, consultStock, priceGuide, textCallerAddress, orderStatus, findOrder, openCase, sendProductLink, policyAnswer, callSummary } from '../../../../lib/receptionist';
import * as extra from '../../../../lib/receptionist-extra';
import { runRx } from '../../../../lib/rx-registry';
import { ACTIONS_VOICE as FLOW_VOICE, bookingBlock } from '../../../../lib/flow-sales-voice';
import { noteOutcome, noteUnfilled } from '../../../../lib/rx-ops';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const OPEN_MIN = 10 * 60;   // 10:00
const CLOSE_MIN = 20 * 60;  // 20:00 — staffed 7 days

function torontoNowMinutes() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(new Date());
  const g = (t) => Number(parts.find((p) => p.type === t)?.value || 0);
  return g('hour') * 60 + g('minute');
}

export function isStaffedNow() {
  const m = torontoNowMinutes();
  return m >= OPEN_MIN && m < CLOSE_MIN;
}

function authorized(req) {
  const secret = process.env.VOICE_AGENT_SECRET;
  // Unset is open for local dev only. In production these actions create tasks and
  // text staff, so a missing secret must refuse rather than let anyone on the internet do it.
  if (!secret) return process.env.VERCEL_ENV !== 'production';
  return req.headers.get('x-voice-secret') === secret;
}

// Compact, speech-friendly unit line — no HTML, no SKU soup.
function speakUnit(u) {
  const bits = [u.make, u.model, u.category].filter(Boolean).join(' ');
  const cond = u.condition ? `, ${u.condition}` : '';
  const spec = specFor(u);
  const facts = spec ? [spec.width_in && `${spec.width_in} inches wide`, spec.finish, spec.fuel].filter(Boolean).join(', ') : '';
  return `${bits}${cond}${facts ? ` [${facts}]` : ''} — ${money(u.clientPrice ?? u.price)}${u.compareAt ? ` (retail ${money(u.compareAt)})` : ''}. Reference ${u.id}.${u.comingSoon ? ` ${u.comingSoon.label}: not here yet, pre-order only.` : ''}`;
}

export async function POST(req) {
  if (!authorized(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  let body;
  try { body = await req.json(); } catch { body = {}; }
  const action = String(body.action || '').trim();
  const res = await dispatch(action, body);
  // Remembers that this call led to something, so calls that led to nothing can be chased.
  if (res.status === 200 && action) await noteOutcome(body.caller_phone, action).catch(() => {});
  return res;
}

async function dispatch(action, body) {
  try {
    switch (action) {
      // ---- what's in stock -------------------------------------------------
      case 'search_inventory': {
        const r = consultStock(await decorate(await getAvailable(), null), {
          query: body.query, category: body.category, maxPrice: Number(body.max_price) || 0
        });
        const guide = await priceGuide({ query: body.query, category: body.category });
        const price_guide = guide ? guide.say : '';
        if (r.ask_first) return NextResponse.json({ units: [], ask_first: r.ask_first, price_guide });
        if (!r.units.length || r.overBudget || r.missing?.length) await noteUnfilled(body.query, { phone: body.caller_phone, maxPrice: body.max_price }).catch(() => {});
        return NextResponse.json({
          units: r.units.map(speakUnit),
          price_guide,
          over_budget: r.overBudget ? 'Nothing fits their budget. These are the closest above it: say so plainly.' : '',
          not_confirmed: r.missing?.length ? `The listing does not confirm: ${r.missing.join(', ')}. Say so honestly.` : '',
          how_to_present: r.units.length
            ? 'Recommend at most two, one friendly sentence each about why it suits them, then ask which sounds closer. Never say how many we have.'
            : 'Nothing matches. Say so kindly, ask if they can flex on size or budget, or offer a call-back.'
        });
      }

      // ---- is this specific one still here? --------------------------------
      case 'check_unit': {
        const sku = String(body.sku || '').trim().toUpperCase();
        const units = await decorate(await getAvailable(), null);
        const hit = units.find((u) => String(u.id).toUpperCase() === sku);
        if (hit) return NextResponse.json({ available: true, detail: speakUnit(hit) });
        // Callers read out the MODEL number, which used to be answered "no longer available"
        // while units of that model sat in stock.
        const same = sku ? units.filter((u) => u.model && modelsMatch(u.model, sku)) : [];
        return NextResponse.json(same.length
          ? { available: true, detail: same.slice(0, 2).map(speakUnit).join(' '), note: 'They gave a model number; these units of that model are listed.' }
          : { available: false, detail: "I don't see that one listed right now. It may have sold or be on hold. Offer to have the team check, or to find something close." });
      }

      // ---- store facts ------------------------------------------------------
      case 'store_info': {
        return NextResponse.json({
          address: PICKUP_ADDRESS,
          hours: BUSINESS_HOURS,
          pickup: 'Free pickup at the Pickering warehouse, by appointment.',
          delivery: `Priced by distance from Pickering: $94.99 within 50 km, $139.99 to 100 km, $224.99 to 150 km; farther is $2 per km extra. Free local delivery on orders over $5,000.`,
          warranty: 'Every unit is tested and working, with a one-year warranty (3 months on refurbished units).',
          returns: returnsPolicyBrief(),
          email: SALES_EMAIL,
          staffed_now: isStaffedNow()
        });
      }

      // ---- next pickup windows ---------------------------------------------
      case 'pickup_slots': {
        if (!hasDb()) return NextResponse.json({ slots: [], note: 'Scheduling is offline — take the caller\'s details instead.' });
        const slots = await availableSlots();
        return NextResponse.json({
          slots: slots.slice(0, 6).map((s) => s.label || s),
          note: 'Offer one of these; the customer confirms by email after the order.'
        });
      }

      // ---- lib/receptionist-extra.js ----------------------------------------
      case 'delivery_quote': return NextResponse.json(await extra.deliveryQuote(body));
      case 'services': return NextResponse.json(await extra.servicePrices(body));
      case 'matching_items': return NextResponse.json(await extra.matchingItems(body));
      case 'condition_help': return NextResponse.json(extra.conditionHelp(body));
      case 'arrival_alert': return NextResponse.json(await extra.arrivalAlert(body));
      case 'visit_request': {
        const blocked = await bookingBlock(body).catch(() => null);
        return NextResponse.json(blocked ? { ok: false, say: blocked } : await extra.visitRequest(body));
      }
      case 'hold_request': return NextResponse.json(await extra.holdRequest(body));
      case 'delivery_status': return NextResponse.json(await extra.deliveryStatus(body));
      case 'reschedule': return NextResponse.json(await extra.rescheduleRequest(body));
      case 'resend_invoice': return NextResponse.json(await extra.resendReceipt(body));
      case 'warranty_status': return NextResponse.json(await extra.warrantyStatus(body));
      case 'ask_photos': return NextResponse.json(await extra.askPhotos(body));
      case 'text_summary': return NextResponse.json(await extra.textSummary(body));
      case 'note_gap': return NextResponse.json(await extra.noteGap(body));

      // ---- the three call endings (see lib/receptionist.js) ----------------
      // capture_lead is the original name; kept so the live agent keeps working.
      case 'capture_lead':
      case 'sales_lead':
        return NextResponse.json(await handleCall('sales', body));
      case 'delivery_request':
        return NextResponse.json(await handleCall('delivery', body));
      case 'call_summary': return NextResponse.json(await callSummary(body));
      case 'order_status': return NextResponse.json(await orderStatus(body));
      case 'find_order': return NextResponse.json(await findOrder(body));
      case 'open_case': return NextResponse.json(await openCase(body));
      case 'send_link': return NextResponse.json(await sendProductLink(body));
      case 'policy': return NextResponse.json(policyAnswer(body.topic));
      case 'customer_service': {
        const r = await handleCall('customer_service', body);
        if (body.text_me === true) r.texted_caller = !!(await textCallerAddress(body.phone || body.caller_phone)).ok;
        return NextResponse.json(r);
      }

      // ---- caller wants a person --------------------------------------------
      // The owner's rule (2026-12-11): the AI answers every call and never transfers.
      // A person is a CALL-BACK: task + team chat post + texts, caller told a live
      // agent will contact them as soon as possible.
      case 'request_human': {
        // First ask: all reps are busy, the AI can help just as well. Nothing is
        // written. Only if they ask AGAIN (insisted: true) is a call-back taken.
        if (!(body.insisted === true || body.insisted === 'true')) {
          return NextResponse.json({
            ok: true, transfer: false, callback_taken: false,
            say: "All of our reps are with other customers at the moment, but I can help you in exactly the same way, if not better. What can I help you with?",
            then: 'If they already said what it is about, do not ask again: say the first sentence and carry on with their matter.'
          });
        }
        const r = await handleCall('other', { ...body, detail: body.reason || body.message || 'Asked for a live agent' });
        if (!r.ok) return NextResponse.json(r);
        return NextResponse.json({ ...r, transfer: false, say: `Of course. I've asked a live agent to contact you back as soon as possible${body.name ? `, ${String(body.name).split(' ')[0]}` : ''}.` });
      }

      // ---- after-hours / unresolved message --------------------------------
      case 'take_message':
        return NextResponse.json(await handleCall('other', { ...body, detail: body.message }));

      default: {
        const r = Object.prototype.hasOwnProperty.call(FLOW_VOICE, action)
          ? await FLOW_VOICE[action].handler(body, {})
          : await runRx(action, body);
        if (r) return NextResponse.json(r);
        return NextResponse.json({ error: `Unknown action "${action}"` }, { status: 400 });
      }
    }
  } catch (e) {
    console.error('voice tool failed', action, e.message);
    // Never hand the agent a stack trace — give it something safe to say.
    return NextResponse.json({ error: 'tool_failed', say: 'I had trouble looking that up — let me take your details and have someone follow up.' }, { status: 200 });
  }
}

// Health check / quick manual probe.
export async function GET() {
  return NextResponse.json({ ok: true, staffed_now: isStaffedNow(), hours: BUSINESS_HOURS, address: PICKUP_ADDRESS });
}
