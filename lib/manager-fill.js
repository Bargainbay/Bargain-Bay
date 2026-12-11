// The gaps left after the third list of forty: most of it already existed, this is the rest.
//   fill_look  READ   who is idle, lateness patterns, wages against sales, leads waiting on somebody,
//                     quotes due a follow-up, odd prices, what to buy more or less of, supplier grades,
//                     tomorrow's unconfirmed stops, fuel with no receipt.
//   fill_do    WRITE  after a yes (owner): hand waiting leads to reps, text drivers for missing receipts.
//
// Rules that hold here:
//   · nothing here messages a customer or changes money or a price;
//   · a verdict needs enough records behind it, and says how many; too few reads as "not enough", never zero;
//   · a report that cannot read its source says so.
//
// Do NOT import manager-tools.js / manager-auto* from here.
import { query, hasDb } from './db';
import { torontoToday, money, round2, phoneKey } from './constants';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });

const REPORTS = ['idle_now', 'lateness', 'wages_vs_sales', 'waiting_leads', 'quote_followups', 'price_outliers', 'buy_or_stop',
  'supplier_grades', 'unconfirmed_tomorrow', 'missing_receipts', 'price_minimums', 'laundry_sets'];
const ACTIONS = ['hand_out_leads', 'ask_receipts'];

export const TOOLS_FILL = [
  { name: 'fill_look', description: 'Read only: who is clocked in with nothing assigned, who keeps starting late or forgets to clock out (with what to say), wages against sales day by day, leads nobody has taken or touched, open quotes due a day-2 or day-5 follow-up, units priced far from what the same model sold for, which models to buy more of or stop buying, each supplier graded, tomorrow\'s stops the customer has not confirmed, fuel bought with no receipt photo, and washers, dishwashers and electric stoves priced under the owner\'s minimum share of retail (price_minimums), and washer and dryer sets: how many are listed and any matching pair not listed yet (laundry_sets).',
    input_schema: S({ report: { type: 'string', enum: REPORTS } }, ['report']) },
  { name: 'fill_do', description: 'After a yes (owner): hand the waiting leads out between reps in turn, including ones a rep has not touched within an hour; or text the drivers who bought fuel with no receipt photo.',
    input_schema: S({ action: { type: 'string', enum: ACTIONS }, reps: { type: 'array', items: { type: 'string' }, description: 'hand_out_leads: rep names or emails. Needed.' } }, ['action']) }
];
export const NAMES_FILL = new Set(TOOLS_FILL.map((t) => t.name));
export const GATED_FILL = new Set(['fill_do']);

class Plain extends Error {}
const text = (v) => String(v ?? '').trim();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (rows, f, max = 12) => ({ rows: rows.slice(0, max).map(f), more: Math.max(0, rows.length - max) });
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const amount = (v) => { const n = Number(text(v).replace(/[^0-9.-]/g, '')); return /\d/.test(text(v)) && Number.isFinite(n) && n > 0 ? n : null; };
const median = (l) => { if (!l.length) return null; const s = [...l].sort((a, b) => a - b); const i = Math.floor(s.length / 2); return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const TZ = `AT TIME ZONE 'America/Toronto'`;

async function priceMinimums() {
  const { priceMinimumReport } = await import('./price-minimums');
  const r = await priceMinimumReport();
  const low = r.public;
  const line = (x) => `${x.name} (${x.sku}): ${money(x.price)}, minimum ${money(x.minimum)}`;
  return {
    headline: low.length || r.member.length
      ? `${plural(low.length, 'public price')} and ${plural(r.member.length, 'member price')} under your minimum, out of ${plural(r.checked, 'washer, dishwasher or electric stove', 'washers, dishwashers and electric stoves')} on sale.`
      : `All ${r.checked} washers, dishwashers and electric stoves on sale are at or above your minimum.`,
    ...list(low, line),
    memberRows: r.member.slice(0, 6).map(line),
    note: 'Washers, dishwashers and electric stoves: 80% of retail, 70% for members. Electric stoves over $2,000 retail: 70% and 60%. Dryers, fridges and gas stoves are regular pricing.'
  };
}

async function laundrySets() {
  const { makeLaundrySets } = await import('./laundry-sets');
  const r = await makeLaundrySets({ dry: true });
  return {
    headline: `${plural(r.listed, 'washer and dryer set is', 'washer and dryer sets are')} listed.${r.made.length ? ` ${plural(r.made.length, 'more matching pair goes', 'more matching pairs go')} up at the next stock sync.` : ''}${r.waiting.length ? ` ${plural(r.waiting.length, 'matching pair is', 'matching pairs are')} held back.` : ''}`,
    rows: [...r.made.map((x) => `${x.title} (${x.models}): ${money(x.price)}`), ...r.waiting.map((x) => `${x.title} (${x.models}) held: ${x.why}`)].slice(0, 12)
  };
}

// ── The team ────────────────────────────────────────────────────────────────
async function idleNow() {
  const today = torontoToday();
  const { rows: staff } = await query(
    `SELECT e.name, lower(e.email) AS email,
            (SELECT count(*)::int FROM manager_tasks t WHERE t.status = 'open' AND (lower(t.owner_email) = lower(e.email) OR lower(t.owner_name) = lower(e.name))) AS tasks
       FROM staff_shifts s JOIN employees e ON e.id = s.employee_id
      WHERE s.ended_at IS NULL AND s.started_at > now() - interval '16 hours' ORDER BY e.name`);
  const { rows: drivers } = await query(
    `SELECT COALESCE(u.name, u.email) AS name,
            (SELECT count(*)::int FROM jobs j WHERE (j.driver_id = u.id OR j.driver2_id = u.id) AND j.job_date = $1::date
               AND j.status NOT IN ('done','failed','cancelled')) AS stops
       FROM driver_shifts s JOIN users u ON u.id = s.user_id
      WHERE s.ended_at IS NULL AND s.started_at > now() - interval '16 hours' ORDER BY 1`, [today]);
  const idle = [
    ...staff.filter((s) => !s.tasks).map((s) => `${s.name}: clocked in, no task assigned`),
    ...drivers.filter((d) => !d.stops).map((d) => `${d.name}: on shift, no stops left today`)
  ];
  const on = staff.length + drivers.length;
  return {
    headline: !on ? 'Nobody is clocked in right now.' : idle.length ? `${idle.length} of ${on} on the clock ${idle.length === 1 ? 'has' : 'have'} nothing assigned.` : `All ${on} on the clock have something assigned.`,
    ...list(idle, (x) => x), note: 'No task here does not prove they are idle, only that nothing is written down. Say who gets what and I will assign it.'
  };
}

async function lateness() {
  const { rows } = await query(
    `SELECT e.name, (EXTRACT(HOUR FROM s.started_at ${TZ}) * 60 + EXTRACT(MINUTE FROM s.started_at ${TZ}))::int AS start_min,
            (s.ended_at IS NULL AND s.started_at < now() - interval '16 hours') AS never_out,
            (s.ended_at IS NOT NULL AND s.ended_at - s.started_at > interval '16 hours') AS too_long
       FROM staff_shifts s JOIN employees e ON e.id = s.employee_id
      WHERE s.started_at > now() - interval '30 days'`);
  const by = new Map();
  for (const r of rows) { if (!by.has(r.name)) by.set(r.name, []); by.get(r.name).push(r); }
  const flagged = [];
  for (const [name, shifts] of by) {
    const usual = shifts.length >= 5 ? median(shifts.map((s) => s.start_min)) : null;
    const late = usual == null ? 0 : shifts.filter((s) => s.start_min > usual + 30).length;
    const missed = shifts.filter((s) => s.never_out || s.too_long).length;
    if (late < 3 && missed < 2) continue;
    const bits = [];
    if (late >= 3) bits.push(`started more than half an hour after their usual time ${late} times`);
    if (missed >= 2) bits.push(`did not clock out properly ${missed} times`);
    const first = name.split(/\s+/)[0];
    flagged.push({ n: late + missed, line: `${name}: ${bits.join(' and ')} in ${shifts.length} shifts. To say: "${first}, over the last month you ${bits.join(' and ')}. Is something getting in the way? I need that fixed from this week."` });
  }
  flagged.sort((a, b) => b.n - a.n);
  return {
    headline: flagged.length ? `${plural(flagged.length, 'person', 'people')} with a pattern worth a talk, over 30 days.` : 'Nobody shows a lateness or clock-out pattern in the last 30 days.',
    ...list(flagged, (f) => f.line, 6), note: 'Usual time is their own typical start, not a schedule, so a changed shift can look late. Check before you raise it.'
  };
}

async function wagesVsSales() {
  const { dailyPnl } = await import('./daily-pnl');
  const to = addDays(torontoToday(), -1);
  const r = await dailyPnl({ from: addDays(to, -13), to });
  const days = (r.rows || []).map((d) => {
    const wages = round2((d.staffWages || 0) + (d.deliveryParts?.driverPay || 0) + (d.deliveryParts?.driverHours || 0));
    return { day: d.day, wages, income: d.income || 0 };
  }).filter((d) => d.wages > 0 || d.income > 0);
  if (!days.length) return { headline: 'There are no wages or sales recorded in the last 14 days.', rows: [] };
  const wages = round2(days.reduce((a, d) => a + d.wages, 0));
  const income = round2(days.reduce((a, d) => a + d.income, 0));
  const heavy = days.filter((d) => d.wages > 0 && d.wages > d.income * 0.5);
  return {
    headline: `Last 14 days: ${money(wages)} in wages against ${money(income)} made on goods and delivery${income > 0 ? `, so wages took ${Math.round(100 * wages / income)} cents of each dollar` : ''}. ${heavy.length ? `On ${plural(heavy.length, 'day')} wages took more than half.` : 'No day had wages over half.'}`,
    ...list(heavy, (d) => `${d.day}: ${money(d.wages)} wages, ${money(d.income)} made`),
    note: 'Made means profit on goods plus delivery income, not sales totals. Shifts still open are not counted.'
  };
}

// ── Leads and quotes ────────────────────────────────────────────────────────
const OPEN_STAGES = `('new','contacted','conversation','meeting','proposal')`;
async function leadsWaiting() {
  const { rows } = await query(
    `SELECT id, COALESCE(contact_name, company, phone, email, 'a lead') AS who, owner_email,
            (EXTRACT(EPOCH FROM now() - COALESCE(assigned_at, created_at)) / 3600)::int AS hours
       FROM leads
      WHERE stage IN ${OPEN_STAGES} AND first_touch_at IS NULL AND created_at > now() - interval '7 days'
        AND (owner_email IS NULL OR assigned_at < now() - interval '1 hour')
      ORDER BY created_at LIMIT 100`);
  return rows;
}
async function waitingLeadsReport() {
  const rows = await leadsWaiting();
  const nobody = rows.filter((r) => !r.owner_email).length;
  return {
    headline: rows.length ? `${plural(rows.length, 'lead')} from this week untouched: ${nobody} with nobody, ${rows.length - nobody} given to a rep more than an hour ago.` : 'Every lead from this week has been taken and touched.',
    ...list(rows, (r) => `${r.who}: ${r.owner_email ? `with ${r.owner_email.split('@')[0]}` : 'nobody'}, ${r.hours} hours`),
    note: 'Say which reps and I will hand them out in turn.'
  };
}

async function quoteFollowups() {
  const { rows } = await query(
    `SELECT q.number, q.name, q.email, q.total::float AS total, ($1::date - (q.created_at ${TZ})::date)::int AS days
       FROM quotes q
      WHERE q.status = 'open' AND (q.expires_at IS NULL OR q.expires_at >= $1::date)
        AND (q.created_at ${TZ})::date BETWEEN $1::date - 14 AND $1::date - 2
        AND NOT EXISTS (SELECT 1 FROM customers c JOIN customer_activity a ON a.customer_id = c.id
             WHERE lower(c.email) = lower(q.email) AND a.kind <> 'system'
               AND a.at > q.created_at + CASE WHEN ($1::date - (q.created_at ${TZ})::date) >= 5 THEN interval '4 days' ELSE interval '1 day' END)
      ORDER BY q.total DESC NULLS LAST`, [torontoToday()]);
  const second = rows.filter((r) => r.days >= 5);
  return {
    headline: rows.length ? `${plural(rows.length, 'quote')} due a follow-up: ${rows.length - second.length} for the day-2 call, ${second.length} for the day-5 call.` : 'No open quote is waiting on a follow-up.',
    ...list(rows, (r) => `${r.number} ${r.name || r.email || ''}: ${money(r.total)}, ${r.days} days, ${r.days >= 5 ? 'second' : 'first'} follow-up`),
    note: 'These are for a person to ring or write. I send the customer nothing from here.'
  };
}

// ── Stock and suppliers ─────────────────────────────────────────────────────
async function trackerUnits() {
  const { sheetsConfigured, readTrackerRows } = await import('./sheets');
  if (!sheetsConfigured()) throw new Plain('I cannot read the tracker from here.');
  const rows = await readTrackerRows();
  if (!rows.length) throw new Plain('The tracker came back empty.');
  return rows.map((r) => {
    const status = text(r.status);
    const state = /return/i.test(status) ? 'returned' : /salvage|scrap|parts only/i.test(status) ? 'scrap' : /^sold/i.test(status) ? 'sold' : 'unsold';
    const got = Date.parse(r.dateReceived);
    const gone = Date.parse(r.dateSold);
    return {
      sku: r.sku, make: text(r.make), model: text(r.model), vendor: text(r.vendor), state,
      cost: amount(r.totalCost) ?? amount(r.cost), parts: amount(r.partsCost) || 0,
      price: amount(r.price), sold: state === 'sold' ? amount(r.soldPrice) : null,
      daysToSell: state === 'sold' && Number.isFinite(got) && Number.isFinite(gone) && gone >= got ? Math.round((gone - got) / 86400_000) : null,
      age: state === 'unsold' && Number.isFinite(got) ? Math.floor((Date.now() - got) / 86400_000) : null
    };
  });
}

function byModel(units) {
  const m = new Map();
  for (const u of units) {
    const k = fold(u.model);
    if (k.length < 4) continue;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(u);
  }
  return m;
}

async function priceOutliers() {
  const units = await trackerUnits();
  const { rows: live } = await query('SELECT sku, price::float AS price FROM products WHERE active = true AND price > 0');
  const price = new Map(live.map((p) => [p.sku.toLowerCase(), p.price]));
  const models = byModel(units);
  const out = [];
  let compared = 0;
  for (const group of models.values()) {
    const sales = group.filter((u) => u.sold).map((u) => u.sold);
    if (sales.length < 2) continue;
    const typical = median(sales);
    for (const u of group) {
      const p = u.state === 'unsold' ? price.get(u.sku.toLowerCase()) : null;
      if (!p) continue;
      compared++;
      const gap = (p - typical) / typical;
      if (Math.abs(gap) >= 0.25) out.push({ u, p, typical, gap, n: sales.length });
    }
  }
  out.sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap));
  return {
    headline: out.length ? `${plural(out.length, 'unit')} priced a quarter or more away from what the same model sold for.` : `Nothing stands out among the ${compared} units I could compare.`,
    ...list(out, (x) => `${x.u.sku} ${x.u.make} ${x.u.model}: listed ${money(x.p)}, sold around ${money(round2(x.typical))} (${x.n} sales), ${Math.round(Math.abs(x.gap) * 100)}% ${x.gap > 0 ? 'above' : 'below'}`),
    note: 'Only models sold at least twice can be compared. Condition can explain a gap.'
  };
}

async function buyOrStop() {
  const models = byModel(await trackerUnits());
  const more = [];
  const stop = [];
  for (const g of models.values()) {
    const name = `${g[0].make} ${g[0].model}`;
    const sold = g.filter((u) => u.state === 'sold');
    const days = sold.map((u) => u.daysToSell).filter((d) => d != null);
    const margins = sold.filter((u) => u.sold && u.cost).map((u) => (u.sold - u.cost) / u.sold);
    const d = median(days);
    const mg = median(margins);
    const stuck = g.filter((u) => u.age != null && u.age >= 60).length;
    const scrapped = g.filter((u) => u.state === 'scrap').length;
    if (sold.length >= 3 && days.length >= 3 && d <= 21 && margins.length >= 3 && mg >= 0.25) more.push({ n: sold.length, line: `Buy more: ${name}, ${sold.length} sold, usually in ${Math.round(d)} days at ${Math.round(mg * 100)}% margin` });
    else if (stuck >= 2 || scrapped >= 2 || (margins.length >= 3 && mg < 0.1)) {
      const why = [stuck >= 2 && `${stuck} sitting 60 days or more`, scrapped >= 2 && `${scrapped} scrapped`, margins.length >= 3 && mg < 0.1 && `only ${Math.round(mg * 100)}% margin`].filter(Boolean).join(', ');
      stop.push({ n: stuck + scrapped, line: `Stop buying: ${name}, ${why}` });
    }
  }
  more.sort((a, b) => b.n - a.n);
  stop.sort((a, b) => b.n - a.n);
  return {
    headline: `${plural(more.length, 'model')} worth buying more of, ${stop.length} to stop buying.`,
    rows: [...more.slice(0, 6), ...stop.slice(0, 6)].map((x) => x.line), more: Math.max(0, more.length - 6) + Math.max(0, stop.length - 6),
    note: 'Margin is sale price less the tracker cost including parts. Delivery and wages are not taken off.'
  };
}

async function supplierGrades() {
  const by = new Map();
  for (const u of await trackerUnits()) {
    const k = fold(u.vendor);
    if (!k) continue;
    if (!by.has(k)) by.set(k, { name: u.vendor, units: [] });
    by.get(k).units.push(u);
  }
  const graded = [...by.values()].filter((s) => s.units.length >= 5).map((s) => {
    const n = s.units.length;
    const sold = s.units.filter((u) => u.state === 'sold');
    const bad = s.units.filter((u) => u.state === 'scrap' || u.state === 'returned').length / n;
    const repair = s.units.reduce((a, u) => a + u.parts, 0) / n;
    const days = median(sold.map((u) => u.daysToSell).filter((d) => d != null));
    const margins = sold.filter((u) => u.sold && u.cost).map((u) => (u.sold - u.cost) / u.sold);
    const mg = median(margins);
    const points = (bad <= 0.05 ? 1 : 0) + (days != null && days <= 30 ? 1 : 0) + (mg != null && mg >= 0.25 ? 1 : 0);
    const grade = days == null || mg == null ? 'not enough sales to grade' : ['D', 'C', 'B', 'A'][points];
    return { n, line: `${s.name}: ${grade}. ${n} units, ${sold.length} sold, ${Math.round(bad * 100)}% scrapped or returned, ${money(round2(repair))} parts a unit${days != null ? `, ${Math.round(days)} days to sell` : ''}${mg != null ? `, ${Math.round(mg * 100)}% margin` : ''}` };
  }).sort((a, b) => b.n - a.n);
  return {
    headline: graded.length ? `${plural(graded.length, 'supplier')} with five units or more, biggest first.` : 'No supplier has five units on the tracker, so none can be graded.',
    ...list(graded, (g) => g.line, 8), note: 'One point each for few failures, selling within 30 days, and a quarter margin or better. Parts cost is only what somebody recorded.'
  };
}

// ── Delivery and paperwork ──────────────────────────────────────────────────
async function unconfirmedTomorrow() {
  const { ensureFloorMoreSchema } = await import('./manager-more-floor');
  await ensureFloorMoreSchema();
  const day = addDays(torontoToday(), 1);
  const { rows } = await query(
    `SELECT j.job_number, j.customer_name AS name, j.phone, c.job_id IS NOT NULL AS confirmed
       FROM jobs j LEFT JOIN manager_stop_confirms c ON c.job_id = j.id AND c.job_date = j.job_date
      WHERE j.job_date = $1::date AND j.status NOT IN ('done','failed','cancelled') ORDER BY j.window_start NULLS LAST, j.job_number`, [day]);
  const open = rows.filter((r) => !r.confirmed);
  return {
    headline: !rows.length ? 'Nothing is booked for tomorrow.' : open.length ? `${open.length} of ${rows.length} stops tomorrow ${open.length === 1 ? 'has' : 'have'} not confirmed.` : `All ${rows.length} stops tomorrow are confirmed.`,
    ...list(open, (r) => `${r.job_number} ${r.name || ''}${r.phone ? `, ${r.phone}` : ', no phone'}`),
    note: 'Confirmed means somebody told me. A text reply I have not been told about still shows here.'
  };
}

async function receiptRows() {
  const { rows } = await query(
    `SELECT x.id, x.expense_date::text AS day, x.amount::float AS amount, x.driver_id, u.name, u.phone
       FROM dispatch_expenses x JOIN users u ON u.id = x.driver_id
      WHERE x.kind = 'gas' AND x.receipt_path IS NULL AND x.receipt_url IS NULL AND x.expense_date >= $1::date
      ORDER BY u.name, x.expense_date`, [addDays(torontoToday(), -14)]);
  return rows;
}
async function missingReceipts() {
  const rows = await receiptRows();
  return {
    headline: rows.length ? `${plural(rows.length, 'fuel purchase')} in the last 14 days with no receipt photo, ${money(round2(rows.reduce((a, r) => a + r.amount, 0)))} in all.` : 'Every fuel purchase a driver made in the last 14 days has its receipt.',
    ...list(rows, (r) => `${r.name || 'A driver'}: ${money(r.amount)} on ${r.day}`), note: 'Say the word and I will text each of them once.'
  };
}

const READ = { laundry_sets: laundrySets, price_minimums: priceMinimums, idle_now: idleNow, lateness, wages_vs_sales: wagesVsSales, waiting_leads: waitingLeadsReport, quote_followups: quoteFollowups,
  price_outliers: priceOutliers, buy_or_stop: buyOrStop, supplier_grades: supplierGrades, unconfirmed_tomorrow: unconfirmedTomorrow, missing_receipts: missingReceipts };

// ── Actions ─────────────────────────────────────────────────────────────────
async function planHandOut(input) {
  const asked = (Array.isArray(input.reps) ? input.reps : []).map(text).filter(Boolean);
  if (!asked.length) throw new Plain('Which reps should get them?');
  const reps = [];
  for (const a of asked) {
    const { rows } = await query(
      `SELECT lower(email) AS email, name FROM users
        WHERE COALESCE(is_driver, false) = false AND (lower(email) = lower($1) OR lower(COALESCE(name,'')) LIKE lower($1) || '%')
          AND (lower(email) IN (SELECT lower(owner_email) FROM leads WHERE owner_email IS NOT NULL)
               OR lower(email) IN (SELECT lower(email) FROM staff_access WHERE revoked_at IS NULL))`, [a]);
    if (rows.length !== 1) throw new Plain(rows.length ? `Which ${a}: ${rows.map((r) => r.email).join(', ')}?` : `I do not have a rep called ${a}.`);
    if (!reps.some((r) => r.email === rows[0].email)) reps.push(rows[0]);
  }
  const waiting = await leadsWaiting();
  if (!waiting.length) throw new Plain('No lead is waiting to be handed out.');
  const moves = [];
  let i = 0;
  for (const lead of waiting.slice(0, 30)) {
    const others = reps.filter((r) => r.email !== text(lead.owner_email).toLowerCase());
    if (!others.length) continue;
    moves.push({ lead, to: others[i++ % others.length] });
  }
  if (!moves.length) throw new Plain('Those leads are already with that rep. Name somebody else too.');
  const tally = reps.map((r) => `${moves.filter((m) => m.to.email === r.email).length} to ${r.name || r.email}`).join(', ');
  return {
    verb: `hand out ${plural(moves.length, 'lead')}: ${tally}`,
    run: async () => {
      const { assignLead } = await import('./leads');
      for (const m of moves) await assignLead(m.lead.id, m.to.email, 'manager@bargainbay.ca');
      return { line: `${plural(moves.length, 'lead')} handed out: ${tally}`, detail: { leads: moves.map((m) => m.lead.id) } };
    }
  };
}

async function planAskReceipts() {
  const rows = await receiptRows();
  if (!rows.length) throw new Plain('No fuel purchase is missing a receipt.');
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.driver_id)) by.set(r.driver_id, { name: r.name, key: phoneKey(r.phone), items: [] });
    by.get(r.driver_id).items.push(r);
  }
  const people = [...by.values()].filter((p) => p.key);
  if (!people.length) throw new Plain('None of them has a phone number on file.');
  const body = (p) => `Hi ${text(p.name).split(/\s+/)[0] || 'there'}, Bargain Bay manager here. I am missing the receipt photo for fuel on ${p.items.map((i) => `${i.day} (${money(i.amount)})`).slice(0, 4).join(', ')}. Please send it to the office.`;
  return {
    verb: `text ${people.map((p) => p.name).join(', ')} asking for ${people.length === 1 ? 'the missing receipt' : 'their missing receipts'}`,
    run: async () => {
      const { sendSms } = await import('./sms');
      const sent = [];
      for (const p of people) {
        const r = await sendSms({ to: p.key, body: body(p) }).catch(() => ({ ok: false }));
        if (r?.ok) sent.push(p.name);
      }
      if (!sent.length) throw new Plain('None of the texts went.');
      return { line: `Texted ${sent.join(', ')} for receipts${sent.length < people.length ? `; ${people.length - sent.length} did not go` : ''}`, detail: {} };
    }
  };
}

const PLAN = { hand_out_leads: planHandOut, ask_receipts: planAskReceipts };

// ── Doors ───────────────────────────────────────────────────────────────────
const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('fill failed', e?.message || e);
  return { error: `I could not do that (${e?.message || 'unknown error'}).` };
};

async function plan(input, ctx) {
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  if (ctx.caller !== 'Owner') throw new Plain('Only the owner, on his own line, can do that.');
  const p = Object.hasOwn(PLAN, input.action) ? PLAN[input.action] : null;
  if (!p) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  return p(input);
}

export async function precheckFILL(name, input = {}, ctx = {}) {
  if (!GATED_FILL.has(name)) return null;
  try { await plan(input, ctx); return null; } catch (e) { return failed(e); }
}

export async function readBackFILL(name, input = {}, ctx = {}) {
  if (!GATED_FILL.has(name)) return name;
  try { return (await plan(input, { caller: 'Owner', ...ctx })).verb; }
  catch (e) { return `nothing yet, because: ${failed(e).error}`; }
}

export async function runToolFILL(name, input = {}, ctx = {}, said = async () => {}) {
  try {
    if (name === 'fill_look') {
      const r = Object.hasOwn(READ, input.report) ? READ[input.report] : null;
      if (!r) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      if (!hasDb()) return { error: 'I cannot reach the records right now.' };
      return { report: input.report, ...(await r()) };
    }
    if (GATED_FILL.has(name)) {
      const p = await plan(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${p.verb}` };
      const r = await p.run();
      await said(ctx.callId, ctx.dept, name, r.line, r.detail);
      return { ok: true, said: r.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}
