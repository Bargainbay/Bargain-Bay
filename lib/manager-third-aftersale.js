// The Manager after the sale, and the people who buy again: what just arrived for
// resellers, resellers who went quiet, a bulk offer on a lot, the affiliate payout
// run, warranty calls, models that keep coming back, which supplier a faulty unit
// came from, a repair visit with its part held, and repairs that ate the sale.
//
// TWO tools. `aftersale_insight` only reads. `aftersale_action` sends the arrivals
// list, logs a warranty call or books a repair, each after his yes.
//
// Nothing here moves or records money. The arrivals list is MARKETING: approved
// resellers only, consent filtered (fails closed), email only, member price, never
// a cost. A bulk offer is a draft and is never under cost or a consignment floor.
//
// Already existed and is reused, not rebuilt: open_service_call, payoutRun,
// buying_insight problem_models.
//
// Do NOT import manager-auto* from here: they merge JOBS_AS and PLANS_AS in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { readTrackerRows, sheetsConfigured } from './sheets';
import { runToolF } from './manager-tools-f';
import { runToolBUY } from './manager-brain-buying';
import { ageDays } from './manager-policy';
import { SALE } from './analytics';
import {
  torontoToday, money, round2, publicSku, productPath, phoneKey, consignmentFloor, extendedWarrantyYears,
  SERVICE_EMAIL, SALES_EMAIL, SALES_PHONE, BUSINESS_ADDRESS
} from './constants';
import { SITE_URL } from './site';
import { filterAudience } from './consent';
import { getAvailable } from './inventory';
import { decorate } from './pricing';
import { unavailableSkus } from './reservations';
import { parseStockQuery, searchStockUnits, isSoldStatus, isReturnedStatus, isHaulAway, isWaitingForInvoice, modelTokens, modelsMatch } from './stock-match';

const REPORTS = ['arrivals', 'quiet_resellers', 'lot_offer', 'payout_run', 'comebacks', 'supplier_claim', 'repair_losses'];
const ACTIONS = ['send_arrivals', 'log_warranty_call', 'book_repair'];
const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });
const numb = (description = '') => ({ type: 'number', description });
const bool = (description = '') => ({ type: 'boolean', description });

export const TOOLS_AS = [
  {
    name: 'aftersale_insight',
    description: 'Read only: new arrivals for resellers, quiet resellers, draft bulk offer on a lot, affiliate payout run, models coming back, supplier for a faulty unit, repairs that cost more than the sale made.',
    input_schema: S({
      report: { type: 'string', enum: REPORTS },
      days: numb('arrivals: how new. repair_losses: how far back.'),
      lot: str('lot_offer: lot or invoice number.'),
      skus: { type: 'array', items: { type: 'string' }, description: 'lot_offer: these units instead of a lot.' },
      discount_pct: numb('lot_offer: off the list prices.'), total_price: numb('lot_offer: one price, before tax.'),
      who: str('supplier_claim: service call number, customer or BB order.'), unit: str('supplier_claim: SKU or serial.'),
      fault: str('supplier_claim: what is wrong.'),
      labour_per_visit: numb('repair_losses: cost of a visit with no pay recorded.')
    }, ['report'])
  },
  {
    name: 'aftersale_action',
    description: 'send_arrivals (email resellers what just arrived), log_warranty_call (from what the customer says), book_repair (visit plus a part held). Runs after his yes.',
    input_schema: S({
      action: { type: 'string', enum: ACTIONS },
      days: numb('send_arrivals: how new, default 7.'),
      who: str('Customer name, phone, email or BB / INV number; for book_repair, the service call number or customer.'),
      problem: str('What is wrong, in the customer\'s words.'), appliance: str(), order_number: str(),
      address: str('Only if we do not have it.'), city: str(), postal: str(), phone: str(),
      date: str('YYYY-MM-DD visit day.'), from: str('HH:MM'), to: str('HH:MM'), urgent: bool(),
      revisit: bool('Add a visit to the call already open.'), new_ticket: bool('A different fault from the open call.'),
      part: str('book_repair: part number or name.'), qty: numb(), driver: str('book_repair: who goes.')
    }, ['action'])
  }
];
export const NAMES_AS = new Set(TOOLS_AS.map((t) => t.name));
export const GATED_AS = new Set(['aftersale_action']);

export const JOBS_AS = {
  as_quiet_resellers: { label: 'Weekly: resellers who stopped buying', audience: 'office', defaultOn: false, hours: [9, 13], cap: 1, weekday: 'Mon' },
  as_comebacks: { label: 'Weekly: a model that keeps coming back', audience: 'office', defaultOn: false, hours: [9, 13], cap: 1, weekday: 'Mon' },
  as_repair_losses: { label: 'Weekly: a repair that has cost more than the sale made', audience: 'owner', defaultOn: false, hours: [9, 13], cap: 1, weekday: 'Mon' }
};

// ── Small helpers ───────────────────────────────────────────────────────────
class Plain extends Error {}
const text = (v) => String(v ?? '').trim();
const up = (v) => text(v).toUpperCase();
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (s) => text(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const hasWords = (name, said) => { const have = new Set(words(name)); const w = words(said); return w.length > 0 && w.every((x) => have.has(x)); };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// A recorded zero is a real figure (a haul-away); a blank is not.
const figure = (v) => {
  const s = text(v).replace(/[$,\s]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const clampDays = (v, dflt, max) => { const n = Math.round(Number(v)); return n >= 1 ? Math.min(n, max) : dflt; };
const missingTable = (e) => /does not exist/i.test(e?.message || '');
const optional = async (sql, params) => query(sql, params).catch((e) => { if (missingTable(e)) return { rows: [] }; throw e; });
const by = (ctx) => ({ email: SERVICE_EMAIL, name: ctx?.caller || 'Owner' });
const nowOf = (ctx) => ctx.now || new Date();

async function trackerRows(ctx) {
  try {
    if (ctx.readTracker) return await ctx.readTracker();
    if (!sheetsConfigured()) throw new Error('it is not connected');
    const rows = await readTrackerRows();
    if (!rows.length) throw new Error('it came back empty');
    return rows;
  } catch (e) {
    throw new Plain(`I could not read the tracker (${e?.message || 'no reason given'}), so I cannot answer that right now.`);
  }
}

// ── 17. What just arrived, for resellers ────────────────────────────────────
export async function ensureAftersaleSchema() {
  await query(`CREATE TABLE IF NOT EXISTS manager_reseller_arrivals (
    user_id int NOT NULL, sku text NOT NULL, sent_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, sku))`);
}

async function approvedResellers() {
  const { rows } = await query(
    `SELECT id, name, lower(email) AS email, business_name, member_approved_at, created_at FROM users
      WHERE role = 'member' AND member_status = 'approved' AND COALESCE(is_driver, false) = false ORDER BY id`);
  return rows;
}

const absolute = (src) => (!src ? '' : /^https?:/i.test(src) ? src : `${SITE_URL}${src.startsWith('/') ? '' : '/'}${src}`);

async function planArrivals(input, ctx) {
  const days = clampDays(input.days, 7, 30);
  const rows = await trackerRows(ctx);
  const now = nowOf(ctx).getTime();
  const fresh = new Set(rows.filter((r) => { const a = ageDays(r.dateReceived, now); return a != null && a >= 0 && a <= days; }).map((r) => up(r.sku)));
  // Our own units, on the site and not held: never a seller's, never a sold one.
  const onSale = (await getAvailable()).filter((u) => fresh.has(up(u.id)) && !u.comingSoon);
  const members = await approvedResellers();
  if (!members.length) throw new Plain('There are no approved resellers to send to.');
  if (!onSale.length) throw new Plain(`Nothing received in the last ${plural(days, 'day')} is on sale yet, so there is nothing to send.`);

  // The member price, as the site works it out. A price agreed on ONE member's own offer is left out.
  const units = (await decorate(onSale, { userId: members[0].id }))
    .map((u) => ({
      sku: u.id, title: u.title || [u.make, u.model, u.category].filter(Boolean).join(' '), condition: u.condition || '',
      price: u.priceBeforeOffer ?? u.price, member: u.isMemberPrice, image: absolute(u.image), link: `${SITE_URL}${productPath(u.id)}`
    }))
    .filter((u) => u.member && u.price > 0)
    .sort((a, b) => a.price - b.price);
  if (!units.length) throw new Plain('I could not work out the reseller prices, so I will not send a list.');

  const gate = await filterAudience(members.filter((m) => m.email), 'email');
  if (gate.failed) throw new Plain('The consent list could not be read, so nothing will be sent.');
  const sent = (await optional('SELECT user_id, upper(sku) AS sku FROM manager_reseller_arrivals')).rows;
  const had = new Set(sent.map((r) => `${r.user_id}|${r.sku}`));
  const to = gate.allowed.slice(0, 200)
    .map((m) => ({ ...m, units: units.filter((u) => !had.has(`${m.id}|${up(u.sku)}`)).slice(0, 40) }))
    .filter((m) => m.units.length);
  return {
    days, units, to,
    noConsent: gate.counts.noConsent, optedOut: gate.counts.withdrawn,
    alreadyHad: gate.allowed.length - to.length, resellers: members.length
  };
}

async function arrivalsEmail(m) {
  const { unsubscribeUrl } = await import('./campaigns');
  const url = unsubscribeUrl(m.email);
  const cards = m.units.map((u) => `<tr>
    <td style="padding:8px 12px 8px 0;width:120px">${u.image ? `<a href="${u.link}"><img src="${esc(u.image)}" width="120" alt="" style="display:block"/></a>` : ''}</td>
    <td style="padding:8px 0;font-size:14px"><a href="${u.link}" style="color:#111"><b>${esc(u.title)}</b></a><br/>${esc(u.condition)}<br/>
      <b style="font-size:18px">${money(u.price)}</b> your price, plus HST</td></tr>`).join('');
  return {
    to: m.email,
    subject: `Just arrived: ${plural(m.units.length, 'appliance')} from ${money(m.units[0].price)}`,
    html: `<p>Hi ${esc(text(m.name).split(/\s+/)[0] || 'there')}, these just came in. Sign in to see your prices on the site and order.</p>
      <table style="border-collapse:collapse">${cards}</table>
      <p>Prices and stock can change; nothing is held until you order. Call ${esc(SALES_PHONE)}.</p>
      <p style="font-size:12px;color:#666">You get this as an approved Bargain Bay reseller. Bargain Bay (RS Solutions), ${esc(BUSINESS_ADDRESS)}, ${esc(SALES_EMAIL)}.<br/><a href="${url}">Unsubscribe</a></p>`,
    headers: { 'List-Unsubscribe': `<${url}>, <mailto:${SALES_EMAIL}?subject=unsubscribe>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
  };
}

const left = (p) => [
  p.noConsent ? `${p.noConsent} have not given consent` : '', p.optedOut ? `${p.optedOut} opted out` : '',
  p.alreadyHad ? `${p.alreadyHad} already have these` : ''
].filter(Boolean).join(', ');

async function sendArrivals(input, ctx) {
  const p = await planArrivals(input, ctx);
  if (!p.to.length) throw new Plain(`Nobody to send to: ${left(p) || 'no reseller has an email address'}.`);
  const verb = `email ${plural(p.to.length, 'reseller')} the ${plural(p.units.length, 'unit')} that arrived in the last ${plural(p.days, 'day')}, from ${money(p.units[0].price)} to ${money(p.units.at(-1).price)} at reseller price${left(p) ? `. Left out: ${left(p)}` : ''}`;
  return {
    verb,
    run: async () => {
      await ensureAftersaleSchema();
      const { sendEmail } = await import('./email');
      let ok = 0;
      let bad = 0;
      let why = '';
      for (const m of p.to) {
        // Claimed first, so a second yes cannot send the same units again.
        const claim = await query(
          `INSERT INTO manager_reseller_arrivals (user_id, sku) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING RETURNING sku`,
          [m.id, m.units.map((u) => u.sku)]);
        const won = new Set(claim.rows.map((r) => r.sku));
        if (!won.size) continue;
        let r;
        try { r = await sendEmail(await arrivalsEmail({ ...m, units: m.units.filter((u) => won.has(u.sku)) })); }
        catch (e) { r = { ok: false, error: e?.message }; }
        if (r?.ok) ok += 1;
        else {
          bad += 1;
          why = r?.reason || r?.error || 'send failed';
          await query('DELETE FROM manager_reseller_arrivals WHERE user_id = $1 AND sku = ANY($2::text[])', [m.id, [...won]]);
        }
      }
      if (!ok) throw new Plain(`Nothing went out (${why || 'already sent'}).`);
      return { line: `emailed ${plural(ok, 'reseller')} the new arrivals${bad ? `; ${bad} did not go (${why})` : ''}`, detail: { sent: ok, failed: bad, units: p.units.length } };
    }
  };
}

async function arrivals(input, ctx) {
  const p = await planArrivals(input, ctx);
  return {
    headline: `${plural(p.units.length, 'unit')} arrived in the last ${plural(p.days, 'day')} and are on sale; ${p.to.length} of ${plural(p.resellers, 'reseller')} can be sent the list. Nothing has been sent.`,
    rows: p.units.slice(0, 15).map((u) => ({ sku: publicSku(u.sku), what: u.title, condition: u.condition, resellerPrice: money(u.price) })),
    leftOut: left(p) || null,
    basis: 'New means the received date on the tracker. A unit with no received date, or not yet on the website, is not in it.'
  };
}

// ── 18. Resellers who stopped buying ────────────────────────────────────────
export async function quietResellers(now = new Date()) {
  const members = await approvedResellers();
  if (!members.length) return { members: 0, quiet: [], never: [] };
  const { rows } = await query(
    `SELECT u.id, o.id AS order_id, extract(epoch FROM o.created_at) AS at,
            GREATEST(0, COALESCE(o.subtotal,0))::float AS spent
       FROM users u JOIN orders o ON (o.user_id = u.id OR lower(o.email) = lower(u.email))
      WHERE u.id = ANY($1::int[]) AND ${SALE('o')} ORDER BY o.created_at`, [members.map((m) => m.id)]);
  const bought = new Map();
  for (const r of rows) bought.set(r.id, [...(bought.get(r.id) || []), r]);
  const today = now.getTime() / 1000;
  const quiet = [];
  const never = [];
  for (const m of members) {
    const list = bought.get(m.id) || [];
    const who = m.business_name || m.name || m.email;
    if (!list.length) {
      const since = new Date(m.member_approved_at || m.created_at).getTime() / 1000;
      if ((today - since) / 86400 >= 30) never.push({ who, email: m.email, approvedDaysAgo: Math.floor((today - since) / 86400) });
      continue;
    }
    const gaps = list.slice(1).map((o, i) => (o.at - list[i].at) / 86400).sort((a, b) => a - b);
    const usual = gaps.length ? gaps[Math.floor((gaps.length - 1) / 2)] : null;
    const since = Math.floor((today - list.at(-1).at) / 86400);
    // Twice their own rhythm, and never sooner than 45 days. One purchase has no rhythm: 90.
    const limit = usual == null ? 90 : Math.max(45, usual * 2);
    if (since <= limit) continue;
    quiet.push({
      id: m.id, who, email: m.email, lastBoughtDaysAgo: since, usuallyEveryDays: usual == null ? null : Math.round(usual),
      orders: list.length, spentBeforeTax: round2(list.reduce((a, o) => a + o.spent, 0)), lastOrder: list.at(-1).order_id
    });
  }
  quiet.sort((a, b) => b.spentBeforeTax - a.spentBeforeTax);
  return { members: members.length, quiet, never };
}

async function quietReport(input, ctx) {
  const q = await quietResellers(nowOf(ctx));
  return {
    headline: !q.members ? 'There are no approved resellers yet.'
      : q.quiet.length ? `${plural(q.quiet.length, 'reseller')} stopped buying. Ring ${q.quiet[0].who} first: nothing for ${q.quiet[0].lastBoughtDaysAgo} days.`
        : 'No reseller who has bought before is overdue.',
    rows: q.quiet.slice(0, 10).map(({ id, lastOrder, ...r }) => ({ ...r, spentBeforeTax: money(r.spentBeforeTax) })), // eslint-disable-line no-unused-vars
    neverBought: q.never.slice(0, 8), neverBoughtTotal: q.never.length,
    basis: 'Sales matched to the account or its email. Quiet means twice their usual gap (at least 45 days), or 90 days after a single purchase. Nobody has been contacted.'
  };
}

// ── 19. A bulk offer on a whole lot (a draft) ───────────────────────────────
async function consignedMap(skus) {
  const { rows } = await optional('SELECT sku, cost FROM consignment_units WHERE upper(sku) = ANY($1::text[])', [skus.map(up)]);
  return new Map(rows.map((r) => [up(r.sku), figure(r.cost)]));
}

async function lotOffer(input, ctx) {
  const rows = await trackerRows(ctx);
  const here = (r) => !isSoldStatus(r.status) && !isReturnedStatus(r.status) && !/salvage|scrap|parts only/i.test(r.status || '');
  const asked = (input.skus || []).map(up).filter(Boolean);
  const lot = text(input.lot);
  if (!lot && !asked.length) throw new Plain('Which lot? Give me the lot or invoice number, or the SKUs.');
  const inLot = rows.filter((r) => (asked.length ? asked.includes(up(r.sku)) : fold(r.lot) === fold(lot) || fold(r.invoice) === fold(lot)));
  if (!inLot.length) throw new Plain(`I find no units for ${lot || asked.join(', ')} on the tracker.`);
  const held = await unavailableSkus();
  const heldUp = new Set([...held].map(up));
  const free = inLot.filter((r) => here(r) && !heldUp.has(up(r.sku)));
  if (!free.length) throw new Plain(`All ${plural(inLot.length, 'unit')} there are sold, held or written off.`);

  const wanted = new Set(free.map((r) => up(r.sku)));
  const site = new Map((await decorate((await getAvailable()).filter((u) => wanted.has(up(u.id))), null)).map((u) => [up(u.id), u]));
  const consigned = await consignedMap(free.map((r) => r.sku));
  const items = [];
  const excluded = [];
  for (const r of free) {
    const key = up(r.sku);
    const live = site.get(key);
    const price = live?.price ?? figure(r.price);
    const cost = figure(r.totalCost) ?? figure(r.cost) ?? (isHaulAway(r.invoice) ? 0 : null);
    const isConsigned = consigned.has(key) || /^\s*consignment/i.test(r.invoice || '');
    const agreed = consigned.get(key) ?? (isConsigned ? cost : null);
    const out = (why) => excluded.push({ sku: publicSku(r.sku), why });
    if (!price) { out('no price'); continue; }
    if (isConsigned && !(agreed > 0)) { out('drop-off stock with no agreed cost'); continue; }
    if (!isConsigned && cost == null) { out('no cost recorded, so I cannot promise it is not under cost'); continue; }
    const floor = isConsigned
      ? Math.max(consignmentFloor(agreed, figure(r.retail)), agreed, cost || 0)
      : cost;
    items.push({
      sku: publicSku(r.sku), what: live?.title || r.description || [r.make, r.model, r.category].filter(Boolean).join(' '),
      condition: live?.condition || r.condition || '', priceC: Math.round(price * 100), floorC: Math.ceil(floor * 100 - 1e-6), onSite: !!live
    });
  }
  if (!items.length) throw new Plain(`I cannot price any of it: ${excluded.slice(0, 6).map((x) => `${x.sku} (${x.why})`).join('; ')}.`);

  for (const i of items) i.baseC = Math.max(i.priceC, i.floorC);
  const sum = (k) => items.reduce((a, i) => a + i[k], 0);
  const total = figure(input.total_price);
  let pct = null;
  if (total) {
    const totalC = Math.round(total * 100);
    if (totalC < sum('floorC')) throw new Plain(`I will not draft ${money(total)}: the lowest these ${plural(items.length, 'unit')} can go together is ${money(sum('floorC') / 100)} before tax.`);
    if (totalC > sum('baseC')) throw new Plain(`${money(total)} is more than their list total of ${money(sum('baseC') / 100)}.`);
    const room = sum('baseC') - sum('floorC');
    const k = room ? (totalC - sum('floorC')) / room : 0;
    for (const i of items) i.offerC = i.floorC + Math.floor((i.baseC - i.floorC) * k);
    let rest = totalC - sum('offerC');
    for (const i of items) {
      const add = Math.min(rest, i.baseC - i.offerC);
      i.offerC += add; rest -= add;
    }
  } else {
    pct = input.discount_pct == null ? 10 : Number(input.discount_pct);
    if (!(pct >= 0 && pct < 100)) throw new Plain('What percent off? Between 0 and 99.');
    for (const i of items) i.offerC = Math.max(i.floorC, Math.min(i.baseC, Math.ceil((i.baseC * (100 - pct)) / 100)));
  }
  const offer = sum('offerC') / 100;
  const list = sum('baseC') / 100;
  const heldAtFloor = items.filter((i) => i.offerC === i.floorC && i.floorC > 0).length;
  const sorted = [...items].sort((a, b) => a.offerC - b.offerC);
  const draft = [
    `Bargain Bay bulk offer${lot ? ` (${plural(items.length, 'unit')})` : ''}`,
    ...sorted.map((i) => `- ${i.what}${i.condition ? `, ${i.condition}` : ''}: ${money(i.offerC / 100)}`),
    `All ${plural(items.length, 'unit')} together: ${money(offer)} plus HST.`,
    `Offer is for the whole group, subject to the units still being available. Pickup in Pickering. ${SALES_PHONE}`
  ].join('\n');
  return {
    headline: `Draft: ${plural(items.length, 'unit')} for ${money(offer)} plus HST, against ${money(list)} listed. Nothing has been sent, held or repriced.`,
    rows: sorted.map((i) => ({ sku: i.sku, what: i.what, listed: money(i.priceC / 100), offer: money(i.offerC / 100), ...(i.onSite ? {} : { note: 'not on the website' }) })),
    draft, excluded,
    missing: [
      heldAtFloor && pct != null ? `${plural(heldAtFloor, 'unit')} could not take the full discount: held at the lowest allowed` : '',
      excluded.length ? `${plural(excluded.length, 'unit')} left out, see excluded` : '',
      inLot.length > free.length ? `${plural(inLot.length - free.length, 'unit')} of the lot already sold, held or written off` : ''
    ].filter(Boolean)
  };
}

// ── 20. The affiliate payout run (proposes only) ────────────────────────────
async function payoutReport(input, ctx) {
  const { payoutRun, payoutRunCsv, listAffiliates } = await import('./affiliates');
  const run = await payoutRun();
  const day = torontoToday(nowOf(ctx));
  // The same reference the admin's "Record all as sent" uses, so the two match.
  const rows = run.rows.map((r) => ({ ...r, ref: `RUN-${day}-${r.id}` }));
  const all = (await listAffiliates()).filter((a) => a.summary);
  const noAddress = all.filter((a) => a.summary.balance >= run.minPayout && !a.payoutEmail).map((a) => `${a.name} ${money(a.summary.balance)}`);
  const overpaid = all.filter((a) => a.summary.balance < 0).map((a) => `${a.name} ${money(-a.summary.balance)}`);
  const holding = round2(all.reduce((t, a) => t + a.summary.hold + a.summary.waiting, 0));
  return {
    headline: rows.length
      ? `${plural(rows.length, 'affiliate')} to pay, ${money(run.total)} in all. Nothing has been paid or recorded: send the e-transfers from the bank, then record them.`
      : `Nobody is owed ${money(run.minPayout)} or more yet.`,
    rows: rows.map((r) => ({ affiliate_id: r.id, name: r.name, eTransferTo: r.payoutEmail, amount: money(r.amount), reference: r.ref })),
    csv: rows.length ? payoutRunCsv(rows) : null,
    missing: [
      noAddress.length ? `Owed but no payout email: ${noAddress.join('; ')}` : '',
      overpaid.length ? `Paid ahead (a refund after paying), comes off their next one: ${overpaid.join('; ')}` : '',
      holding ? `${money(holding)} more is not payable yet (undelivered, or inside the return window)` : ''
    ].filter(Boolean)
  };
}

// ── Finding a service call, shared by 23 and 24 ─────────────────────────────
const TICKET_COLS = `t.id, t.ticket_number, t.status, t.customer_name, t.phone, t.email, t.address, t.city, t.postal,
  t.appliance, t.issue, t.order_id, t.client_id, o.order_number, o.status AS order_status`;

async function findTicket(who, { open = true } = {}) {
  const q = text(who);
  if (!q) throw new Plain('Which service call? Give me its number or the customer.');
  const jobs = await import('./jobs');
  await jobs.ensureJobSchema();
  const ref = q.replace(/[\s-]+/g, '').toUpperCase();
  let where;
  let param;
  if (/^SC\d+$/.test(ref)) { where = `upper(replace(t.ticket_number,'-','')) = $1`; param = ref; }
  else if (/^BB\d+$/.test(ref)) { where = `upper(replace(coalesce(o.order_number,''),'-','')) = $1`; param = ref; }
  else if (/^[+\d\s().-]+$/.test(q) && phoneKey(q)) { where = `right(regexp_replace(coalesce(t.phone,''),'[^0-9]','','g'),10) = $1`; param = q.replace(/\D/g, '').slice(-10); }
  else { where = `lower(coalesce(t.customer_name,'')) LIKE $1`; param = `%${words(q)[0] || q.toLowerCase()}%`; }
  const { rows } = await query(
    `SELECT ${TICKET_COLS} FROM service_tickets t LEFT JOIN orders o ON o.id = t.order_id
      WHERE ${where} AND t.status <> 'cancelled' ORDER BY t.id DESC LIMIT 50`, [param]);
  let list = param.startsWith?.('%') ? rows.filter((r) => hasWords(r.customer_name, q)) : rows;
  const live = list.filter((r) => jobs.TICKET_OPEN_STATES.includes(r.status));
  if (open) {
    if (!live.length && list.length) throw new Plain(`${list[0].ticket_number} is ${list[0].status}. Reopen it or log a new call.`);
    list = live;
  } else if (live.length) list = live;
  if (!list.length) throw new Plain(`I find no service call for ${q}. Log one first.`);
  if (list.length > 1) throw new Plain(`More than one matches ${q}: ${list.slice(0, 5).map((t) => `${t.ticket_number}, ${t.customer_name || 'no name'}, ${t.appliance || 'appliance not named'}`).join('; ')}. Which number?`);
  return list[0];
}

// ── 21. A warranty call from what the customer says ─────────────────────────
const START = `(COALESCE(o.delivered_at, i.created_at) AT TIME ZONE 'America/Toronto')::date`;

// What the invoice says about cover for the appliance on one order.
async function coverage(orderNumber, appliance, today) {
  if (!orderNumber) return 'not linked to a sale of ours, so cover is unknown';
  const { rows } = await query(
    `SELECT i.id AS invoice_id, ii.description, ii.warranty_months,
            (${START} + make_interval(months => COALESCE(ii.warranty_months,0)))::date::text AS ends
       FROM orders o JOIN invoices i ON i.order_id = o.id JOIN invoice_items ii ON ii.invoice_id = i.id
      WHERE o.order_number = $1 AND i.status NOT IN ('void','refunded') AND ii.refunded_at IS NULL AND COALESCE(ii.kind,'unit') = 'unit'
      ORDER BY ii.id`, [orderNumber]);
  if (!rows.length) return `on ${orderNumber}, with no invoice line to read the warranty from`;
  const fits = appliance ? searchStockUnits(rows.map((r, n) => ({ id: String(n), description: r.description || '', search: String(r.description || '').toLowerCase(), r })), appliance).units.map((x) => x.r) : [];
  const line = fits.length === 1 ? fits[0] : rows.length === 1 ? rows[0] : null;
  if (!line) return `on ${orderNumber}, which has ${rows.length} appliances: check which one before promising cover`;
  const extra = (await query('SELECT kind, description FROM invoice_items WHERE invoice_id = $1 AND refunded_at IS NULL', [line.invoice_id])).rows
    .map((l) => extendedWarrantyYears(l.kind, l.description)).find(Boolean);
  const ext = extra ? `, and a ${extra} year extended warranty is on the invoice` : '';
  if (!line.warranty_months) return `on ${orderNumber}, with no warranty term recorded${ext}`;
  return `on ${orderNumber}, ${line.ends >= today ? 'in warranty until' : 'warranty ENDED'} ${line.ends}${ext}`;
}

async function planWarrantyCall(input, ctx) {
  const problem = text(input.problem);
  let who = text(input.who);
  if (!who) throw new Plain('Whose appliance?');
  if (!problem) throw new Plain('What did the customer say is wrong?');
  const appliance = text(input.appliance) || parseStockQuery(problem).types[0]?.key || '';
  let orderNumber = text(input.order_number);
  if (/^INV-?\d+$/i.test(who)) {
    const { rows } = await query(
      `SELECT o.order_number, i.name FROM invoices i JOIN orders o ON o.id = i.order_id WHERE upper(replace(i.number,'-','')) = $1`,
      [who.replace(/-/g, '').toUpperCase()]);
    if (!rows.length) throw new Plain(`I cannot find ${who}.`);
    orderNumber = rows[0].order_number;
    who = orderNumber;
  }
  const call = {
    who, problem, appliance, order_number: orderNumber, address: input.address, city: input.city, postal: input.postal, phone: input.phone,
    date: input.date, from: input.from, to: input.to, urgent: input.urgent, revisit: input.revisit, new_ticket: input.new_ticket
  };
  // The existing service-call opener, run dry: it finds the sale, and says when a call is already open.
  const dry = await runToolF('open_service_call', call, { ...ctx, dry: true }, async () => {});
  if (dry.error) throw new Plain(dry.error);
  const again = /another visit on (SC-\d+)/.exec(dry.said)?.[1];
  const linked = /linked to (BB-\d+)/i.exec(dry.said)?.[1] || null;
  const today = torontoToday(nowOf(ctx));
  const cover = again ? '' : await coverage(linked, appliance, today);
  const verb = `${dry.said.replace(/^would /, '')}${cover ? `. Warranty: ${cover}` : ''}. Nothing is sent to the customer`;
  return {
    verb,
    run: async (said) => {
      let logged = null;
      const note = cover ? `\n[Warranty check ${today}: ${cover}]` : '';
      const r = await runToolF('open_service_call', { ...call, problem: `${problem}${note}` }, ctx, async (...a) => { logged = a; await said?.(...a); });
      if (r.error) throw new Plain(r.error);
      // open_service_call already wrote the action down.
      return { line: `${r.said}${cover ? `. Warranty: ${cover}` : ''}`, detail: logged?.[4] || {}, said: true };
    }
  };
}

// ── 22. Models that keep coming back ────────────────────────────────────────
async function comebackData(ctx) {
  const rows = await trackerRows(ctx);
  const r = await runToolBUY('buying_insight', { report: 'problem_models' }, { ...ctx, readTracker: async () => rows });
  if (r.error) throw new Plain(r.error);
  const { rows: again } = await query(
    `SELECT t.ticket_number, t.customer_name, t.appliance, COUNT(j.id)::int AS visits
       FROM service_tickets t JOIN jobs j ON j.ticket_id = t.id
      WHERE t.status <> 'cancelled' AND j.status IN ('done','failed') AND t.opened_at > now() - interval '365 days'
      GROUP BY t.id HAVING COUNT(j.id) >= 2 ORDER BY COUNT(j.id) DESC, t.id DESC LIMIT 8`);
  return { r, again };
}

async function comebacks(input, ctx) {
  await (await import('./jobs')).ensureJobSchema();
  const { r, again } = await comebackData(ctx);
  return {
    headline: r.headline, rows: r.rows,
    visitedTwiceOrMore: again.map((a) => `${a.ticket_number} ${a.customer_name || ''}: ${a.appliance || 'appliance'}, ${a.visits} visits`),
    missing: r.missing, basis: r.basis
  };
}

// ── 23. Which supplier a faulty unit came from ──────────────────────────────
async function supplierClaim(input, ctx) {
  const rows = await trackerRows(ctx);
  let sku = '';
  let ticket = null;
  let fault = text(input.fault);
  if (text(input.unit)) {
    const q = fold(input.unit);
    const hit = rows.find((r) => fold(r.sku) === q) || (q.length >= 5 ? rows.find((r) => fold(r.serial) === q) : null);
    if (!hit) throw new Plain(`I cannot find ${text(input.unit)} on the tracker as a SKU or serial.`);
    sku = hit.sku;
  } else {
    ticket = await findTicket(input.who, { open: false });
    if (!ticket.order_id) throw new Plain(`${ticket.ticket_number} is not linked to a sale. Give me the SKU or serial off the unit.`);
    const { rows: lines } = await query(
      `SELECT sku, title FROM order_items WHERE order_id = $1 AND COALESCE(kind,'unit') = 'unit' AND coalesce(sku,'') <> ''`, [ticket.order_id]);
    const fits = lines.filter((l) => l.title === ticket.appliance);
    const pick = fits.length === 1 ? fits[0] : lines.length === 1 ? lines[0] : null;
    if (!pick) {
      throw new Plain(lines.length ? `${ticket.order_number} has ${lines.length} appliances: ${lines.map((l) => `${l.sku} ${l.title || ''}`.trim()).join('; ')}. Which SKU is faulty?`
        : `${ticket.order_number} has no stock number on it, so I cannot trace it. Give me the serial.`);
    }
    sku = pick.sku;
    fault = fault || text(ticket.issue).split('\n').filter((l) => !l.startsWith('[')).join(' ');
  }
  const row = rows.find((r) => up(r.sku) === up(sku));
  if (!row) throw new Plain(`${sku} is not on the tracker, so I cannot say who it came from.`);

  const consigned = (await optional('SELECT vendor, cost FROM consignment_units WHERE upper(sku) = $1', [up(sku)])).rows[0];
  const vendor = text(consigned?.vendor) || text(row.vendor);
  const invoice = isWaitingForInvoice(row.invoice) || isHaulAway(row.invoice) || /^\s*consignment/i.test(row.invoice || '') ? '' : text(row.invoice);
  const kind = isHaulAway(row.invoice) ? 'haul_away' : consigned || /^\s*consignment/i.test(row.invoice || '') ? 'consignment' : 'bought';
  const { resolveSupplier } = await import('./suppliers');
  const supplier = vendor ? await resolveSupplier(vendor) : null;
  const bill = invoice ? (await optional(
    `SELECT invoice_number, invoice_date::text AS day, paid_at::text AS paid FROM purchase_invoices
      WHERE regexp_replace(lower(coalesce(invoice_number,'')),'[^a-z0-9]','','g') = $1 LIMIT 1`, [fold(invoice)])).rows[0] : null;
  const sale = (await query(
    `SELECT o.order_number, (o.created_at AT TIME ZONE 'America/Toronto')::date::text AS day FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE upper(oi.sku) = $1 AND ${SALE('o')} ORDER BY o.id DESC LIMIT 1`, [up(sku)])).rows[0];

  const name = supplier?.name || vendor;
  const missing = [];
  if (!vendor && kind !== 'haul_away') missing.push('no vendor on the tracker row');
  if (kind === 'bought' && !invoice) missing.push('no purchase invoice number on the row');
  if (invoice && !bill) missing.push(`purchase invoice ${invoice} has not been recorded here`);
  if (!text(row.serial)) missing.push('no serial: read it off the rating plate before claiming');
  if (vendor && !supplier) missing.push(`${vendor} is not in the supplier list, so I have no contact`);
  if (!fault) missing.push('what is wrong with it');

  const unit = [row.make, row.model].filter(Boolean).join(' ') || row.description || sku;
  // About the machine only: never the customer.
  const draft = kind === 'haul_away' || !name ? null : [
    `Hello ${supplier?.contact_name || name},`,
    `We have a fault on a unit ${kind === 'consignment' ? 'you left with us' : 'we bought from you'}: ${unit}.`,
    [`Serial: ${text(row.serial) || '(to be read off the unit)'}`, `Our number: ${publicSku(sku)}`, invoice && `Your invoice: ${invoice}${bill?.day ? ` dated ${bill.day}` : ''}`, text(row.dateReceived) && `Received: ${row.dateReceived}`].filter(Boolean).join('\n'),
    `Fault: ${fault || '(describe it)'}`,
    'Please tell us what you can do: a part, a credit or a replacement. Thank you,\nBargain Bay / RS Solutions'
  ].join('\n\n');
  return {
    headline: kind === 'haul_away' ? `${sku} was a haul-away: there is no supplier to claim from.`
      : name ? `${sku} (${unit}) came from ${name}${kind === 'consignment' ? ' as a drop-off' : ''}${invoice ? `, invoice ${invoice}` : ''}.`
        : `I cannot tell who ${sku} came from.`,
    unit: { sku, what: unit, serial: text(row.serial) || null, lot: text(row.lot) || null, received: text(row.dateReceived) || null },
    supplier: name ? { name, contact: supplier?.contact_name || null, email: supplier?.email || null, phone: supplier?.phone || null } : null,
    paidForIt: figure(consigned?.cost) ?? figure(row.cost), billPaid: bill ? bill.paid || 'not marked paid' : null,
    sold: sale ? `${sale.order_number} on ${sale.day}` : null, call: ticket?.ticket_number || null,
    draft, missing, note: 'Nothing has been sent.'
  };
}

// ── 24. A repair visit with the part held ───────────────────────────────────
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`)) && new Date(`${d}T12:00:00Z`).toISOString().startsWith(d);
const hhmm = (v) => { const m = /^(\d{1,2}):(\d{2})$/.exec(text(v)); return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : null; };

async function planRepair(input, ctx) {
  const ticket = await findTicket(input.who);
  const jobs = await import('./jobs');
  const parts = await import('./parts');
  const wanted = text(input.part);
  if (!wanted) throw new Plain('Which part should I hold? Give me its number or name.');
  const found = await parts.searchParts(wanted, { limit: 12 });
  const exact = found.filter((p) => fold(p.partNumber) && fold(p.partNumber) === fold(wanted));
  const list = exact.length ? exact : found;
  if (!list.length) throw new Plain(`No part on the shelf list matches ${wanted}. It has to be ordered first.`);
  if (list.length > 1) throw new Plain(`More than one part matches ${wanted}: ${list.slice(0, 5).map((p) => `${p.partNumber || 'no number'} ${p.name} (${p.available} free)`).join('; ')}. Which one?`);
  const part = list[0];
  const qty = input.qty == null ? 1 : Math.round(Number(input.qty));
  if (!(qty > 0)) throw new Plain('How many?');
  const partName = `${part.name}${part.partNumber ? ` (${part.partNumber})` : ''}`;
  const held = (await optional(
    `SELECT 1 FROM part_requests WHERE part_id = $1 AND job_ref = $2 AND status IN ('pending','approved') LIMIT 1`, [part.id, ticket.ticket_number])).rows;
  if (held.length) throw new Plain(`${partName} is already held for ${ticket.ticket_number}.`);
  if (part.available < qty) {
    throw new Plain(part.onHand === 0 ? `There is no ${partName} on the shelf. Order it before booking.`
      : `Only ${Math.max(0, part.available)} of ${partName} free (${part.onHand} on the shelf, ${part.held} already spoken for).`);
  }

  const today = torontoToday(nowOf(ctx));
  const day = text(input.date);
  if (day && (!isDay(day) || day < today)) throw new Plain('Which day for the visit? Today or later.');
  const from = input.from ? hhmm(input.from) : null;
  const to = input.to ? hhmm(input.to) : null;
  if ((input.from || input.to) && !(from && to && to > from)) throw new Plain('What time window? A start and a later end.');
  let driver = null;
  if (text(input.driver)) {
    const { rows } = await query('SELECT id, name FROM users WHERE is_driver = true');
    const hits = rows.filter((r) => hasWords(r.name, input.driver));
    if (hits.length !== 1) throw new Plain(hits.length ? `More than one driver matches: ${hits.map((r) => r.name).join(', ')}. Which one?` : `I have no driver called ${text(input.driver)}.`);
    driver = hits[0];
  }
  const visits = (await query(
    `SELECT id, job_number, job_date::text AS day FROM jobs WHERE ticket_id = $1 AND status NOT IN ('done','failed','cancelled') ORDER BY id`, [ticket.id])).rows;
  const booked = visits.find((v) => v.day);
  const waiting = visits.find((v) => !v.day);
  if (booked && ((day && day !== booked.day) || driver || from)) {
    throw new Plain(`${ticket.ticket_number} already has a visit on ${booked.day} (${booked.job_number}). Move or change that stop; I can hold the part for it if you give no new day, time or driver.`);
  }
  if (!booked && !day) throw new Plain('Which day for the visit?');
  const address = text(input.address) || text(ticket.address);
  if (!booked && !waiting && !address) throw new Plain(`I have no address for ${ticket.customer_name || 'them'}. Where is it?`);

  const when = booked ? `the visit already booked on ${booked.day} (${booked.job_number})`
    : `a visit on ${day}${from ? ` ${from} to ${to}` : ''}${driver ? ` with ${driver.name}` : ', no driver yet'}`;
  return {
    verb: `hold ${qty} x ${partName} for ${ticket.ticket_number} (${ticket.customer_name || 'no name'}) and ${booked ? 'tie it to' : 'book'} ${when}. Nothing is sent to the customer`,
    run: async () => {
      const req = await parts.requestPart({ partId: part.id, qty, reason: `Repair on ${ticket.ticket_number}`, jobRef: ticket.ticket_number, by: SERVICE_EMAIL, byName: by(ctx).name });
      let stop = booked?.job_number || null;
      try {
        if (!booked) {
          let jobId = waiting?.id;
          stop = waiting?.job_number || null;
          if (!jobId) {
            const made = await jobs.createJob({
              type: 'service_call', ticketId: ticket.id, clientId: ticket.client_id,
              source: ticket.order_id ? 'bargain_bay' : 'manual',
              // A visit carrying the order id marks that order delivered when finished.
              orderId: ticket.order_status === 'delivered' ? ticket.order_id : null,
              customerName: ticket.customer_name, phone: ticket.phone, email: ticket.email,
              address, city: text(input.city) || ticket.city, postal: text(input.postal) || ticket.postal,
              notes: `Repair on ${ticket.ticket_number}. Bring ${qty} x ${partName}.`,
              items: [{ description: `Part: ${partName}`, qty }], createdBy: by(ctx)
            });
            jobId = made.id; stop = made.jobNumber;
          }
          await jobs.assignJob(jobId, { jobDate: day, ...(driver ? { driverId: driver.id } : {}) }, by(ctx));
          if (from) await jobs.updateJob(jobId, { windowStart: from, windowEnd: to }, by(ctx));
          await jobs.setTicketStatus(ticket.id, 'scheduled', by(ctx));
        }
      } catch (e) {
        await parts.cancelRequest({ id: req.id, by: SERVICE_EMAIL }).catch(() => {});
        throw new Plain(`The visit could not be booked (${e?.message || 'no reason'}), so the part was not held.${stop ? ` Check stop ${stop} on the board.` : ''}`);
      }
      return {
        line: `held ${qty} x ${partName} for ${ticket.ticket_number} and ${booked ? `tied it to ${stop}` : `booked ${stop} on ${day}`}. The part request still needs approving on the Parts page before it is picked up`,
        detail: { ticket: ticket.ticket_number, stop, request: req.id, part: part.id, qty }
      };
    }
  };
}

// ── 25. Repairs that cost more than the sale made ───────────────────────────
export async function repairLedger({ days = 365, labourPerVisit = null, now = new Date() } = {}) {
  await (await import('./jobs')).ensureJobSchema();
  await (await import('./parts')).ensurePartSchema();
  const tickets = (await query(
    `SELECT t.id, t.ticket_number, t.customer_name, t.appliance, t.order_id, o.order_number,
            (o.created_at AT TIME ZONE 'America/Toronto')::date::text AS sold_on
       FROM service_tickets t JOIN orders o ON o.id = t.order_id
      WHERE t.status <> 'cancelled' AND ${SALE('o')} AND t.opened_at > $1::timestamptz - make_interval(days => $2::int)`,
    [now.toISOString(), days])).rows;
  if (!tickets.length) return { rows: [], tickets: 0 };
  const orderIds = [...new Set(tickets.map((t) => t.order_id))];
  const lines = (await query(
    `SELECT oi.id, oi.order_id, oi.sku, oi.title, oi.price::float AS price, COALESCE(oi.cost, p.cost)::float AS cost
       FROM order_items oi LEFT JOIN products p ON p.sku = oi.sku
      WHERE oi.order_id = ANY($1::int[]) AND COALESCE(oi.kind,'unit') = 'unit' ORDER BY oi.id`, [orderIds])).rows;
  const skus = lines.map((l) => up(l.sku)).filter(Boolean);
  const consigned = await consignedMap(skus);
  const visits = (await query(
    `SELECT ticket_id, job_number, status, pay_amount::float AS pay, charge_amount::float AS charge
       FROM jobs WHERE ticket_id = ANY($1::int[]) AND status <> 'cancelled'`, [tickets.map((t) => t.id)])).rows;
  const refs = [...visits.map((v) => v.job_number), ...tickets.map((t) => t.ticket_number)];
  const used = (await query(
    `SELECT m.ref, -m.qty AS qty,
            (SELECT SUM(i.qty * i.cost) / NULLIF(SUM(i.qty), 0) FROM part_moves i WHERE i.part_id = m.part_id AND i.qty > 0 AND i.cost IS NOT NULL)::float AS each
       FROM part_moves m WHERE m.qty < 0 AND m.ref = ANY($1::text[])`, [refs])).rows;
  const bought = (await optional(
    `SELECT upper(sku) AS sku, amount::float AS amount, ordered_on::text AS day FROM unit_part_costs WHERE voided_at IS NULL AND upper(sku) = ANY($1::text[])`, [skus])).rows;

  const units = new Map();
  for (const t of tickets) {
    const own = lines.filter((l) => l.order_id === t.order_id);
    const fits = own.filter((l) => l.title === t.appliance);
    const pick = fits.length === 1 ? fits : own;
    const key = `${t.order_id}:${pick.length === 1 ? pick[0].id : 'all'}`;
    if (!units.has(key)) units.set(key, { lines: pick, tickets: [], order: t.order_number, soldOn: t.sold_on, customer: t.customer_name, appliance: t.appliance });
    units.get(key).tickets.push(t);
  }

  const rows = [...units.values()].map((u) => {
    const ids = new Set(u.tickets.map((t) => t.id));
    const mine = visits.filter((v) => ids.has(v.ticket_id));
    const done = mine.filter((v) => v.status === 'done' || v.status === 'failed');
    const names = new Set([...mine.map((v) => v.job_number), ...u.tickets.map((t) => t.ticket_number)]);
    const shelf = used.filter((p) => names.has(p.ref));
    const after = bought.filter((b) => u.lines.some((l) => up(l.sku) === b.sku) && b.day > u.soldOn);
    const ordered = after.reduce((a, b) => a + b.amount, 0);
    const noCost = u.lines.some((l) => l.cost == null);
    let margin = null;
    if (u.lines.length && !noCost) {
      margin = u.lines.reduce((a, l) => {
        const cost = consigned.has(up(l.sku)) ? l.cost / 1.13 : l.cost;
        return a + l.price - cost;
      }, 0);
    }
    const pay = done.reduce((a, v) => a + (v.pay ?? labourPerVisit ?? 0), 0);
    const partsShelf = shelf.reduce((a, p) => a + p.qty * (p.each || 0), 0);
    const charged = mine.filter((v) => v.status === 'done').reduce((a, v) => a + (v.charge || 0), 0);
    return {
      order: u.order, customer: u.customer, appliance: u.lines.length === 1 ? u.lines[0].title : u.appliance || 'whole order',
      calls: u.tickets.map((t) => t.ticket_number), visits: done.length,
      saleMade: margin == null ? null : round2(margin),
      repairCost: round2(pay + partsShelf + ordered - charged),
      // A part bought after the sale can be folded into the sale's own cost: add it back once.
      orderedParts: round2(ordered),
      unpricedVisits: labourPerVisit == null ? done.filter((v) => v.pay == null).length : 0,
      unpricedParts: shelf.filter((p) => p.each == null).length
    };
  });
  if (bought.length) {
    const folded = (await query(
      `SELECT DISTINCT o.order_number FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.sku = oi.sku
        WHERE oi.order_id = ANY($1::int[]) AND (oi.cost IS NULL OR abs(oi.cost - p.cost) < 0.01)`, [orderIds])).rows;
    const same = new Set(folded.map((r) => r.order_number));
    for (const r of rows) if (r.saleMade != null && r.orderedParts && same.has(r.order)) r.saleMade = round2(r.saleMade + r.orderedParts);
  }
  return { rows, tickets: tickets.length };
}

const lostMoney = (r) => r.saleMade != null && r.repairCost > 0 && r.repairCost > r.saleMade;
const lossLine = (r) => `${r.order} ${r.appliance}: the sale made ${money(r.saleMade)}, repairs cost at least ${money(r.repairCost)} (${r.calls.join(', ')})`;

async function repairLosses(input, ctx) {
  const labour = figure(input.labour_per_visit);
  const l = await repairLedger({ days: clampDays(input.days, 365, 1095), labourPerVisit: labour, now: nowOf(ctx) });
  const lost = l.rows.filter(lostMoney).sort((a, b) => (b.repairCost - b.saleMade) - (a.repairCost - a.saleMade));
  const unknown = l.rows.filter((r) => r.saleMade == null).length;
  const visits = l.rows.reduce((a, r) => a + r.unpricedVisits, 0);
  const partsN = l.rows.reduce((a, r) => a + r.unpricedParts, 0);
  return {
    headline: !l.tickets ? 'No service call is linked to a sale in that time.'
      : lost.length ? `${plural(lost.length, 'repair')} cost more than the sale made, ${money(round2(lost.reduce((a, r) => a + r.repairCost - r.saleMade, 0)))} under water in all.`
        : `None of the ${plural(l.rows.length, 'repaired sale')} I can measure cost more than it made.`,
    rows: lost.slice(0, 10).map(lossLine),
    missing: [
      unknown ? `${plural(unknown, 'sale')} have no unit cost, so I cannot judge them` : '',
      visits ? `${plural(visits, 'visit')} have no pay recorded and are counted as free: give me a cost per visit to include them` : '',
      partsN ? `${plural(partsN, 'part use')} from the shelf have no price` : ''
    ].filter(Boolean),
    basis: `Sale made = price less unit cost, before tax. Repair = visit pay${labour != null ? ` (${money(labour)} where none recorded)` : ''}, parts, less anything charged. Gas, truck and office time are not in it. A call that names no unit is set against the whole order.`
  };
}

// ── Weekly jobs: each problem once ──────────────────────────────────────────
const mark = (key) => createHash('sha1').update(String(key)).digest('base64url').slice(0, 10);

async function digest(job, problems, subject, intro) {
  const done = new Set((await optional('SELECT ref FROM manager_auto_sends WHERE job = $1', [job])).rows.flatMap((r) => String(r.ref).split('.')));
  const take = problems.filter((p) => !done.has(mark(p.key))).slice(0, 60);
  if (!take.length) return [];
  const title = subject(take.length);
  return [{
    ref: take.map((p) => mark(p.key)).join('.'), channel: 'email', to: SERVICE_EMAIL, subject: title, label: title,
    body: take.map((p) => p.line).join('\n'),
    html: `<p>${esc(intro)}</p><ul>${take.map((p) => `<li>${esc(p.line)}</li>`).join('')}</ul>`
  }];
}

async function quietJob(ctx = {}) {
  const q = await quietResellers(nowOf(ctx));
  return digest('as_quiet_resellers', q.quiet.map((r) => ({
    key: `${r.id}:${r.lastOrder}`,
    line: `${r.who} (${r.email}): nothing for ${r.lastBoughtDaysAgo} days, ${plural(r.orders, 'order')} and ${money(r.spentBeforeTax)} before that.`
  })), (n) => `${plural(n, 'reseller')} stopped buying`, 'Ring them and ask what they are looking for.');
}

async function comebacksJob(ctx = {}) {
  await (await import('./jobs')).ensureJobSchema();
  let r;
  try { ({ r } = await comebackData(ctx)); }
  catch (e) {
    return digest('as_comebacks', [{ key: `blind:${torontoToday(nowOf(ctx)).slice(0, 7)}`, line: `I could not check this: ${e?.message || 'unknown error'}` }],
      () => 'I could not check which models keep coming back', 'This is not an all clear.');
  }
  return digest('as_comebacks', (r.rows || []).filter((x) => x.kind === 'model').map((x) => ({
    key: `${x.name}:${x.problems}`, line: `${x.name}: ${plural(x.serviceCalls, 'service call')} and ${plural(x.refunds, 'refund')} against ${x.sold} sold.`
  })), (n) => `${plural(n, 'model')} keep coming back`, 'Think twice before buying more of these.');
}

async function lossesJob(ctx = {}) {
  const l = await repairLedger({ days: 180, now: nowOf(ctx) });
  return digest('as_repair_losses', l.rows.filter(lostMoney).map((r) => ({ key: `${r.order}:${r.calls.join(',')}`, line: lossLine(r) })),
    (n) => `${plural(n, 'repair')} cost more than the sale made`, 'Counted from recorded visit pay and parts only.');
}

export const PLANS_AS = { as_quiet_resellers: quietJob, as_comebacks: comebacksJob, as_repair_losses: lossesJob };

// ── Doors ───────────────────────────────────────────────────────────────────
const RUN = {
  arrivals, quiet_resellers: quietReport, lot_offer: lotOffer, payout_run: payoutReport,
  comebacks, supplier_claim: supplierClaim, repair_losses: repairLosses
};
const PLAN = { send_arrivals: sendArrivals, log_warranty_call: planWarrantyCall, book_repair: planRepair };

const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('aftersale failed', e?.message || e);
  return { error: `I could not work that out from the records (${e?.message || 'unknown error'}).` };
};

async function planAction(input, ctx) {
  const plan = Object.hasOwn(PLAN, input.action) ? PLAN[input.action] : null;
  if (!plan) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  return plan(input, ctx);
}

export async function precheckAS(name, input = {}, ctx = {}) {
  if (!GATED_AS.has(name)) return null;
  try { await planAction(input, ctx); return null; } catch (e) { return failed(e); }
}

export async function readBackAS(name, input = {}, ctx = {}) {
  if (!GATED_AS.has(name)) return name;
  try { return (await planAction(input, ctx)).verb; }
  catch (e) { return `nothing yet, because: ${failed(e).error}`; }
}

export async function runToolAS(name, input = {}, ctx = {}, said = async () => {}) {
  try {
    if (name === 'aftersale_insight') {
      const report = Object.hasOwn(RUN, input.report) ? RUN[input.report] : null;
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      if (!hasDb()) return { error: 'I cannot reach the records right now.' };
      return { report: input.report, ...(await report(input, ctx)) };
    }
    if (name === 'aftersale_action') {
      const plan = await planAction(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${plan.verb}` };
      const r = await plan.run(said);
      if (!r.said) await said(ctx.callId, ctx.dept, 'aftersale_action', r.line, r.detail);
      return { ok: true, said: r.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}
