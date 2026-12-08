// More things he does on a screen that he must be able to just SAY: close or
// fail a stop, correct a shift, record a tank of gas, book in a vendor drop-off,
// order a part. Every write goes through the function the screen calls.
//
// Each tool is a PLAN: look everything up, refuse or ask in words, and only then
// offer a `run`. The read-back, the practice call and the real write all come
// off the same plan, so what he is asked to approve is what would happen.
import { query, hasDb } from './db';
import {
  torontoToday, torontoTime, SERVICE_EMAIL, money, round2, MAX_SHIFT_HOURS,
  INTAKE_CONDITIONS, INTAKE_CATEGORIES, supplierKey, keepRecorded
} from './constants';
import { FAIL_REASONS } from './jobs';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });
const pick = (values, description) => ({ type: 'string', enum: values, description });
const T = (name, description, input_schema = S()) => ({ name, description, input_schema });

export const TOOLS_G = [
  T('finish_stop', 'Close a delivery or service stop: "that stop is done", or "it failed, nobody home". Give the customer name, or an RS- stop, BB- order or invoice number. Done on a Bargain Bay delivery marks the order delivered and emails the customer. Proposed first, runs after his yes.',
    S({ who: str('Customer name, or RS- stop, BB- order or invoice number.'), outcome: pick(['done', 'failed'], 'done or failed.'),
      reason: pick(Object.keys(FAIL_REASONS), `Only when failed: ${Object.entries(FAIL_REASONS).map(([k, v]) => `${k} = ${v}`).join('; ')}. Ask him if he did not say.`),
      note: str('Anything he said about it.') }, ['who', 'outcome'])),
  T('fix_shift', 'Correct the clock on a staff or driver shift: "fix John\'s clock-out, he left at 6". Times are 24-hour Toronto (6 in the evening is 18:00; ask if it could be either). With no date it looks at today, yesterday and anything still open. This is pay. Proposed first, runs after his yes.',
    S({ who: str('The person\'s name.'), clock_out: str('HH:MM, when they finished.'), clock_in: str('HH:MM, only if the start is wrong too.'),
      date: str('YYYY-MM-DD the shift started, if he named a day.'), shift_ref: str('Only after I listed several shifts: the ref of the one he meant, like staff-12.') }, ['who'])),
  T('record_gas', 'Record fuel somebody paid for: "I paid $80 gas on the box truck". Records the cost only; no money moves. Proposed first, runs after his yes.',
    S({ amount: numb('Dollars paid.'), van: str('The van or truck as he called it. Leave out only if he named none.'), date: str('YYYY-MM-DD, default today.'),
      litres: numb('Litres, if he said.'), driver_name: str('Only if a driver paid or it was their run.'), note: str('') }, ['amount'])),
  T('book_dropoff', 'Book in ONE appliance a vendor dropped off (consignment: we pay them when it sells), as working, on the master tracker. One unit per call: for two fridges, do them one at a time. Ask him for anything missing; never guess a model, serial, price or cost. Proposed first, runs after his yes.',
    S({ vendor: str('Who dropped it off.'), make: str(''), model: str('Model number off the sticker.'), serial: str('Serial off the sticker.'),
      category: pick(INTAKE_CATEGORIES, 'Kind of appliance.'), condition: pick(INTAKE_CONDITIONS, ''), retail: numb('Retail price new, dollars.'),
      cost: numb('What we pay the vendor when it sells, dollars.'), note: str(''),
      different_machine: { type: 'boolean', description: 'Only true after I told him we already hold this model and he said this is another one.' } },
    ['vendor', 'make', 'model', 'serial', 'category', 'condition', 'retail', 'cost'])),
  T('order_part', 'Raise a purchase order for a part: "order four of that igniter". It RECORDS the order only; nothing is sent to the supplier, so say so. Proposed first, runs after his yes.',
    S({ part: str('Part number or name.'), qty: numb('How many.'), supplier: str('Leave out to use the part\'s usual supplier.'),
      unit_cost: numb('Price each, only if he said it.'), expected_on: str('YYYY-MM-DD if he said when it is due.') }, ['part', 'qty']))
];

export const NAMES_G = new Set(TOOLS_G.map((t) => t.name));

const BY = 'Manager (on the owner\'s instruction)';
const ACTOR = { email: SERVICE_EMAIL, name: BY };

// ── Helpers ─────────────────────────────────────────────────────────────────
const text = (v) => String(v ?? '').trim();
const words = (s) => text(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const fold = (s) => words(s).join('');
const likeOf = (s) => `%${text(s).toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// Exact name first, then every word he said as a whole word, then a fragment.
function matching(list, said, nameOf = (x) => x.name) {
  const f = fold(said);
  if (!f) return [];
  const exact = list.filter((x) => fold(nameOf(x)) === f);
  if (exact.length) return exact;
  const whole = list.filter((x) => { const have = new Set(words(nameOf(x))); return words(said).every((w) => have.has(w)); });
  if (whole.length) return whole;
  return list.filter((x) => fold(nameOf(x)).includes(f));
}

// A day he named. '' = he named none; null = what arrived is not a date.
function dayIn(v) {
  const s = text(v);
  if (!s) return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
    && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s ? s : null;
}
const dayWords = (d) => (!d ? 'no day set' : d === torontoToday() ? 'today'
  : new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }));
const no = (error) => ({ error });

// ── 6. Done / failed ────────────────────────────────────────────────────────
async function planStop(input) {
  const who = text(input.who);
  const outcome = input.outcome;
  if (who.length < 2) return no('Which stop?');
  if (!['done', 'failed'].includes(outcome)) return no('Is it done, or did it fail?');
  if (outcome === 'failed' && !FAIL_REASONS[input.reason]) return no(`Why did it fail? ${Object.values(FAIL_REASONS).join(', ')}.`);

  const { rows } = await query(
    `SELECT j.id, j.job_number, j.type, j.status, j.customer_name, j.city, j.order_id,
            to_char(j.job_date, 'YYYY-MM-DD') AS day, o.order_number, o.status AS order_status, o.email AS order_email,
            (lower(j.job_number) = lower($2) OR lower(coalesce(o.order_number,'')) = lower($2)) AS by_number
       FROM jobs j LEFT JOIN orders o ON o.id = j.order_id
      WHERE lower(coalesce(j.customer_name,'')) LIKE $1 OR lower(j.job_number) = lower($2)
         OR lower(coalesce(o.order_number,'')) = lower($2)
         OR j.order_id IN (SELECT order_id FROM invoices WHERE upper(number) = upper($2))
      ORDER BY j.id DESC LIMIT 20`, [likeOf(who), who]);
  const open = rows.filter((r) => !['done', 'failed', 'cancelled'].includes(r.status));
  const label = (r) => `${r.job_number}${r.order_number ? ` (${r.order_number})` : ''}, ${r.customer_name || 'no name'}${r.city ? `, ${r.city}` : ''}, ${dayWords(r.day)}`;
  if (!open.length) {
    if (rows.length) return no(`${label(rows[0])} is already ${rows[0].status}. Nothing to change; reopen it first if that is wrong.`);
    return no(`I cannot find a stop for ${who}.`);
  }
  if (open.length > 1) return no(`More than one open stop matches ${who}: ${open.map(label).join('; ')}. Which one?`);

  const job = open[0];
  const { balancesForOrders } = await import('./jobs');
  const owing = job.order_id ? (await balancesForOrders([job.order_id])).get(job.order_id)?.balanceDue || 0 : 0;
  const owingWords = owing > 0 ? `; ${money(owing)} still shows owing on it` : '';
  const delivers = outcome === 'done' && job.order_id && !['delivered', 'cancelled', 'refunded'].includes(job.order_status);
  const line = outcome === 'done'
    ? `mark ${label(job)} done${delivers ? `, which marks order ${job.order_number} delivered${job.order_email ? ' and emails the customer' : ''}` : ''}${owingWords}`
    : `mark ${label(job)} as not completed (${FAIL_REASONS[input.reason]}), which emails the dispatch desk`;

  return {
    line,
    would: `I would ${line}`,
    run: async () => {
      const { setJobStatus } = await import('./jobs');
      await setJobStatus(job.id, outcome, { failReason: input.reason, note: text(input.note) || undefined }, ACTOR);
      let said = outcome === 'done' ? `${job.job_number} for ${job.customer_name || 'the customer'} is marked done`
        : `${job.job_number} for ${job.customer_name || 'the customer'} is marked not completed: ${FAIL_REASONS[input.reason]}`;
      if (outcome === 'done' && job.order_id) {
        // The board does the same after its own Done button.
        const { markOrderDeliveredForJob } = await import('./driver-jobs');
        await markOrderDeliveredForJob(job.id);
        const now = (await query('SELECT status FROM orders WHERE id = $1', [job.order_id])).rows[0]?.status;
        if (delivers) {
          said += now === 'delivered'
            ? `, and order ${job.order_number} is delivered`
            : `, but order ${job.order_number} did NOT move to delivered, so check it`;
        }
        said += owingWords;
      }
      if (outcome === 'done' && job.type === 'service_call') said += '. The service ticket stays open until the visit outcome is recorded on the board';
      return { said, detail: { stop: job.job_number, outcome, reason: input.reason || null } };
    }
  };
}

// ── 7. The clock ────────────────────────────────────────────────────────────
async function shiftPeople() {
  const { rows } = await query(
    `SELECT 'staff' AS kind, id, COALESCE(NULLIF(btrim(name), ''), email) AS name FROM employees
      UNION ALL
     SELECT 'driver', u.id, COALESCE(NULLIF(btrim(u.name), ''), u.email) FROM users u
      WHERE u.is_driver = true OR EXISTS (SELECT 1 FROM driver_shifts s WHERE s.user_id = u.id)`);
  return rows;
}

async function shiftsOf(person, { day, id }) {
  const table = person.kind === 'staff' ? 'staff_shifts' : 'driver_shifts';
  const col = person.kind === 'staff' ? 'employee_id' : 'user_id';
  const local = `(started_at AT TIME ZONE 'America/Toronto')::date`;
  const args = [person.id];
  let where;
  if (id) { args.push(id); where = 'id = $2'; }
  else if (day) { args.push(day); where = `${local} = $2::date`; }
  else { args.push(torontoToday()); where = `(ended_at IS NULL OR ${local} >= $2::date - 1)`; }
  const { rows } = await query(
    `SELECT id, started_at, ended_at, edited_by, to_char(${local}, 'YYYY-MM-DD') AS day
       FROM ${table} WHERE ${col} = $1 AND ${where} ORDER BY started_at`, args);
  return rows.map((r) => ({ ...r, kind: person.kind, ref: `${person.kind}-${r.id}`, name: person.name }));
}

const hoursBetween = (a, b) => (new Date(b) - new Date(a)) / 3600000;
const shiftWords = (s) => `${s.kind} shift ${dayWords(s.day)}, ${torontoTime(s.started_at)} to ${s.ended_at ? torontoTime(s.ended_at) : 'still clocked in'}`;

async function planShift(input) {
  const tm = (v) => {
    const m = text(v).match(/^(\d{1,2}):(\d{2})$/);
    return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? text(v) : null;
  };
  const out = text(input.clock_out), inn = text(input.clock_in);
  if (!out && !inn) return no('What time should it be?');
  if ((out && !tm(out)) || (inn && !tm(inn))) return no('Give the time as 24-hour, like 18:00.');
  const day = dayIn(input.date);
  if (day === null) return no('Which day was that?');

  const found = matching(await shiftPeople(), input.who);
  if (!found.length) return no(`I do not have anybody called ${text(input.who)} on the clock.`);
  // One human can be on both clocks under one name; two different names is a question.
  const names = [...new Set(found.map((p) => fold(p.name)))];
  if (names.length > 1) return no(`More than one person matches ${text(input.who)}: ${[...new Set(found.map((p) => p.name))].join(', ')}. Which one?`);

  const ref = text(input.shift_ref).match(/^(staff|driver)-(\d+)$/);
  const lists = await Promise.all(found
    .filter((p) => !ref || p.kind === ref[1])
    .map((p) => shiftsOf(p, { day, id: ref ? Number(ref[2]) : null })));
  const shifts = lists.flat();
  const name = found[0].name;
  if (!shifts.length) return no(`I see no shift for ${name} ${day ? `on ${dayWords(day)}` : 'today or yesterday'}. Which day? A shift nobody clocked at all has to be added on the Payroll page.`);
  if (shifts.length > 1) return no(`${name} has more than one: ${shifts.map((s) => `${shiftWords(s)} (ref ${s.ref})`).join('; ')}. Which one?`);

  const shift = shifts[0];
  const { rows: [t] } = await query(
    `SELECT ($1::date + $2::time) AT TIME ZONE 'America/Toronto' AS s,
            ($1::date + $3::time) AT TIME ZONE 'America/Toronto' AS e,
            ($1::date + 1 + $3::time) AT TIME ZONE 'America/Toronto' AS e_next`,
    [shift.day, inn || null, out || null]);
  const start = inn ? keepRecorded(t.s, shift.started_at) : shift.started_at;
  const end = out ? keepRecorded(t.e > start ? t.e : t.e_next, shift.ended_at) : shift.ended_at;
  const same = (a, b) => (a ? new Date(a).getTime() : 0) === (b ? new Date(b).getTime() : 0);
  if (same(start, shift.started_at) && same(end, shift.ended_at)) return no(`That is already what is on record: ${shiftWords(shift)}.`);
  if (end && new Date(end) > new Date()) return no(`${torontoTime(end)} on that shift has not happened yet. Check the time and the day.`);
  const hours = end ? hoursBetween(start, end) : null;
  if (hours !== null && (hours <= 0 || hours > MAX_SHIFT_HOURS)) return no(`That would make it ${hours.toFixed(1)} hours. Check morning or evening, and the day.`);

  const changes = [];
  if (!same(start, shift.started_at)) changes.push(`clock-in from ${torontoTime(shift.started_at)} to ${torontoTime(start)}`);
  if (!same(end, shift.ended_at)) changes.push(`clock-out from ${shift.ended_at ? torontoTime(shift.ended_at) : 'still clocked in'} to ${torontoTime(end)}`);
  const own = shift.ended_at && !shift.edited_by && !same(end, shift.ended_at)
    ? `. Note ${torontoTime(shift.ended_at)} is what was clocked, not an office entry` : '';
  const line = `change ${name}'s ${shift.kind} shift ${dayWords(shift.day)}: ${changes.join(' and ')}${hours !== null ? `, ${round2(hours)} hours in all` : ''}${own}`;

  return {
    line,
    would: `I would ${line}`,
    run: async () => {
      let saved;
      if (shift.kind === 'staff') {
        const { fixStaffShift } = await import('./team-clock');
        saved = await fixStaffShift(shift.id, { start: inn || undefined, end: out || undefined }, BY);
      } else {
        const { setShiftTimes } = await import('./shifts');
        saved = await setShiftTimes(shift.id, { startTime: inn || undefined, endTime: out || undefined }, BY);
      }
      const s = saved.started_at || saved.startedAt, e = saved.ended_at || saved.endedAt;
      return {
        said: `${name}'s ${shift.kind} shift ${dayWords(shift.day)} is now ${torontoTime(s)} to ${e ? torontoTime(e) : 'still clocked in'}`,
        detail: { shift: shift.ref, was: { in: shift.started_at, out: shift.ended_at }, now: { in: s, out: e } }
      };
    }
  };
}

// ── 8. Gas ──────────────────────────────────────────────────────────────────
async function planGas(input) {
  const amount = round2(Number(input.amount));
  if (!Number.isFinite(amount) || amount <= 0) return no('How much was it?');
  const date = dayIn(input.date);
  if (date === null) return no('Which day was that?');
  const day = date || torontoToday();
  if (day > torontoToday()) return no('That day has not happened yet.');
  const litres = Number(input.litres) > 0 ? round2(Number(input.litres)) : null;

  const { listVehicles } = await import('./shifts');
  const { addExpense, ensureExpenseSchema } = await import('./dispatch-money');
  let van = null;
  if (text(input.van)) {
    const vans = await listVehicles();
    const hit = matching(vans, input.van);
    if (!hit.length) return no(`I do not have a van called ${text(input.van)}. The vans are: ${vans.map((v) => v.name).join(', ') || 'none set up'}.`);
    if (hit.length > 1) return no(`More than one van matches ${text(input.van)}: ${hit.map((v) => v.name).join(', ')}. Which one?`);
    van = hit[0];
  }
  let driver = null;
  if (text(input.driver_name)) {
    const { rows } = await query(`SELECT id, COALESCE(NULLIF(btrim(name), ''), email) AS name FROM users WHERE is_driver = true`);
    const hit = matching(rows, input.driver_name);
    if (!hit.length) return no(`I do not have a driver called ${text(input.driver_name)}.`);
    if (hit.length > 1) return no(`More than one driver matches: ${hit.map((d) => d.name).join(', ')}. Which one?`);
    driver = hit[0];
  }

  // Drivers log their own fills. The same money twice is the likely mistake.
  await ensureExpenseSchema();
  await listVehicles();
  const { rows: dup } = await query(
    `SELECT created_by_name FROM dispatch_expenses
      WHERE kind = 'gas' AND expense_date = $1::date AND amount = $2 AND ($3::int IS NULL OR vehicle_id IS NULL OR vehicle_id = $3)
      LIMIT 1`, [day, amount, van?.id || null]);
  const twice = dup.length ? `. There is ALREADY ${money(amount)} of gas that day, entered by ${dup[0].created_by_name || 'somebody'}, so this would be a second one` : '';
  const carrier = van?.fuelPaidBy === 'carrier' ? '. That truck\'s fuel is billed by the carrier, so it is kept for mileage and not added to cost' : '';
  const what = `${money(amount)} of gas${van ? ` on ${van.name}` : ''}${driver ? ` for ${driver.name}` : ''}, ${dayWords(day)}${litres ? `, ${litres} litres` : ''}`;

  return {
    line: `record ${what}${carrier}${twice}`,
    would: `I would record ${what}${carrier}${twice}`,
    run: async () => {
      const row = await addExpense({ date: day, kind: 'gas', amount, driverId: driver?.id, note: text(input.note) || 'Told to the Manager' }, ACTOR);
      let tagged = true;
      if (van || litres) {
        // The board's Gas button takes no van; the driver's fuel entry stores it
        // on this same row, and the profit report reads it to know who pays.
        try { await query('UPDATE dispatch_expenses SET vehicle_id = $2, litres = $3 WHERE id = $1', [row.id, van?.id || null, litres]); }
        catch (e) { tagged = false; console.error('gas van tag failed', e?.message || e); }
      }
      return {
        said: `recorded ${what}${carrier}${tagged ? '' : '. The van could not be attached to it'}`,
        detail: { expense: row.id, amount, van: van?.name || null }
      };
    }
  };
}

// ── 9. Vendor drop-off ──────────────────────────────────────────────────────
async function knownVendor(said) {
  const rows = (await query(`SELECT DISTINCT vendor AS name FROM consignment_units WHERE btrim(coalesce(vendor,'')) <> ''`)
    .catch(() => ({ rows: [] }))).rows;
  // One company, however it was typed.
  const byKey = new Map(rows.map((r) => [supplierKey(r.name), { name: r.name.trim() }]));
  const exact = byKey.get(supplierKey(said));
  if (exact) return { name: exact.name };
  const hit = matching([...byKey.values()], said);
  if (hit.length > 1) return no(`More than one vendor matches ${said}: ${hit.map((v) => v.name).join(', ')}. Which one?`);
  return hit.length ? { name: hit[0].name } : { name: said, fresh: true };
}

async function planDropoff(input, ctx = {}) {
  const { normModel } = await import('./stock-match');
  const f = {
    vendor: text(input.vendor), make: text(input.make), model: text(input.model), serial: text(input.serial),
    category: INTAKE_CATEGORIES.find((c) => fold(c) === fold(input.category)),
    condition: INTAKE_CONDITIONS.find((c) => fold(c) === fold(input.condition)),
    retail: Number(input.retail), cost: Number(input.cost)
  };
  const missing = [];
  if (!f.vendor) missing.push('the vendor');
  if (!f.make) missing.push('the make');
  if (normModel(f.model).length < 5) missing.push('the full model number off the sticker');
  if (normModel(f.serial).length < 4) missing.push('the serial number off the sticker');
  if (!f.category) missing.push('what kind of appliance it is');
  if (!f.condition) missing.push(`the condition (${INTAKE_CONDITIONS.join(', ')})`);
  if (!(f.retail > 0)) missing.push('the retail price');
  if (!(f.cost > 0)) missing.push('what we pay the vendor');
  if (missing.length) return no(`I still need ${missing.join(', ')}.`);
  if (f.cost >= f.retail) return no(`We would pay ${money(f.cost)} on a ${money(f.retail)} retail unit. Check those two numbers.`);

  const vendor = await knownVendor(f.vendor);
  if (vendor.error) return vendor;

  // The same duplicate check the drop-off screen runs.
  const heldUnitsLike = ctx.heldUnitsLike || (await import('./stock-reconcile')).heldUnitsLike;
  let held;
  try { held = await heldUnitsLike({ model: f.model, serial: f.serial }); }
  catch (e) { return no(`I could not check the tracker, so nothing was added: ${e?.message || e}`); }
  if (held.sameSerial.length) {
    const u = held.sameSerial[0];
    return no(`Serial ${f.serial} is already on the tracker as ${u.sku} (${u.status}). It is already booked in.`);
  }
  const already = [...held.sameModel, ...held.rsops];
  if (already.length && input.different_machine !== true) {
    return no(`We already hold ${already.length} ${f.model}: ${already.slice(0, 6).map((u) => `${u.sku}${u.serial ? ` serial ${u.serial}` : ''}`).join('; ')}. Is this a different machine?`);
  }

  const what = `${f.make} ${f.model} ${f.category.toLowerCase()}, serial ${f.serial}, ${f.condition}, retail ${money(f.retail)}, from ${vendor.name}${vendor.fresh ? ' (a vendor name I have not had before)' : ''}, we pay ${money(f.cost)} when it sells`;
  const extra = already.length ? `. We already hold ${already.length} of that model; he says this is another one` : '';

  return {
    line: `book in a ${what}, and put it on the tracker as working${extra}`,
    would: `I would book in a ${what}`,
    run: async () => {
      const addConsignmentUnit = ctx.addConsignmentUnit || (await import('./intake')).addConsignmentUnit;
      const notes = already.length
        ? `Vendor drop-off booked in by the Manager on the owner's instruction on ${torontoToday()} although we already held ${already.length} of this model (${already.map((u) => u.sku).slice(0, 8).join(', ')}); confirmed a different machine, serial ${f.serial}.`
        : '';
      const r = await addConsignmentUnit({
        make: f.make, model: f.model, category: f.category, condition: f.condition, retail: f.retail, cost: f.cost,
        vendor: vendor.name, serial: f.serial, note: text(input.note), notes, createdBy: SERVICE_EMAIL
      });
      return {
        said: `booked in the ${f.make} ${f.model} from ${vendor.name} as ${r.sku}. It has no photos yet, and shows on the website after a stock refresh${r.booked ? '' : '. WARNING: the money owed to the vendor did not record in the books'}`,
        detail: { sku: r.sku, vendor: vendor.name, cost: f.cost }
      };
    }
  };
}

// ── 10. Order a part ────────────────────────────────────────────────────────
const partWords = (p) => `${p.name}${p.partNumber ? ` ${p.partNumber}` : ''}${p.brand ? ` (${p.brand})` : ''}`;

async function planOrder(input) {
  const q = text(input.part);
  const qty = Number(input.qty);
  if (q.length < 3) return no('Which part? Give me the part number or its name.');
  if (!Number.isInteger(qty) || qty < 1 || qty > 500) return no('How many? A whole number.');
  const expected = dayIn(input.expected_on);
  if (expected === null) return no('What day is it due?');
  const price = input.unit_cost === undefined || input.unit_cost === null || input.unit_cost === '' ? null : Number(input.unit_cost);
  if (price !== null && !(price > 0)) return no('What is the price each?');

  const { searchParts } = await import('./parts');
  let parts = await searchParts(q, { limit: 8 });
  const exact = parts.filter((p) => (p.partNumber && fold(p.partNumber) === fold(q)) || fold(p.name) === fold(q));
  if (exact.length === 1) parts = exact;
  if (!parts.length) return no(`I have no part called ${q} on the shelf list. It has to be added on the Parts page first.`);
  if (parts.length > 1) return no(`More than one part matches ${q}: ${parts.map(partWords).join('; ')}. Which one?`);
  const part = parts[0];

  let vendor, fresh = false;
  if (text(input.supplier)) {
    const { resolveSupplier } = await import('./suppliers');
    const known = await resolveSupplier(input.supplier);
    if (known) vendor = known.name;
    else {
      const { rows } = await query('SELECT name FROM suppliers');
      const hit = matching(rows, input.supplier);
      if (hit.length > 1) return no(`More than one supplier matches ${text(input.supplier)}: ${hit.map((s) => s.name).join(', ')}. Which one?`);
      vendor = hit.length ? hit[0].name : text(input.supplier);
      fresh = !hit.length;
    }
  } else {
    const { rows } = await query(
      'SELECT s.name FROM parts p JOIN suppliers s ON s.id = p.preferred_supplier_id WHERE p.id = $1', [part.id]);
    if (!rows.length) return no(`There is no usual supplier saved for ${partWords(part)}. Which supplier?`);
    vendor = rows[0].name;
  }

  const { rows: [coming] } = await query(
    `SELECT COALESCE(SUM(GREATEST(l.qty - l.qty_received, 0)), 0)::int AS n
       FROM purchase_order_lines l JOIN purchase_orders p ON p.id = l.po_id
      WHERE l.part_id = $1 AND p.cancelled_at IS NULL`, [part.id]);
  const what = `${qty} x ${partWords(part)} from ${vendor}${fresh ? ' (not on the supplier list)' : ''}${price ? ` at ${money(price)} each` : ''}${expected ? `, due ${dayWords(expected)}` : ''}`;
  const also = coming.n > 0 ? `. Note ${coming.n} are ALREADY on order` : '';

  return {
    line: `record a purchase order for ${what}. Nothing is sent to the supplier${also}`,
    would: `I would record a purchase order for ${what}${also}`,
    run: async () => {
      const { createPurchaseOrder } = await import('./purchase-orders');
      const po = await createPurchaseOrder({
        vendor, expectedOn: expected || null, note: 'Raised by the Manager on the owner\'s instruction', by: SERVICE_EMAIL,
        lines: [{ partId: part.id, description: partWords(part), qty, unitCost: price }]
      });
      // createPurchaseOrder links the supplier from inside its own transaction,
      // where another connection cannot see the new row yet. Link it again now.
      const { linkByVendorName } = await import('./suppliers');
      await linkByVendorName('purchase_orders', po.id, vendor).catch(() => {});
      return {
        said: `recorded the order for ${what}. Nothing has been sent to ${vendor}, so somebody still has to place it with them`,
        detail: { purchaseOrder: po.id, part: part.id, qty, vendor }
      };
    }
  };
}

// ── The door ────────────────────────────────────────────────────────────────
const PLANS = { finish_stop: planStop, fix_shift: planShift, record_gas: planGas, book_dropoff: planDropoff, order_part: planOrder };

async function plan(name, input, ctx) {
  if (!hasDb()) return no('There is no database here.');
  const fn = PLANS[name];
  if (!fn) return no('Unknown tool.');
  try { return await fn(input || {}, ctx); }
  catch (e) { return no(e?.message || 'That did not work.'); }
}

// Ask BEFORE proposing: a gated tool that cannot run should ask its question
// now, not after he has said yes.
export async function precheckG(name, input, ctx = {}) {
  const p = await plan(name, input, ctx);
  return p.error ? { error: p.error } : null;
}

// Read back from the RECORD, never from what the model typed.
export async function readBackG(name, input, ctx = {}) {
  const p = await plan(name, input, ctx);
  return p.error ? `nothing yet, because: ${p.error}` : p.line;
}

// For the "that is over fifty dollars" warning.
export function amountOfG(name, i = {}) {
  if (name === 'record_gas') return Number(i.amount) || 0;
  if (name === 'book_dropoff') return Number(i.cost) || 0;
  if (name === 'order_part') return (Number(i.unit_cost) || 0) * (Number(i.qty) || 0);
  return 0;
}

export async function runToolG(name, input, ctx = {}, said) {
  const p = await plan(name, input, ctx);
  if (p.error) return { error: p.error };
  // A practice call looks everything up for real and changes nothing.
  if (ctx.dry) return { ok: true, said: p.would };
  let done;
  try { done = await p.run(); }
  catch (e) { return { error: e?.message || 'That did not work.' }; }
  await said(ctx.callId, ctx.dept, name, done.said, done.detail);
  return { ok: true, said: done.said };
}
