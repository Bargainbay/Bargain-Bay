// Seven more things he can just say: cancel a sale into store credit, one
// customer's whole history, one rep against another, answer an affiliate, send a
// customer a unit's photos, draft a Facebook ad, and put a meeting in his diary.
//
// Same shape as -j: each action is a PLAN (look up, refuse or ask in words, then
// offer a `run`). The two reads answer with data and no `said`, so nothing logs
// them or emails him that a job was done.
import { likeliest } from './manager-likely';
import { query, hasDb } from './db';
import {
  SERVICE_EMAIL, money, round2, torontoToday, formatPhone, publicSku, productPath, isQuickSaleEmail,
  isCreditLine, HST_RATE, RESTOCKING_FEE_PCT, MAX_RESTOCKING_FEE_PCT
} from './constants';
import { SITE_URL } from './site';
import { searchStockUnits } from './stock-match';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });
const pick = (values, description) => ({ type: 'string', enum: values, description });
const T = (name, description, input_schema = S()) => ({ name, description, input_schema });

const PERIODS = ['today', 'yesterday', 'week', 'last_week', 'month', 'last_month', 'year', 'all'];

export const TOOLS_K = [
  T('cancel_order_credit', 'Cancel a customer\'s sale, keep the restocking fee (20% unless he says) and give the rest as store credit; a sale with nothing paid is just cancelled. ONLY when HE tells you to. Runs after his yes.',
    S({ who: str('Invoice number, BB- number, or the customer\'s name, email or phone.'), keep_percent: numb('Percent we keep. Default 20.'), reason: str('') }, ['who'])),
  T('customer_history', 'Everything on one customer: what they bought, paid, still owe, and open deliveries and service calls. Read only.',
    S({ who: str('Name, email or phone.') }, ['who'])),
  T('compare_reps', 'Sales reps side by side over a period: revenue before tax, number of sales, average, their own leads, quotes won. Read only.',
    S({ reps: { type: 'array', items: { type: 'string' }, description: 'Names. Leave out for everyone.' }, period: pick(PERIODS, 'Default month.') })),
  T('decide_affiliate', 'Approve or reject a waiting affiliate application. Approving creates their code and emails it to them. Runs after his yes.',
    S({ who: str('Name or email. Leave out only if one is waiting.'), decision: pick(['approve', 'reject'], ''), commission_percent: numb('Only if he said.') }, ['decision'])),
  T('send_unit_photos', 'Email a customer the website link and photos of one unit that is for sale. Runs after his yes.',
    S({ to: str('The customer\'s email, or their name if we have it.'), unit: str('SKU, model or words.'), note: str('A line from him, only if he gave one.') }, ['to', 'unit'])),
  T('draft_ad', 'Write a draft Facebook ad for a unit onto the marketing list for his approval. Publishes nothing and spends nothing. Done at once.',
    S({ unit: str('SKU, model or words.'), text: str('His own wording for the ad, only if he dictated it.') }, ['unit'])),
  T('add_meeting', 'Email him a meeting with an add-to-calendar link. Goes only to him; nobody else is invited. Done at once.',
    S({ with_whom: str('Who he is meeting.'), date: str('YYYY-MM-DD.'), time: str('HH:MM, 24 hour, Toronto.'), minutes: numb('Length, default 60.'), where: str(''), note: str('') }, ['with_whom', 'date', 'time']))
];

export const NAMES_K = new Set(TOOLS_K.map((t) => t.name));
export const TIERS_K = { cancel_order_credit: 'owner', decide_affiliate: 'gated', send_unit_photos: 'gated' };
export const DEPTS_K = {
  sales: ['cancel_order_credit', 'customer_history', 'compare_reps', 'decide_affiliate', 'send_unit_photos', 'draft_ad', 'add_meeting'],
  delivery: ['customer_history', 'add_meeting'],
  tech: ['add_meeting']
};
export const GM_ONLY_K = [];
export const READS_K = ['customer_history', 'compare_reps'];

const BY = 'Manager (on the owner\'s instruction)';
const ACTOR = { email: SERVICE_EMAIL, name: BY };

// ── Helpers ─────────────────────────────────────────────────────────────────
const text = (v) => String(v ?? '').trim();
const words = (s) => text(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const fold = (s) => words(s).join('');
const no = (error) => ({ error });
const given = (v) => v !== undefined && v !== null && v !== '';
const plural = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const tail = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isEmailQ = (q) => EMAIL_RE.test(q);
const isPhoneQ = (q) => /^[+\d\s().-]+$/.test(q) && tail(q).length === 10;
// Every word he said, as a whole word of the name. "Ann" is not "Annette".
const hasWords = (name, said) => { const have = new Set(words(name)); const w = words(said); return w.length > 0 && w.every((x) => have.has(x)); };
const likeOf = (q) => `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// ── 1. Cancel into store credit ─────────────────────────────────────────────
const INVOICE_COLS = `i.id, i.number, i.status, i.name, i.email, i.phone, i.total, i.hst, i.refund_total, i.order_id,
  COALESCE(i.channel,'manual') AS channel, o.order_number, o.status AS order_status,
  (SELECT COALESCE(SUM(p.amount),0) FROM invoice_payments p WHERE p.invoice_id = i.id) AS paid`;

async function oneSale(said) {
  const q = text(said);
  if (q.length < 3) return no('Whose order? A name, an invoice number or a BB number.');
  const ref = q.replace(/\s+/g, '').toUpperCase();
  const isRef = /^(INV|BB)-?\d+$/.test(ref);
  let where, param;
  if (isRef) { where = `(upper(replace(i.number,'-','')) = $1 OR upper(replace(coalesce(o.order_number,''),'-','')) = $1)`; param = ref.replace('-', ''); }
  else if (isEmailQ(q)) { where = 'lower(i.email) = $1'; param = q.toLowerCase(); }
  else if (isPhoneQ(q)) { where = `right(regexp_replace(coalesce(i.phone,''), '\\D', '', 'g'), 10) = $1`; param = tail(q); }
  else { where = `lower(coalesce(i.name,'')) LIKE $1`; param = likeOf(words(q)[0] || q); }
  const { rows } = await query(
    `SELECT ${INVOICE_COLS} FROM invoices i LEFT JOIN orders o ON o.id = i.order_id WHERE ${where} ORDER BY i.id DESC LIMIT 100`, [param]);
  const found = (isRef || isEmailQ(q) || isPhoneQ(q)) ? rows : rows.filter((r) => hasWords(r.name, q));
  if (!found.length) return no(`I cannot find an order for ${q}.`);
  const live = found.filter((r) => ['open', 'partial', 'paid'].includes(r.status) && r.order_status !== 'cancelled');
  const label = (r) => `${r.name || 'no name'}, ${r.number}${r.order_number ? ` (${r.order_number})` : ''}, ${money(Number(r.total))}${r.phone ? `, ${formatPhone(r.phone)}` : ''}`;
  if (!live.length) return no(`${label(found[0])} is already ${found[0].status === 'open' ? 'cancelled' : found[0].status}. There is nothing to cancel.`);
  if (live.length > 1) return no(`More than one order matches ${q}: ${live.slice(0, 6).map(label).join('; ')}. Which one? Give me the invoice number.`);
  return { inv: live[0] };
}

// What a paid invoice's refund will come to: the same arithmetic as lib/invoices.js.
async function paidSplit(inv, pct) {
  const hasHst = Number(inv.hst) > 0;
  const { rows: lines } = await query('SELECT amount, kind, refunded_at FROM invoice_items WHERE invoice_id = $1', [inv.id]);
  const charged = lines.filter((l) => !isCreditLine(l.kind));
  const left = charged.filter((l) => !l.refunded_at);
  let base;
  if (pct > 0 && left.length) {
    const sum = (list) => round2(list.reduce((a, l) => a + (Number(l.amount) || 0), 0));
    const all = sum(charged);
    const off = Math.abs(sum(lines.filter((l) => isCreditLine(l.kind))));
    const factor = all > 0 ? Math.max(0, Math.min(1, round2((all - off) / all * 10000) / 10000)) : 1;
    base = round2(sum(left) * factor);
  } else {
    const owed = round2(Number(inv.total) - (Number(inv.refund_total) || 0));
    base = hasHst ? round2(owed / (1 + HST_RATE)) : owed;
  }
  const kept = round2(base * (pct / 100));
  const back = round2(base - kept);
  const tax = (v) => (hasHst ? round2(v * HST_RATE) : 0);
  return { credit: round2(back + tax(back)), kept: round2(kept + tax(kept)) };
}

async function openStops(orderId) {
  if (!orderId) return [];
  const { ensureJobSchema } = await import('./jobs');
  await ensureJobSchema();
  const { rows } = await query(
    `SELECT id, job_number FROM jobs WHERE order_id = $1 AND status NOT IN ('done','failed','cancelled') ORDER BY id`, [orderId]);
  return rows;
}

async function cancelStops(stops) {
  const { setJobStatus } = await import('./jobs');
  const off = [], stuck = [];
  for (const s of stops) {
    try { await setJobStatus(s.id, 'cancelled', {}, ACTOR); off.push(s.job_number); }
    catch (e) { stuck.push(`${s.job_number}: ${e.message}`); }
  }
  return `${off.length ? `. Took ${off.join(', ')} off the delivery board` : ''}${stuck.length ? `. STILL ON THE BOARD, ${stuck.join('; ')}` : ''}`;
}

async function planCancel(input) {
  const keep = given(input.keep_percent) ? Number(input.keep_percent) : RESTOCKING_FEE_PCT;
  if (!Number.isFinite(keep) || keep < 0 || keep > MAX_RESTOCKING_FEE_PCT) return no(`What percent do we keep? Between 0 and ${MAX_RESTOCKING_FEE_PCT}.`);
  const found = await oneSale(input.who);
  if (found.error) return found;
  const inv = found.inv;
  const label = `${inv.name || 'no name'}'s ${inv.number}${inv.order_number ? ` (${inv.order_number})` : ''}, ${money(Number(inv.total))}`;
  if (inv.order_status === 'delivered') return no(`${label} was already delivered. That is a return, not a cancellation: use Refund on the invoice.`);

  const held = inv.status === 'paid'
    ? round2((Number(inv.paid) || Number(inv.total)) - (Number(inv.refund_total) || 0))
    : round2(Number(inv.paid) - (Number(inv.refund_total) || 0));
  const { rows: before } = await query('SELECT 1 FROM invoice_refunds WHERE invoice_id = $1 AND to_credit = true LIMIT 1', [inv.id])
    .catch(() => ({ rows: [] }));
  if (before.length) return no(`Store credit was already given on ${inv.number}. I will not give it twice.`);

  const stops = await openStops(inv.order_id);
  const stopWords = stops.length ? `, and take ${stops.map((s) => s.job_number).join(', ')} off the delivery board` : '';
  const mail = inv.email && !isQuickSaleEmail(inv.email) ? inv.email : null;
  const codeTo = mail ? `The code is emailed to ${mail}` : 'There is no email on file, so you would have to give them the code';
  const reason = text(input.reason) || 'Order cancelled';

  // Nothing taken: just cancel.
  if (held <= 0.005) {
    const line = `cancel ${label}. Nothing has been paid, so there is no store credit and no fee${stopWords}`;
    return {
      line,
      would: `I would ${line}`,
      run: async () => {
        if (inv.channel === 'web' && inv.order_id) {
          const { updateOrderStatus } = await import('./orders');
          if (!(await updateOrderStatus(inv.order_id, 'cancelled'))) throw new Error('The order could not be cancelled. Nothing was changed.');
          await query('DELETE FROM reservations WHERE order_id = $1', [inv.order_id]);
        } else {
          const { voidInvoice } = await import('./invoices');
          if (!(await voidInvoice(inv.id))) throw new Error(`${inv.number} could not be voided. Nothing was changed.`);
        }
        const tailWords = await cancelStops(stops);
        return { said: `cancelled ${label}; nothing had been paid${tailWords}`, detail: { invoice: inv.number } };
      }
    };
  }

  const finish = (r, did) => {
    const c = r.storeCredit;
    if (!c) return `${did}, but no store credit code was issued`;
    return `${did}: store credit ${c.code} for ${money(c.amount)}. ${c.email && !isQuickSaleEmail(c.email) ? `It was set to be emailed to ${c.email}; I cannot confirm it arrived` : 'There is no email on file, so give them the code'}`;
  };

  if (inv.status === 'paid') {
    const { credit, kept } = await paidSplit(inv, keep);
    const line = `cancel ${label}, paid in full: keep ${keep} percent (${money(kept)}) and give ${money(credit)} as store credit. The units go back on sale${stopWords}. ${codeTo}`;
    return {
      line,
      would: `I would ${line}`,
      run: async () => {
        const { refundInvoice } = await import('./invoices');
        const r = await refundInvoice(inv.id, { restockingPct: keep, reason, by: SERVICE_EMAIL, asCredit: true });
        if (r.alreadyRefunded) throw new Error(`${inv.number} was already refunded. Nothing was changed.`);
        const tailWords = await cancelStops(stops);
        return {
          said: `${finish(r, `cancelled ${label}, keeping ${money(Number(r.feeKept) || 0)}`)}${tailWords}`,
          detail: { invoice: inv.number, kept: r.feeKept, credit: r.storeCredit?.amount || 0 }
        };
      }
    };
  }

  // A deposit. The only path is money back as credit (the refund screen's own);
  // nothing in the system closes a part-paid invoice that still holds a fee.
  const credit = Math.floor(round2(held * (100 - keep)) + 1e-9) / 100;
  if (!(credit > 0)) return no('Keeping that much leaves nothing to give as credit.');
  const kept = round2(held - credit);
  const left = `${inv.number} will STILL show as open with a balance and its unit stays held, so finish that on the Invoices page`;
  const line = `cancel ${label}, with a ${money(held)} deposit: keep ${money(kept)} and give ${money(credit)} as store credit${stopWords}. ${codeTo}. ${left}`;
  return {
    line,
    would: `I would ${line}`,
    run: async () => {
      const { refundInvoiceAmount } = await import('./invoices');
      const r = await refundInvoiceAmount(inv.id, { amount: credit, reason, by: SERVICE_EMAIL, asCredit: true });
      const tailWords = await cancelStops(stops);
      return {
        said: `${finish(r, `kept ${money(kept)} of ${inv.name || 'the customer'}'s deposit on ${inv.number}`)}${tailWords}. ${left}`,
        detail: { invoice: inv.number, kept, credit }
      };
    }
  };
}

// ── 2. One customer ─────────────────────────────────────────────────────────
async function customerHistory(input) {
  const q = text(input.who);
  if (q.length < 3) return no('Which customer? A name, email or phone number.');
  const { listCustomers, getCustomerProfile } = await import('./customers');
  const term = isPhoneQ(q) ? tail(q) : q;
  let hits = await listCustomers({ q: term, limit: 40 });
  if (!isEmailQ(q) && !isPhoneQ(q)) {
    const whole = hits.filter((c) => hasWords(c.name, q) || hasWords(c.business, q));
    if (whole.length) hits = whole;
  }
  const who = (c) => [c.name || 'no name', c.email, c.phone ? formatPhone(c.phone) : null].filter(Boolean).join(', ');
  if (!hits.length) return no(`I cannot find a customer for ${q}.`);
  const best = await likeliest(hits);
  if (best) hits = [hits[best.index]];
  if (hits.length > 1) return no(`More than one customer matches ${q}: ${hits.slice(0, 6).map(who).join('; ')}. Which one?`);
  const p = await getCustomerProfile(hits[0].id);

  const invIds = p.history.invoices.map((i) => i.id);
  const { rows: pays } = invIds.length
    ? await query('SELECT invoice_id, SUM(amount) AS paid FROM invoice_payments WHERE invoice_id = ANY($1) GROUP BY 1', [invIds])
    : { rows: [] };
  const paidOn = new Map(pays.map((r) => [r.invoice_id, Number(r.paid) || 0]));
  let paid = 0, owing = 0;
  const unpaid = [];
  for (const i of p.history.invoices) {
    if (i.status === 'void') continue;
    // A sale settled before the payment ledger has no payment rows.
    const got = paidOn.get(i.id) ?? (['paid', 'refunded'].includes(i.status) ? i.total : 0);
    paid += got - i.refunded;
    if (['open', 'partial'].includes(i.status)) {
      const due = round2(i.total - (paidOn.get(i.id) || 0));
      if (due > 0) { owing += due; unpaid.push({ invoice: i.number, owing: money(due) }); }
    }
  }

  const bought = p.history.orders.filter((o) => !['cancelled', 'refunded'].includes(o.status)).slice(0, 8).map((o) => ({
    order: o.number, on: String(o.createdAt || '').slice(0, 10), status: o.status, total: money(o.total),
    items: (o.items || []).filter((x) => Number(x.price) >= 0).map((x) => x.title)
  }));

  const { ensureJobSchema } = await import('./jobs');
  await ensureJobSchema();
  const orderIds = p.history.orders.map((o) => o.id);
  const phone = tail(p.phone).length === 10 ? tail(p.phone) : null;
  const mail = p.email || null;
  const { rows: stops } = await query(
    `SELECT job_number, type, status, to_char(job_date, 'YYYY-MM-DD') AS day FROM jobs
      WHERE status NOT IN ('done','failed','cancelled')
        AND (order_id = ANY($1::int[]) OR ($2::text IS NOT NULL AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $2))
      ORDER BY job_date NULLS LAST, id LIMIT 12`, [orderIds, phone]);
  const { rows: calls } = await query(
    `SELECT ticket_number, status, appliance, issue FROM service_tickets
      WHERE status NOT IN ('resolved','closed','cancelled')
        AND (order_id = ANY($1::int[]) OR ($2::text IS NOT NULL AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $2)
             OR ($3::text IS NOT NULL AND lower(email) = $3))
      ORDER BY id DESC LIMIT 8`, [orderIds, phone, mail]);

  return {
    customer: who(p),
    summary: `${p.name || 'This customer'} has paid ${money(round2(paid))} and owes ${money(round2(owing))}; ${plural(stops.length, 'open stop')}, ${plural(calls.length, 'open service call')}.`,
    paid: money(round2(paid)), owing: money(round2(owing)), unpaid, bought,
    openStops: stops.map((s) => ({ stop: s.job_number, kind: s.type, status: s.status, date: s.day || 'not scheduled' })),
    openServiceCalls: calls.map((c) => ({ ticket: c.ticket_number, status: c.status, appliance: c.appliance, issue: c.issue }))
  };
}

// ── 3. Reps side by side ────────────────────────────────────────────────────
async function compareReps(input) {
  const period = PERIODS.includes(input.period) ? input.period : 'month';
  const { repScorecard, DASH_PERIODS } = await import('./analytics');
  const card = await repScorecard(period);
  if (!card) return no('I could not read the sales figures.');
  const asked = (Array.isArray(input.reps) ? input.reps : []).map(text).filter(Boolean);
  let reps = card.reps;
  if (asked.length) {
    reps = [];
    for (const name of asked) {
      let hit = card.reps.filter((r) => fold(r.name) === fold(name));
      if (!hit.length) hit = card.reps.filter((r) => hasWords(r.name, name));
      if (!hit.length) return no(`I do not have a sales rep called ${name}. I have ${card.reps.map((r) => r.name).join(', ') || 'nobody'}.`);
      if (hit.length > 1) return no(`More than one rep matches ${name}: ${hit.map((r) => r.name).join(', ')}. Which one?`);
      if (!reps.includes(hit[0])) reps.push(hit[0]);
    }
    reps.sort((a, b) => b.revenue - a.revenue);
  }
  const label = DASH_PERIODS.find((p) => p.key === period).label.toLowerCase();
  const [first, second] = reps;
  const summary = !first ? `No reps on record for ${label}.`
    : !second ? `${first.name}, ${label}: ${money(round2(first.revenue))} from ${plural(first.sales, 'sale')}.`
      : first.revenue === second.revenue ? `${first.name} and ${second.name} are level ${label} at ${money(round2(first.revenue))}.`
        : `${first.name} leads ${second.name} ${label}, ${money(round2(first.revenue))} to ${money(round2(second.revenue))}.`;
  return {
    period: label, summary,
    reps: reps.map((r) => ({
      name: r.name, revenueBeforeTax: money(round2(r.revenue)), sales: r.sales, average: money(round2(r.avg)),
      ownLeadRevenue: money(round2(r.ownRevenue)), ownLeadSales: r.ownSales,
      quotes: r.quotes.total, quotesWon: r.quotes.won, winRate: r.quotes.winRate == null ? null : Math.round(r.quotes.winRate)
    })),
    ...(card.unassigned.sales ? { noRepRecorded: { sales: card.unassigned.sales, revenueBeforeTax: money(round2(card.unassigned.revenue)) } } : {})
  };
}

// ── 4. An affiliate's application ───────────────────────────────────────────
async function planAffiliate(input) {
  if (!['approve', 'reject'].includes(input.decision)) return no('Approve or reject?');
  const { listAffiliates, approveAffiliate, setAffiliateStatus } = await import('./affiliates');
  const { AFFILIATE_CUSTOMER_PCT, AFFILIATE_FLAT_SMALL, AFFILIATE_FLAT_MID, AFFILIATE_FLAT_BIG, affiliatePlanText } = await import('./commission-rules');
  const all = await listAffiliates();
  const pending = all.filter((a) => a.status === 'pending');
  const q = text(input.who);
  const match = (list) => (!q ? list : isEmailQ(q) ? list.filter((a) => a.email.toLowerCase() === q.toLowerCase()) : list.filter((a) => hasWords(a.name, q)));
  const hit = match(pending);
  const who = (a) => `${a.name}, ${a.email}`;
  if (!hit.length) {
    const other = q ? match(all)[0] : null;
    if (other) return no(`${who(other)} is not waiting: they are ${other.status}.`);
    return no(pending.length ? `No waiting application matches ${q}. Waiting: ${pending.map(who).join('; ')}.` : 'No affiliate applications are waiting.');
  }
  if (hit.length > 1) return no(`More than one application matches: ${hit.slice(0, 6).map(who).join('; ')}. Which one?`);
  const a = hit[0];
  const pct = given(input.commission_percent) ? Number(input.commission_percent) : null;
  if (pct != null && (!Number.isFinite(pct) || pct < 0 || pct > 50)) return no('What commission percent? Between 0 and 50.');
  const pay = affiliatePlanText(pct != null ? { pct } : { flatSmall: AFFILIATE_FLAT_SMALL, flatMid: AFFILIATE_FLAT_MID, flatBig: AFFILIATE_FLAT_BIG });
  const approve = input.decision === 'approve';
  const line = approve
    ? `approve ${who(a)} as an affiliate earning ${pay}, with a code giving customers ${AFFILIATE_CUSTOMER_PCT} percent off, emailed to ${a.email}`
    : `reject the affiliate application from ${who(a)}. Nothing is sent to them`;
  return {
    line,
    would: `I would ${line}`,
    run: async () => {
      if (!approve) {
        await setAffiliateStatus(a.id, 'reject', ACTOR);
        return { said: `rejected the application from ${who(a)}; nothing was sent to them`, detail: { affiliate: a.id } };
      }
      const r = await approveAffiliate(a.id, { plan: pct != null ? 'percent' : 'flat', pct, by: SERVICE_EMAIL }, ACTOR);
      if (r?.status !== 'approved') throw new Error('The approval did not save.');
      return {
        said: `approved ${who(a)}: code ${r.code}, earning ${pay}. The welcome email was set to go to ${a.email}; I cannot confirm it arrived`,
        detail: { affiliate: a.id, code: r.code }
      };
    }
  };
}

// ── Units and recipients (photos and ads) ───────────────────────────────────
async function oneUnit(said) {
  const q = text(said);
  if (q.length < 2) return no('Which unit?');
  const { getAvailable } = await import('./inventory');
  const { decorate } = await import('./pricing');
  const all = await getAvailable();
  const key = q.toLowerCase();
  let hit = all.filter((u) => String(u.id).toLowerCase() === key || publicSku(u.id).toLowerCase() === key);
  if (!hit.length) {
    const found = searchStockUnits(all.map((u) => ({
      id: u.id, description: u.title || '', model: u.model, unit: u,
      search: `${u.make || ''} ${u.model || ''} ${u.title || ''} ${u.category || ''} ${u.id}`.toLowerCase()
    })), q, { limit: 8 });
    // A word nothing in stock has ("Bosch" when we hold none) is not to be set aside here.
    hit = found.ignored.length ? [] : found.units.map((x) => x.unit);
  }
  if (!hit.length) return no(`I have nothing for sale matching ${q}. It may be sold or held.`);
  const priced = await decorate(hit, null); // the public price, never a member's
  const label = (u) => `${[u.make, u.model, u.category].filter(Boolean).join(' ')}, ${u.condition || 'tested'}, ${money(u.price)} (${publicSku(u.id)})`;
  if (priced.length > 1) return no(`More than one unit matches ${q}: ${priced.slice(0, 6).map(label).join('; ')}. Which one? Give me the SKU.`);
  return { unit: priced[0], label: label(priced[0]) };
}

async function oneRecipient(said) {
  const q = text(said);
  if (isEmailQ(q)) return { email: q.toLowerCase(), name: '' };
  if (q.includes('@')) return no('That email address does not look complete.');
  if (words(q).join('').length < 3) return no('Who is it going to? An email address is best.');
  const found = new Map(); // email -> name
  for (const [table, name] of [['customers', 'name'], ['orders', 'name'], ['invoices', 'name'], ['leads', 'contact_name']]) {
    const { rows } = await query(`SELECT ${name} AS name, email FROM ${table} WHERE lower(coalesce(${name},'')) LIKE $1 LIMIT 60`, [likeOf(words(q)[0])])
      .catch(() => ({ rows: [] }));
    for (const r of rows) {
      const email = text(r.email).toLowerCase();
      if (isEmailQ(email) && !isQuickSaleEmail(email) && hasWords(r.name, q) && !found.has(email)) found.set(email, text(r.name));
    }
  }
  if (!found.size) return no(`I have no email address for ${q}. What is it?`);
  const best = await likeliest([...found].map(([email, name]) => ({ name, email })));
  if (best) { const [email, name] = [...found][best.index]; return { email, name }; }
  if (found.size > 1) return no(`More than one person matches ${q}: ${[...found].slice(0, 6).map(([e, n]) => `${n}, ${e}`).join('; ')}. Which one?`);
  const [[email, name]] = [...found];
  return { email, name };
}

// ── 5. Photos to a customer ─────────────────────────────────────────────────
async function planPhotos(input) {
  const u = await oneUnit(input.unit);
  if (u.error) return u;
  const to = await oneRecipient(input.to);
  if (to.error) return to;
  const { fbPhotos } = await import('./fb-kit');
  const photos = fbPhotos(u.unit).slice(0, 8);
  const link = `${SITE_URL}${productPath(u.unit)}`;
  const note = text(input.note).slice(0, 600);
  const recipient = `${to.name ? `${to.name} at ` : ''}${to.email}`;
  const has = photos.length
    ? `${plural(photos.length, 'photo')}${photos.some((p) => p.kind === 'unit') ? '' : ' (maker\'s stock pictures only, none of the actual unit)'}`
    : 'the link only, because we have no photos of it';
  const line = `email ${recipient} the ${u.label}: the website link and ${has}${note ? `, with your note "${note}"` : ''}`;
  return {
    line,
    would: `I would ${line}`,
    run: async () => {
      const { sendEmail, esc } = await import('./email');
      const first = to.name.split(/\s+/)[0];
      const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;color:#2e2d2b">
        <p>Hi${first ? ` ${esc(first)}` : ''},</p>
        ${note ? `<p>${esc(note)}</p>` : ''}
        <p><b>${esc([u.unit.make, u.unit.model, u.unit.category].filter(Boolean).join(' '))}</b><br>${esc(u.unit.condition || '')}<br>${esc(money(u.unit.price))} + HST</p>
        <p><a href="${esc(link)}">See it on bargainbay.ca</a></p>
        ${photos.map((p) => `<p><img src="${esc(p.url)}" alt="${p.kind === 'unit' ? 'This unit' : 'Manufacturer photo'}" style="max-width:100%"><br><span style="font-size:12px;color:#666">${p.kind === 'unit' ? 'This unit' : 'Manufacturer photo'}</span></p>`).join('')}
        <p>Reply to this email with any questions.</p></div>`;
      const r = await sendEmail({ to: to.email, subject: `${[u.unit.make, u.unit.category].filter(Boolean).join(' ')} from Bargain Bay`, html });
      if (!r?.ok) throw new Error(`The email did not go (${r?.reason || r?.error || 'send failed'}).`);
      return { said: `emailed ${recipient} the link and ${has} for the ${u.label}`, detail: { to: to.email, sku: u.unit.id } };
    }
  };
}

// ── 6. A draft ad ───────────────────────────────────────────────────────────
async function planAd(input) {
  const u = await oneUnit(input.unit);
  if (u.error) return u;
  const { fbPhotos, fbDescription, fbWarrantyMonths } = await import('./fb-kit');
  const { warrantyPhrase } = await import('./specs');
  const x = u.unit;
  const price = money(x.price);
  const title = `${[x.make, x.category].filter(Boolean).join(' ')} ${price}`.slice(0, 200);
  const caption = [
    text(input.text) || [
      `${[x.make, x.model, x.category].filter(Boolean).join(' ')} for ${price} + HST${x.compareAt > x.price ? ` (retail ${money(x.compareAt)})` : ''}.`,
      fbDescription(x).split('\n')[0],
      `${x.condition || 'Tested and working'}, backed by our ${warrantyPhrase(fbWarrantyMonths(x))}. Delivery available across the GTA.`
    ].join('\n'),
    `${SITE_URL}${productPath(x)}`
  ].join('\n\n');
  const ref = `ad-${x.id}-${torontoToday()}`.slice(0, 60);
  const { ensurePostSchema } = await import('./manager-marketing');
  await ensurePostSchema();
  const { rows } = await query('SELECT id, status FROM marketing_posts WHERE ref = $1', [ref]);
  if (rows.length) return no(`There is already an ad draft for that unit from today, post ${rows[0].id}, ${rows[0].status}.`);
  const line = `put a draft Facebook ad for the ${u.label} on the marketing list. Nothing is published`;
  return {
    line,
    would: `I would ${line}`,
    preview: [title, caption],
    run: async () => {
      const { addPosts } = await import('./manager-marketing');
      const r = await addPosts([{ ref, brand: 'Bargain Bay', channel: 'Facebook ad', title, caption, image_url: fbPhotos(x)[0]?.url }]);
      if (!r.added) throw new Error('The draft was not saved.');
      const { rows: made } = await query('SELECT id FROM marketing_posts WHERE ref = $1', [ref]);
      return {
        said: `drafted a Facebook ad for the ${u.label} as post ${made[0].id}, waiting for your approval. Nothing is published`,
        detail: { post: made[0].id, sku: x.id }
      };
    }
  };
}

// ── 7. A meeting ────────────────────────────────────────────────────────────
// lib/email.js sendEmail takes no attachments, so this is not an .ics invite: it
// is an email with a Google Calendar link that he taps to save it.
async function planMeeting(input) {
  const who = text(input.with_whom).slice(0, 120);
  if (who.length < 2) return no('Who is the meeting with?');
  const date = text(input.date);
  const real = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`))
    && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  if (!real || date < torontoToday()) return no('Which day? Today or later.');
  const m = text(input.time).match(/^(\d{1,2}):(\d{2})$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return no('What time?');
  const minutes = given(input.minutes) ? Number(input.minutes) : 60;
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 720) return no('How long is it?');
  const hm = `${m[1].padStart(2, '0')}:${m[2]}`;
  // Wall-clock arithmetic only; the link names the zone.
  const start = new Date(`${date}T${hm}:00Z`);
  const stamp = (d) => d.toISOString().replace(/[-:]/g, '').slice(0, 15);
  const day = start.toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const clock = start.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  const where = text(input.where).slice(0, 200);
  const note = text(input.note).slice(0, 600);
  const what = `a meeting with ${who}, ${day} at ${clock}${where ? `, ${where}` : ''}`;
  const url = 'https://calendar.google.com/calendar/render?' + new URLSearchParams({
    action: 'TEMPLATE', text: `Meeting with ${who}`, dates: `${stamp(start)}/${stamp(new Date(start.getTime() + minutes * 60000))}`,
    ctz: 'America/Toronto', ...(where ? { location: where } : {}), ...(note ? { details: note } : {})
  }).toString();
  return {
    line: `email you ${what}`,
    would: `I would email you ${what}, with an add-to-calendar link`,
    run: async () => {
      const { sendEmail, esc } = await import('./email');
      const r = await sendEmail({
        to: SERVICE_EMAIL, subject: `Meeting: ${who}, ${day} at ${clock}`,
        html: `<p>${esc(what)} (${minutes} minutes).</p>${note ? `<p>${esc(note)}</p>` : ''}<p><a href="${esc(url)}">Add it to your calendar</a></p>`
      });
      if (!r?.ok) throw new Error(`The email did not go (${r?.reason || r?.error || 'send failed'}), so the meeting is not recorded anywhere.`);
      return { said: `emailed you ${what}. It is not on your calendar until you tap the link; nobody else was invited`, detail: { with: who, date, time: hm } };
    }
  };
}

// ── The door ────────────────────────────────────────────────────────────────
const PLANS = {
  cancel_order_credit: planCancel, decide_affiliate: planAffiliate, send_unit_photos: planPhotos,
  draft_ad: planAd, add_meeting: planMeeting
};
const READS = { customer_history: customerHistory, compare_reps: compareReps };

async function plan(name, input) {
  if (!hasDb()) return no('There is no database here.');
  const fn = PLANS[name] || READS[name];
  if (!fn) return no('Unknown tool.');
  try { return await fn(input || {}); }
  catch (e) { return no(e?.message || 'That did not work.'); }
}

export async function precheckK(name, input) {
  const p = await plan(name, input);
  return p.error ? { error: p.error } : null;
}

export async function readBackK(name, input) {
  const p = await plan(name, input);
  return p.error ? `nothing yet, because: ${p.error}` : p.line;
}

// For the "that is over fifty dollars" flag. The figure is only known from the
// record, and a cancelled sale is always one to flag.
export function amountOfK(name) {
  return name === 'cancel_order_credit' ? 1000 : 0;
}

export async function runToolK(name, input, ctx = {}, said = async () => {}) {
  const p = await plan(name, input);
  if (p.error) return { error: p.error };
  if (READS[name]) return p;
  if (ctx.dry) return { ok: true, said: p.would, ...(p.preview ? { preview: p.preview } : {}) };
  let done;
  try { done = await p.run(); }
  catch (e) { return { error: e?.message || 'That did not work.' }; }
  await said(ctx.callId, ctx.dept, name, done.said, done.detail);
  return { ok: true, said: done.said };
}
