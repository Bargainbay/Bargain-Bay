// What the delivery side of the business actually makes.
//
// Dispatch already knew both halves of a job's money — `charge_amount` is what
// the client is billed, `pay_amount` is what the person who ran the stop is
// owed — but nothing ever put them next to each other, and the third number was
// missing entirely: fuel. A day of deliveries that grossed $900, paid out $400
// and burned $120 of diesel is a different business from one that grossed $900
// and burned $40, and until now there was no screen that could tell them apart.
//
// Three rules this file follows:
//
//  1. Revenue is what the CLIENT pays, whoever the client is. For an RS
//     Solutions job that is `charge_amount`, typed in by the office. For a
//     Bargain Bay delivery it is the delivery fee on the order — Bargain Bay is
//     just another client whose paperwork happens to live in the same database.
//     A charge typed onto a Bargain Bay job overrides the fee: explicit beats
//     inferred, always.
//  2. Nothing is invented. A stop with no charge and no fee counts as revenue
//     zero AND is reported as unpriced, because a total that quietly assumes
//     zero is worse than one that says what it doesn't know.
//  3. Only FINISHED work counts — done or failed. A stop still on the board
//     isn't money yet; a stop that couldn't be completed earns nothing and is
//     still counted, because it cost the same driver and the same fuel.
import { hasDb, query } from './db';
import { round2, TZ, MAX_SHIFT_HOURS } from './constants';
import { ensureJobSchema, torontoToday } from './jobs';
import { ensureShiftSchema } from './shifts';

let _schema = null;
export function ensureExpenseSchema() {
  if (!hasDb()) return Promise.resolve();
  if (!_schema) {
    _schema = query(`
      -- Money the day cost that isn't attached to any one stop. Gas, overwhelmingly:
      -- a tank goes into a van, not into a delivery, and splitting it across the
      -- stops would be a guess dressed up as a figure. It is dated, not
      -- timestamped, because that is how a receipt works and how the office will
      -- enter it — often days later, out of the glovebox.
      CREATE TABLE IF NOT EXISTS dispatch_expenses (
        id serial PRIMARY KEY,
        expense_date date NOT NULL,
        kind text NOT NULL DEFAULT 'gas',
        amount numeric(10,2) NOT NULL,
        driver_id int,
        note text,
        created_by text, created_by_name text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_dispatch_expenses_date ON dispatch_expenses(expense_date);
    `).catch((e) => { _schema = null; throw e; });
  }
  return _schema;
}

export const EXPENSE_KINDS = {
  gas: 'Gas',
  // The carrier's fortnightly invoice for the 20ft box truck — the truck AND
  // its diesel in one bill. It is its own kind because it is the thing that
  // makes a carrier truck's fills non-costing: the money is here, once.
  carrier: 'Carrier bill (truck + fuel)',
  tolls: 'Tolls / 407',
  parking: 'Parking',
  maintenance: 'Van / maintenance',
  rental: 'Truck rental',
  helper: 'Helper (cash)',
  other: 'Other'
};

const asDate = (v, label = 'date') => {
  const s = String(v || '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`Give the ${label} as YYYY-MM-DD.`);
  return s;
};
const clean = (v, max = 300) => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, max) : null;
};

// ── Expenses ─────────────────────────────────────────────────────────────────

export async function addExpense({ date, kind = 'gas', amount, driverId, note } = {}, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureExpenseSchema();
  const day = asDate(date) || torontoToday();
  const k = EXPENSE_KINDS[kind] ? kind : 'other';
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('Enter what it cost, as a dollar amount.');
  const { rows } = await query(
    `INSERT INTO dispatch_expenses (expense_date, kind, amount, driver_id, note, created_by, created_by_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id, expense_date, kind, amount, driver_id, note`,
    [day, k, round2(amt), driverId ? Number(driverId) : null, clean(note),
     by?.email || null, by?.name || null]
  );
  return shapeExpense(rows[0]);
}

export async function deleteExpense(id) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureExpenseSchema();
  const { rowCount } = await query('DELETE FROM dispatch_expenses WHERE id = $1', [Number(id)]);
  if (!rowCount) throw new Error('That entry is already gone.');
  return { deleted: true };
}

function shapeExpense(r) {
  return {
    id: r.id,
    date: r.expense_date ? r.expense_date.toISOString().slice(0, 10) : null,
    kind: r.kind, kindLabel: EXPENSE_KINDS[r.kind] || 'Other',
    amount: Number(r.amount) || 0,
    driverId: r.driver_id || null,
    driverName: r.driver_name || null,
    note: r.note || null,
    byName: r.created_by_name || null,
    // What a driver adds at the pump. The office reviews these rather than
    // re-typing them, which is the whole reason the driver enters them.
    litres: r.litres == null ? null : Number(r.litres),
    odometerKm: r.odometer_km == null ? null : Number(r.odometer_km),
    vehicleId: r.vehicle_id || null,
    vehicleName: r.vehicle_name || null,
    hasReceipt: !!r.receipt_path
  };
}

export async function listExpenses({ from, to } = {}) {
  if (!hasDb()) return [];
  await ensureExpenseSchema();
  const start = asDate(from, 'start date') || torontoToday();
  const end = asDate(to, 'end date') || start;
  const { rows } = await query(
    `SELECT e.*, COALESCE(u.name, u.email) AS driver_name, v.name AS vehicle_name
       FROM dispatch_expenses e
       LEFT JOIN users u ON u.id = e.driver_id
       LEFT JOIN vehicles v ON v.id = e.vehicle_id
      WHERE e.expense_date BETWEEN $1::date AND $2::date
      ORDER BY e.expense_date DESC, e.id DESC`,
    [start, end]
  );
  return rows.map(shapeExpense);
}

// ── What a stop earned ───────────────────────────────────────────────────────
// The delivery fee is NOT stored on an order — it is what is left of the total
// once the goods, the promo discount and the tax are accounted for. That is the
// same derivation the order editor uses, and the discount term is why: leave it
// out and every order with a coupon on it reports a fee short by the discount.
//
// A stop that COULDN'T be completed earns nothing and is still counted, because
// it cost a driver's time and a tank's worth of the day either way. Leaving
// failed stops out entirely was the tidier query and the wrong number: a week
// with four failures would have reported a margin it never made.
//
// **An invoice-bridged order has no such remainder** — its delivery is a line
// INSIDE the subtotal, so the arithmetic above comes out at exactly 0 and every
// Bargain Bay delivery on 2026-10-16 read as unpriced (BB-1325's $50 "Delivery"
// line was sitting on the order the whole time). When the remainder is nothing,
// the order's own Delivery service line(s) ARE the fee. An order with neither
// stays unpriced: nobody charged, and a made-up fee would hide that.
const ORDER_FEE = `
  CASE WHEN j.order_id IS NOT NULL
       THEN COALESCE(
              NULLIF(GREATEST(0, o.total - o.subtotal + COALESCE(o.discount, 0) - COALESCE(o.hst, 0)), 0),
              (SELECT NULLIF(SUM(oi.price), 0) FROM order_items oi
                WHERE oi.order_id = j.order_id AND oi.kind = 'service' AND oi.price > 0
                  AND oi.title ~* '^[[:space:]]*delivery'),
              0)
  END`;
// Service calls and pickups (owner, 2026-10-26): in-house ones are $0 income; an external one counts only
// when a charge is typed on it. The order's delivery fee never applies to them, and one with no charge is
// not "unpriced" - there is nothing to chase. They still cost the driver's time on the cost side.
const NO_INCOME_TYPES = `('service_call','pickup')`;
// An order's delivery fee is earned once. A partial delivery leaves two finished stops on
// one order, and only the first may carry the fee.
const LATER_STOP = `(j.order_id IS NOT NULL AND EXISTS (SELECT 1 FROM jobs j0
    WHERE j0.order_id = j.order_id AND j0.id < j.id AND j0.status = 'done' AND j0.type NOT IN ${NO_INCOME_TYPES}))`;
const JOB_REVENUE = `
  CASE WHEN j.status = 'done'
       THEN CASE WHEN j.type IN ${NO_INCOME_TYPES} THEN COALESCE(j.charge_amount, 0)
                 ELSE COALESCE(j.charge_amount, CASE WHEN ${LATER_STOP} THEN 0 ELSE ${ORDER_FEE} END, 0) END
       ELSE 0 END`;
// A stop is priced if somebody typed a charge, or if its order really did carry
// a delivery fee. **A fee of zero is not a price**, it is the arithmetic finding
// nothing — and on this database that is the common case: an invoice-bridged
// Bargain Bay order carries its delivery as a LINE INSIDE the subtotal, so
// `total − subtotal − hst` comes out at exactly 0. Counting that as "known" made
// every Bargain Bay delivery report revenue 0 with nothing flagged, which is the
// precise failure this file's second rule exists to prevent.
const REVENUE_KNOWN = `(j.type IN ${NO_INCOME_TYPES} OR j.charge_amount IS NOT NULL OR ${LATER_STOP} OR COALESCE(${ORDER_FEE}, 0) > 0)`;
// Only a completed stop can be "missing" a price — a failed one has nothing to
// charge by definition, and flagging it would send the office looking for a
// number that doesn't exist.
const REVENUE_MISSING = `(j.status = 'done' AND j.type <> 'return_to_base' AND NOT ${REVENUE_KNOWN})`;
// Parking the van is not a delivery. It is on the board so the Done tap gives
// us a finish time, and it must not become a stop that "nobody charged for".
const IS_WORK = `j.type <> 'return_to_base'`;
const COUNTED = `j.status IN ('done','failed') AND ${IS_WORK}`;
// Only a duration that makes sense is summed. Live data had a stop clocked in at
// 20:28 and out at 17:30 — three hours of NEGATIVE time, enough on its own to
// drag the day's total hours below zero. A clock that runs backwards is a wrong
// number to be corrected (the Times tab flags it), never one to add up.
const HOURS = `EXTRACT(EPOCH FROM (j.time_out - j.time_in)) / 3600.0`;
const SANE = `j.time_in IS NOT NULL AND j.time_out IS NOT NULL AND j.time_out > j.time_in`;

// `shf` buckets a SHIFT by the Toronto day it started. A shift is a timestamptz,
// not a date, and a driver clocking on at 8pm must land on that evening's day
// and not on the UTC tomorrow it technically already is.
const SHIFT_DAY = `(s.started_at AT TIME ZONE 'America/Toronto')::date`;
const GROUPS = {
  day:   { sql: 'j.job_date', exp: 'e.expense_date', shf: SHIFT_DAY },
  week:  { sql: `date_trunc('week',  j.job_date)::date`, exp: `date_trunc('week',  e.expense_date)::date`,
           shf: `date_trunc('week',  ${SHIFT_DAY})::date` },
  month: { sql: `date_trunc('month', j.job_date)::date`, exp: `date_trunc('month', e.expense_date)::date`,
           shf: `date_trunc('month', ${SHIFT_DAY})::date` }
};

// What a shift is allowed to be worth paying for.
//
// A shift is only priceable if somebody clocked OFF it and the result is a
// believable day. Neither half is pedantry: over one fortnight this database
// holds a 191-hour shift and an 83-hour one — a driver who forgot the Done tap,
// not a driver who was working. Charging Ruban's $25/h against 191 hours
// invents $4,775 of cost, and the owner would be reading it as fact.
//
// The ceiling is MAX_SHIFT_HOURS (lib/constants.js), not 14. It was 14, and
// that refused real days: Ruban and Kowsi genuinely run past 14 hours on long
// drives (owner, 2026-09-14), so a properly clocked-off 12 September went
// uncosted and Crew came out short.
//
// So an unclosed or implausible shift is LEFT OUT and COUNTED, never estimated.
// The report says how many it dropped. That is the same rule mileageReport
// already follows for L/100km: name what is missing rather than invent it.
const SHIFT_PRICEABLE = `s.ended_at IS NOT NULL
  AND s.ended_at > s.started_at
  AND EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) <= ${MAX_SHIFT_HOURS} * 3600`;

// Same test, but a shift still open is treated as ended at $3 (the report's "as of" moment).
// $3 is NULL for every ordinary report, so nothing changes unless a caller asks.
const SHIFT_ASOF = SHIFT_PRICEABLE.replaceAll('s.ended_at', 'COALESCE(s.ended_at, $3::timestamptz)');

// Anchored at noon and rendered in Toronto: this runs on the server, where the
// clock is UTC, and every date it prints is a date somebody in Ontario will
// compare against their own calendar.
function bucketLabel(key, group) {
  const at = (iso) => new Date(`${iso}T12:00:00Z`);
  const fmt = (d, opts) => d.toLocaleDateString('en-CA', { timeZone: TZ, ...opts });
  if (group === 'month') return fmt(at(key), { month: 'long', year: 'numeric' });
  if (group === 'week') {
    const end = new Date(at(key).getTime() + 6 * 86400000);
    const short = { month: 'short', day: 'numeric' };
    return `${fmt(at(key), short)} – ${fmt(end, short)}`;
  }
  return fmt(at(key), { weekday: 'short', month: 'short', day: 'numeric' });
}

// Daily, weekly or monthly: what the deliveries brought in, what they cost, and
// what was left. One row per period, plus the stops behind them so a number that
// looks wrong can be chased back to the job that made it.
export async function profitReport({ from, to, group = 'day', asOf = null } = {}) {
  const g = GROUPS[group] ? group : 'day';
  const empty = { from, to, group: g, buckets: [], totals: {}, drivers: [], expenses: [], lines: [] };
  if (!hasDb()) return empty;
  await ensureJobSchema();
  await ensureExpenseSchema();
  // The labour and truck figures read driver_shifts, vehicles.day_rate and
  // users.hourly_rate, so the columns have to exist before the query runs.
  await ensureShiftSchema();
  const start = asDate(from, 'start date') || torontoToday();
  const end = asDate(to, 'end date') || start;

  const [work, spend, byDriver, lines, expenses, labour, trucks, kmRows] = await Promise.all([
    query(
      `SELECT ${GROUPS[g].sql} AS bucket,
              COUNT(*) FILTER (WHERE j.status = 'done')::int          AS jobs,
              COUNT(*) FILTER (WHERE j.status = 'failed')::int        AS failed,
              COUNT(*) FILTER (WHERE ${REVENUE_MISSING})::int         AS unpriced_revenue,
              COUNT(*) FILTER (WHERE j.pay_amount IS NULL)::int       AS unpriced_pay,
              COALESCE(SUM(${JOB_REVENUE}), 0)                        AS revenue,
              COALESCE(SUM(j.pay_amount), 0)                          AS driver_pay,
              COALESCE(SUM(${HOURS}) FILTER (WHERE ${SANE}), 0) AS hours
         FROM jobs j
         LEFT JOIN orders o ON o.id = j.order_id
        WHERE ${COUNTED} AND j.job_date BETWEEN $1::date AND $2::date
        GROUP BY 1`,
      [start, end]
    ),
    query(
      // **The double-count this guard exists to prevent.** The 20ft box truck
      // comes from a carrier who bills fortnightly for the truck and its diesel
      // together. A driver still logs the fills — that is how we know the
      // litres and therefore the mileage — but the money is already in the
      // carrier's invoice, so counting the fill as well charges us for the same
      // tank twice. Fuel on a `carrier` truck is reported SEPARATELY and is not
      // part of cost. Our own pickups are unaffected: the driver pumps, we
      // e-transfer them, and that fill is the only record of the money.
      `SELECT ${GROUPS[g].exp} AS bucket,
              COALESCE(SUM(e.amount) FILTER (
                WHERE e.kind = 'gas' AND COALESCE(v.fuel_paid_by,'us') <> 'carrier'), 0) AS gas,
              COALESCE(SUM(e.amount) FILTER (
                WHERE e.kind = 'gas' AND COALESCE(v.fuel_paid_by,'us') =  'carrier'), 0) AS carrier_fuel,
              COALESCE(SUM(e.amount) FILTER (WHERE e.kind <> 'gas'), 0) AS other
         FROM dispatch_expenses e
         LEFT JOIN vehicles v ON v.id = e.vehicle_id
        WHERE e.expense_date BETWEEN $1::date AND $2::date
        GROUP BY 1`,
      [start, end]
    ),
    query(
      `SELECT j.driver_id,
              COALESCE(NULLIF(u.name,''), u.email, 'Unassigned') AS name,
              COUNT(*) FILTER (WHERE j.status = 'done')::int      AS jobs,
              COUNT(*) FILTER (WHERE j.status = 'failed')::int    AS failed,
              COALESCE(SUM(${JOB_REVENUE}), 0)                    AS revenue,
              COALESCE(SUM(j.pay_amount), 0)                      AS pay,
              COALESCE(SUM(${HOURS}) FILTER (WHERE ${SANE}), 0) AS hours
         FROM jobs j
         LEFT JOIN orders o ON o.id = j.order_id
         LEFT JOIN users u ON u.id = j.driver_id
        WHERE ${COUNTED} AND j.job_date BETWEEN $1::date AND $2::date
        GROUP BY 1, 2
        ORDER BY revenue DESC`,
      [start, end]
    ),
    query(
      `SELECT j.id, j.job_number, j.job_date, j.type, j.status, j.customer_name,
              j.address, j.city, j.time_in, j.time_out,
              j.charge_amount, j.pay_amount, j.order_id,
              ${JOB_REVENUE} AS revenue, ${REVENUE_KNOWN} AS revenue_known,
              o.order_number, c.name AS client_name,
              COALESCE(u.name, u.email) AS driver_name
         FROM jobs j
         LEFT JOIN orders o ON o.id = j.order_id
         LEFT JOIN clients c ON c.id = j.client_id
         LEFT JOIN users u ON u.id = j.driver_id
        WHERE ${COUNTED} AND j.job_date BETWEEN $1::date AND $2::date
        ORDER BY j.job_date DESC, j.seq NULLS LAST, j.id
        LIMIT 500`,
      [start, end]
    ),
    listExpenses({ from: start, to: end }),
    // What the DAY cost in people and trucks, as opposed to what a stop cost.
    //
    // The carrier's invoice for the box truck is truck + diesel + Ruban's hours,
    // and it does not arrive for a fortnight — so the owner cannot tell on the
    // night whether the day made money. This builds the same figure from what we
    // already know: the driver's own clock at his own rate, the truck at its
    // day rate, and the diesel from the fills. When the invoice does come it
    // should land near this, and the difference is worth asking about.
    query(
      `SELECT ${GROUPS[g].shf} AS bucket,
              COALESCE(SUM(
                ((ROUND(EXTRACT(EPOCH FROM COALESCE(s.ended_at, $3::timestamptz)) / 900) - ROUND(EXTRACT(EPOCH FROM s.started_at) / 900)) * 900) / 3600.0 /* nearest 15 min */
                * CASE WHEN COALESCE(u.paid_as_owner, false) THEN 0 ELSE COALESCE(u.hourly_rate, 0) END
              ) FILTER (WHERE ${SHIFT_ASOF}), 0) AS labour,
              -- An owner's hours: recorded, never costed, never a missing rate.
              COALESCE(SUM(
                ((ROUND(EXTRACT(EPOCH FROM COALESCE(s.ended_at, $3::timestamptz)) / 900) - ROUND(EXTRACT(EPOCH FROM s.started_at) / 900)) * 900) / 3600.0 /* nearest 15 min */
              ) FILTER (WHERE ${SHIFT_ASOF} AND COALESCE(u.paid_as_owner, false)), 0) AS owner_hours,
              COALESCE(SUM(
                ((ROUND(EXTRACT(EPOCH FROM COALESCE(s.ended_at, $3::timestamptz)) / 900) - ROUND(EXTRACT(EPOCH FROM s.started_at) / 900)) * 900) / 3600.0 /* nearest 15 min */
              ) FILTER (WHERE ${SHIFT_ASOF}), 0) AS shift_hours,
              COUNT(*) FILTER (WHERE ${SHIFT_ASOF})::int AS priced_shifts,
              -- Left out of the money on purpose, and counted so the report can
              -- say so. An unclosed shift is not a free one.
              COUNT(*) FILTER (WHERE NOT (${SHIFT_ASOF}))::int AS unpriced_shifts,
              COUNT(*) FILTER (WHERE ${SHIFT_ASOF} AND COALESCE(u.hourly_rate, 0) = 0 AND NOT COALESCE(u.paid_as_owner, false))::int AS no_rate_shifts
         FROM driver_shifts s
         LEFT JOIN users u ON u.id = s.user_id
        WHERE ${SHIFT_DAY} BETWEEN $1::date AND $2::date
        GROUP BY 1`,
      [start, end, asOf]
    ),
    // The truck is a day rate, charged once per van per day it was driven —
    // not once per shift, or a two-man day on one truck pays for two trucks.
    query(
      `SELECT bucket, COALESCE(SUM(day_rate), 0) AS trucks, COUNT(*)::int AS truck_days FROM (
         SELECT DISTINCT ${GROUPS[g].shf} AS bucket, ${SHIFT_DAY} AS day,
                s.vehicle_id, COALESCE(v.day_rate, 0) AS day_rate
           FROM driver_shifts s
           JOIN vehicles v ON v.id = s.vehicle_id
          WHERE s.driving = true
            AND ${SHIFT_DAY} BETWEEN $1::date AND $2::date
       ) d GROUP BY bucket`,
      [start, end]
    ),
    // The carrier's per-km charge: kilometres past the day's free allowance, per
    // van per day, at the van's rate (see mileageReport). Not billed per shift,
    // or a two-shift day would be given the free kilometres twice.
    query(
      `SELECT bucket, COALESCE(SUM(charge), 0) AS km_charge, COALESCE(SUM(km), 0)::int AS km,
              COALESCE(SUM(billable), 0)::int AS billable_km FROM (
         SELECT ${GROUPS[g].shf} AS bucket, ${SHIFT_DAY} AS day, s.vehicle_id,
                SUM(s.end_km - s.start_km) AS km,
                GREATEST(0, SUM(s.end_km - s.start_km) - COALESCE(MAX(v.km_included), 0)) AS billable,
                GREATEST(0, SUM(s.end_km - s.start_km) - COALESCE(MAX(v.km_included), 0)) * COALESCE(MAX(v.km_rate), 0) AS charge
           FROM driver_shifts s
           JOIN vehicles v ON v.id = s.vehicle_id
          WHERE s.driving = true AND s.start_km IS NOT NULL AND s.end_km IS NOT NULL AND s.end_km >= s.start_km
            AND ${SHIFT_DAY} BETWEEN $1::date AND $2::date
          GROUP BY 1, 2, 3
       ) d GROUP BY bucket`,
      [start, end]
    )
  ]);

  const iso = (d) => (d ? d.toISOString().slice(0, 10) : null);
  // A day with a shift on it but no stops is still a day that cost money, so
  // the shift buckets join the key set rather than only decorating existing ones.
  const keys = new Set([
    ...work.rows.map((r) => iso(r.bucket)),
    ...spend.rows.map((r) => iso(r.bucket)),
    ...labour.rows.map((r) => iso(r.bucket))
  ]);
  const spendBy = new Map(spend.rows.map((r) => [iso(r.bucket), r]));
  const workBy = new Map(work.rows.map((r) => [iso(r.bucket), r]));
  const labourBy = new Map(labour.rows.map((r) => [iso(r.bucket), r]));
  const truckBy = new Map(trucks.rows.map((r) => [iso(r.bucket), r]));
  const kmBy = new Map(kmRows.rows.map((r) => [iso(r.bucket), r]));

  const buckets = [...keys].filter(Boolean).sort().reverse().map((key) => {
    const w = workBy.get(key) || {};
    const s = spendBy.get(key) || {};
    const revenue = round2(Number(w.revenue) || 0);
    const driverPay = round2(Number(w.driver_pay) || 0);
    const gas = round2(Number(s.gas) || 0);
    const other = round2(Number(s.other) || 0);
    // Deliberately NOT in `cost`: it is already inside the carrier's invoice,
    // which arrives as an `other` row of its own.
    const carrierFuel = round2(Number(s.carrier_fuel) || 0);
    const l = labourBy.get(key) || {};
    const tk = truckBy.get(key) || {};
    const labourCost = round2(Number(l.labour) || 0);
    const km = kmBy.get(key) || {};
    const kmCharge = round2(Number(km.km_charge) || 0);
    // The truck is the day rate PLUS the carrier's per-km charge past the free kilometres.
    const truckCost = round2((Number(tk.trucks) || 0) + kmCharge);
    const cost = round2(driverPay + gas + other + labourCost + truckCost);
    return {
      key, label: bucketLabel(key, g),
      jobs: w.jobs || 0,
      failed: w.failed || 0,
      hours: Math.round((Number(w.hours) || 0) * 100) / 100,
      revenue, driverPay, gas, otherCost: other, carrierFuel,
      labour: labourCost,
      truck: truckCost,
      kmCharge, km: km.km || 0, billableKm: km.billable_km || 0,
      truckDays: tk.truck_days || 0,
      shiftHours: Math.round((Number(l.shift_hours) || 0) * 100) / 100,
      ownerHours: Math.round((Number(l.owner_hours) || 0) * 100) / 100,
      // The three ways this figure can be short, each named rather than folded
      // into the number: a shift nobody closed, a driver with no rate on file,
      // and a stop with no charge.
      unpricedShifts: l.unpriced_shifts || 0,
      noRateShifts: l.no_rate_shifts || 0,
      cost,
      profit: round2(revenue - cost),
      margin: revenue > 0 ? Math.round(((revenue - cost) / revenue) * 1000) / 10 : null,
      unpricedPay: w.unpriced_pay || 0,
      unpricedRevenue: w.unpriced_revenue || 0
    };
  });

  const sum = (f) => round2(buckets.reduce((a, b) => a + (b[f] || 0), 0));
  const totals = {
    jobs: buckets.reduce((a, b) => a + b.jobs, 0),
    failed: buckets.reduce((a, b) => a + b.failed, 0),
    hours: Math.round(buckets.reduce((a, b) => a + b.hours, 0) * 100) / 100,
    revenue: sum('revenue'), driverPay: sum('driverPay'), gas: sum('gas'),
    otherCost: sum('otherCost'), carrierFuel: sum('carrierFuel'),
    labour: sum('labour'), truck: sum('truck'), kmCharge: sum('kmCharge'),
    km: buckets.reduce((a, b) => a + (b.km || 0), 0),
    shiftHours: Math.round(buckets.reduce((a, b) => a + (b.shiftHours || 0), 0) * 100) / 100,
    ownerHours: Math.round(buckets.reduce((a, b) => a + (b.ownerHours || 0), 0) * 100) / 100,
    unpricedShifts: buckets.reduce((a, b) => a + (b.unpricedShifts || 0), 0),
    noRateShifts: buckets.reduce((a, b) => a + (b.noRateShifts || 0), 0),
    cost: sum('cost'), profit: sum('profit'),
    unpricedPay: buckets.reduce((a, b) => a + b.unpricedPay, 0),
    unpricedRevenue: buckets.reduce((a, b) => a + b.unpricedRevenue, 0)
  };
  totals.margin = totals.revenue > 0
    ? Math.round((totals.profit / totals.revenue) * 1000) / 10 : null;

  return {
    from: start, to: end, group: g, buckets, totals, expenses,
    drivers: byDriver.rows.map((r) => ({
      driverId: r.driver_id, name: r.name, jobs: r.jobs, failed: r.failed || 0,
      revenue: round2(Number(r.revenue) || 0),
      pay: round2(Number(r.pay) || 0),
      hours: Math.round((Number(r.hours) || 0) * 100) / 100
    })),
    lines: lines.rows.map((r) => ({
      id: r.id, jobNumber: r.job_number, date: iso(r.job_date), type: r.type,
      status: r.status,
      customerName: r.customer_name,
      where: [r.address, r.city].filter(Boolean).join(', ') || null,
      clientName: r.client_name || (r.order_id ? 'Bargain Bay' : null),
      orderNumber: r.order_number || null,
      driverName: r.driver_name || null,
      timeIn: r.time_in ? r.time_in.toISOString() : null,
      timeOut: r.time_out ? r.time_out.toISOString() : null,
      minutes: r.time_in && r.time_out
        ? Math.round((new Date(r.time_out) - new Date(r.time_in)) / 60000) : null,
      revenue: round2(Number(r.revenue) || 0),
      // A failed stop has nothing to charge; it is not an unpriced one.
      revenueKnown: r.status !== 'done' ? true : !!r.revenue_known,
      // Where the revenue figure came from matters when it looks wrong: a typed
      // charge is somebody's decision, an order fee is arithmetic.
      revenueFrom: r.charge_amount != null ? 'charge' : (r.revenue > 0 ? 'order_fee' : null),
      pay: r.pay_amount == null ? null : Number(r.pay_amount)
    }))
  };
}

// ── The times, as a history ──────────────────────────────────────────────────
// Every stop in the period with the clock beside it: when the driver got there,
// when they finished, how long it took. Two flags matter more than the rest —
// a stop finished with no times on it (nobody can bill or cost that), and a stop
// still clocked IN after its day is over, which is the forgotten Done tap.
export async function stopTimes({ from, to, driverId } = {}) {
  if (!hasDb()) return { from, to, rows: [], openNow: [], missing: 0 };
  await ensureJobSchema();
  const start = asDate(from, 'start date') || torontoToday();
  const end = asDate(to, 'end date') || start;
  const drv = driverId ? Number(driverId) : null;

  const { rows } = await query(
    `SELECT j.id, j.job_number, j.job_date, j.type, j.status, j.seq,
            j.customer_name, j.address, j.city,
            j.window_start, j.window_end,
            j.started_at, j.arrived_at, j.time_in, j.time_out, j.completed_at,
            j.pay_amount, j.charge_amount,
            o.order_number, c.name AS client_name,
            COALESCE(u.name, u.email)  AS driver_name,
            COALESCE(u2.name, u2.email) AS mate_name
       FROM jobs j
       LEFT JOIN orders o  ON o.id  = j.order_id
       LEFT JOIN clients c ON c.id  = j.client_id
       LEFT JOIN users u   ON u.id  = j.driver_id
       LEFT JOIN users u2  ON u2.id = j.driver2_id
      WHERE j.status <> 'cancelled'
        AND j.job_date BETWEEN $1::date AND $2::date
        AND ($3::int IS NULL OR j.driver_id = $3 OR j.driver2_id = $3)
      ORDER BY j.job_date DESC, driver_name NULLS LAST, j.seq NULLS LAST, j.id`,
    [start, end, drv]
  );

  const today = torontoToday();
  const out = rows.map((r) => {
    const timeIn = r.time_in || r.arrived_at;
    const day = r.job_date ? r.job_date.toISOString().slice(0, 10) : null;
    const mins = timeIn && r.time_out
      ? Math.round((new Date(r.time_out) - new Date(timeIn)) / 60000) : null;
    return {
      id: r.id, jobNumber: r.job_number, date: day, type: r.type, status: r.status,
      customerName: r.customer_name,
      where: [r.address, r.city].filter(Boolean).join(', ') || null,
      clientName: r.client_name || (r.order_number ? 'Bargain Bay' : null),
      orderNumber: r.order_number || null,
      driverName: r.driver_name || null, mateName: r.mate_name || null,
      windowStart: r.window_start ? String(r.window_start).slice(0, 5) : null,
      windowEnd: r.window_end ? String(r.window_end).slice(0, 5) : null,
      leftAt: r.started_at ? r.started_at.toISOString() : null,
      timeIn: timeIn ? timeIn.toISOString() : null,
      timeOut: r.time_out ? r.time_out.toISOString() : null,
      minutes: mins,
      pay: r.pay_amount == null ? null : Number(r.pay_amount),
      charge: r.charge_amount == null ? null : Number(r.charge_amount),
      // The clock runs backwards, or the stop took no time at all. Both are
      // real on this database: a close-out before the times were stamped by the
      // taps wrote time_in and time_out at the same instant, so a genuine
      // delivery reports zero minutes — and one stop is clocked in at 20:28 and
      // out at 17:30. Neither is a duration; both are a number to correct.
      badTimes: mins != null && mins <= 0,
      // Finished, but there is nothing usable on the clock. A stop with both
      // times missing and a stop with two identical times are the same problem
      // to whoever has to cost it, so they are flagged the same way.
      missingTimes: r.status === 'done' && !(mins > 0),
      // Clocked in, never clocked out, and the day is over.
      stuckOpen: !!(timeIn && !r.time_out && day && day < today
                    && !['done', 'failed'].includes(r.status))
    };
  });

  return {
    from: start, to: end, rows: out,
    missing: out.filter((r) => r.missingTimes).length,
    stuck: out.filter((r) => r.stuckOpen).length,
    bad: out.filter((r) => r.badTimes).length
  };
}
