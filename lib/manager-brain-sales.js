// The Manager thinking about sales: who is likeliest to buy, why quotes die, how
// low a unit can go, who may want the next appliance, who should be a reseller,
// and what the competition was charging when somebody told us.
//
// ONE read tool (sales_insight) and ONE write-down (sales_record). Rules:
//   · sales_insight changes nothing and contacts nobody.
//   · Every figure comes from a record, and the answer says how many records.
//   · Rankings are rules of thumb, not probabilities, and say so.
//   · Sales calls are not recorded anywhere in this system, so it cannot listen
//     to one. It only checks what somebody tells it about a call.
//   · Competitor prices are what somebody told us. Nothing is scraped.
// Cost-derived floors appear here because this line is the owner's own.
import { query, hasDb } from './db';
import {
  money, round2, torontoToday, formatPhone, phoneKey, publicSku, charmPrice, isQuickSaleEmail,
  consignmentFloor, QUOTE_LOST_REASONS, HST_RATE
} from './constants';
import { searchStockUnits, modelsMatch, modelTokens } from './stock-match';
import { LOST_REASONS, OPEN_STAGES } from './lead-rules';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description) => ({ type: 'string', description });
const T = (name, description, input_schema = S()) => ({ name, description, input_schema });

export const REPORTS = ['lead_ranking', 'call_coaching', 'lost_sales', 'floor_price', 'win_back', 'resellers', 'competitor_price'];

export const TOOLS_SELL = [
  T('sales_insight', 'Sales analysis from our records: who is likeliest to buy, coaching on a call he describes, why quotes die, lowest price on a unit, win-back, reseller prospects, competitor prices. Read only.',
    S({
      report: { type: 'string', enum: REPORTS },
      unit: str('floor_price (required) or competitor_price: SKU, model or words.'),
      summary: str('call_coaching: what was said on the call, in his words or a pasted transcript.'),
      days: { type: 'number', description: 'How far back, only if he said.' }
    }, ['report'])),
  T('sales_record', 'Write down a competitor price HE tells you. Never guess one. Read back, runs after his yes.',
    S({
      competitor: str('Store or seller.'), item: str('Model number, or what the appliance is.'),
      price: { type: 'number', description: 'Their price.' }, condition: str('New, open box, used. Only if said.'),
      tax_included: { type: 'boolean', description: 'True only if their price includes HST.' },
      seen_on: str('YYYY-MM-DD. Default today.'), note: str('')
    }, ['competitor', 'item', 'price']))
];
export const NAMES_SELL = new Set(TOOLS_SELL.map((t) => t.name));
export const GATED_SELL = new Set(['sales_record']);

const MAX_ROWS = 8;
const text = (v) => String(v ?? '').trim();
const no = (error) => ({ error });
const plural = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const likely = (n) => (n >= 75 ? 'very likely' : n >= 55 ? 'likely' : n >= 35 ? 'possible' : 'long shot');
const daysBack = (v, dflt, max = 1825) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : dflt;
};
const ago = (days) => (days < 1 ? 'today' : days < 2 ? 'yesterday' : `${Math.floor(days)} days ago`);

// ── Stock ───────────────────────────────────────────────────────────────────
async function inStock() {
  const { getAvailable } = await import('./inventory');
  const { decorate } = await import('./pricing');
  const units = await getAvailable();
  // The public price (never a member's). decorate() strips cost.
  return decorate(units, null);
}

const searchable = (u) => ({
  id: u.id, model: u.model, description: u.title || '', unit: u,
  search: `${u.make || ''} ${u.model || ''} ${u.title || ''} ${u.category || ''} ${u.id}`.toLowerCase()
});

function findUnits(all, said) {
  const q = text(said);
  const key = q.toLowerCase();
  const bySku = all.filter((u) => String(u.id).toLowerCase() === key || publicSku(u.id).toLowerCase() === key);
  if (bySku.length) return bySku;
  const found = searchStockUnits(all.map(searchable), q, { limit: 20 });
  // A word nothing in stock has is not set aside here: "Bosch fridge" must not answer with an LG.
  return found.ignored.length ? [] : found.units.map((x) => x.unit);
}

const unitLabel = (u) => `${[u.make, u.model, u.category].filter(Boolean).join(' ')} (${publicSku(u.id)})`;

// ── What a unit can go down to ──────────────────────────────────────────────
// Rules from lib/pricing.js and CLAUDE.md. All prices are before HST.
//   consigned: cost + 20% (capped at 90% of retail) is the website floor; an
//              invoice is refused only under the vendor's full cost.
//   our own:   cost + 10%, or $200 clear where the price can carry it; never under cost.
async function floorsFor(units) {
  const out = new Map();
  const skus = units.map((u) => u.id);
  if (!skus.length) return out;
  const { costFloorOf } = await import('./pricing');
  const { ensureConsignmentSchema } = await import('./consignment');
  await ensureConsignmentSchema();
  // Read directly, and let a failure surface: a floor that quietly forgot the stock is a vendor's is wrong.
  const { rows: costs } = await query('SELECT sku, cost, compare_at FROM products WHERE sku = ANY($1)', [skus]);
  const { rows: cons } = await query('SELECT sku, vendor, cost FROM consignment_units WHERE sku = ANY($1)', [skus]);
  const bySku = new Map(costs.map((r) => [r.sku, r]));
  const consigned = new Map(cons.map((r) => [r.sku, r]));
  for (const u of units) {
    const c = consigned.get(u.id);
    const p = bySku.get(u.id);
    const raw = c?.cost ?? p?.cost;
    const price = Number(u.price) || 0;
    if (raw == null || !Number.isFinite(Number(raw))) { out.set(u.id, { known: false, price, why: 'no cost on record' }); continue; }
    const cost = Number(raw);
    if (!(cost > 0)) { out.set(u.id, { known: false, price, cost: 0, why: 'cost is recorded as zero, like a haul-away, so no cost rule applies' }); continue; }
    const rule = c ? consignmentFloor(cost, p?.compare_at) : costFloorOf({ cost }, price);
    // Never suggest going UP, and never under cost.
    const sensible = Math.max(Math.min(charmPrice(rule, rule), price), cost);
    out.set(u.id, {
      known: true, price, cost, consigned: !!c, vendor: c?.vendor || null,
      lowest: round2(sensible), thin: sensible >= price
    });
  }
  return out;
}

async function similarSold(unit, days = 180) {
  const { SALE } = await import('./analytics');
  const { rows } = await query(
    `SELECT oi.price FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN products p ON p.sku = oi.sku
      WHERE ${SALE('o')} AND o.created_at > now() - ($1 || ' days')::interval
        AND coalesce(oi.kind,'unit') = 'unit' AND oi.price > 0
        AND lower(p.category) = lower($2) AND lower(p.make) = lower($3) AND oi.sku <> $4`,
    [String(days), unit.category || '', unit.make || '', unit.id]);
  const prices = rows.map((r) => Number(r.price)).sort((a, b) => a - b);
  if (!prices.length) return { n: 0, days };
  const mid = Math.floor(prices.length / 2);
  return { n: prices.length, days, median: round2(prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2) };
}

async function floorPrice(input) {
  const q = text(input.unit);
  if (q.length < 2) return no('Which unit? A SKU, a model number or a description.');
  const hit = findUnits(await inStock(), q);
  if (!hit.length) return no(`I have nothing for sale matching ${q}. It may be sold or held.`);
  const shown = hit.slice(0, MAX_ROWS);
  const floors = await floorsFor(shown);
  const rows = shown.map((u) => {
    const f = floors.get(u.id);
    return {
      unit: unitLabel(u), condition: u.condition || null, listed: money(f.price),
      ...(f.known
        ? {
          lowest: money(f.lowest), cost: money(f.cost),
          basis: f.consigned
            ? `${f.vendor || 'vendor'} drop-off: cost plus 20 percent (capped at 90 percent of retail). Never under ${money(f.cost)}, which is what we owe.`
            : `our stock: cost plus 10 percent, or $200 clear where the price allows. Never under cost.`,
          ...(f.thin ? { warning: 'already priced at or under the floor: no room to come down' } : {})
        }
        : { lowest: null, why: f.why })
    };
  });
  let headline;
  if (hit.length > 1) headline = `${plural(hit.length, 'unit')} match ${q}. Here are the floors, before HST; say the SKU for one.`;
  else {
    const u = shown[0], f = floors.get(u.id);
    const sold = await similarSold(u);
    const history = sold.n
      ? ` ${plural(sold.n, 'similar sale')} (same brand and type) in ${sold.days} days, middle price ${money(sold.median)}.`
      : ` No similar sales in ${sold.days} days to compare with.`;
    headline = !f.known
      ? `I cannot give a floor on the ${unitLabel(u)}: ${f.why}. It is listed at ${money(f.price)}.${history}`
      : f.thin
        ? `Do not come down on the ${unitLabel(u)}: it is listed at ${money(f.price)} and the floor is ${money(f.lowest)}.${history}`
        : `Lowest sensible on the ${unitLabel(u)} is ${money(f.lowest)} plus HST, listed at ${money(f.price)}.${history}`;
    rows[0].similarSales = sold.n;
  }
  return { headline, rows, sample: { matches: hit.length }, note: 'Prices are before HST. These are the shop\'s floor rules, not a view on what the market will pay.' };
}

// ── 18. Who is likeliest to buy today ───────────────────────────────────────
async function quoteLeads() {
  const { rows } = await query(
    `SELECT q.id, q.number, q.name, lower(q.email) AS email, q.status, q.source, q.total,
            extract(epoch FROM (now() - q.created_at)) / 86400.0 AS age,
            (q.expires_at - (now() AT TIME ZONE 'America/Toronto')::date) AS left_days,
            (SELECT array_agg(i.sku) FROM quote_items i WHERE i.quote_id = q.id AND i.sku IS NOT NULL) AS skus,
            (SELECT c.phone FROM customers c WHERE c.email = lower(q.email) LIMIT 1) AS phone
       FROM quotes q
      WHERE q.status IN ('open','accepted')
        AND (q.status = 'accepted' OR q.expires_at IS NULL OR q.expires_at >= (now() AT TIME ZONE 'America/Toronto')::date)
        AND NOT EXISTS (SELECT 1 FROM orders o WHERE lower(o.email) = lower(q.email)
                         AND o.created_at > q.created_at AND o.status NOT IN ('cancelled','refunded'))
      ORDER BY q.created_at DESC LIMIT 200`);
  return rows.map((r) => {
    const age = Number(r.age);
    const why = [];
    let score;
    if (r.status === 'accepted') { score = 90; why.push('accepted the quote and has not been invoiced'); }
    else {
      score = r.source === 'customer' ? 65 : 50;
      why.push(r.source === 'customer' ? `asked for a quote ${ago(age)}` : `quoted ${ago(age)}`);
      if (age <= 2) score += 20; else if (age <= 7) score += 10; else if (age > 14) score -= 15;
      if (r.left_days != null && Number(r.left_days) <= 3) {
        score += 10;
        why.push(Number(r.left_days) === 0 ? 'quote ends today' : `quote ends in ${plural(Number(r.left_days), 'day')}`);
      }
    }
    return {
      kind: 'quote', ref: r.number, name: r.name, email: r.email, phone: r.phone, score, why,
      skus: r.skus || [], offer: `the quote as written, ${money(Number(r.total))} with tax`
    };
  });
}

async function crmLeads() {
  const { rows } = await query(
    `SELECT id, company, contact_name, lower(email) AS email, phone, stage, temperature, next_step,
            (next_step_at <= (now() AT TIME ZONE 'America/Toronto')::date) AS due,
            extract(epoch FROM (now() - coalesce(last_activity_at, created_at))) / 86400.0 AS quiet
       FROM leads WHERE stage = ANY($1) AND side <> 'rs'
      ORDER BY coalesce(last_activity_at, created_at) DESC LIMIT 300`, [OPEN_STAGES]);
  return rows.map((r) => {
    const quiet = Number(r.quiet);
    let score = r.temperature === 'hot' ? 55 : r.temperature === 'warm' ? 40 : 15;
    const why = [`${r.temperature} lead at ${r.stage}`];
    score += r.stage === 'proposal' ? 20 : r.stage === 'meeting' ? 15 : r.stage === 'conversation' ? 10 : 0;
    if (r.due) { score += 10; why.push('follow-up is due'); }
    if (quiet <= 3) { score += 10; why.push(`last touched ${ago(quiet)}`); }
    else if (quiet > 30) { score -= 15; why.push(`quiet for ${Math.floor(quiet)} days`); }
    return {
      kind: 'lead', ref: `lead ${r.id}`, name: r.contact_name || r.company, email: r.email, phone: r.phone, score, why,
      skus: [], offer: r.next_step || 'nothing specific on file: ask what they need and match it to stock'
    };
  });
}

async function cartLeads() {
  const { abandonedCarts } = await import('./abandoned-carts');
  const carts = await abandonedCarts({ hours: 1, limit: 100 });
  return carts.filter((c) => c.availableCount > 0).map((c) => {
    let score = 40;
    const why = [`left ${plural(c.availableCount, 'unit')} in the cart ${ago(c.ageHours / 24)}`];
    if (c.ageHours <= 24) score += 20; else if (c.ageHours <= 72) score += 10;
    if (c.history?.orders) { score += 10; why.push('has bought before'); }
    if (c.phone) score += 5;
    const open = c.units.filter((u) => u.state === 'available');
    return {
      kind: 'cart', ref: `cart ${c.id}`, name: c.name, email: c.email, phone: c.phone, score, why,
      skus: open.map((u) => u.sku), offer: open.slice(0, 2).map((u) => u.title).join(' and ')
    };
  });
}

async function leadRanking() {
  const [quotes, leads, carts] = await Promise.all([quoteLeads(), crmLeads(), cartLeads()]);
  const stock = await inStock();
  const bySku = new Map(stock.map((u) => [u.id, u]));
  // One row per person: the strongest signal, with a little for each other one.
  const people = new Map();
  const same = new Map();
  for (const l of [...quotes, ...carts, ...leads].sort((a, b) => b.score - a.score)) {
    const keys = [l.email && !isQuickSaleEmail(l.email) ? l.email : null, phoneKey(l.phone)].filter(Boolean);
    const found = keys.map((k) => same.get(k)).find(Boolean);
    if (found) {
      const p = people.get(found);
      p.score += 5;
      p.also.push(`${l.kind} ${l.ref.replace(/^(lead|cart) /, '')}`);
      keys.forEach((k) => same.set(k, found));
    } else {
      const id = keys[0] || `${l.kind}:${l.ref}`;
      people.set(id, { ...l, also: [] });
      keys.forEach((k) => same.set(k, id));
    }
  }
  const all = [...people.values()];
  for (const p of all) {
    if (p.skus.length && !p.skus.some((s) => bySku.has(s))) {
      p.score -= 25;
      p.why.push('what they wanted is sold or held');
      p.offer = 'their units are gone: offer the closest thing in stock';
    }
    p.score = Math.max(0, Math.min(99, p.score));
  }
  all.sort((a, b) => b.score - a.score);
  const top = all.slice(0, MAX_ROWS);
  const floors = await floorsFor(top.flatMap((p) => p.skus.map((s) => bySku.get(s)).filter(Boolean)));
  const rows = top.map((p) => {
    const room = p.skus.map((s) => ({ u: bySku.get(s), f: floors.get(s) })).filter((x) => x.u && x.f?.known && !x.f.thin).slice(0, 2);
    return {
      who: p.name || p.email || (p.phone ? formatPhone(p.phone) : p.ref),
      contact: p.phone ? formatPhone(p.phone) : p.email || 'no contact on file',
      from: p.ref, chance: likely(p.score), why: p.why.join(', '), offer: p.offer,
      ...(room.length ? { ifTheyPush: room.map((x) => `${publicSku(x.u.id)} can go to ${money(x.f.lowest)}`).join('; ') } : {}),
      ...(p.also.length ? { also: p.also.slice(0, 3) } : {})
    };
  });
  return {
    headline: rows.length
      ? `Call ${rows[0].who} first: ${rows[0].why}. ${all.length} ${all.length === 1 ? 'person' : 'people'} open in total.`
      : 'Nothing open to chase: no live quotes, open leads or carts with stock still in them.',
    rows,
    sample: { quotes: quotes.length, leads: leads.length, carts: carts.length },
    note: 'This ranking is a rule of thumb (how recent, how far along, whether the unit is still here), not a measured probability.'
  };
}

// ── 19. Coaching from what he says about a call ─────────────────────────────
// Plain word checks on the account given. A clause that says something did NOT
// happen does not count as it happening.
const CHECKS = [
  {
    key: 'next_step', has: /\b(call(ing)? (you |them |her |him )?back|follow(ing)?[ -]?up|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|come (in|by)|coming (in|by)|appointment|booked|deposit|send(ing)? (a |the )?(quote|invoice|photos?|link)|i'?ll (call|text|email|send))\b/i,
    fix: 'Agree a next step before hanging up: a day they come in, a time you call back, or what you are sending.'
  },
  {
    key: 'ask_for_sale', has: /\b(would you like|do you want|want me to|shall i|should i|can i (book|hold|put|get|set)|hold it|put it aside|take a deposit|asked for the sale|asked them to buy|ready to (buy|order|book)|place the order|deposit|e-?transfer|booked)\b/i,
    fix: 'Ask for the sale outright: "Do you want me to hold it for you with a deposit?"'
  },
  {
    key: 'needs', has: /\b(what (are|were) you looking|looking for|what size|how wide|width|measure|fit|opening|space|budget|when do you need|gas or electric|colou?r|stainless|asked what|asked about their)\b/i,
    fix: 'Ask what they need before quoting: size of the space, when they need it, and their budget.'
  },
  {
    key: 'value', only: /\b(too (much|expensive|high)|expensive|cheaper|discount|best price|lower price|deal on the price|knock)\b/i,
    has: /\b(warranty|tested|retail|saving|save|condition|delivery included|install)\b/i,
    fix: 'When price comes up, say what the price includes (tested, warranty, the saving off retail) before moving on the number.'
  },
  {
    key: 'contact', has: /\b((their|her|his) (number|email|name)|got (the |their |her |his |a )?(number|email|name)|phone number|email address|took (down )?(the |their |her |his )?(number|email|name))\b|\b\d{3}[-. ]\d{3}[-. ]\d{4}\b|\S+@\S+\.\S+/i,
    fix: 'Take their name and number or email, so there is a way to follow up.'
  },
  {
    key: 'delivery', has: /\b(deliver\w*|pick ?up|haul|install\w*)\b/i,
    fix: 'Bring up delivery or pickup: it settles when and how they get it, and moves them to a date.'
  }
];
const NEGATION = /\b(no|not|never|didn'?t|did not|don'?t|forgot|without|wasn'?t|haven'?t)\b/i;
const CANNOT_LISTEN = 'I cannot listen to sales calls: they are not recorded or readable here.';

function callCoaching(input) {
  const said = text(input.summary).slice(0, 20000);
  if (said.split(/\s+/).filter(Boolean).length < 8) {
    return { headline: `${CANNOT_LISTEN} Tell me what was said, or paste a transcript, and I will give one thing to improve.`, rows: [], sample: { calls: 0 } };
  }
  const clauses = said.split(/[.!?;,\n]+|\bbut\b/i).map(text).filter(Boolean);
  const happened = (re) => clauses.some((c) => re.test(c) && !NEGATION.test(c));
  const applies = CHECKS.filter((c) => !c.only || c.only.test(said));
  const missing = applies.filter((c) => !happened(c.has));
  return {
    headline: missing.length
      ? `One thing to improve: ${missing[0].fix}`
      : 'Nothing obvious is missing from what you told me: needs, next step, contact and the ask are all mentioned.',
    rows: [],
    sample: { calls: 1, checks: applies.length, passed: applies.length - missing.length },
    note: `${CANNOT_LISTEN} This is a word check on your account only, so something left out of the account counts as missing.`
  };
}

// ── 20. Why quotes die ──────────────────────────────────────────────────────
async function lostSales(input) {
  const days = daysBack(input.days, 365);
  const { quoteOutcomes } = await import('./quotes');
  const q = await quoteOutcomes({ days });
  if (!q) return no('I could not read the quotes.');
  const { rows: leadRows } = await query(
    `SELECT coalesce(lost_reason, '__none__') AS reason, count(*)::int AS n FROM leads
      WHERE stage = 'lost' AND side <> 'rs' AND updated_at > now() - ($1 || ' days')::interval GROUP BY 1`, [String(days)]);
  const { rows: notes } = await query(
    `(SELECT number AS ref, lost_note AS note, coalesce(lost_at, created_at) AS at FROM quotes
       WHERE status IN ('expired','void') AND coalesce(lost_note,'') <> '' AND created_at > now() - ($1 || ' days')::interval)
     UNION ALL
     (SELECT 'lead ' || l.id, a.notes, a.occurred_at FROM lead_activities a JOIN leads l ON l.id = a.lead_id
       WHERE l.stage = 'lost' AND l.side <> 'rs' AND coalesce(a.notes,'') <> '' AND a.occurred_at > now() - ($1 || ' days')::interval)
     ORDER BY at DESC LIMIT 20`, [String(days)]);

  const leadLabel = Object.fromEntries(LOST_REASONS);
  const leadLost = leadRows.reduce((a, r) => a + r.n, 0);
  const leadUnrecorded = leadRows.find((r) => r.reason === '__none__')?.n || 0;
  const quoteReasons = q.reasons.filter((r) => r.n).sort((a, b) => b.n - a.n);
  const share = (n, of) => (of ? Math.round((n / of) * 100) : 0);

  const rows = [
    ...quoteReasons.slice(0, 4).map((r) => ({ quotes: QUOTE_LOST_REASONS[r.key], count: r.n, value: money(r.value) })),
    ...(q.unrecorded ? [{ quotes: 'Not recorded', count: q.unrecorded, value: money(q.unrecordedValue) }] : []),
    ...leadRows.filter((r) => r.reason !== '__none__').sort((a, b) => b.n - a.n).slice(0, 2)
      .map((r) => ({ leads: leadLabel[r.reason] || r.reason, count: r.n }))
  ];
  for (const n of notes) {
    if (rows.length >= MAX_ROWS) break;
    rows.push({ note: text(n.note).slice(0, 160), on: n.ref });
  }
  let headline;
  if (!q.lost && !leadLost) headline = `No lost quotes or leads on record in the last ${days} days.`;
  else if (!q.lost) headline = `No lost quotes in ${days} days. ${plural(leadLost, 'lead')} marked lost.`;
  else if (!quoteReasons.length) headline = `${plural(q.lost, 'quote')} lost in ${days} days and nobody recorded why on any of them.`;
  else headline = `${plural(q.lost, 'quote')} lost in ${days} days; top recorded reason is "${quoteReasons[0].label}" (${quoteReasons[0].n}). No reason recorded on ${share(q.unrecorded, q.lost)} percent.`;
  return {
    headline, rows: rows.slice(0, MAX_ROWS),
    sample: {
      quotesWon: q.won, quotesLost: q.lost, quotesStillOpen: q.live,
      unrecordedQuotePercent: share(q.unrecorded, q.lost), leadsLost: leadLost, unrecordedLeads: leadUnrecorded
    },
    ...(q.lost && q.lost < 10 ? { note: 'Under ten lost quotes: too few to call a pattern.' } : {})
  };
}

// ── Buyers (win-back and resellers) ─────────────────────────────────────────
const TYPES = [
  ['microwave', /over[- ]the[- ]range|\bmicrowave|\botr\b/i],
  ['range hood', /range ?hood|\bhood\b/i],
  ['dishwasher', /dish ?washer/i],
  ['washer', /\bwash(er|ing machine|tower)\b/i],
  ['dryer', /\bdryer\b/i],
  ['freezer', /^(?!.*(fridge|refrigerator)).*\bfreezer\b/i],
  ['fridge', /fridge|refrigerator/i],
  ['range', /\b(range|stove|oven|cooktop)\b/i]
];
const typesOf = (title, category) => {
  const s = `${category || ''} ${title || ''}`;
  if (/pedestal|stacking kit|trim kit|\bcord\b|\bhose\b/i.test(s)) return [];
  if (/washtower|laundry (center|centre)|washer.{0,8}dryer/i.test(s)) return ['washer', 'dryer'];
  const own = TYPES.find(([, re]) => re.test(s));
  return own ? [own[0]] : [];
};

const staffEmails = async () => {
  const set = new Set(`${process.env.ADMIN_EMAILS || ''},${process.env.SALES_EMAILS || ''}`.toLowerCase().split(',').map(text).filter(Boolean));
  const { rows } = await query('SELECT lower(email) AS email FROM staff_access WHERE revoked_at IS NULL').catch(() => ({ rows: [] }));
  rows.forEach((r) => set.add(r.email));
  return set;
};

// One record per person who has bought in the period, however their sales were taken.
async function buyers(days) {
  const { SALE } = await import('./analytics');
  const { rows } = await query(
    `SELECT o.id, lower(o.email) AS email, o.name, o.phone, o.lead_source,
            extract(epoch FROM (now() - o.created_at)) / 86400.0 AS age,
            oi.title, oi.price, oi.kind, p.category
       FROM orders o
       JOIN order_items oi ON oi.order_id = o.id
       LEFT JOIN products p ON p.sku = oi.sku
      WHERE ${SALE('o')} AND o.created_at > now() - ($1 || ' days')::interval
      ORDER BY o.created_at DESC`, [String(days)]);
  const { rows: aliases } = await query(
    'SELECT a.kind, a.value, c.email, c.phone_key FROM customer_aliases a JOIN customers c ON c.id = a.customer_id');
  const merged = new Map(aliases.map((a) => [`${a.kind}:${a.value}`, a.email || `p:${a.phone_key}`]));
  const staff = await staffEmails();

  const people = new Map();
  let unidentified = 0;
  const skipped = new Set();
  for (const r of rows) {
    const email = r.email && !isQuickSaleEmail(r.email) ? r.email : null;
    const pk = phoneKey(r.phone);
    if (email && (staff.has(email) || /@drivers\.bargainbay\.ca$/.test(email))) continue;
    let key = email ? merged.get(`email:${email}`) || email : pk ? merged.get(`phone:${pk}`) || `p:${pk}` : null;
    if (!key) { if (!skipped.has(r.id)) { skipped.add(r.id); unidentified += 1; } continue; }
    let p = people.get(key);
    if (!p) people.set(key, p = { name: null, email: null, phone: null, orders: new Set(), units: 0, spent: 0, last: Infinity, types: new Set(), bought: [], trade: false });
    p.name = p.name || r.name;
    p.email = p.email || email;
    p.phone = p.phone || r.phone;
    if (r.lead_source === 'trade') p.trade = true;
    if (r.kind && r.kind !== 'unit') continue;
    const types = typesOf(r.title, r.category);
    p.orders.add(r.id);
    p.units += 1;
    p.spent += Number(r.price) || 0;
    p.last = Math.min(p.last, Number(r.age));
    types.forEach((t) => p.types.add(t));
    if (types.length) p.bought.push(types.join(' and '));
  }
  return { people: [...people.values()].filter((p) => p.units > 0), unidentified };
}

async function consentFor(list) {
  const { consentStatus, BASIS_LABEL, normEmail, normPhone } = await import('./consent');
  try {
    const mail = await consentStatus(list.map((p) => p.email).filter(Boolean), 'email');
    const sms = await consentStatus(list.map((p) => p.phone).filter(Boolean), 'sms');
    const say = (st) => (st?.allowed ? `yes, ${BASIS_LABEL[st.basis]}` : `no, ${BASIS_LABEL[st?.basis || 'none']}`);
    return (p) => ({
      emailConsent: p.email ? say(mail.get(normEmail(p.email))) : 'no email on file',
      textConsent: p.phone ? say(sms.get(normPhone(p.phone))) : 'no phone on file'
    });
  } catch {
    // Fails closed, like every other consent check.
    return () => ({ emailConsent: 'could not check, treat as no', textConsent: 'could not check, treat as no' });
  }
}

// ── 22. Who may want the next one ───────────────────────────────────────────
function nextNeed(p) {
  const has = (t) => p.types.has(t);
  if (has('washer') !== has('dryer')) return { want: has('washer') ? 'dryer' : 'washer', score: 60, why: 'bought one half of a laundry pair' };
  const kitchen = ['fridge', 'range', 'dishwasher'];
  const got = kitchen.filter(has);
  const missing = kitchen.filter((t) => !has(t));
  if (got.length && missing.length) {
    return { want: missing[0], score: got.length === 2 ? 50 : 35, why: `has a ${got.join(' and ')} from us, no ${missing.join(' or ')}` };
  }
  return null;
}

async function winBack(input) {
  const days = daysBack(input.days, 730);
  const { people, unidentified } = await buyers(days);
  const stock = await inStock();
  const cheapest = (type) => stock.filter((u) => typesOf(u.title, u.category).includes(type))
    .sort((a, b) => a.price - b.price)[0];
  const found = [];
  for (const p of people) {
    if (p.last < 14) continue; // just bought: leave them be
    const need = nextNeed(p);
    if (!need) continue;
    let score = need.score;
    if (p.last <= 180) score += 15; else if (p.last > 365) score -= 10;
    if (p.orders.size > 1) score += 10;
    found.push({ p, need, score, unit: cheapest(need.want) });
  }
  found.sort((a, b) => (b.unit ? 1 : 0) - (a.unit ? 1 : 0) || b.score - a.score || a.p.last - b.p.last);
  const top = found.slice(0, MAX_ROWS);
  const consent = await consentFor(top.map((x) => x.p));
  const rows = top.map(({ p, need, unit }) => ({
    who: p.name || p.email || formatPhone(p.phone),
    contact: p.phone ? formatPhone(p.phone) : p.email,
    bought: [...new Set(p.bought)].join(', '), lastBought: ago(p.last),
    mayNeed: need.want, why: need.why,
    inStock: unit ? `${unitLabel(unit)} at ${money(unit.price)}` : `no ${need.want} in stock now`,
    ...consent(p)
  }));
  return {
    headline: rows.length
      ? `${plural(found.length, 'past buyer')} may want another appliance. Top: ${rows[0].who}, likely a ${rows[0].mayNeed}.`
      : `Nobody stands out among ${plural(people.length, 'buyer')} in the last ${days} days.`,
    rows,
    sample: { buyers: people.length, candidates: found.length, salesWithNoContact: unidentified },
    note: 'A guess from what they bought from us, not from anything they said. Nobody has been contacted. Do not send marketing to anyone whose consent says no.'
  };
}

// ── 23. Who should have a reseller account ──────────────────────────────────
const BUSINESS = /\b(inc|ltd|corp|llc|propert(y|ies)|rentals?|realty|management|contracting|contractors?|renovations?|construction|homes|holdings|group|developments?|appliances?)\b/i;

async function resellers(input) {
  const days = daysBack(input.days, 365);
  const { people, unidentified } = await buyers(days);
  const { rows: members } = await query(
    `SELECT lower(email) AS email, member_status FROM users WHERE member_status IN ('approved','pending')`);
  const status = new Map(members.map((m) => [m.email, m.member_status]));
  const { rows: biz } = await query(`SELECT lower(email) AS email, business_name AS business FROM users WHERE coalesce(business_name,'') <> ''`);
  const business = new Map(biz.map((b) => [b.email, b.business]));
  const found = [];
  let already = 0;
  for (const p of people) {
    const sales = p.orders.size;
    const company = business.get(p.email) || (BUSINESS.test(p.name || '') ? p.name : null);
    const why = [];
    if (sales >= 3 || (sales >= 2 && p.units >= 4)) why.push(`${plural(sales, 'separate sale')}, ${plural(p.units, 'unit')}`);
    if (p.trade) why.push('recorded as a contractor or property manager');
    if (company && p.units >= 2) why.push(`business name: ${company}`);
    if (!why.length) continue;
    if (status.get(p.email) === 'approved') { already += 1; continue; }
    found.push({ p, why, pending: status.get(p.email) === 'pending', rank: (p.trade ? 3 : 0) + sales * 2 + p.units });
  }
  found.sort((a, b) => b.rank - a.rank || b.p.spent - a.p.spent);
  const top = found.slice(0, MAX_ROWS);
  const consent = await consentFor(top.map((x) => x.p));
  const rows = top.map(({ p, why, pending }) => ({
    who: p.name || p.email || formatPhone(p.phone),
    contact: p.phone ? formatPhone(p.phone) : p.email,
    why: why.join('; '), units: p.units, spentBeforeTax: money(round2(p.spent)), lastBought: ago(p.last),
    next: pending ? 'has already applied: answer it on the Resellers page' : 'offer a reseller account (bargainbay.ca/resellers)',
    emailConsent: consent(p).emailConsent
  }));
  return {
    headline: rows.length
      ? `${plural(found.length, 'repeat or trade buyer')} without a reseller account. Start with ${rows[0].who}: ${rows[0].why}.`
      : `No repeat or trade buyers stand out in the last ${days} days.`,
    rows,
    sample: { buyers: people.length, candidates: found.length, alreadyResellers: already, salesWithNoContact: unidentified },
    note: 'Nobody has been contacted.'
  };
}

// ── 24. Competitor prices somebody told us ──────────────────────────────────
// Cheap and rare, so not cached: IF NOT EXISTS every time. Mirrors db/migrations/0103_manager_sales.sql.
export function ensureCompetitorSchema() {
  if (!hasDb()) return Promise.resolve();
  return query(`
    CREATE TABLE IF NOT EXISTS manager_competitor_prices (
      id           serial PRIMARY KEY,
      competitor   text NOT NULL,
      item         text NOT NULL,
      price        numeric(10,2) NOT NULL CHECK (price > 0),
      tax_included boolean NOT NULL DEFAULT false,
      condition    text,
      seen_on      date NOT NULL,
      note         text,
      recorded_by  text,
      recorded_at  timestamptz NOT NULL DEFAULT now()
    )`);
}

function oursFor(stock, item) {
  const tokens = modelTokens(item);
  if (tokens.length) {
    return stock.filter((u) => tokens.some((t) => modelsMatch(t, u.model)));
  }
  return findUnits(stock, item);
}

async function competitorPrice(input) {
  await ensureCompetitorSchema();
  // The latest thing said per store and item; older ones stay in the table.
  const { rows: seen } = await query(
    `SELECT DISTINCT ON (lower(competitor), lower(item)) competitor, item, price, tax_included, condition, note,
            to_char(seen_on, 'YYYY-MM-DD') AS seen, ((now() AT TIME ZONE 'America/Toronto')::date - seen_on) AS old
       FROM manager_competitor_prices
      ORDER BY lower(competitor), lower(item), seen_on DESC, id DESC`);
  const ONLY = 'I only know competitor prices somebody has told me; I do not check any website or store.';
  if (!seen.length) return { headline: `No competitor prices have been written down. ${ONLY}`, rows: [], sample: { records: 0 } };
  const stock = await inStock();
  const q = text(input.unit);
  let list = seen;
  if (q) {
    const mine = findUnits(stock, q);
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    list = seen.filter((s) => words.every((w) => s.item.toLowerCase().includes(w))
      || mine.some((u) => oursFor(stock, s.item).some((x) => x.id === u.id)));
    if (!list.length) return { headline: `Nothing written down for ${q}. ${ONLY}`, rows: [], sample: { records: seen.length } };
  }
  const compared = list.map((s) => {
    const theirs = round2(s.tax_included ? Number(s.price) / (1 + HST_RATE) : Number(s.price));
    const ours = oursFor(stock, s.item).sort((a, b) => a.price - b.price)[0];
    const gap = ours ? round2(ours.price - theirs) : null;
    return {
      gap,
      row: {
        item: s.item, competitor: s.competitor, theirsBeforeTax: money(theirs),
        theirCondition: s.condition || 'not said', seen: s.seen,
        ...(Number(s.old) > 30 ? { stale: `${s.old} days old` } : {}),
        ...(ours
          ? {
            ours: `${money(ours.price)}, ${ours.condition || 'condition not set'} (${publicSku(ours.id)})`,
            result: gap > 0 ? `we are ${money(gap)} higher` : gap < 0 ? `we are ${money(-gap)} lower` : 'same price'
          }
          : { ours: 'none in stock' })
      }
    };
  }).sort((a, b) => (b.gap ?? -Infinity) - (a.gap ?? -Infinity));
  const matched = compared.filter((c) => c.gap != null);
  const higher = matched.filter((c) => c.gap > 0).length;
  return {
    headline: matched.length
      ? `Of ${plural(matched.length, 'recorded price')} we can compare, we are higher on ${higher}. ${compared[0].row.item} at ${compared[0].row.competitor}: ${compared[0].row.result}.`
      : `${plural(list.length, 'recorded price')}, none matching anything we have in stock.`,
    rows: compared.slice(0, MAX_ROWS).map((c) => c.row),
    sample: { records: list.length, comparable: matched.length },
    note: `${ONLY} Condition and warranty may differ, so check before matching.`
  };
}

async function planRecord(input) {
  const competitor = text(input.competitor).slice(0, 80);
  const item = text(input.item).slice(0, 160);
  const price = Number(input.price);
  if (competitor.length < 2) return no('Which store or seller?');
  if (item.length < 3) return no('Which appliance? A model number is best.');
  if (!Number.isFinite(price) || price <= 0 || price > 100000) return no('What was their price?');
  const today = torontoToday();
  const seen = text(input.seen_on) || today;
  const t = Date.parse(`${seen}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(seen) || !Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== seen || seen > today) {
    return no('When was it seen? Today or earlier, as year, month and day.');
  }
  const condition = text(input.condition).slice(0, 60) || null;
  const taxIn = input.tax_included === true;
  const line = `${competitor} had ${item}${condition ? ` (${condition})` : ''} at ${money(round2(price))} ${taxIn ? 'tax included' : 'before tax'}, seen ${seen}`;
  return {
    line,
    run: async (by) => {
      await ensureCompetitorSchema();
      await query(
        `INSERT INTO manager_competitor_prices (competitor, item, price, tax_included, condition, seen_on, note, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [competitor, item, round2(price), taxIn, condition, seen, text(input.note).slice(0, 400) || null, by]);
      return { competitor, item, price: round2(price) };
    }
  };
}

// ── The door ────────────────────────────────────────────────────────────────
const READS = {
  lead_ranking: leadRanking, call_coaching: callCoaching, lost_sales: lostSales, floor_price: floorPrice,
  win_back: winBack, resellers, competitor_price: competitorPrice
};

export async function readBackSELL(name, input = {}) {
  if (name !== 'sales_record') return name;
  const p = await planRecord(input || {});
  return p.error ? `nothing yet, because: ${p.error}` : `write down that ${p.line}`;
}

export async function runToolSELL(name, input = {}, ctx = {}, said = async () => {}) {
  const i = input || {};
  try {
    if (name === 'sales_insight') {
      const fn = READS[i.report];
      if (!fn) return no(`Which report? ${REPORTS.join(', ')}.`);
      if (i.report !== 'call_coaching' && !hasDb()) return no('There is no database here.');
      const out = await fn(i);
      return out.error ? out : { report: i.report, ...out };
    }
    if (name === 'sales_record') {
      if (!hasDb()) return no('There is no database here.');
      const p = await planRecord(i);
      if (p.error) return p;
      if (ctx.dry) return { ok: true, said: `would write down: ${p.line}` };
      const detail = await p.run(ctx.by || 'manager@bargainbay.ca');
      const line = `wrote down that ${p.line}`;
      await said(ctx.callId, ctx.dept, name, line, detail);
      return { ok: true, said: line };
    }
    return no('Unknown tool.');
  } catch (e) {
    return no(e?.message || 'That did not work.');
  }
}
