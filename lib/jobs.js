// Dispatch — deliveries and service calls, whatever company they came from.
//
// The daily run sheet used to be built by hand because the work arrives from
// several clients through several channels (email, spreadsheet, phone) and no
// one system holds all of it. So a JOB is deliberately source-agnostic: it can
// be typed in by any staff member in thirty seconds, or pulled from a Bargain
// Bay order, and the board treats both the same.
//
// A job is NOT an order. Orders carry money, tax, inventory and revenue meaning;
// a service call for another company carries none of that, and putting it in the
// orders table would pollute every revenue query. A Bargain Bay delivery becomes
// a job that links back to its order via jobs.order_id.
import { scopeForOrders } from './door-scope';
import { jobLineDescription } from './invoice-job-line';
import { hasDb, query, withTransaction } from './db';
import { STATUS_LABELS as ORDER_STATUS_LABELS, SERVICE_BILLING_FROM, round2, dispatchDesk, isUnitLine, isHaulAwayLine, isCardFeeLine, isInstallLine, isDoorRemovalLine, torontoTime, torontoToday } from './constants';
import { sendEmail, esc } from './email';
import { notesForJobs, openExtras } from './order-notes';

// Self-provision, same pattern as the rest of the app: the tables are in
// db/migrations/0001_baseline.sql for a fresh database, and this covers a deploy where the
// migration hasn't been run yet.
let _schema = null;
export function ensureJobSchema() {
  if (!hasDb()) return Promise.resolve();
  if (!_schema) {
    _schema = query(`
      CREATE TABLE IF NOT EXISTS clients (
        id serial PRIMARY KEY, name text NOT NULL UNIQUE,
        contact_email text, contact_phone text, notes text,
        contact_name text, address text,
        notify_on_complete boolean NOT NULL DEFAULT false,
        active boolean NOT NULL DEFAULT true,
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS jobs (
        id serial PRIMARY KEY, job_number text UNIQUE,
        type text NOT NULL DEFAULT 'delivery',
        status text NOT NULL DEFAULT 'unscheduled',
        client_id int, source text NOT NULL DEFAULT 'manual', order_id int,
        customer_name text, phone text, email text,
        address text, city text, postal text,
        lat numeric(9,6), lng numeric(9,6),
        job_date date, window_start time, window_end time,
        driver_id int, seq int, notes text, fail_reason text,
        created_by text, created_by_name text,
        created_at timestamptz DEFAULT now(),
        started_at timestamptz, arrived_at timestamptz, completed_at timestamptz
      );
      CREATE TABLE IF NOT EXISTS job_items (
        id serial PRIMARY KEY, job_id int REFERENCES jobs(id) ON DELETE CASCADE,
        description text NOT NULL, sku text, qty int NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS job_events (
        id serial PRIMARY KEY, job_id int REFERENCES jobs(id) ON DELETE CASCADE,
        event text NOT NULL, detail text, by_email text, by_name text,
        at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_jobs_date        ON jobs(job_date);
      CREATE INDEX IF NOT EXISTS idx_jobs_driver_date ON jobs(driver_id, job_date);
      CREATE INDEX IF NOT EXISTS idx_jobs_status      ON jobs(status);
      CREATE INDEX IF NOT EXISTS idx_job_items_job    ON job_items(job_id);
      CREATE INDEX IF NOT EXISTS idx_job_events_job   ON job_events(job_id);
      CREATE TABLE IF NOT EXISTS service_tickets (
        id serial PRIMARY KEY, ticket_number text UNIQUE, client_id int,
        customer_name text, phone text, email text,
        address text, city text, postal text,
        appliance text, issue text,
        status text NOT NULL DEFAULT 'open',
        priority text NOT NULL DEFAULT 'normal',
        opened_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz,
        created_by text, created_by_name text
      );
      CREATE INDEX IF NOT EXISTS idx_tickets_status ON service_tickets(status);
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS billing_claim timestamptz;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS ticket_id     int;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS contact_name text;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS address text;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_password_hash text;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_password_set_at timestamptz;
      CREATE TABLE IF NOT EXISTS client_portal_attempts (
        id serial PRIMARY KEY, client_id int NOT NULL, ip text,
        ok boolean NOT NULL DEFAULT false, at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_client_portal_attempts ON client_portal_attempts(client_id, at);
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shipment_type text;
      -- The allowed job types live in a CHECK constraint that was created
      -- directly on the database and is in no migration in this repo, so adding
      -- return_to_base to JOB_TYPES did nothing: every attempt to create one
      -- died on jobs_type_check, and the feature had never once been able to
      -- write a stop. Kept in step with JOB_TYPES from here on.
      --
      -- NOT VALID on purpose. It enforces the list for every new row and skips
      -- re-checking the rows already there — this table is years old, and a
      -- constraint that has to validate history is a constraint that can fail
      -- at deploy time and take ensureJobSchema, and therefore the board, with
      -- it. Wrong old rows are not what this is guarding against.
      ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_type_check;
      ALTER TABLE jobs ADD CONSTRAINT jobs_type_check
        CHECK (type IN (${Object.keys(JOB_TYPES).map((t) => "'" + t + "'").join(', ')})) NOT VALID;
      -- A trade-in is an appliance we have to come back WITH. The credit lives
      -- on the order (order_items.kind = 'trade_in'); these two record whether
      -- the thing itself actually made it onto the van, because "we'll grab it
      -- next time" is how a unit we already paid for is never seen again.
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS trade_in_collected timestamptz;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS trade_in_note      text;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS services      text[];
      ALTER TABLE service_tickets ADD COLUMN IF NOT EXISTS order_id int;
      -- What the person who did the job is owed for it. Set by an admin after
      -- the fact, per job, because the rate varies by what the stop actually was.
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS pay_amount numeric(10,2);
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS pay_note   text;
      -- What we CHARGE the client for the job (the pay columns are what it costs
      -- us). invoice_id is what stops the same job being billed twice.
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS charge_amount numeric(10,2);
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS charge_note   text;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS invoice_id    int;
      -- A transfer runs FROM one address TO another — five pieces out of
      -- Mississauga into Burlington is one job with two ends, and the driver
      -- needs both. Blank means the job only has a destination.
      -- A transfer has two ends and BOTH are somewhere a driver has to be let
      -- into. The pickup end had an address and nobody to ring when the door is
      -- locked, which is the whole reason a transfer goes wrong.
      -- A second person on the same stop. Two drivers sent together are ONE van
      -- doing ONE run — not two runs — so this is a second name on the job
      -- rather than a second copy of it: the order of the day, the money and
      -- the proof of delivery all stay single. Both can see it, sign it and
      -- close it out.
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS driver2_id int;
      CREATE INDEX IF NOT EXISTS idx_jobs_driver2 ON jobs(driver2_id, job_date) WHERE driver2_id IS NOT NULL;
      -- WHO we collect from, as distinct from who to ring there. A BOL names
      -- both — "Avron School and Daycare Supplies" and "AMRITA NADAR" — and the
      -- company is the one written on the building the driver is looking for.
      -- The drop end has had this all along (customer_name); the pickup end was
      -- carrying a person in a field that should hold a business.
      -- Cash the driver has to come back with that is NOT an invoice balance:
      -- a haul-away the customer pays for at the door, a client's own surcharge.
      -- It arrived as a sentence buried in a client's notes ("CUSTOMER OWERS
      -- DRIVERS $50"), printed at the same weight as a reference number, on a
      -- sheet somebody reads in a van. Money nobody can see is money nobody
      -- collects. See lib/cash-at-the-door.js for the reader that covers the
      -- stops already carrying it as prose.
      -- When the driver put the review code in front of the customer. Asking is
      -- the part we control and can measure; whether a review was left is
      -- something Google never tells us.
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS review_asked_at timestamptz;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS collect_cash      numeric(10,2);
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS collect_cash_note text;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS vendor_order_id integer;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS pickup_company text;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS pickup_name  text;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS pickup_phone text;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS pickup_address text;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS pickup_city    text;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS pickup_postal  text;
      CREATE INDEX IF NOT EXISTS idx_jobs_invoice ON jobs(invoice_id) WHERE invoice_id IS NOT NULL;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS time_in       timestamptz;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS time_out      timestamptz;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS outcome       text;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS parts_used    text;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS parts_needed  text;
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS signed_by     text;
      CREATE INDEX IF NOT EXISTS idx_jobs_ticket ON jobs(ticket_id) WHERE ticket_id IS NOT NULL;
      -- Proof of delivery captured by the driver's phone. It lives here rather
      -- than in the driver module because the BOARD reads it: if these were
      -- provisioned only when a driver first completed a stop, the board's own
      -- query would fail on a database no driver had used yet.
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS signature_path text;
      -- Which completion produced it. A phone that finishes a stop underground
      -- replays the upload when it finds signal; the ref is what stops the
      -- second attempt writing a second set of photos.
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS pod_ref text;
      CREATE TABLE IF NOT EXISTS job_photos (
        id serial PRIMARY KEY,
        job_id int NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        url text, pathname text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_job_photos_job ON job_photos(job_id);
      -- The batch a photo arrived in. Photos added AFTER a stop was closed out
      -- can't share the completion's pod_ref, so they carry their own: a queue
      -- that replays a batch on a flaky connection must not double the pictures.
      -- NOT unique: one batch is several rows sharing a ref. The check is
      -- "has this batch landed at all", made before any of it is written.
      -- The signed Proof of Delivery: damage answers, the per-item table the
      -- customer initials, the explanation, and the printed name. One jsonb
      -- because it is a FORM — it is read back whole, printed whole, and its
      -- shape follows the paper it replaces, not a query.
      ALTER TABLE jobs ADD COLUMN IF NOT EXISTS pod_form jsonb;
      ALTER TABLE job_photos ADD COLUMN IF NOT EXISTS ref text;
      -- Per-item outcome of a closed delivery: true = it went in, false = it
      -- stayed on the van (a PARTIAL delivery), NULL = nobody said. See
      -- recordJobItemDelivery.
      ALTER TABLE job_items ADD COLUMN IF NOT EXISTS delivered boolean;
      -- The driver's loading checklist (migration 0087).
      ALTER TABLE job_items ADD COLUMN IF NOT EXISTS loaded_at  timestamptz;
      ALTER TABLE job_items ADD COLUMN IF NOT EXISTS loaded_by  text;
      ALTER TABLE job_items ADD COLUMN IF NOT EXISTS loaded_for date;
      CREATE INDEX IF NOT EXISTS idx_job_photos_ref ON job_photos(job_id, ref);
      -- Money the driver says they took at the door. NOT a payment: a payment
      -- is what the office has counted. The invoice stays open until somebody
      -- with the money in front of them confirms this row, because "delivered"
      -- and "paid" are two different facts and the phone only knows the first.
      CREATE TABLE IF NOT EXISTS job_collections (
        id serial PRIMARY KEY,
        job_id int NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        invoice_id int,
        invoice_number text,
        amount numeric(10,2) NOT NULL,
        method text NOT NULL,
        note text,
        -- The offline queue's own id for this report. A phone that finishes a
        -- stop underground re-sends the whole close-out when it finds signal,
        -- and without this the office is asked to confirm the same $500 twice.
        ref text,
        status text NOT NULL DEFAULT 'pending',
        collected_at timestamptz NOT NULL DEFAULT now(),
        by_email text, by_name text,
        settled_at timestamptz, settled_by_email text, settled_by_name text,
        settled_note text
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_job_collections_ref ON job_collections(ref) WHERE ref IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_job_collections_job ON job_collections(job_id);
      CREATE INDEX IF NOT EXISTS idx_job_collections_open ON job_collections(status) WHERE status = 'pending';
    `)
      .then(() => enforceCrewRule())
      .catch((e) => { _schema = null; throw e; });
  }
  return _schema;
}

// The same person cannot be both people on a stop, and the DATABASE is where
// that has to be true -- not just in whichever function happened to be careful.
// resequence used to write driver_id straight onto every card in a column,
// including the ones that were in it because that driver was the SECOND man,
// which put one person in both seats; the next assignJob then dropped the
// duplicate second seat, and the other driver was gone off the stop entirely
// with nothing on screen to say it had ever happened.
//
// The UPDATEs clear any row already in that state (there is no second driver
// left to lose by then -- the name it lost is still readable in job_events, so
// History can say what happened), and the constraint stops it recurring
// whatever writes next.
//
// Deliberately its own best-effort step rather than another statement in the
// schema string: this is a safety net under a rule normalizeCrew already
// enforces, and a net that fails to hang must not take the whole board down
// with it. Every dispatch surface awaits ensureJobSchema.
async function enforceCrewRule() {
  try {
    await query(`
      UPDATE jobs SET driver2_id = NULL
       WHERE driver2_id IS NOT NULL AND (driver2_id = driver_id OR driver_id IS NULL);
      DO $crew$ BEGIN
        ALTER TABLE jobs ADD CONSTRAINT jobs_crew_distinct
          CHECK (driver2_id IS NULL OR (driver_id IS NOT NULL AND driver2_id <> driver_id));
      EXCEPTION WHEN duplicate_object THEN NULL; END $crew$;
    `);
  } catch (e) {
    console.error('jobs_crew_distinct not applied', e.message);
  }
}

export const JOB_TYPES = {
  delivery: 'Delivery',
  service_call: 'Service call',
  pickup: 'Pickup',
  // The last thing on a run: parking the van. It is a stop so that the driver
  // taps Done on it, and that tap is a timestamp for when the day ACTUALLY
  // ended — which is the one thing missing whenever somebody forgets to clock
  // off. It earns nothing and is never billed; see NOT_WORK in dispatch-money.
  return_to_base: 'Return to base'
};

// Types that are not customer work. They ride on the board and on the driver's
// phone like anything else, but they must stay out of every number built from
// stops — a return to base is not a delivery that nobody charged for, and
// counting it as one puts the office looking for a price that will never exist.
export const NON_BILLABLE_TYPES = ['return_to_base'];

// A map position, or nothing. Empty is not zero: Number(null) and Number('') are both 0.
const coord = (v) => (v == null || String(v).trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export const JOB_STATUSES = {
  unscheduled: 'Unscheduled',
  scheduled: 'Scheduled',
  on_the_way: 'On the way',
  arrived: 'Arrived',
  done: 'Done',
  failed: "Couldn't complete",
  cancelled: 'Cancelled'
};

// Why a stop didn't happen. A failed stop is a real outcome someone has to act
// on today — not an absence of a completion.
export const FAIL_REASONS = {
  no_answer: 'Nobody home',
  refused: 'Customer refused',
  wrong_address: 'Wrong / bad address',
  no_access: "Wouldn't fit / no access",
  damaged: 'Item damaged',
  not_as_described: 'Unit does not match the listing (model / serial)',
  rescheduled: 'Customer rescheduled',
  other: 'Other'
};

// How a service visit ended. 'pending' and 'parts_needed' both leave the ticket
// open — the visit is finished, the customer's problem isn't.
export const SERVICE_OUTCOMES = {
  fixed:        'Fixed',
  parts_needed: 'Parts needed',
  not_fixed:    'Not fixed',
  pending:      'Pending — needs another visit',
  no_fault:     'No fault found'
};

// Where a visit outcome leaves the ticket.
const OUTCOME_TO_TICKET = {
  fixed: 'resolved',
  no_fault: 'resolved',
  parts_needed: 'awaiting_parts',
  not_fixed: 'open',
  pending: 'open'
};

export const TICKET_STATUSES = {
  open: 'Open',
  awaiting_parts: 'Awaiting parts',
  scheduled: 'Visit booked',
  resolved: 'Resolved',
  closed: 'Closed',
  cancelled: 'Cancelled'
};

// A ticket still needing work. This is the number the owner asked for.
export const TICKET_OPEN_STATES = ['open', 'awaiting_parts', 'scheduled'];

// How far into the property the crew goes. Two values, and the driver needs to
// know which before they get out of the van — white glove means into the room,
// unpacked and placed; threshold means the door and no further.
export const SHIPMENT_TYPES = {
  white_glove: 'White glove',
  threshold: 'Threshold'
};

// What's actually being done on the stop. Multi-select, because one visit is
// routinely a delivery AND an install AND a haul-away, and the crew has to know
// all three before they load. Kept as tags rather than free text so they can be
// counted and filtered later; free-form detail goes in the job's notes.
export const JOB_SERVICES = {
  delivery_only: 'Delivery',
  door_removal: 'Door removal / replace',
  install: 'Install',
  haul_away: 'Haul away',
  exchange: 'Exchange / swap',
  return_pickup: 'Return pickup',
  trade_in: 'Trade-in pickup',
  parts_drop: 'Parts drop-off',
  warranty: 'Warranty call'
};

// Promised delivery windows. The team sets these per job and they can start at
// ANY hour, so an arbitrary start/end is the real input — the presets below are
// only one-tap shortcuts for the common ones.
//
// Routing (phase 3) still stays on the cheap Directions API despite arbitrary
// windows: sort stops by window_start, and only let stops whose windows OVERLAP
// be reordered against each other. A route can then never be resequenced across
// a promise, which is the main thing the expensive fleet solver buys.
export const WINDOW_PRESETS = [
  { key: 'am',     label: 'Morning · 8–12',   start: '08:00', end: '12:00' },
  { key: 'pm',     label: 'Afternoon · 12–4', start: '12:00', end: '16:00' },
  { key: 'eve',    label: 'Evening · 4–8',    start: '16:00', end: '20:00' },
  { key: 'allday', label: 'Any time · 8–8',   start: '08:00', end: '20:00' }
];

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).trim();
  return s ? s.slice(0, max) : null;
};

// Business days run on Toronto time everywhere else in the app; dispatch too.
// ── Who is on a stop ─────────────────────────────────────────────────────────
// The ONE place a crew is decided. Every function that writes a seat calls this,
// because the rules are not obvious and each place that reimplemented them got
// a different subset right:
//
//   · the same person cannot be both people on a stop — a stop is one van, and
//     one person in both seats makes them invisible in their own column and
//     erases whoever was really riding with them the next time anything touches
//     the job;
//   · a second seat with nobody in the first is just a driver.
//
// The database enforces both as well (`jobs_crew_distinct`). This is the polite
// version that fixes the input; the constraint is the one that cannot be talked
// out of it.
export function normalizeCrew(driverId, driver2Id) {
  const one = driverId === null || driverId === '' || driverId === undefined ? null : Number(driverId);
  let two = driver2Id === null || driver2Id === '' || driver2Id === undefined ? null : Number(driver2Id);
  if (!Number.isFinite(one)) return { driverId: null, driver2Id: null };
  if (!Number.isFinite(two) || two === one) two = null;
  return { driverId: one, driver2Id: two };
}

// Re-exported, not redefined: lib/constants is now the one definition. Seven
// modules and two pages import it from here, so the name stays.
export { torontoToday };

function normalizeWindow({ windowKey, windowStart, windowEnd }) {
  const preset = WINDOW_PRESETS.find((w) => w.key === windowKey);
  if (preset) return { start: preset.start, end: preset.end };
  const s = clean(windowStart, 5);
  const e = clean(windowEnd, 5);
  if (s && e && HHMM.test(s) && HHMM.test(e)) {
    if (e <= s) throw new Error('The delivery window has to end after it starts.');
    return { start: s, end: e };
  }
  return { start: null, end: null };
}

function normalizeDate(input, label = 'date') {
  const s = String(input || '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`The ${label} must look like 2026-08-25.`);
  return s;
}

async function logEvent(client, jobId, event, detail, by) {
  await client.query(
    'INSERT INTO job_events (job_id, event, detail, by_email, by_name) VALUES ($1,$2,$3,$4,$5)',
    [jobId, event, detail || null, by?.email || null, by?.name || null]
  );
}

// ── Clients (the companies whose work we run) ────────────────────────────────
export async function listClients({ includeInactive = false } = {}) {
  if (!hasDb()) return [];
  await ensureJobSchema();
  const { rows } = await query(
    `SELECT id, name, contact_name, address, contact_email, contact_phone, notify_on_complete, active,
           (portal_password_hash IS NOT NULL) AS portal_password_set
       FROM clients ${includeInactive ? '' : 'WHERE active = true'}
      ORDER BY name`
  );
  // The private link the client opens to see their deliveries, proof of
  // delivery, times and photos — see lib/client-portal.js. Only staff screens
  // read this list, so the link goes to the people who may pass it on.
  const { clientPortalPath, clientPortalUrl } = await import('./client-portal');
  return rows.map((r) => ({ ...r, portal_path: clientPortalPath(r.id), portal_url: clientPortalUrl(r.id) }));
}

export async function upsertClient({ id, name, contactName, address, contactEmail, contactPhone, notifyOnComplete, active }) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const nm = clean(name, 120);
  if (!nm) throw new Error('The client needs a name.');
  const email = clean(contactEmail, 160);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`"${email}" is not a valid email address.`);
  if (id) {
    // Editing: a field the caller did not pass keeps what it had (notify and
    // active are booleans, so "not passed" is undefined, never false).
    const { rows } = await query(
      `UPDATE clients SET name = $2, contact_name = $3, contact_email = $4, contact_phone = $5,
              notify_on_complete = COALESCE($6, notify_on_complete), active = COALESCE($7, active),
              address = CASE WHEN $8::boolean THEN $9 ELSE address END
        WHERE id = $1 RETURNING id, name, contact_name, contact_email, contact_phone, address, notify_on_complete, active`,
      [Number(id), nm, clean(contactName, 120), email, clean(contactPhone, 40),
       notifyOnComplete === undefined ? null : !!notifyOnComplete, active === undefined ? null : !!active,
       address !== undefined, clean(address, 300)]
    );
    return rows[0] || null;
  }
  const { rows } = await query(
    `INSERT INTO clients (name, contact_name, contact_email, contact_phone, notify_on_complete, address)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (name) DO UPDATE SET active = true
     RETURNING id, name, contact_name, contact_email, contact_phone, address, notify_on_complete, active`,
    [nm, clean(contactName, 120), email, clean(contactPhone, 40), !!notifyOnComplete, clean(address, 300)]
  );
  return rows[0] || null;
}

// ── Creating work ────────────────────────────────────────────────────────────
// The fast path: any staff member can put a job on the board in one call. Only
// an address is genuinely required — everything else can be filled in later,
// because half of these are typed while the customer is still on the phone.
export async function createJob({
  type = 'delivery', clientId, source = 'manual', orderId, ticketId,
  customerName, phone, email, address, city, postal, lat, lng,
  pickupCompany, pickupName, pickupPhone, pickupAddress, pickupCity, pickupPostal, chargeAmount,
  jobDate, windowKey, windowStart, windowEnd,
  driverId, driver2Id, notes, items = [], shipmentType, services, appliance, issue, createdBy, vendorOrderId
} = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();

  const addr = clean(address, 300);
  if (!addr) throw new Error('A job needs an address — everything else can wait.');
  if (!JOB_TYPES[type]) throw new Error('Pick a job type.');

  const date = normalizeDate(jobDate, 'job date');
  const win = normalizeWindow({ windowKey, windowStart, windowEnd });
  const lines = (Array.isArray(items) ? items : [])
    .map((it) => ({
      description: clean(typeof it === 'string' ? it : it?.description, 1200),
      sku: clean(typeof it === 'string' ? null : it?.sku, 60),
      qty: Math.max(parseInt(typeof it === 'string' ? 1 : it?.qty, 10) || 1, 1)
    }))
    .filter((it) => it.description);

  // Unknown values are dropped rather than stored — a typo'd shipment type that
  // silently persists is worse than a blank one.
  const shipment = SHIPMENT_TYPES[shipmentType] ? shipmentType : null;
  const svc = [...new Set((Array.isArray(services) ? services : []).filter((k) => JOB_SERVICES[k]))];

  const author = {
    email: String(createdBy?.email || '').trim().toLowerCase() || null,
    name: String(createdBy?.name || '').trim() || null
  };

  // A service call is a visit against a TICKET — the customer's problem, which
  // routinely outlives one trip. Reuse the ticket when the caller names one
  // (a revisit); otherwise open a new one so the count of open service calls is
  // a count of problems, not of trips.
  let ticket = null;
  if (type === 'service_call') {
    ticket = ticketId
      ? await getTicket(ticketId)
      : await openTicket({
          clientId, customerName, phone, email, address, city, postal,
          appliance, issue: issue || notes, orderId, createdBy
        });
    if (!ticket) throw new Error('That service ticket no longer exists.');
  }

  const crew = normalizeCrew(driverId, driver2Id);

  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO jobs (type, status, client_id, source, order_id,
                         customer_name, phone, email, address, city, postal, lat, lng,
                         job_date, window_start, window_end, driver_id, notes,
                         created_by, created_by_name, shipment_type, ticket_id, services,
                         pickup_address, pickup_city, pickup_postal, charge_amount,
                         pickup_name, pickup_phone, driver2_id, pickup_company, vendor_order_id)
       VALUES ($1, $2, $3, $4, $5,
               $6, $7, $8, $9, $10, $11, $12, $13,
               $14, $15, $16, $17, $18, $19, $20, $21, $22, $23,
               $24, $25, $26, $27, $28, $29, $30, $31, $32)
       RETURNING id`,
      [type, date ? 'scheduled' : 'unscheduled',
       clientId ? Number(clientId) : null, source, orderId ? Number(orderId) : null,
       clean(customerName, 160), clean(phone, 40), clean(email, 200),
       addr, clean(city, 120), clean(postal, 20),
       coord(lat),
       coord(lng),
       date, win.start, win.end, crew.driverId, clean(notes, 1000),
       author.email, author.name, shipment, ticket ? ticket.id : null, svc,
       clean(pickupAddress, 300), clean(pickupCity, 120), clean(pickupPostal, 20),
       chargeAmount != null && chargeAmount !== '' && Number.isFinite(Number(chargeAmount)) && Number(chargeAmount) >= 0 ? Number(chargeAmount) : null,
       clean(pickupName, 160), clean(pickupPhone, 40),
       crew.driver2Id,
       clean(pickupCompany, 160),
       vendorOrderId ? Number(vendorOrderId) : null]
    );
    const id = rows[0].id;
    const { rows: num } = await client.query(
      `UPDATE jobs SET job_number = 'RS-' || (1000 + id) WHERE id = $1 RETURNING job_number`,
      [id]
    );
    for (const li of lines) {
      await client.query(
        'INSERT INTO job_items (job_id, description, sku, qty) VALUES ($1,$2,$3,$4)',
        [id, li.description, li.sku, li.qty]
      );
    }
    if (ticket && date) {
      await client.query(
        "UPDATE service_tickets SET status = 'scheduled' WHERE id = $1 AND status IN ('open','awaiting_parts')",
        [ticket.id]
      );
    }
    await logEvent(client, id, 'created', `${JOB_TYPES[type]}${date ? ` for ${date}` : ' (no date yet)'}`, author);
    return { id, jobNumber: num[0].job_number, ticketId: ticket?.id || null, ticketNumber: ticket?.ticket_number || null };
  });
}

// ── The board ────────────────────────────────────────────────────────────────
// Everything for one day, plus the unscheduled backlog, in one round trip.
export async function dispatchBoard(dateStr) {
  const empty = { date: dateStr, jobs: [], unscheduled: [], drivers: [], clients: [], moneyToConfirm: [], staleCount: 0 };
  if (!hasDb()) return empty;
  await ensureJobSchema();
  const date = normalizeDate(dateStr, 'board date') || torontoToday();

  const select = `
    SELECT j.id, j.job_number, j.type, j.status, j.source, j.order_id, j.client_id,
           j.customer_name, j.phone, j.email, j.address, j.city, j.postal,
           j.job_date, j.window_start, j.window_end, j.driver_id, j.driver2_id, j.seq, j.notes,
           j.fail_reason, j.created_by_name, j.created_at,
           j.shipment_type, j.services, j.ticket_id, j.outcome, j.parts_needed,
           j.trade_in_collected, j.trade_in_note,
           (j.pod_form IS NOT NULL) AS has_pod_form,
           j.time_in, j.time_out, j.pay_amount, j.charge_amount, j.invoice_id,
           j.collect_cash, j.collect_cash_note,
           j.pickup_address, j.pickup_city, j.pickup_postal,
           j.pickup_company, j.pickup_name, j.pickup_phone, j.vendor_order_id,
           t.ticket_number, t.appliance, t.issue,
           o.order_number,
           c.name AS client_name,
           COALESCE(u.name, u.email) AS driver_name,
           COALESCE(u2.name, u2.email) AS driver2_name,
           (SELECT COALESCE(json_agg(json_build_object('id', i.id, 'description', i.description, 'sku', i.sku, 'qty', i.qty,
                     -- A tick counts only for the day the stop is on now.
                     'loadedAt', CASE WHEN i.loaded_for IS NOT DISTINCT FROM j.job_date THEN i.loaded_at END,
                     'loadedBy', CASE WHEN i.loaded_for IS NOT DISTINCT FROM j.job_date THEN i.loaded_by END) ORDER BY i.id), '[]'::json)
              FROM job_items i WHERE i.job_id = j.id) AS items,
           -- What the driver captured at the door. Read as ids so the office can
           -- open the actual photo; proof nobody can look at is not proof.
           j.signature_path IS NOT NULL AS has_signature,
           (SELECT COALESCE(json_agg(p.id ORDER BY p.id), '[]'::json)
              FROM job_photos p WHERE p.job_id = j.id) AS photo_ids
      FROM jobs j
      LEFT JOIN clients c ON c.id = j.client_id
      LEFT JOIN users   u ON u.id = j.driver_id
      LEFT JOIN users   u2 ON u2.id = j.driver2_id
      LEFT JOIN service_tickets t ON t.id = j.ticket_id
      LEFT JOIN orders o ON o.id = j.order_id`;

  const [day, backlog, drivers, clients] = await Promise.all([
    // Cancelled stops come back with everything else and are separated below.
    // Filtering them out of the query is what made "cancel" look like "delete":
    // the card left the screen and the only trace was in job_events.
    query(`${select} WHERE j.job_date = $1
            ORDER BY j.driver_id NULLS FIRST, j.seq NULLS LAST, j.window_start NULLS LAST, j.id`, [date]),
    // The backlog: work that's on the books with no day yet. Capped — this is a
    // to-schedule pile, and if it's longer than this the board isn't the problem.
    query(`${select} WHERE j.job_date IS NULL AND j.status = 'unscheduled'
            ORDER BY j.created_at LIMIT 50`),
    query(`SELECT id, COALESCE(name, email) AS name, phone FROM users WHERE is_driver = true ORDER BY name NULLS LAST, email`),
    listClients()
  ]);

  const shape = (r) => ({
    id: r.id, jobNumber: r.job_number, type: r.type, status: r.status, source: r.source,
    orderId: r.order_id, orderNumber: r.order_number || null,
    customerName: r.customer_name, phone: r.phone, email: r.email,
    address: r.address, city: r.city, postal: r.postal,
    jobDate: r.job_date ? r.job_date.toISOString().slice(0, 10) : null,
    windowStart: r.window_start ? String(r.window_start).slice(0, 5) : null,
    windowEnd: r.window_end ? String(r.window_end).slice(0, 5) : null,
    driverId: r.driver_id, driverName: r.driver_name, seq: r.seq,
    driver2Id: r.driver2_id || null, driver2Name: r.driver2_name || null,
    notes: r.notes, failReason: r.fail_reason, createdByName: r.created_by_name,
    clientId: r.client_id || null,
    clientName: r.client_name,
    shipmentType: r.shipment_type || null,
    services: Array.isArray(r.services) ? r.services : [],
    ticketId: r.ticket_id || null, ticketNumber: r.ticket_number || null,
    appliance: r.appliance || null, issue: r.issue || null,
    outcome: r.outcome || null, partsNeeded: r.parts_needed || null,
    hasPodForm: !!r.has_pod_form,
    tradeInCollected: r.trade_in_collected ? r.trade_in_collected.toISOString() : null,
    tradeInNote: r.trade_in_note || null,
    timeIn: r.time_in ? r.time_in.toISOString() : null,
    timeOut: r.time_out ? r.time_out.toISOString() : null,
    payAmount: r.pay_amount == null ? null : Number(r.pay_amount),
    chargeAmount: r.charge_amount == null ? null : Number(r.charge_amount),
    collectCash: r.collect_cash == null ? null : Number(r.collect_cash),
    collectCashNote: r.collect_cash_note || null,
    invoiceId: r.invoice_id || null,
    pickupAddress: r.pickup_address || null, pickupCity: r.pickup_city || null,
    pickupPostal: r.pickup_postal || null,
    pickupCompany: r.pickup_company || null,
    vendorOrderId: r.vendor_order_id || null,
    pickupName: r.pickup_name || null, pickupPhone: r.pickup_phone || null,
    items: Array.isArray(r.items) ? r.items : [],
    hasSignature: !!r.has_signature,
    photoIds: Array.isArray(r.photo_ids) ? r.photo_ids : []
  });

  // A cancelled stop is off the board. It is still a row, still in job_events,
  // and still reachable by its order number through "Add order" — it is simply
  // not something the day has to look at.
  const jobs = day.rows.map(shape).filter((j) => j.status !== 'cancelled');
  const unscheduled = backlog.rows.map(shape);

  // What's still owed on the Bargain Bay orders behind these stops. Read live
  // every time the board loads: the driver is collecting the balance AS IT IS
  // NOW, and a figure stamped on the job at import would be wrong the moment
  // the office takes another deposit.
  const everyJob = [...jobs, ...unscheduled];
  const orderIds = everyJob.map((j) => j.orderId);
  const [balances, tradeIns, pending, queue, stale, noteCounts, extras, scopes] = await Promise.all([
    balancesForOrders(orderIds),
    tradeInsForOrders(orderIds),
    pendingCollectionsForJobs(everyJob.map((j) => j.id)),
    pendingCollectionQueue(),
    // Stops from before today that nobody ever closed. Only the number here —
    // the list itself is its own view — but the number has to be on the screen
    // the office already looks at, or nobody will ever go and find it.
    staleStopCount(),
    // Internal notes, and extras the crew did that nobody assigned: the office
    // reads these when it decides whether a bill needs adjusting.
    notesForJobs(everyJob.map((j) => j.id)),
    openExtras(),
    scopeForOrders(orderIds)
  ]);
  for (const j of everyJob) {
    j.crewNotes = noteCounts[j.id] || [];
    j.noteCount = j.crewNotes.length;
    j.extraCount = j.crewNotes.filter((n) => n.kind === 'extra' && !n.billedAt).length;
    const b = j.orderId ? balances.get(j.orderId) : null;
    j.balanceDue = b ? b.balanceDue : 0;
    j.invoiceNumber = b ? b.invoiceNumber : null;
    j.tradeIns = (j.orderId ? tradeIns.get(j.orderId) : null) || [];
    j.scope = (j.orderId ? scopes.get(j.orderId) : null) || null;
    // Reported by the driver, not yet counted by the office. The balance above
    // still says the money is owing — because until it is confirmed, it is.
    j.pendingCollections = pending.get(j.id) || [];
  }

  // The whole queue rides along with the board so the office sees yesterday's
  // unconfirmed money on today's screen.
  return { date, jobs, unscheduled, drivers: drivers.rows, clients, moneyToConfirm: queue, staleCount: stale, extras };
}

export async function getJob(id) {
  if (!hasDb()) return null;
  await ensureJobSchema();
  const { rows } = await query('SELECT * FROM jobs WHERE id = $1', [Number(id)]);
  if (!rows.length) return null;
  const { rows: items } = await query('SELECT id, description, sku, qty FROM job_items WHERE job_id = $1 ORDER BY id', [Number(id)]);
  const { rows: events } = await query(
    'SELECT event, detail, by_name, at FROM job_events WHERE job_id = $1 ORDER BY at, id', [Number(id)]
  );
  return { ...rows[0], items, events };
}

// Editing a job after it exists. The board could move a stop to another driver
// or another day and change nothing else — so a wrong phone number, a typo'd
// address or a customer who moved meant cancelling the job and typing it in
// again, which is exactly the dead end the Reopen button was added to kill.
//
// Only what's PASSED is written (undefined leaves a column alone), so a form
// that doesn't know about a field can never blank it.
//
// Money is deliberately not here: `charge_amount` goes through `setJobCharge`,
// which refuses to move a charge once the job has been invoiced. Type isn't here
// either — turning a delivery into a service call mid-life would orphan its
// ticket.
export async function updateJob(jobId, patch = {}, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const id = Number(jobId);
  const { rows: cur } = await query(
    'SELECT id, ticket_id, status, driver_id, driver2_id, charge_amount FROM jobs WHERE id = $1', [id]
  );
  if (!cur.length) throw new Error('Job not found.');

  const addr = patch.address === undefined ? undefined : clean(patch.address, 300);
  if (addr !== undefined && !addr) throw new Error('A job needs an address — everything else can wait.');

  const win = (patch.windowStart !== undefined || patch.windowEnd !== undefined || patch.windowKey !== undefined)
    ? normalizeWindow({ windowKey: patch.windowKey, windowStart: patch.windowStart, windowEnd: patch.windowEnd })
    : null;

  const sets = [];
  const vals = [id];
  const put = (col, value) => { if (value !== undefined) { vals.push(value); sets.push(`${col} = $${vals.length}`); } };

  put('client_id', patch.clientId === undefined ? undefined : (patch.clientId ? Number(patch.clientId) : null));
  // The crew, both seats, together — never one without the other.
  //
  // This used to write `driver2_id` alone, with no rule attached: the edit form
  // has a Driver box AND a With box, so changing the driver on it saved the
  // second seat and silently discarded the first. Worse, nothing stopped the
  // form putting the same person in both. Both seats now go through the same
  // normaliser as everywhere else, and a crew change from here is logged as a
  // crew change rather than buried in a list of edited field names.
  const crewTouched = patch.driverId !== undefined || patch.driver2Id !== undefined;
  let crew = null;
  if (crewTouched) {
    crew = normalizeCrew(
      patch.driverId === undefined ? cur[0].driver_id : patch.driverId,
      patch.driver2Id === undefined ? cur[0].driver2_id : patch.driver2Id
    );
    put('driver_id', crew.driverId);
    put('driver2_id', crew.driver2Id);
  }
  put('customer_name', patch.customerName === undefined ? undefined : clean(patch.customerName, 160));
  put('phone', patch.phone === undefined ? undefined : clean(patch.phone, 40));
  put('email', patch.email === undefined ? undefined : clean(patch.email, 200));
  put('address', addr);
  put('city', patch.city === undefined ? undefined : clean(patch.city, 120));
  put('postal', patch.postal === undefined ? undefined : clean(patch.postal, 20));
  put('notes', patch.notes === undefined ? undefined : clean(patch.notes, 1000));
  // Not a price we charge — an instruction to come back with cash — so it is
  // staff-level like the rest of the stop, not admin like charge_amount.
  put('collect_cash', patch.collectCash === undefined
    ? undefined
    : (patch.collectCash === null || patch.collectCash === '' || !(Number(patch.collectCash) > 0)
      ? null : Number(patch.collectCash)));
  put('collect_cash_note', patch.collectCashNote === undefined ? undefined : clean(patch.collectCashNote, 200));
  put('pickup_company', patch.pickupCompany === undefined ? undefined : clean(patch.pickupCompany, 160));
  put('pickup_name', patch.pickupName === undefined ? undefined : clean(patch.pickupName, 160));
  put('pickup_phone', patch.pickupPhone === undefined ? undefined : clean(patch.pickupPhone, 40));
  put('pickup_address', patch.pickupAddress === undefined ? undefined : clean(patch.pickupAddress, 300));
  put('pickup_city', patch.pickupCity === undefined ? undefined : clean(patch.pickupCity, 120));
  put('pickup_postal', patch.pickupPostal === undefined ? undefined : clean(patch.pickupPostal, 20));
  put('shipment_type', patch.shipmentType === undefined
    ? undefined : (SHIPMENT_TYPES[patch.shipmentType] ? patch.shipmentType : null));
  put('services', patch.services === undefined
    ? undefined : [...new Set((Array.isArray(patch.services) ? patch.services : []).filter((k) => JOB_SERVICES[k]))]);
  // Coordinates come from the address autocomplete and belong WITH the address —
  // keeping stale ones would route the driver to where the customer used to be.
  if (addr !== undefined) {
    put('lat', coord(patch.lat));
    put('lng', coord(patch.lng));
  }
  if (patch.jobDate !== undefined) {
    const date = patch.jobDate === null || patch.jobDate === '' ? null : normalizeDate(patch.jobDate, 'job date');
    put('job_date', date);
    // A stop with no day is back in the pile; one that gets a day is scheduled
    // again — the same rule assignJob follows.
    sets.push(`status = CASE WHEN $${vals.length}::date IS NULL AND status = 'scheduled' THEN 'unscheduled'
                             WHEN $${vals.length}::date IS NOT NULL AND status = 'unscheduled' THEN 'scheduled'
                             ELSE status END`);
  }
  if (win) { put('window_start', win.start); put('window_end', win.end); }

  if (sets.length) {
    await query(`UPDATE jobs SET ${sets.join(', ')} WHERE id = $1`, vals);
  }

  // Items are replaced wholesale — the form hands back the list as it should now
  // read, and diffing free text by hand would be worse than rewriting three rows.
  if (Array.isArray(patch.items)) {
    const lines = patch.items
      .map((it) => ({
        description: clean(typeof it === 'string' ? it : it?.description, 300),
        sku: clean(typeof it === 'string' ? null : it?.sku, 60),
        qty: Math.max(parseInt(typeof it === 'string' ? 1 : it?.qty, 10) || 1, 1)
      }))
      .filter((it) => it.description);
    // The edit form sends the items back as one comma-separated box, on every
    // save, with no SKUs. Rewriting them when nothing changed threw away each
    // item's SKU (and with it the driver's pictures), its loading tick and its
    // delivered answer. So: unchanged text leaves the rows alone, and a line that
    // survives an edit keeps what we knew about it.
    const { rows: old } = await query(
      'SELECT description, sku, qty, delivered, loaded_at, loaded_by, loaded_for FROM job_items WHERE job_id = $1 ORDER BY id', [id]);
    const flat = (xs) => xs.flatMap((x) => String(x.description || '').split(',')).map((s) => s.trim()).filter(Boolean).join(',');
    const bare = patch.items.every((it) => typeof it === 'string' || !it?.sku);
    if (!(bare && flat(old) === flat(lines))) {
      await query('DELETE FROM job_items WHERE job_id = $1', [id]);
      const spare = [...old];
      for (const li of lines) {
        const at = spare.findIndex((o) => o.description === li.description);
        const was = at >= 0 ? spare.splice(at, 1)[0] : null;
        await query(
          `INSERT INTO job_items (job_id, description, sku, qty, delivered, loaded_at, loaded_by, loaded_for)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date)`,
          [id, li.description, li.sku || was?.sku || null, li.qty, was?.delivered ?? null,
            was?.loaded_at ?? null, was?.loaded_by ?? null, was?.loaded_for ?? null]);
      }
    }
  }

  // The appliance and the fault live on the TICKET — the customer's problem —
  // not on the visit, so a correction has to land there or the next revisit
  // still carries the wrong one.
  if (cur[0].ticket_id && (patch.appliance !== undefined || patch.issue !== undefined)) {
    await query(
      `UPDATE service_tickets SET
         appliance = COALESCE($2, appliance),
         issue     = COALESCE($3, issue)
       WHERE id = $1`,
      [cur[0].ticket_id, clean(patch.appliance, 200), clean(patch.issue, 2000)]
    );
  }

  // The charge box on the edit form was writing nowhere. It is rendered on the
  // form, prefilled from the job, sent with every save — and `updateJob` had no
  // column for it, so the number was silently discarded and the office was left
  // told to "set it later on the Billing tab", which for a job with no client
  // company is a tab it can never appear on.
  //
  // It goes through `setJobCharge` rather than being written here, so the rule
  // that matters still holds: a charge that is already on an invoice cannot be
  // moved. Only sent when it actually CHANGED — otherwise editing the address of
  // an invoiced job would be refused over a number nobody touched.
  if (patch.chargeAmount !== undefined) {
    const next = patch.chargeAmount === null || patch.chargeAmount === '' ? null : Number(patch.chargeAmount);
    const now = cur[0].charge_amount == null ? null : Number(cur[0].charge_amount);
    if (next !== now) await setJobCharge(id, { amount: patch.chargeAmount, note: patch.chargeNote }, by);
  }

  await withTransaction(async (client) => {
    await logEvent(client, id, 'edited', Object.keys(patch).join(', ').slice(0, 400), by);
    // A crew change is not an edited field name. Logged in the same shape
    // assignJob uses, so the stop's history reads as one story whichever screen
    // took the name off.
    if (crew && (crew.driverId !== cur[0].driver_id || crew.driver2Id !== cur[0].driver2_id)) {
      await logEvent(
        client, id, 'assigned',
        `${crew.driverId ? `driver #${crew.driverId}` : 'unassigned'}${crew.driver2Id ? ` + #${crew.driver2Id}` : ''}`
        + ' · from the edit form',
        by
      );
    }
  });
  return getJob(id);
}

// ── Moving work around ───────────────────────────────────────────────────────
// Assign (or unassign) a job: driver, day, and position in that driver's run.
// Putting a job on a day is what moves it from 'unscheduled' to 'scheduled';
// clearing the day sends it back to the backlog.
export async function assignJob(jobId, { driverId, driver2Id, jobDate, seq } = {}, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const id = Number(jobId);
  const date = jobDate === null ? null : normalizeDate(jobDate, 'job date');
  const drv = driverId === null || driverId === '' ? null : Number(driverId);

  const { rows: cur } = await query('SELECT status, job_date, driver_id, driver2_id FROM jobs WHERE id = $1', [id]);
  if (!cur.length) throw new Error('Job not found.');
  if (['done', 'failed', 'cancelled'].includes(cur[0].status)) {
    throw new Error(`That stop is ${cur[0].status} — hit Reopen on the card first, then reassign it.`);
  }

  const nextDate = jobDate === undefined ? cur[0].job_date : date;
  const drv2 = driver2Id === null || driver2Id === '' ? null : Number(driver2Id);
  const crew = normalizeCrew(
    driverId === undefined ? cur[0].driver_id : drv,
    driver2Id === undefined ? cur[0].driver2_id : drv2
  );
  const nextDrv = crew.driverId;
  const nextDrv2 = crew.driver2Id;
  // Losing somebody off a stop is worth saying out loud, and it used to happen
  // in silence: the second seat was quietly emptied whenever it collided with
  // the first, and the only record was an 'assigned' line that no longer
  // mentioned them. History is where anybody goes to see it now, so the note
  // has to name the id.
  const dropped = cur[0].driver2_id && cur[0].driver2_id !== nextDrv2 && cur[0].driver2_id !== nextDrv
    ? cur[0].driver2_id : null;

  // seq is only written when it is actually given. It used to be set to $4
  // unconditionally, so every other thing this function does — changing the
  // driver, pairing a second one, moving the day — silently wiped the stop's
  // position in the run. Harmless when nothing was ordered; now that the board
  // numbers the day, it quietly reshuffles somebody's route.
  const keepSeq = seq === undefined;
  const { rows } = await query(
    `UPDATE jobs SET
       driver_id  = $2,
       driver2_id = $5,
       job_date   = $3,
       seq        = CASE WHEN $6 THEN seq ELSE $4 END,
       status     = CASE WHEN $3::date IS NULL THEN 'unscheduled'
                         WHEN status = 'unscheduled' THEN 'scheduled'
                         WHEN status IN ('on_the_way','arrived') AND job_date IS DISTINCT FROM $3::date THEN 'scheduled'
                         ELSE status END,
       -- Moved to another day before it finished: that day's clock goes with it,
       -- or finishing it later counts as days on site.
       started_at = CASE WHEN status IN ('on_the_way','arrived') AND job_date IS DISTINCT FROM $3::date THEN NULL ELSE started_at END,
       arrived_at = CASE WHEN status IN ('on_the_way','arrived') AND job_date IS DISTINCT FROM $3::date THEN NULL ELSE arrived_at END,
       time_in    = CASE WHEN status IN ('on_the_way','arrived') AND job_date IS DISTINCT FROM $3::date THEN NULL ELSE time_in END
     WHERE id = $1
     RETURNING id, job_number, driver_id, driver2_id, job_date, seq, status`,
    [id, nextDrv, nextDate, seq == null ? null : Number(seq), nextDrv2, keepSeq]
  );
  // ...except when the stop changes hands. A position only means something
  // inside one person's run, and carrying "4" into another driver's column puts
  // it in the middle of a route it was never part of.
  if (keepSeq && nextDrv !== cur[0].driver_id) {
    await query('UPDATE jobs SET seq = NULL WHERE id = $1', [id]);
    rows[0].seq = null;
  }
  const j = rows[0];
  await withTransaction((client) => logEvent(
    client, id, 'assigned',
    `${j.driver_id ? `driver #${j.driver_id}` : 'unassigned'}${j.driver2_id ? ` + #${j.driver2_id}` : ''}`
    + `${j.job_date ? ` · ${j.job_date.toISOString().slice(0, 10)}` : ' · no date'}`
    + `${dropped ? ` · #${dropped} came off the stop` : ''}`,
    by
  ));
  return j;
}

// Reorder one driver's day in a single call — the board sends the whole column
// after a move, so positions can never end up with gaps or duplicates.
//
// It ONLY writes `seq`, and only on the stops that driver actually owns.
// It used to write `driver_id` and `job_date` on every id it was handed, which
// turned a reorder into a reassignment: a driver's column also shows the stops
// he is RIDING on as somebody's second man, so nudging one card up in Ruban's
// column quietly made Ruban the primary driver of every paired stop in it — and
// those stops vanished out of the column of the driver who was really running
// them. Moving a stop is assignJob's job; this one only changes the running
// order. A stop the caller doesn't own is skipped, not stolen.
export async function resequence(driverId, dateStr, orderedJobIds = [], by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const ids = (orderedJobIds || []).map((n) => Number(n)).filter(Number.isFinite);
  if (!ids.length) return { updated: 0 };
  const drv = driverId ? Number(driverId) : null;

  // Whose stops these actually are. A column can hold three kinds of card and
  // only the first may be renumbered here.
  const { rows: owned } = await query(
    `SELECT id FROM jobs WHERE id = ANY($1::int[]) AND driver_id IS NOT DISTINCT FROM $2`,
    [ids, drv]
  );
  const mine = new Set(owned.map((r) => r.id));
  const order = ids.filter((id) => mine.has(id));
  const skipped = ids.length - order.length;
  if (!order.length) return { updated: 0, skipped };

  await withTransaction(async (client) => {
    for (let i = 0; i < order.length; i++) {
      await client.query('UPDATE jobs SET seq = $2 WHERE id = $1', [order[i], i + 1]);
    }
    await logEvent(
      client, order[0], 'resequenced',
      `${order.length} stop(s) reordered${skipped ? ` (${skipped} riding along, left where they were)` : ''}`,
      by
    );
  });
  return { updated: order.length, skipped };
}

// Status moves. 'failed' demands a reason — a stop that didn't happen is
// information, and "no reason given" is how it gets lost.
export async function setJobStatus(jobId, status, { failReason, note, at } = {}, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  if (!JOB_STATUSES[status]) throw new Error('Unknown job status.');
  if (status === 'failed' && !FAIL_REASONS[failReason]) {
    throw new Error('Say why it couldn\'t be completed — otherwise nobody can act on it.');
  }
  const id = Number(jobId);
  const stamp = {
    on_the_way: 'started_at',
    arrived: 'arrived_at',
    done: 'completed_at',
    failed: 'completed_at'
  }[status];
  // The clock runs off the taps, not off the close-out form.
  //
  // time_in / time_out are the numbers everything downstream reads — the hours
  // on the pay report, the minutes a stop took, what a delivery cost against
  // what it earned. They used to be written only when somebody filled in the
  // finish form, so a driver who tapped Arrived and then forgot to close out
  // left NO time at all, and a stop closed out an hour later at the depot
  // recorded that hour as time on site. Stamping them here means the times are
  // captured the moment the driver touches the phone, and the finish form only
  // ever corrects them. COALESCE throughout: a replayed tap off the offline
  // queue must never move a time that is already recorded.
  // A tap queued with no signal carries its own time. Believed only if recent
  // and not in the future — a phone's clock can be anything.
  const tapped = Date.parse(at || '');
  const when = tapped > Date.now() - 3 * 86400000 && tapped < Date.now() + 300000
    ? new Date(tapped).toISOString() : null;
  const stampNow = `COALESCE($4::timestamptz, now())`;
  const clock = {
    arrived: `, time_in  = COALESCE(time_in, ${stampNow})`,
    done:    `, time_out = COALESCE(time_out, ${stampNow})`,
    failed:  `, time_out = COALESCE(time_out, CASE WHEN time_in IS NULL OR ${stampNow} - time_in <= interval '18 hours' THEN ${stampNow} END)`
  }[status] || '';

  const { rows } = await query(
    `UPDATE jobs SET status = $2,
            fail_reason = CASE WHEN $2 = 'failed' THEN $3 ELSE NULL END
            ${stamp ? `, ${stamp} = COALESCE(${stamp}, ${stampNow})` : ''}${clock}
      WHERE id = $1
      RETURNING id, job_number, status, order_id`,
    [id, status, status === 'failed' ? failReason : null, ...(stamp || clock ? [when] : [])]
  );
  if (!rows.length) throw new Error('Job not found.');
  await withTransaction((client) => logEvent(
    client, id, status,
    status === 'failed' ? `${FAIL_REASONS[failReason]}${note ? ` — ${note}` : ''}` : (note || null),
    by
  ));
  // A stop that didn't happen is the one the office has to act on TODAY —
  // rebook it, ring the customer, send someone back. Waiting for whoever next
  // opens the board to notice is how it becomes tomorrow's angry phone call.
  //
  // AWAITED, not fired and forgotten. This runs in a serverless function: the
  // moment the response goes out the instance is frozen, and a send still in
  // flight is simply abandoned. That is why some completions were emailed and
  // some weren't — a race nobody could see. Still best-effort: sendEmail never
  // throws, and the catch is there so a mail problem can never fail a stop the
  // driver is standing in a doorway waiting on.
  if (status === 'failed') {
    await emailJobFailed(id, failReason, note).catch((e) => console.error('failed-stop email failed', e.message));
  }
  await pickupHook(id, status, { failReason, note });
  return rows[0];
}

// "On the way" tapped on the wrong stop. Only a stop that is still on the way can
// be put back (not one already arrived/finished), and it goes back to Scheduled
// with the start stamp cleared so the office doesn't see a trip that never began.
export async function undoOnTheWay(jobId, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const id = Number(jobId);
  const { rows } = await query(
    `UPDATE jobs SET status = 'scheduled', started_at = NULL
      WHERE id = $1 AND status = 'on_the_way'
      RETURNING id, job_number, status`,
    [id]
  );
  if (!rows.length) return null;
  await withTransaction((client) => logEvent(client, id, 'scheduled', 'On the way was undone by the driver', by));
  return rows[0];
}

// A collection from a vendor (Lane B) has a vendor order behind it that has to hear how the stop went.
// Lazy import, best-effort: it imports this module, and a marketplace hiccup must never fail a stop.
async function pickupHook(jobId, status, detail) {
  try { const { onPickupJobStatus } = await import('./vendor-pickup'); await onPickupJobStatus(jobId, status, detail); }
  catch (e) { console.error('vendor pickup hook failed', e?.message || e); }
}

export async function cancelJob(jobId, reason, by) {
  return setJobStatus(jobId, 'cancelled', { note: reason }, by);
}

// Put a closed job back on the board. Cancelling or finishing a stop is not a
// decision anyone should need a developer to undo — a customer rings back, a
// driver taps Done on the wrong card, a cancelled delivery is rebooked for
// Thursday. assignJob already refused to touch a closed job and told people to
// "reopen it first"; there was nothing to click.
//
// The signature, the photos and the money recorded are deliberately KEPT:
// reopening says the work isn't finished, not that it never happened.
//
// The FINISH TIME is not kept, because it is now stamped the moment a driver
// taps Done and only ever written once. Leaving it behind would mean a stop
// reopened at 2pm and genuinely finished at 4pm still reported 2pm — and that
// number is what the profit report bills an hour against. The times that are
// cleared are written into the job's history first, so nothing is actually lost.
export async function reopenJob(jobId, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const id = Number(jobId);
  const { rows: cur } = await query('SELECT status, job_date, time_in, time_out FROM jobs WHERE id = $1', [id]);
  if (!cur.length) throw new Error('Job not found.');
  if (!['done', 'failed', 'cancelled'].includes(cur[0].status)) {
    throw new Error('That job is already open.');
  }
  const had = [torontoTime(cur[0].time_in), torontoTime(cur[0].time_out)].filter(Boolean).join('–');
  const { rows } = await query(
    `UPDATE jobs SET
       status       = CASE WHEN job_date IS NULL THEN 'unscheduled' ELSE 'scheduled' END,
       fail_reason  = NULL,
       completed_at = NULL,
       time_in      = NULL,
       time_out     = NULL
     WHERE id = $1
     RETURNING id, job_number, status, job_date, driver_id`,
    [id]
  );
  await withTransaction((client) => logEvent(
    client, id, 'reopened',
    `was ${cur[0].status}${had ? ` · cleared the recorded times (${had})` : ''}`, by
  ));
  return rows[0];
}

// The way back for a stop that is off the board.
//
// Reopen lives on the card, and a cancelled stop has no card any more — so the
// button that undoes a cancellation was only ever reachable from the Cancelled
// column, and that column is gone. A cancelled Bargain Bay order already had a
// second door, typing its order number into Add order; a client job or a
// service call had none at all. This is that door for anything with a job
// number on it.
//
// It comes back on the day it was booked for, not the day being looked at. A
// stop cancelled last Tuesday belongs to last Tuesday until somebody decides
// otherwise, and quietly dragging it onto today would be a scheduling decision
// made by a text box.
export async function reopenJobByNumber(jobNumber, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  // 'RS-1023', 'rs 1023' and a bare '1023' are the same stop to somebody
  // reading a number off a run sheet.
  const typed = String(jobNumber || '').trim();
  if (!typed) throw new Error('Which stop?');
  const digits = typed.replace(/\D/g, '');
  const num = digits ? `RS-${digits}` : typed;
  const { rows } = await query(
    'SELECT id, job_number, status FROM jobs WHERE upper(job_number) = upper($1)',
    [num]
  );
  const j = rows[0];
  if (!j) throw new Error(`No stop called ${num}. Check the number — it looks like RS-1023.`);
  // reopenJob refuses an open job too, but it does it without naming the stop,
  // and the number is the only thing the person typing has to go on.
  if (!['done', 'failed', 'cancelled'].includes(j.status)) {
    throw new Error(`${j.job_number} is already on the board.`);
  }
  const job = await reopenJob(j.id, by);
  return {
    id: job.id,
    jobNumber: job.job_number,
    status: job.status,
    was: j.status,
    jobDate: job.job_date ? job.job_date.toISOString().slice(0, 10) : null
  };
}

// Where the office copy of a dispatch email goes: the coordinator's desk, which
// is what "a shared inbox later" turned into. Still env-overridable, and still
// never a Bargain Bay address. Defined in lib/constants.js so the board, the
// letterhead and the reply-to can't drift apart.
const DISPATCH_INBOX = dispatchDesk;

// Who hears that a stop is finished. Before this, `clients.notify_on_complete`
// was collected in the form, stored in the table, and read by nothing — the
// client company found out their delivery had happened by asking.
//
// Best-effort and always after the fact: a mail hiccup must never fail a
// completion the driver is standing in a doorway waiting on.
async function emailJobComplete(jobId) {
  const { rows } = await query(
    `SELECT j.job_number, j.type, j.customer_name, j.address, j.city, j.postal,
            j.time_in, j.time_out, j.outcome, j.parts_needed, j.signed_by, j.notes,
            o.order_number,
            c.name AS client_name, c.contact_email, c.notify_on_complete,
            t.ticket_number, t.appliance,
            COALESCE(u.name, u.email) AS driver_name,
            (SELECT count(*)::int FROM job_photos p WHERE p.job_id = j.id) AS photos
       FROM jobs j
       LEFT JOIN clients c ON c.id = j.client_id
       LEFT JOIN orders  o ON o.id = j.order_id
       LEFT JOIN users   u ON u.id = j.driver_id
       LEFT JOIN service_tickets t ON t.id = j.ticket_id
      WHERE j.id = $1`,
    [Number(jobId)]
  );
  const j = rows[0];
  if (!j) return;

  // Toronto, explicitly. This runs on a UTC server: without the zone the office
  // was emailed "8:02 pm" for a stop the driver finished at 4:02.
  const when = torontoTime;
  const line = (label, value) => (value ? `<tr><td style="padding:3px 12px 3px 0;color:#6B625B">${esc(label)}</td><td style="padding:3px 0"><b>${esc(value)}</b></td></tr>` : '');
  const what = j.type === 'service_call'
    ? `Service call${j.appliance ? ` — ${j.appliance}` : ''}`
    : 'Delivery';
  const html = `
    <p>${esc(what)} <b>${esc(j.job_number)}</b> is complete.</p>
    <table style="border-collapse:collapse;font-size:14px">
      ${line('Customer', j.customer_name)}
      ${line('Address', [j.address, j.city, j.postal].filter(Boolean).join(', '))}
      ${line('Order', j.order_number)}
      ${line('Ticket', j.ticket_number)}
      ${line('Driver', j.driver_name)}
      ${line('On site', [when(j.time_in), when(j.time_out)].filter(Boolean).join(' – '))}
      ${line('Outcome', j.outcome ? SERVICE_OUTCOMES[j.outcome] || j.outcome : null)}
      ${line('Parts still needed', j.parts_needed)}
      ${line('Signed by', j.signed_by)}
      ${line('Photos', j.photos ? String(j.photos) : null)}
      ${line('Notes', j.notes)}
    </table>`;

  const subject = `${j.job_number} complete — ${j.customer_name || what}`;
  // Dispatch is RS Solutions, so its mail lands in the RS inbox. Left to the
  // default, sendEmail falls back to NOTIFY_EMAIL — a Bargain Bay gmail — and
  // the people running the runs would never see it.
  const sends = [sendEmail({ to: DISPATCH_INBOX(), subject: `[Dispatch] ${subject}`, html, brand: 'rs_solutions' })];
  // The client company only hears about it if they asked to.
  if (j.notify_on_complete && j.contact_email) {
    sends.push(sendEmail({
      to: j.contact_email,
      subject,
      html: `<p>Hello ${esc(j.client_name || '')},</p>${html}<p>Proof of delivery is on file — reply to this email if you need it.</p>`,
      brand: 'rs_solutions'
    }));
  }
  await Promise.allSettled(sends);
}

// The other half of "tell somebody": a stop that couldn't be completed. Office
// only — the client hears from a person, not from an automated apology.
async function emailJobFailed(jobId, failReason, note) {
  const { rows } = await query(
    `SELECT j.job_number, j.customer_name, j.phone, j.address, j.city, j.postal, j.job_date,
            o.order_number, c.name AS client_name, COALESCE(u.name, u.email) AS driver_name
       FROM jobs j
       LEFT JOIN clients c ON c.id = j.client_id
       LEFT JOIN orders  o ON o.id = j.order_id
       LEFT JOIN users   u ON u.id = j.driver_id
      WHERE j.id = $1`,
    [Number(jobId)]
  );
  const j = rows[0];
  if (!j) return;
  const why = FAIL_REASONS[failReason] || failReason || 'No reason given';
  await sendEmail({
    to: DISPATCH_INBOX(),
    subject: `[Dispatch] ${j.job_number} COULDN'T BE COMPLETED — ${why}`,
    brand: 'rs_solutions',
    html: `
      <p><b>${esc(j.job_number)}</b>${j.order_number ? ` (${esc(j.order_number)})` : ''} was not completed.</p>
      <p style="font-size:16px"><b>${esc(why)}</b>${note ? ` — ${esc(note)}` : ''}</p>
      <p>${esc(j.customer_name || '')}${j.phone ? ` · ${esc(j.phone)}` : ''}<br>
         ${esc([j.address, j.city, j.postal].filter(Boolean).join(', '))}</p>
      <p>Driver: ${esc(j.driver_name || 'unassigned')}${j.client_name ? ` · Client: ${esc(j.client_name)}` : ''}</p>
      <p>It needs rebooking — reopen it on the board and give it a new day.</p>`
  });
}

// The signed form, sanitised on the way in. Whatever the phone sends, what gets
// stored is the shape the printed POD reads back — a driver's app version can
// never widen it, and a malformed queue replay can never poison it.
export const POD_ANSWERS = { yes: 'Yes', no: 'No' };
function normalizePodForm(input) {
  let f = input;
  if (typeof f === 'string') { try { f = JSON.parse(f); } catch { return null; } }
  if (!f || typeof f !== 'object') return null;
  const answer = (v) => (POD_ANSWERS[v] ? v : null);
  const out = {
    productDamageFree: answer(f.productDamageFree),
    propertyDamageFree: answer(f.propertyDamageFree),
    explanation: clean(f.explanation, 2000),
    printName: clean(f.printName, 160),
    // Pickups only: why nobody signed. Printed on the form so a missing
    // signature is never mistaken for a forgotten one.
    noSignatureReason: clean(f.noSignatureReason, 300),
    items: (Array.isArray(f.items) ? f.items : []).slice(0, 20).map((it) => ({
      description: clean(it?.description, 300),
      make: clean(it?.make, 120),
      model: clean(it?.model, 120),
      serial: clean(it?.serial, 120),
      sku: clean(it?.sku, 120),
      delivered: it?.delivered !== false,
      notes: clean(it?.notes, 300)
    })).filter((it) => it.description || it.make || it.model)
  };
  const empty = !out.productDamageFree && !out.propertyDamageFree && !out.explanation
    && !out.printName && out.items.length === 0;
  return empty ? null : JSON.stringify(out);
}

// The stop's own history, for the office. `job_events` has recorded every
// assignment, status move, payment and correction all along and nothing ever
// showed it — so "Ardy's name got erased and I don't know how" had no answer to
// look up. Now it does.
// The driver showed the code. Only ever set forward — a replay off the offline
// queue, or a second showing because the customer's camera wouldn't focus, must
// not move the moment it was first asked.
export async function markReviewAsked(jobId) {
  if (!hasDb()) return null;
  await ensureJobSchema();
  const { rows } = await query(
    `UPDATE jobs SET review_asked_at = COALESCE(review_asked_at, now())
      WHERE id = $1 RETURNING id, review_asked_at`,
    [Number(jobId)]
  );
  return rows[0] || null;
}

export async function jobHistory(jobId) {
  if (!hasDb()) return [];
  await ensureJobSchema();
  const { rows } = await query(
    `SELECT e.event, e.detail, e.by_name, e.at
       FROM job_events e WHERE e.job_id = $1 ORDER BY e.at, e.id`,
    [Number(jobId)]
  );
  // Driver ids are what the log stores (a name would go stale); the office reads
  // names. Swapped in on the way out so history never has to be re-written.
  const ids = [...new Set(
    rows.flatMap((r) => [...String(r.detail || '').matchAll(/#(\d+)/g)].map((m) => Number(m[1])))
  )];
  const nameOf = new Map();
  if (ids.length) {
    const { rows: people } = await query(
      'SELECT id, COALESCE(NULLIF(name,\'\'), email) AS name FROM users WHERE id = ANY($1::int[])', [ids]
    );
    people.forEach((p) => nameOf.set(String(p.id), p.name));
  }
  return rows.map((r) => ({
    event: r.event,
    detail: String(r.detail || '').replace(/#(\d+)/g, (m, n) => nameOf.get(n) || m),
    byName: r.by_name || null,
    at: r.at ? r.at.toISOString() : null
  }));
}

// ── Money still to collect ───────────────────────────────────────────────────
// What a customer still owes on the orders behind these jobs, live from the
// invoice ledger rather than copied onto the job — a deposit taken this morning
// has to change what the driver is told to collect this afternoon.
//
// Deliberately its own query with its own catch: the board is the day's work and
// must still render if anything about the invoice tables is off.
export async function balancesForOrders(orderIds = []) {
  const ids = [...new Set(orderIds.filter((n) => Number.isFinite(Number(n))).map(Number))];
  if (!hasDb() || !ids.length) return new Map();
  try {
    const { rows } = await query(
      `SELECT i.order_id,
              i.number,
              GREATEST(i.total - COALESCE((SELECT SUM(p.amount) FROM invoice_payments p
                                            WHERE p.invoice_id = i.id), 0), 0) AS balance
         FROM invoices i
        WHERE i.order_id = ANY($1) AND i.status IN ('open','partial')
        ORDER BY i.order_id, i.id DESC`,
      [ids]
    );
    const out = new Map();
    // One live invoice per order is the rule; if history ever left two, the
    // newest wins (ORDER BY above) rather than the two being added together.
    for (const r of rows) {
      if (out.has(r.order_id)) continue;
      out.set(r.order_id, { balanceDue: round2(Number(r.balance) || 0), invoiceNumber: r.number || null });
    }
    return out;
  } catch (e) {
    console.error('dispatch balance lookup failed', e.message);
    return new Map();
  }
}

// ── Loose ends ───────────────────────────────────────────────────────────────
// Every stop whose day has been and gone that nobody ever closed.
//
// These have always existed and there has never been anywhere to see them. The
// board is one day at a time, so a stop from last Tuesday is only visible by
// knowing to go back to Tuesday — and nobody goes looking for work they have
// forgotten about. The driver's phone was carrying them instead, every one of
// them, stacked on top of this morning's first delivery; taking them off that
// screen is only half an answer if the office still can't see them.
//
// A stale stop is not a bug to be swept. Each one is a real question with a
// different answer — it happened and nobody tapped Done, it never happened, it
// is still owed to a customer, or it should never have been raised — so this
// lists them with what is known about each and leaves the deciding to a person.
const STALE_LIMIT = 300;

export async function staleStops() {
  if (!hasDb()) return { today: null, rows: [], owing: 0, oldest: null, capped: false };
  await ensureJobSchema();
  const today = torontoToday();
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.job_date, j.type, j.status, j.notes,
            j.customer_name, j.phone, j.address, j.city,
            j.started_at, j.arrived_at, j.time_in, j.time_out,
            j.signature_path IS NOT NULL AS has_signature,
            (SELECT count(*) FROM job_photos p WHERE p.job_id = j.id) AS photo_count,
            -- Money a driver reported taking on a stop nobody ever closed. It is
            -- the one thing on this list that is somebody's cash right now.
            (SELECT COALESCE(SUM(k.amount), 0) FROM job_collections k
              WHERE k.job_id = j.id AND k.status = 'pending') AS reported,
            j.order_id, o.order_number, c.name AS client_name,
            COALESCE(u.name, u.email)   AS driver_name,
            COALESCE(u2.name, u2.email) AS mate_name
       FROM jobs j
       LEFT JOIN orders o  ON o.id  = j.order_id
       LEFT JOIN clients c ON c.id  = j.client_id
       LEFT JOIN users u   ON u.id  = j.driver_id
       LEFT JOIN users u2  ON u2.id = j.driver2_id
      WHERE j.job_date IS NOT NULL
        AND j.job_date < $1::date
        AND j.status NOT IN ('done', 'failed', 'cancelled')
      ORDER BY j.job_date, j.driver_id NULLS FIRST, j.seq NULLS LAST, j.id
      LIMIT ${STALE_LIMIT + 1}`,
    [today]
  );
  // Say so rather than quietly showing 300 of 340. A truncated list of things
  // nobody has dealt with reads exactly like a complete one.
  const capped = rows.length > STALE_LIMIT;
  const kept = capped ? rows.slice(0, STALE_LIMIT) : rows;

  const balances = await balancesForOrders(kept.map((r) => r.order_id));
  const day = (d) => (d ? d.toISOString().slice(0, 10) : null);
  const out = kept.map((r) => {
    const bal = r.order_id ? balances.get(r.order_id) : null;
    const on = day(r.job_date);
    return {
      id: r.id, jobNumber: r.job_number, date: on,
      daysAgo: on ? Math.round((new Date(`${today}T12:00:00Z`) - new Date(`${on}T12:00:00Z`)) / 86400000) : null,
      type: r.type, status: r.status,
      customerName: r.customer_name || null, phone: r.phone || null,
      where: [r.address, r.city].filter(Boolean).join(', ') || null,
      notes: r.notes || null,
      driverName: r.driver_name || null, mateName: r.mate_name || null,
      orderNumber: r.order_number || null,
      clientName: r.client_name || (r.order_number ? 'Bargain Bay' : null),
      // The clock, because it is the loudest evidence of what actually happened:
      // a stop clocked in and never out is one somebody DID and forgot to close.
      timeIn: r.time_in ? r.time_in.toISOString() : (r.arrived_at ? r.arrived_at.toISOString() : null),
      timeOut: r.time_out ? r.time_out.toISOString() : null,
      leftAt: r.started_at ? r.started_at.toISOString() : null,
      hasSignature: !!r.has_signature,
      photoCount: Number(r.photo_count) || 0,
      reported: round2(Number(r.reported) || 0),
      balanceDue: bal ? bal.balanceDue : 0,
      invoiceNumber: bal ? bal.invoiceNumber : null
    };
  });

  return {
    today,
    rows: out,
    capped,
    // What is still owing across the lot of it. A stale stop with a balance on it
    // is a delivery the customer may already have — and money nobody is chasing.
    owing: round2(out.reduce((a, r) => a + (r.balanceDue || 0), 0)),
    oldest: out.length ? out[0].date : null
  };
}

// Just the number, for the tab. Cheap enough to run with every board load, and
// a count nobody can see is a count nobody acts on.
export async function staleStopCount() {
  if (!hasDb()) return 0;
  try {
    const { rows } = await query(
      `SELECT count(*)::int AS n FROM jobs
        WHERE job_date IS NOT NULL AND job_date < $1::date
          AND status NOT IN ('done', 'failed', 'cancelled')`,
      [torontoToday()]
    );
    return rows[0]?.n || 0;
  } catch (e) {
    console.error('stale stop count failed', e.message);
    return 0;
  }
}

// What a driver SAYS they came back with, on stops that are on this board.
//
// Reads only — nothing here touches an invoice. The money becomes a payment in
// lib/door-money.js, when somebody in the office confirms it; until then this is
// what makes an unconfirmed $500 visible instead of it looking like a customer
// who simply hasn't paid.
export async function pendingCollectionsForJobs(jobIds = []) {
  const ids = [...new Set(jobIds.filter((n) => Number.isFinite(Number(n))).map(Number))];
  if (!hasDb() || !ids.length) return new Map();
  try {
    const { rows } = await query(
      `SELECT id, job_id, invoice_number, amount, method, note, collected_at, by_name
         FROM job_collections
        WHERE job_id = ANY($1) AND status = 'pending'
        ORDER BY collected_at, id`,
      [ids]
    );
    const out = new Map();
    for (const r of rows) {
      if (!out.has(r.job_id)) out.set(r.job_id, []);
      out.get(r.job_id).push(shapeCollection(r));
    }
    return out;
  } catch (e) {
    console.error('pending collection lookup failed', e.message);
    return new Map();
  }
}

// Everything waiting on the office, whatever day it was collected. Deliberately
// NOT scoped to the board's date: money reported at 7pm is confirmed the next
// morning, and a queue that empties itself at midnight is a queue that loses
// money.
export async function pendingCollectionQueue() {
  if (!hasDb()) return [];
  await ensureJobSchema();
  try {
    const { rows } = await query(
      `SELECT c.id, c.job_id, c.invoice_number, c.amount, c.method, c.note,
              c.collected_at, c.by_name,
              j.job_number, j.customer_name, j.job_date, j.status AS job_status,
              o.order_number
         FROM job_collections c
         JOIN jobs j ON j.id = c.job_id
         LEFT JOIN orders o ON o.id = j.order_id
        WHERE c.status = 'pending'
          -- an invoice already settled another way has nothing left to confirm
          AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id = c.invoice_id AND i.status = 'paid')
        ORDER BY c.collected_at, c.id`
    );
    return rows.map((r) => ({
      ...shapeCollection(r),
      jobNumber: r.job_number,
      customerName: r.customer_name || null,
      orderNumber: r.order_number || null,
      jobStatus: r.job_status,
      jobDate: r.job_date ? r.job_date.toISOString().slice(0, 10) : null
    }));
  } catch (e) {
    console.error('pending collection queue failed', e.message);
    return [];
  }
}

const shapeCollection = (r) => ({
  id: r.id, jobId: r.job_id,
  amount: round2(Number(r.amount) || 0),
  method: r.method,
  note: r.note || null,
  invoiceNumber: r.invoice_number || null,
  collectedAt: r.collected_at ? new Date(r.collected_at).toISOString() : null,
  byName: r.by_name || null
});

// Trade-ins on the Bargain Bay orders behind these stops: the customer's old
// appliance, which we have bought and therefore have to bring back.
//
// Read LIVE from the order's own lines every time, exactly like the balance and
// for the same reason — a trade-in agreed on the phone at 11am has to be on the
// run sheet at 3pm, and a figure stamped onto the job at import would not be.
// `order_items.kind` is what makes this possible: without it a trade-in and an
// appliance being delivered are both just a title and a price.
export async function tradeInsForOrders(orderIds = []) {
  const ids = [...new Set(orderIds.filter((n) => Number.isFinite(Number(n))).map(Number))];
  if (!hasDb() || !ids.length) return new Map();
  try {
    const { rows } = await query(
      `SELECT order_id, title, price FROM order_items
        WHERE order_id = ANY($1) AND kind = 'trade_in'
        ORDER BY order_id, id`,
      [ids]
    );
    const out = new Map();
    for (const r of rows) {
      const list = out.get(r.order_id) || [];
      // Stored negative (it comes off the sale); the crew wants to read what we
      // are paying for it, so it is flipped positive here and nowhere else.
      list.push({ description: r.title || 'Trade-in unit', allowance: Math.abs(round2(Number(r.price) || 0)) });
      out.set(r.order_id, list);
    }
    return out;
  } catch (e) {
    // Older databases have no kind column yet. The board is the day's work and
    // must render regardless.
    console.error('dispatch trade-in lookup failed', e.message);
    return new Map();
  }
}

// The live invoice behind a job, so the money the driver comes back with can be
// recorded against it from the board. Returns null when there's nothing owing —
// the caller turns that into a plain "nothing to collect" rather than an error.
export async function jobInvoiceForPayment(jobId) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const { rows } = await query(
    'SELECT id, job_number, order_id, customer_name FROM jobs WHERE id = $1', [Number(jobId)]
  );
  const job = rows[0];
  if (!job) throw new Error('That job no longer exists.');
  if (!job.order_id) throw new Error(`${job.job_number} isn't a Bargain Bay order — bill it through the Billing tab.`);
  const { rows: inv } = await query(
    `SELECT i.id, i.number,
            GREATEST(i.total - COALESCE((SELECT SUM(p.amount) FROM invoice_payments p
                                          WHERE p.invoice_id = i.id), 0), 0) AS balance
       FROM invoices i
      WHERE i.order_id = $1 AND i.status IN ('open','partial')
      ORDER BY i.id DESC LIMIT 1`,
    [job.order_id]
  );
  if (!inv.length) throw new Error('Nothing is owing on that order — the invoice is already settled.');
  return {
    jobId: job.id, jobNumber: job.job_number, orderId: job.order_id,
    customerName: job.customer_name,
    invoiceId: inv[0].id, invoiceNumber: inv[0].number, balance: round2(Number(inv[0].balance) || 0)
  };
}

// A job_events line for something that happened off to the side of the job (the
// money being taken at the door). Same trail as every other status change, so
// the card's history explains itself later.
export async function noteJobEvent(jobId, event, detail, by) {
  if (!hasDb()) return;
  await query(
    'INSERT INTO job_events (job_id, event, detail, by_email, by_name) VALUES ($1,$2,$3,$4,$5)',
    [Number(jobId), String(event).slice(0, 40), clean(detail, 500),
     String(by?.email || '').trim().toLowerCase() || null, String(by?.name || '').trim() || null]
  ).catch((e) => console.error('job event write failed', e.message));
}

// ── Bargain Bay orders → the board ───────────────────────────────────────────
// Deliberately a pull, not a push: the dispatcher decides what enters the day,
// and nothing new hangs off the order-status path the storefront depends on.
// Idempotent — an order that already has a job is left alone.
//
// What counts as ready to go is every status that means the warehouse has said
// send it: confirmed, ready, and out_for_delivery. 'out_for_delivery' is in the
// list because that is what the owner reaches for when an order is loaded and
// going out today — leaving it out silently dropped those orders on the floor.
//
// Everything the pull declines to take is REPORTED, with the reason and the one
// thing to do about it. A button that can do nothing without saying why is how
// an order ends up delivered by memory.
const IMPORTABLE_ORDER_STATUSES = ['confirmed', 'ready', 'out_for_delivery'];
// How far back the pull looks. Old business that never reached the board isn't
// a problem anyone needs re-litigated every morning; anything older goes on by
// hand with "Add anyway".
const SCAN_DAYS = 60;

const PARTLY_DONE_NOT = `NOT (j.status = 'done' AND EXISTS (SELECT 1 FROM job_items pi WHERE pi.job_id = j.id AND pi.delivered = false))`;
const ORDER_FOR_BOARD = `
    SELECT o.id, o.order_number, o.name, o.email, o.phone,
           o.address, o.city, o.postal, o.delivery_date, o.status, o.delivery_method,
           -- A stop that closed with something still on the van is not "on the
           -- board" any more: what is left needs a stop of its own.
           (SELECT j.job_number FROM jobs j
             WHERE j.order_id = o.id AND j.status <> 'cancelled' AND ${PARTLY_DONE_NOT} ORDER BY j.id LIMIT 1) AS live_job,
           (SELECT j.job_number FROM jobs j
             WHERE j.order_id = o.id ORDER BY j.id DESC LIMIT 1) AS any_job
      FROM orders o`;

// One order onto the board. Shared by the pull and by "Add anyway", which is the
// escape hatch for the cases the pull refuses on its own — a pickup order that
// does need a driver, an order whose job was cancelled, one still sitting at
// Pending payment. Nobody should have to go and edit an order to get a delivery
// onto a board they are looking at.
// What the invoice says besides the appliances: the tags and the note text that
// tell the crew about a trade-in to collect, a haul-away or installation the
// customer PAID for, or a door to take off. Derived from the order's lines on
// every read, never typed twice — which is why an install added to the invoice
// used to reach nobody: the job was cut once and nothing looked again.
const INVOICE_NOTE_RE = /\s?(?:TRADE-IN TO COLLECT|HAUL-AWAY PAID FOR|INSTALLATION PAID FOR|DOOR REMOVAL PAID FOR): .*?\.(?=\s(?:TRADE-IN TO COLLECT|HAUL-AWAY PAID FOR|INSTALLATION PAID FOR|DOOR REMOVAL PAID FOR):|$)/g;
const MANAGED_TAGS = ['trade_in', 'haul_away', 'install'];
function serviceInfoFromItems(its) {
  const names = (rows) => rows.map((r) => r.title).filter(Boolean).join('; ');
  const tradeIns = its.filter((r) => r.kind === 'trade_in');
  const haulAways = its.filter((r) => isHaulAwayLine(r.kind, r.title));
  const installs = its.filter((r) => isInstallLine(r.kind, r.title));
  const doors = its.filter((r) => isDoorRemovalLine(r.kind, r.title));
  return {
    services: [...(tradeIns.length ? ['trade_in'] : []), ...(haulAways.length ? ['haul_away'] : []), ...(installs.length ? ['install'] : [])],
    notes: (tradeIns.length ? ` TRADE-IN TO COLLECT: ${names(tradeIns)}.` : '')
      + (haulAways.length ? ` HAUL-AWAY PAID FOR: ${names(haulAways)}.` : '')
      + (installs.length ? ` INSTALLATION PAID FOR: ${names(installs)}.` : '')
      + (doors.length ? ` DOOR REMOVAL PAID FOR: ${names(doors)}.` : '')
  };
}

// Bring an order's open jobs back in line with its invoice. Only the three tags
// derived from the lines are managed (a tag somebody added by hand survives), and
// only jobs still to be done are touched — a closed stop is a record.
export async function syncJobServicesFromOrder(orderId) {
  if (!hasDb() || !orderId) return { changed: 0 };
  await ensureJobSchema();
  const { rows: its } = await query('SELECT sku, title, price, kind FROM order_items WHERE order_id = $1 ORDER BY id', [orderId]);
  const { services, notes } = serviceInfoFromItems(its);
  const { rows: jobs } = await query(
    `SELECT id, services, notes FROM jobs WHERE order_id = $1 AND status NOT IN ('done','failed','cancelled')`, [orderId]);
  let changed = 0;
  for (const j of jobs) {
    const had = j.services || [];
    const next = [...had.filter((t) => !MANAGED_TAGS.includes(t)), ...services];
    const base = String(j.notes || '').replace(INVOICE_NOTE_RE, '').trim();
    const nextNotes = (base + notes).trim() || null;
    const sameTags = had.length === next.length && next.every((t) => had.includes(t));
    if (sameTags && nextNotes === (j.notes || null)) continue;
    await query('UPDATE jobs SET services = $2, notes = $3 WHERE id = $1', [j.id, next, nextNotes]);
    await query(
      'INSERT INTO job_events (job_id, event, detail, by_email, by_name) VALUES ($1,$2,$3,$4,$5)',
      [j.id, 'services_synced', 'Installation / haul-away / trade-in notes refreshed from the invoice', null, 'system']);
    changed += 1;
  }
  return { changed };
}

async function jobFromOrder(o, by) {
  const { rows: its } = await query('SELECT sku, title, price, kind FROM order_items WHERE order_id = $1 ORDER BY id', [o.id]);
  // Only appliances get loaded onto the van. A discount or trade-in line is
  // money, not cargo, and listing it as something to deliver is how a crew ends
  // up looking for a box called "Promo code SUMMER10".
  // Units a finished stop already put in the customer's home stay off it: a
  // partial delivery's follow-up carries only what is left.
  const { rows: gone } = await query(
    `SELECT DISTINCT ji.sku FROM job_items ji JOIN jobs j ON j.id = ji.job_id
      WHERE j.order_id = $1 AND j.status = 'done' AND ji.delivered = true AND ji.sku IS NOT NULL`, [o.id]);
  const goneSkus = new Set(gone.map((g) => g.sku));
  const cargo = its.filter((r) => isUnitLine(r.kind) && !(r.sku && goneSkus.has(r.sku)));
  const { services: invServices, notes: invNotes } = serviceInfoFromItems(its);
  // What the customer was billed for the SERVICES on this sale -- delivery,
  // installation, haul-away, door removal -- is what this stop bills. It is the
  // same money already on the invoice, so the P&L counts it once, here, and not
  // as extra income on top; setting it is what lets the books say what we charged
  // for the delivery against what it cost us to get it out.
  // From SERVICE_BILLING_FROM onward only: a delivery scheduled before then is left
  // as it always was.
  const billed = torontoToday() >= SERVICE_BILLING_FROM ? serviceBilling(its) : 0;
  // A Lane B unit may still be at the seller. Say so on the stop, so nobody loads a van and finds it missing.
  let collectFirst = '';
  try {
    const { rows } = await query(
      `SELECT j.job_number FROM vendor_orders vo JOIN jobs j ON j.vendor_order_id = vo.id AND j.status <> 'cancelled'
        WHERE vo.order_id = $1 AND vo.lane = 'B' AND vo.collected_at IS NULL`, [o.id]);
    if (rows.length) collectFirst = ` NOT YET COLLECTED FROM THE SELLER — collection ${rows.map((r) => r.job_number).join(', ')} must be done first.`;
  } catch { /* no marketplace tables: nothing to say */ }
  return createJob({
    type: 'delivery', source: 'bargain_bay', orderId: o.id,
    customerName: o.name, phone: o.phone, email: o.email,
    address: o.address, city: o.city, postal: o.postal,
    jobDate: o.delivery_date ? o.delivery_date.toISOString().slice(0, 10) : null,
    items: cargo.map((r) => ({ description: r.title || r.sku, sku: r.sku })),
    // Tagged as well as listed. The tag is what makes it filterable and what
    // shows on a glanced-at card; the live read gives the actual unit.
    services: invServices,
    notes: `Bargain Bay order ${o.order_number}.${goneSkus.size ? ' PARTIAL DELIVERY — the rest of this order was already delivered.' : ''}${collectFirst}${invNotes}`,
    chargeAmount: billed > 0 ? billed : undefined,
    createdBy: by
  });
}

// The sum of an order's positive service lines (before tax, as stored).
export function serviceBilling(lines) {
  return round2((lines || [])
    .filter((r) => r.kind === 'service' && Number(r.price) > 0 && !isCardFeeLine(r.kind, r.title))
    .reduce((a, r) => a + Number(r.price), 0));
}

/**
 * Deliveries already on the board with NO billing amount, whose order carries
 * delivery / installation lines: give each the amount the customer was billed.
 * Only fills a blank (an amount somebody typed is never overwritten), skips a stop
 * already on a client invoice, and leaves cancelled stops alone. `dryRun` lists
 * what it would do and changes nothing. ADMIN: a charge is money.
 */
export async function fillDeliveryCharges({ dryRun = true, by = null, from = SERVICE_BILLING_FROM } = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.job_date::text AS day, j.status, o.order_number,
            COALESCE(SUM(oi.price) FILTER (WHERE oi.kind = 'service' AND oi.price > 0 AND oi.title NOT ILIKE 'credit card fee%'), 0) AS billed
       FROM jobs j
       JOIN orders o ON o.id = j.order_id
       JOIN order_items oi ON oi.order_id = o.id
      WHERE j.charge_amount IS NULL AND j.invoice_id IS NULL AND j.status <> 'cancelled'
        AND j.type <> 'return_to_base'
        -- Only stops scheduled on or after the start date. Older deliveries are
        -- history and are never touched (owner, 2026-10-13).
        AND (j.created_at AT TIME ZONE 'America/Toronto')::date >= $1::date
      GROUP BY j.id, o.order_number
     HAVING COALESCE(SUM(oi.price) FILTER (WHERE oi.kind = 'service' AND oi.price > 0 AND oi.title NOT ILIKE 'credit card fee%'), 0) > 0
      ORDER BY j.job_date DESC NULLS LAST, j.id DESC`, [from]);
  const list = rows.map((r) => ({ id: r.id, job: r.job_number, day: r.day, status: r.status, order: r.order_number, billed: round2(Number(r.billed)) }));
  if (dryRun || !list.length) return { dryRun: true, count: list.length, total: round2(list.reduce((a, r) => a + r.billed, 0)), jobs: list };
  let n = 0;
  for (const r of list) {
    const u = await query(
      `UPDATE jobs SET charge_amount = $2, charge_note = COALESCE(charge_note, 'Billed on the invoice (delivery / services)')
        WHERE id = $1 AND charge_amount IS NULL AND invoice_id IS NULL RETURNING id`, [r.id, r.billed]);
    if (u.rows.length) {
      n += 1;
      await query(`INSERT INTO job_events (job_id, event, detail, by_name) VALUES ($1,'charge',$2,$3)`,
        [r.id, `Billing set to $${r.billed.toFixed(2)} from the sale's service lines`, by || null]).catch(() => {});
    }
  }
  return { dryRun: false, count: n, total: round2(list.reduce((a, r) => a + r.billed, 0)), jobs: list };
}

export async function importReadyBargainBayOrders({ by } = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const { rows } = await query(
    `${ORDER_FOR_BOARD}
      WHERE o.status NOT IN ('delivered','cancelled','refunded')
        AND o.created_at > now() - make_interval(days => $1)
      ORDER BY o.created_at`,
    [SCAN_DAYS]
  );

  // Used only to word the report: a 'Pending payment' order with a deposit
  // against it is a real sale waiting on a delivery date, while one with no
  // invoice behind it is an abandoned web checkout that cancels itself.
  const liveInvoices = await balancesForOrders(rows.map((r) => r.id));

  const created = [];
  const skipped = [];
  let onBoard = 0;
  // Everything declined carries whether "Add anyway" can rescue it — the only
  // case it can't is a missing address, which is a fact nobody can click past.
  const skip = (o, reason, canForce = true, needsAddress = false) =>
    skipped.push({ order: o.order_number, reason, canForce, needsAddress });

  for (const o of rows) {
    if (o.live_job) {
      // Already on the board: reported as a count, never as a list — it is the
      // normal case and a list of it buries the orders that need a decision.
      onBoard += 1;
      // The invoice may have gained an install or haul-away since the job was cut.
      try { await syncJobServicesFromOrder(o.id); } catch (e) { console.error('sync job services failed', o.order_number, e.message); }
      continue;
    }
    if (o.any_job) {
      // Its job was cancelled. Not re-added automatically: cancelling a job is
      // how you take a stop off the board, and a pull that undoes that every
      // morning is worse than one that asks.
      skip(o, `was on the board as ${o.any_job} until that job was cancelled`);
      continue;
    }
    if (!String(o.address || '').trim()) {
      skip(o, 'no address on it (a pickup order) — Add anyway will ask you for one', true, true);
      continue;
    }
    if (o.delivery_method !== 'delivery') {
      skip(o, 'marked Pickup, not Delivery');
      continue;
    }
    if (!IMPORTABLE_ORDER_STATUSES.includes(o.status)) {
      const inv = liveInvoices.get(o.id);
      skip(o, o.status === 'pending_payment' && !inv
        ? 'an unpaid web checkout — it cancels itself if the money never lands'
        : `still ${ORDER_STATUS_LABELS[o.status] || o.status}${inv ? ` (deposit taken, ${inv.invoiceNumber || 'invoice'} still owing)` : ''}`);
      continue;
    }
    try {
      const job = await jobFromOrder(o, by);
      created.push({ order: o.order_number, job: job.jobNumber });
    } catch (e) {
      console.error('import BB order to dispatch failed', o.order_number, e.message);
      skip(o, e.message || 'could not be added', false);
    }
  }
  return {
    imported: created.length,
    created,
    alreadyOnBoard: onBoard,
    skipped: skipped.slice(0, 25),
    scannedDays: SCAN_DAYS
  };
}

// "Add anyway" — put one named order on the board whatever the pull thought of
// it. Everything is overridable except an address (there is nowhere to drive to)
// and a stop that is already live on the board (that would be a duplicate).
export async function importOneBargainBayOrder(orderNumber, { by, address, city, postal } = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const num = String(orderNumber || '').trim();
  if (!num) throw new Error('Which order?');
  const { rows } = await query(`${ORDER_FOR_BOARD} WHERE upper(o.order_number) = upper($1)`, [num]);
  const o = rows[0];
  // The box this comes back to takes stop numbers as well now, so a typo that
  // is neither should say what both look like.
  if (!o) throw new Error(`No order called ${num}. Check the number — an order looks like BB-1179, a stop looks like RS-1023.`);
  if (o.live_job) {
    // Say where it is and what state it is in: "already on the board" used to be
    // the whole message, even for a stop that failed weeks ago and is nowhere on
    // today's board.
    const { rows: [lj] } = await query('SELECT status, job_date FROM jobs WHERE job_number = $1', [o.live_job]);
    const when = lj?.job_date ? ` on ${lj.job_date.toISOString().slice(0, 10)}` : ' with no date';
    const closed = lj && ['done', 'failed'].includes(lj.status);
    throw new Error(`${o.order_number} is already on the board as ${o.live_job} (${lj?.status || 'open'}${when}).`
      + (closed ? ` Type ${o.live_job} here to reopen it, or assign the delivery again from Orders.` : ''));
  }
  // A pickup order has no delivery address on it, and that is the one thing a
  // job cannot be invented without — so the caller can supply it here instead of
  // being sent off to edit the order. It goes on the JOB, not back onto the
  // order: the customer still bought it as a pickup, we are just driving it.
  const addr = String(address || '').trim() || String(o.address || '').trim();
  if (!addr) throw new Error(`${o.order_number} has no address on it — give one to put it on the board.`);
  const job = await jobFromOrder(
    { ...o,
      address: addr,
      city: String(city || '').trim() || o.city,
      postal: String(postal || '').trim() || o.postal },
    by
  );
  return { imported: 1, created: [{ order: o.order_number, job: job.jobNumber }], alreadyOnBoard: 0, skipped: [] };
}

// ── Service tickets ──────────────────────────────────────────────────────────
// The ticket is the customer's problem; a job is one visit against it. Keeping
// them separate is what makes "how many open service calls?" answerable — a
// three-trip repair is one open call, not three.
export async function openTicket({
  clientId, customerName, phone, email, address, city, postal,
  appliance, issue, priority = 'normal', orderId, createdBy
} = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const author = {
    email: String(createdBy?.email || '').trim().toLowerCase() || null,
    name: String(createdBy?.name || '').trim() || null
  };
  const { rows } = await query(
    `INSERT INTO service_tickets
       (client_id, customer_name, phone, email, address, city, postal,
        appliance, issue, priority, created_by, created_by_name, order_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING id`,
    [clientId ? Number(clientId) : null, clean(customerName, 160), clean(phone, 40), clean(email, 200),
     clean(address, 300), clean(city, 120), clean(postal, 20),
     clean(appliance, 200), clean(issue, 2000),
     priority === 'urgent' ? 'urgent' : 'normal', author.email, author.name,
     orderId ? Number(orderId) : null]
  );
  const { rows: num } = await query(
    `UPDATE service_tickets SET ticket_number = 'SC-' || (1000 + id) WHERE id = $1 RETURNING *`,
    [rows[0].id]
  );
  return num[0];
}

export async function getTicket(id) {
  if (!hasDb()) return null;
  await ensureJobSchema();
  const { rows } = await query('SELECT * FROM service_tickets WHERE id = $1', [Number(id)]);
  return rows[0] || null;
}

// The ticket queue: what's still open, oldest first, with its visit history.
// `days` on each row is how long the customer has been waiting — the number that
// actually tells you which one to chase.
export async function listTickets({ status = 'open_states', limit = 100 } = {}) {
  if (!hasDb()) return { tickets: [], counts: {} };
  await ensureJobSchema();
  const openList = TICKET_OPEN_STATES.map((s) => `'${s}'`).join(',');
  const where = status === 'open_states'
    ? `t.status IN (${openList})`
    : (TICKET_STATUSES[status] ? `t.status = $2` : 'TRUE');
  const params = [Math.min(Math.max(parseInt(limit, 10) || 100, 1), 300)];
  if (where.includes('$2')) params.push(status);

  const { rows } = await query(
    `SELECT t.*, c.name AS client_name,
            EXTRACT(DAY FROM (now() - t.opened_at))::int AS days,
            (SELECT COUNT(*) FROM jobs j WHERE j.ticket_id = t.id) AS visits,
            (SELECT MAX(j.job_date) FROM jobs j WHERE j.ticket_id = t.id) AS last_visit,
            o.order_number,
            (SELECT j.parts_needed FROM jobs j
              WHERE j.ticket_id = t.id AND COALESCE(j.parts_needed,'') <> ''
              ORDER BY j.id DESC LIMIT 1) AS parts_needed
       FROM service_tickets t
       LEFT JOIN clients c ON c.id = t.client_id
       LEFT JOIN orders  o ON o.id = t.order_id
      WHERE ${where}
      ORDER BY (t.priority = 'urgent') DESC, t.opened_at
      LIMIT $1`,
    params
  );
  const { rows: counts } = await query(
    'SELECT status, COUNT(*)::int AS n FROM service_tickets GROUP BY status'
  );
  return {
    tickets: rows.map((r) => ({
      id: r.id, ticketNumber: r.ticket_number, status: r.status, priority: r.priority,
      clientName: r.client_name, customerName: r.customer_name, phone: r.phone,
      address: r.address, city: r.city,
      appliance: r.appliance, issue: r.issue,
      days: Number(r.days) || 0, visits: Number(r.visits) || 0,
      lastVisit: r.last_visit ? r.last_visit.toISOString().slice(0, 10) : null,
      partsNeeded: r.parts_needed || null,
      orderNumber: r.order_number || null,
      openedAt: r.opened_at ? r.opened_at.toISOString() : null
    })),
    counts: Object.fromEntries(counts.map((r) => [r.status, r.n]))
  };
}

export async function openTicketCount() {
  if (!hasDb()) return 0;
  try {
    await ensureJobSchema();
    const openList = TICKET_OPEN_STATES.map((s) => `'${s}'`).join(',');
    const { rows } = await query(`SELECT COUNT(*)::int AS n FROM service_tickets WHERE status IN (${openList})`);
    return Number(rows[0]?.n) || 0;
  } catch { return 0; }
}

export async function setTicketStatus(ticketId, status, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  if (!TICKET_STATUSES[status]) throw new Error('Unknown ticket status.');
  const { rows } = await query(
    `UPDATE service_tickets SET status = $2,
            closed_at = CASE WHEN $2 IN ('resolved','closed','cancelled') THEN COALESCE(closed_at, now()) ELSE NULL END
      WHERE id = $1 RETURNING id, ticket_number, status`,
    [Number(ticketId), status]
  );
  if (!rows.length) throw new Error('Ticket not found.');
  // A call that is over must come off the board too, or a tech drives to it.
  // A visit already under way is left for whoever is on it.
  if (['resolved', 'closed', 'cancelled'].includes(status)) {
    const { rows: open } = await query(
      `SELECT id FROM jobs WHERE ticket_id = $1 AND status IN ('unscheduled','scheduled')`, [Number(ticketId)]);
    for (const v of open) await cancelJob(v.id, `Service ticket ${rows[0].ticket_number} ${status}`, by);
  }
  return rows[0];
}

// ── Completing a service visit ───────────────────────────────────────────────
// Time on site, what was done, what parts went in or are still needed, and who
// signed. The outcome is what moves the ticket: fixed closes it, parts needed
// parks it, pending leaves it open for another trip.

// ── Partial deliveries ───────────────────────────────────────────────────────
// A fridge and a stove sold on one invoice, one of them on the van. The close-out
// form always let the driver untick what did not go in, but nothing read it: the
// stop closed, the whole order went to Delivered, and the unit still sitting in
// the warehouse could not be dispatched again (the finished stop counted as "on
// the board"). The per-item answer is stored on job_items.delivered; if anything
// is false the order stays open and the rest gets a stop of its own.

// Work out, from the signed form, which of a stop's items went in. Matched on SKU,
// then description, then the serial box (which defaults to the SKU). An item the
// form does not mention is left unanswered (NULL) rather than assumed either way.
export async function recordJobItemDelivery(jobId) {
  if (!hasDb()) return null;
  await ensureJobSchema();
  const id = Number(jobId);
  const { rows: jr } = await query('SELECT pod_form, order_id, type FROM jobs WHERE id = $1', [id]);
  const job = jr[0];
  if (!job || !job.order_id || job.type === 'service_call') return null;
  const form = typeof job.pod_form === 'string' ? JSON.parse(job.pod_form) : job.pod_form;
  const pod = Array.isArray(form?.items) ? form.items : [];
  if (!pod.length) return null;
  const { rows: items } = await query('SELECT id, description, sku, qty, delivered FROM job_items WHERE job_id = $1 ORDER BY id', [id]);
  const norm = (v) => String(v || '').trim().toLowerCase();
  const used = new Set();
  const delivered = [];
  const remaining = [];
  for (const it of items) {
    const at = pod.findIndex((p, n) => !used.has(n) && (
      (it.sku && (norm(p.sku) === norm(it.sku) || norm(p.serial) === norm(it.sku))) ||
      (norm(p.description) && norm(p.description) === norm(it.description))));
    if (at < 0) continue;
    used.add(at);
    const ok = pod[at].delivered !== false;
    await query('UPDATE job_items SET delivered = $2 WHERE id = $1', [it.id, ok]);
    (ok ? delivered : remaining).push({ ...it, delivered: ok });
  }
  return { delivered, remaining };
}

// A stop for whatever is still undelivered on a closed one. Idempotent: if the
// order already has a live stop (a replayed close-out, an office that got there
// first) that stop is returned and nothing is created.
export async function createPartialFollowUp(jobId, { driverId, jobDate, by } = {}) {
  await ensureJobSchema();
  const id = Number(jobId);
  const { rows: jr } = await query(
    `SELECT j.*, o.order_number FROM jobs j JOIN orders o ON o.id = j.order_id WHERE j.id = $1`, [id]);
  const j = jr[0];
  if (!j) throw new Error('Job not found.');
  const { rows: remaining } = await query(
    'SELECT description, sku, qty FROM job_items WHERE job_id = $1 AND delivered = false ORDER BY id', [id]);
  if (!remaining.length) return null;
  const { rows: live } = await query(
    `SELECT id, job_number FROM jobs WHERE order_id = $1 AND id <> $2 AND status NOT IN ('done','failed','cancelled') ORDER BY id LIMIT 1`,
    [j.order_id, id]);
  if (live[0]) return { id: live[0].id, jobNumber: live[0].job_number, existing: true };
  const names = remaining.map((r) => r.description).join('; ');
  const made = await createJob({
    type: 'delivery', source: 'bargain_bay', orderId: j.order_id,
    customerName: j.customer_name, phone: j.phone, email: j.email,
    address: j.address, city: j.city, postal: j.postal, lat: j.lat, lng: j.lng,
    shipmentType: j.shipment_type || undefined,
    items: remaining.map((r) => ({ description: r.description, sku: r.sku, qty: r.qty })),
    notes: `Bargain Bay order ${j.order_number}. PARTIAL DELIVERY — still to deliver: ${names}. The rest went out on ${j.job_number}.`,
    createdBy: by
  });
  if (driverId || jobDate) await assignJob(made.id, { driverId: driverId || null, jobDate: jobDate || null }, by);
  await query('INSERT INTO job_events (job_id, event, detail, by_email, by_name) VALUES ($1,$2,$3,$4,$5)',
    [id, 'partial', `Partial delivery — ${names} not delivered; follow-up ${made.jobNumber}`, by?.email || null, by?.name || null]);
  return { id: made.id, jobNumber: made.jobNumber };
}

// The office says a stop that was closed as fully delivered was only partly: tick
// what is still to deliver. Used when the driver closed a stop out before this
// existed, or ticked everything by mistake. Puts the order back out for delivery
// if it had been marked Delivered. Moves no stock and no money: the units were
// paid for and stay sold, they simply have not arrived yet.
export async function recordPartialDelivery(jobId, { remainingItemIds, driverId, jobDate } = {}, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const id = Number(jobId);
  const ids = (remainingItemIds || []).map(Number).filter(Boolean);
  if (!ids.length) throw new Error('Tick the item(s) that were NOT delivered.');
  const { rows: jr } = await query('SELECT status, order_id FROM jobs WHERE id = $1', [id]);
  if (!jr.length) throw new Error('Job not found.');
  if (jr[0].status !== 'done') throw new Error('Only a finished stop can be corrected to a partial delivery.');
  if (!jr[0].order_id) throw new Error('That stop has no order behind it.');
  const { rows: items } = await query('SELECT id FROM job_items WHERE job_id = $1', [id]);
  const known = new Set(items.map((i) => i.id));
  if (ids.some((n) => !known.has(n))) throw new Error('One of those items is not on this stop.');
  await query('UPDATE job_items SET delivered = (NOT id = ANY($2)) WHERE job_id = $1', [id, ids]);
  await query(`UPDATE orders SET status = 'out_for_delivery', delivered_at = NULL WHERE id = $1 AND status = 'delivered'`, [jr[0].order_id]);
  const followUp = await createPartialFollowUp(id, { driverId, jobDate, by });
  return { followUp };
}

export async function completeJob(jobId, {
  timeIn, timeOut, outcome, partsUsed, partsNeeded, signedBy, note, podForm,
  tradeInCollected, tradeInNote
} = {}, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const id = Number(jobId);

  const { rows: cur } = await query('SELECT id, job_number, type, ticket_id FROM jobs WHERE id = $1', [id]);
  if (!cur.length) throw new Error('Job not found.');
  const isService = cur[0].type === 'service_call';
  // Only a service call has to say how it ended — a delivery either happened or
  // it didn't, and "couldn't complete" already covers the second case.
  if (isService && !SERVICE_OUTCOMES[outcome]) throw new Error('Pick how the visit ended.');

  const { rows } = await query(
    `UPDATE jobs SET
       status       = 'done',
       outcome      = $2,
       parts_used   = $3,
       parts_needed = $4,
       signed_by    = $5,
       -- With no arrival recorded at all, arrival is the finish: a queued close-out
       -- must not stamp an arrival later than the time it says it finished.
       time_in      = COALESCE($6::timestamptz, time_in, $7::timestamptz, now()),
       -- time_out keeps what is already recorded unless this close-out states
       -- one. It used to be COALESCE($7, now()), so a completion replayed off
       -- the offline queue an hour later moved the finish time to whenever the
       -- van found signal.
       time_out     = COALESCE($7::timestamptz, time_out, now()),
       completed_at = COALESCE(completed_at, now()),
       -- COALESCE, not overwrite: a replayed completion off the offline queue
       -- must not blank a form somebody already signed.
       pod_form     = COALESCE($8::jsonb, pod_form),
       -- Whether the customer's old unit actually went on the van. Only ever
       -- set forward: a replayed close-out off the offline queue must not
       -- un-collect something the driver already loaded.
       trade_in_collected = CASE WHEN $9 THEN COALESCE(trade_in_collected, now()) ELSE trade_in_collected END,
       trade_in_note      = COALESCE($10, trade_in_note)
     WHERE id = $1
     RETURNING id, job_number, ticket_id, outcome, trade_in_collected`,
    [id, isService ? outcome : null, clean(partsUsed, 1000), clean(partsNeeded, 1000), clean(signedBy, 160),
     timeIn || null, timeOut || null, normalizePodForm(podForm),
     tradeInCollected === true, clean(tradeInNote, 300)]
  );

  const next = isService ? OUTCOME_TO_TICKET[outcome] : null;
  if (rows[0].ticket_id && next) {
    await query(
      `UPDATE service_tickets SET status = $2,
              closed_at = CASE WHEN $2 = 'resolved' THEN COALESCE(closed_at, now()) ELSE NULL END
        WHERE id = $1 AND status NOT IN ('closed','cancelled')`,
      [rows[0].ticket_id, next]
    );
  }
  await withTransaction((client) => logEvent(
    client, id, isService ? 'service_complete' : 'done',
    [isService ? SERVICE_OUTCOMES[outcome] : 'Completed',
     partsUsed ? `parts used: ${partsUsed}` : null,
     partsNeeded ? `parts needed: ${partsNeeded}` : null,
     signedBy ? `signed by ${signedBy}` : null,
     // Recorded either way. A trade-in that was NOT picked up is the thing the
     // office most needs to find out today, not next month from a stock count.
     tradeInCollected === true ? 'trade-in collected' : null,
     tradeInCollected === false ? `TRADE-IN NOT COLLECTED${tradeInNote ? `: ${tradeInNote}` : ''}` : null,
     note || null].filter(Boolean).join(' · '),
    by
  ));
  // Tell the office, and the client if they asked. After the write, never in
  // front of it — and AWAITED. Fired and forgotten, the send was racing the end
  // of the request: a serverless instance is frozen as soon as the response goes
  // out, so whether the office heard about a finished stop came down to whether
  // Resend answered before the driver's phone got its 200. Best-effort still —
  // sendEmail doesn't throw, and the catch means a mail problem can never fail a
  // completion.
  await emailJobComplete(id).catch((e) => console.error('job completion email failed', e.message));
  await pickupHook(id, 'done', {});
  return rows[0];
}

// Kept so existing callers keep working — a service visit is just a job closing.
export const completeServiceVisit = completeJob;

// ── The times, by hand ───────────────────────────────────────────────────────
// A driver forgets to tap Done. It happens most days: the stop is finished, the
// next one is waiting, and the phone goes back in the pocket. Until now the only
// way to fix it was to close the stop out at whatever time the office noticed —
// which recorded a two-hour delivery as a five-hour one and quietly wrecked
// every cost figure built on top of it.
//
// The real times are known: the drivers post them in the WhatsApp group as they
// go. This is where they get typed in.
//
// Times are given as the driver would say them — "08:42", Toronto local, on the
// stop's own day — and converted in Postgres so DST is never something anyone
// has to think about. Pass '' to clear a time, or leave the field out entirely
// to leave it alone.
export async function setJobTimes(jobId, { date, timeIn, timeOut, note, markDone } = {}, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const id = Number(jobId);
  const { rows: cur } = await query(
    'SELECT id, job_number, status, job_date, time_in, time_out FROM jobs WHERE id = $1', [id]
  );
  if (!cur.length) throw new Error('Job not found.');
  const job = cur[0];

  const day = normalizeDate(date, 'date')
    || (job.job_date ? job.job_date.toISOString().slice(0, 10) : torontoToday());

  // 'HH:MM' → a real instant on that day in Toronto. Anything else that parses
  // as a date (an ISO string from the phone) is taken as-is.
  const asStamp = async (v) => {
    const s = String(v ?? '').trim();
    if (!s) return null;
    if (/^\d{1,2}:\d{2}$/.test(s)) {
      const { rows } = await query(
        `SELECT ($1::date + $2::time) AT TIME ZONE 'America/Toronto' AS ts`, [day, s]
      );
      return rows[0].ts;
    }
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) throw new Error(`"${s}" isn't a time — use 24-hour like 14:05.`);
    return d;
  };

  let tIn  = timeIn  === undefined ? job.time_in  : await asStamp(timeIn);
  let tOut = timeOut === undefined ? job.time_out : await asStamp(timeOut);

  // A stop that starts at 22:40 and finishes at 00:15 finished the next day.
  // Rolling it forward is right far more often than rejecting it, and a run
  // longer than a shift is the thing actually worth refusing.
  if (tIn && tOut && tOut <= tIn) tOut = new Date(new Date(tOut).getTime() + 86400000);
  if (tIn && tOut) {
    const hours = (new Date(tOut) - new Date(tIn)) / 3600000;
    if (hours > 18) throw new Error('That is more than eighteen hours on one stop — check the times.');
  }

  const closing = markDone === true && !!tOut && !['done', 'failed', 'cancelled'].includes(job.status);
  const { rows } = await query(
    `UPDATE jobs SET
       time_in  = $2::timestamptz,
       time_out = $3::timestamptz,
       status       = CASE WHEN $4 THEN 'done'                      ELSE status       END,
       completed_at = CASE WHEN $4 THEN COALESCE($3::timestamptz, completed_at, now()) ELSE completed_at END
     WHERE id = $1
     RETURNING id, job_number, status, time_in, time_out`,
    [id, tIn, tOut, closing]
  );

  const shown = `${torontoTime(tIn) || '—'} → ${torontoTime(tOut) || '—'}`;
  await withTransaction((client) => logEvent(
    client, id, 'times_set',
    `${shown}${closing ? ' · closed out from the office' : ''}${note ? ` — ${note}` : ''}`, by
  ));
  // The office closing a stop the driver never closed still owes the customer
  // and the client the same email the driver's Done would have sent.
  if (closing) {
    await emailJobComplete(id).catch((e) => console.error('job completion email failed', e.message));
    await pickupHook(id, 'done', {});
  }
  return rows[0];
}

// What the person who did the job is owed for it. Deliberately per job and set
// after the fact: the rate depends on what the stop actually turned out to be,
// and guessing it up front is how the number stops being trusted.
export async function setJobPay(jobId, { amount, note } = {}, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const amt = amount === null || amount === '' ? null : Number(amount);
  if (amt !== null && (!Number.isFinite(amt) || amt < 0)) {
    throw new Error('Pay has to be a positive dollar amount (or blank to clear it).');
  }
  const { rows } = await query(
    'UPDATE jobs SET pay_amount = $2, pay_note = $3 WHERE id = $1 RETURNING id, job_number, pay_amount',
    [Number(jobId), amt, clean(note, 300)]
  );
  if (!rows.length) throw new Error('Job not found.');
  await withTransaction((client) => logEvent(
    client, Number(jobId), 'pay_set',
    amt === null ? 'pay cleared' : `$${amt.toFixed(2)}${note ? ` — ${note}` : ''}`, by
  ));
  return rows[0];
}

// What each person is owed over a period. Counts COMPLETED work only — a job
// that didn't happen isn't owed, and one still on the board isn't finished.
// `hours` is time actually on site, from the time in/out recorded at close-out.
export async function payReport({ from, to } = {}) {
  if (!hasDb()) return { rows: [], from, to, total: 0, unpriced: 0 };
  await ensureJobSchema();
  const start = normalizeDate(from, 'start date') || torontoToday();
  const end = normalizeDate(to, 'end date') || start;

  const { rows } = await query(
    `SELECT COALESCE(NULLIF(u.name,''), u.email, 'Unassigned') AS worker,
            u.id AS driver_id,
            COUNT(*)::int                                             AS jobs,
            COUNT(*) FILTER (WHERE j.type = 'service_call')::int      AS service_calls,
            COUNT(*) FILTER (WHERE j.pay_amount IS NULL)::int         AS unpriced,
            COALESCE(SUM(j.pay_amount), 0)                            AS owed,
            -- Only a duration that makes sense. A stop clocked in at 20:28 and
            -- out at 17:30 is three NEGATIVE hours, and one row like that drags
            -- a whole week's total below zero. It is a number to correct on the
            -- Times tab, never one to add up.
            COALESCE(SUM(EXTRACT(EPOCH FROM (j.time_out - j.time_in)) / 3600.0)
                     FILTER (WHERE j.time_in IS NOT NULL AND j.time_out IS NOT NULL
                                   AND j.time_out > j.time_in), 0) AS hours
       FROM jobs j
       LEFT JOIN users u ON u.id = j.driver_id
      WHERE j.status = 'done'
        AND j.job_date BETWEEN $1::date AND $2::date
      GROUP BY 1, 2
      ORDER BY owed DESC, worker`,
    [start, end]
  );

  const out = rows.map((r) => ({
    driverId: r.driver_id, worker: r.worker,
    jobs: r.jobs, serviceCalls: r.service_calls, unpriced: r.unpriced,
    owed: Number(r.owed) || 0,
    hours: Math.round((Number(r.hours) || 0) * 100) / 100
  }));
  return {
    from: start, to: end, rows: out,
    total: out.reduce((a, r) => a + r.owed, 0),
    unpriced: out.reduce((a, r) => a + r.unpriced, 0)
  };
}

// Book another visit on an open ticket. One click from the ticket queue: it
// copies the customer, address and appliance across and drops the new visit in
// "To assign" so it can be put on a day. This is what stops a second trip
// opening a SECOND ticket and inflating the open-call count.
export async function bookRevisit(ticketId, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const t = await getTicket(ticketId);
  if (!t) throw new Error('Ticket not found.');
  if (['closed', 'cancelled'].includes(t.status)) {
    throw new Error(`${t.ticket_number} is ${t.status} — reopen it before booking another visit.`);
  }
  const job = await createJob({
    type: 'service_call', ticketId: t.id, clientId: t.client_id,
    source: t.order_id ? 'bargain_bay' : 'manual', orderId: t.order_id,
    customerName: t.customer_name, phone: t.phone, email: t.email,
    address: t.address, city: t.city, postal: t.postal,
    appliance: t.appliance, issue: t.issue,
    notes: `Revisit on ${t.ticket_number}.`,
    createdBy: by
  });
  return { ...job, ticketNumber: t.ticket_number };
}

// ── Looking up a Bargain Bay sale to raise a service call against ────────────
// A warranty call on something we sold should point back at the order, so the
// unit, the price and the sale date are all one click away later — and so the
// same fridge coming back twice is visible. External clients skip all this and
// just get typed in.
export async function findServiceCustomers(q) {
  const needle = String(q || '').trim().toLowerCase();
  if (!hasDb() || needle.length < 2) return [];
  const like = `%${needle}%`;
  const digits = needle.replace(/\D/g, '');
  const { rows } = await query(
    `SELECT DISTINCT ON (lower(o.email))
            lower(o.email) AS email,
            COALESCE(NULLIF(o.name,''), lower(o.email)) AS name,
            o.phone, o.address, o.city, o.postal,
            COUNT(*) OVER (PARTITION BY lower(o.email)) AS orders
       FROM orders o
      WHERE o.status NOT IN ('cancelled')
        AND (lower(COALESCE(o.name,'')) LIKE $1
             OR lower(o.email) LIKE $1
             OR ($2 <> '' AND regexp_replace(COALESCE(o.phone,''), '\\D', '', 'g') LIKE $2)
             OR lower(COALESCE(o.order_number,'')) LIKE $1)
      ORDER BY lower(o.email), o.created_at DESC
      LIMIT 8`,
    [like, digits.length >= 3 ? `%${digits}%` : '']
  );
  return rows.map((r) => ({
    email: r.email, name: r.name, phone: r.phone,
    address: r.address, city: r.city, postal: r.postal,
    orders: Number(r.orders) || 0
  }));
}

// That customer's purchases, newest first, with what was on each — the list you
// pick from to say "this is the one that needs a visit".
export async function ordersForServiceCall(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!hasDb() || !e) return [];
  const { rows } = await query(
    `SELECT o.id, o.order_number, o.created_at, o.status,
            o.name, o.phone, o.address, o.city, o.postal,
            (SELECT COALESCE(json_agg(json_build_object('sku', i.sku, 'title', i.title) ORDER BY i.id), '[]'::json)
               FROM order_items i WHERE i.order_id = o.id) AS items
       FROM orders o
      WHERE lower(o.email) = $1 AND o.status NOT IN ('cancelled')
      ORDER BY o.created_at DESC
      LIMIT 25`,
    [e]
  );
  return rows.map((r) => ({
    id: r.id, orderNumber: r.order_number, status: r.status,
    date: r.created_at ? r.created_at.toISOString().slice(0, 10) : null,
    name: r.name, phone: r.phone, address: r.address, city: r.city, postal: r.postal,
    items: Array.isArray(r.items) ? r.items : []
  }));
}

// ── Billing the client ───────────────────────────────────────────────────────
// Two sides of the same job: pay_amount is what it costs us, charge_amount is
// what the client pays us. Both live on the job so the margin on a run is
// visible while it's still fresh, instead of being reconstructed at month end.
// Whose work a stop is, on many stops at once.
//
// This exists because of one specific morning: a client's whole spreadsheet
// went onto the board under the wrong company, and the only way back was the
// edit form, one card at a time, for a day's worth of stops. The importer no
// longer lets that happen — but stops that are already on the board still have
// to be fixable, and "open thirty cards" is not a repair.
//
// An INVOICED job is refused rather than skipped quietly: its client is who was
// billed, and moving it would take a line off one company's invoice and put it
// on another's. The refusal names them so the rest can still go through.
export async function setJobsClient(jobIds, clientId, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const ids = [...new Set((Array.isArray(jobIds) ? jobIds : []).map((n) => Number(n)).filter(Number.isFinite))];
  if (!ids.length) throw new Error('No stops were selected.');
  const cid = clientId ? Number(clientId) : null;

  if (cid) {
    const { rows: c } = await query('SELECT name FROM clients WHERE id = $1', [cid]);
    if (!c.length) throw new Error('That client no longer exists.');
  }

  const { rows: current } = await query(
    'SELECT id, job_number, invoice_id FROM jobs WHERE id = ANY($1::int[])', [ids]
  );
  const invoiced = current.filter((r) => r.invoice_id);
  const movable = current.filter((r) => !r.invoice_id).map((r) => r.id);

  let changed = [];
  if (movable.length) {
    const { rows } = await query(
      'UPDATE jobs SET client_id = $2 WHERE id = ANY($1::int[]) RETURNING id, job_number',
      [movable, cid]
    );
    changed = rows;
    const label = cid
      ? (await query('SELECT name FROM clients WHERE id = $1', [cid])).rows[0]?.name
      : 'no client';
    await withTransaction(async (client) => {
      for (const r of changed) await logEvent(client, r.id, 'edited', `client set to ${label}`, by);
    });
  }

  return {
    changed: changed.length,
    jobNumbers: changed.map((r) => r.job_number),
    refused: invoiced.map((r) => ({ jobNumber: r.job_number, reason: 'already on an invoice' })),
    missing: ids.length - current.length
  };
}

export async function setJobCharge(jobId, { amount, note } = {}, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const amt = amount === null || amount === '' ? null : Number(amount);
  if (amt !== null && (!Number.isFinite(amt) || amt < 0)) {
    throw new Error('The charge has to be a positive dollar amount (or blank to clear it).');
  }
  const { rows: cur } = await query('SELECT invoice_id FROM jobs WHERE id = $1', [Number(jobId)]);
  if (!cur.length) throw new Error('Job not found.');
  // Once it's on an invoice the number is the customer's, not ours to move.
  if (cur[0].invoice_id) throw new Error('That job is already on an invoice — credit the invoice instead of changing the charge.');

  const { rows } = await query(
    'UPDATE jobs SET charge_amount = $2, charge_note = $3 WHERE id = $1 RETURNING id, job_number, charge_amount',
    [Number(jobId), amt, clean(note, 300)]
  );
  await withTransaction((client) => logEvent(
    client, Number(jobId), 'charge_set',
    amt === null ? 'charge cleared' : `$${amt.toFixed(2)}${note ? ` — ${note}` : ''}`, by
  ));
  return rows[0];
}

// What each client owes for work finished but not yet billed. This is the whole
// point of the exercise: at the end of the week, one row per client, one button.
export async function billingSummary({ from, to } = {}) {
  if (!hasDb()) return { clients: [], from, to };
  await ensureJobSchema();
  const start = normalizeDate(from, 'start date') || torontoToday();
  const end = normalizeDate(to, 'end date') || start;

  const { rows } = await query(
    `SELECT c.id AS client_id, c.name AS client_name, c.contact_email, c.contact_name, c.contact_phone, c.address,
            COUNT(*)::int                                       AS jobs,
            COUNT(*) FILTER (WHERE j.charge_amount IS NULL)::int AS unpriced,
            COALESCE(SUM(j.charge_amount), 0)                    AS charged,
            COALESCE(SUM(j.pay_amount), 0)                       AS cost
       FROM jobs j
       JOIN clients c ON c.id = j.client_id
      WHERE j.status = 'done'
        AND j.invoice_id IS NULL
        AND j.job_date BETWEEN $1::date AND $2::date
      GROUP BY c.id, c.name, c.contact_email, c.contact_name, c.contact_phone, c.address
      ORDER BY charged DESC, c.name`,
    [start, end]
  );

  // The jobs behind each client's total, so the screen can show what's going on
  // the invoice before it's raised.
  const { rows: jobs } = await query(
    `SELECT j.id, j.job_number, j.client_id, j.job_date, j.type,
            j.customer_name, j.address, j.city, j.pickup_address, j.pickup_city,
            j.charge_amount, j.charge_note, j.pay_amount, j.services, o.order_number
       FROM jobs j
       LEFT JOIN orders o ON o.id = j.order_id
      WHERE j.status = 'done' AND j.invoice_id IS NULL AND j.client_id IS NOT NULL
        AND j.job_date BETWEEN $1::date AND $2::date
      ORDER BY j.job_date, j.id`,
    [start, end]
  );

  return {
    from: start, to: end,
    clients: rows.map((r) => ({
      clientId: r.client_id, clientName: r.client_name, contactEmail: r.contact_email,
      contactName: r.contact_name, contactPhone: r.contact_phone, address: r.address,
      jobs: r.jobs, unpriced: r.unpriced,
      charged: Number(r.charged) || 0,
      cost: Number(r.cost) || 0,
      margin: (Number(r.charged) || 0) - (Number(r.cost) || 0),
      lines: jobs.filter((j) => j.client_id === r.client_id).map((j) => ({
        id: j.id, jobNumber: j.job_number,
        date: j.job_date ? j.job_date.toISOString().slice(0, 10) : null,
        type: j.type, customerName: j.customer_name,
        from: [j.pickup_address, j.pickup_city].filter(Boolean).join(', ') || null,
        to: [j.address, j.city].filter(Boolean).join(', ') || null,
        charge: j.charge_amount == null ? null : Number(j.charge_amount),
        chargeNote: j.charge_note,
        orderNumber: j.order_number || null,
        services: (Array.isArray(j.services) ? j.services : []).map((k) => JOB_SERVICES[k] || k)
      }))
    }))
  };
}

// One line per job, in words the client will recognise on the invoice — the
// reference, the customer, then what was done (see lib/invoice-job-line.js).
function jobInvoiceLine(j) {
  return jobLineDescription({
    ref: j.orderNumber || j.jobNumber, customer: j.customerName,
    kind: j.type === 'service_call' ? 'Service call' : j.type === 'pickup' ? 'Pickup' : 'Delivery',
    services: j.services, note: j.chargeNote
  });
}

// Raise the week's invoice for one client: a line per finished job, then stamp
// those jobs so they can never be billed twice. The invoice goes through the
// normal invoice path, so it lands in the invoice list, books revenue on its
// date and can be sent, edited, part-paid and refunded like any other.
//
// Normally it bills EVERY finished, unbilled, priced stop in the period. Four
// optional controls exist for the case where an invoice has to match one that
// already went out (e.g. the paper invoice a client holds), and all four are
// admin-only through the route:
//   jobIds          bill only these stops (they must still be in the period's list)
//   chargeOverrides { jobId: amount } — set the stop's charge to what that invoice said
//                   BEFORE billing, so the stop and the invoice agree
//   extraLines      [{ description, amount }] service lines with no stop behind them
//   invoiceDate     YYYY-MM-DD, books the sale on that day
//   memo            replaces the default "Services … to …" note
export async function invoiceClientJobs(clientId, { from, to, addHst = true, sendEmail = false, jobIds, chargeOverrides, extraLines, invoiceDate, memo } = {}, by) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureJobSchema();
  const { createAndSendInvoice } = await import('./invoices');

  if (chargeOverrides && typeof chargeOverrides === 'object') {
    for (const [id, amt] of Object.entries(chargeOverrides)) {
      const n = Number(amt);
      if (!Number.isFinite(n) || n < 0) throw new Error(`Charge for stop ${id} must be a number.`);
      // Only an UNBILLED stop of THIS client — a charge already on an invoice is never moved.
      await query('UPDATE jobs SET charge_amount = $2 WHERE id = $1 AND client_id = $3 AND invoice_id IS NULL', [Number(id), n, Number(clientId)]);
    }
  }
  const summary = await billingSummary({ from, to });
  const client = summary.clients.find((c) => String(c.clientId) === String(clientId));
  if (!client) throw new Error('Nothing to bill that client for in this period.');
  if (!client.contactEmail) {
    throw new Error(`${client.clientName} has no contact email yet. Open the Clients list (People & access tab), press Edit on ${client.clientName}, add the email, then invoice them.`);
  }
  const only = Array.isArray(jobIds) && jobIds.length ? new Set(jobIds.map(Number)) : null;
  if (only) {
    const missing = [...only].filter((id) => !client.lines.some((l) => l.id === id && l.charge > 0));
    if (missing.length) throw new Error(`These stops are not billable in that period (already invoiced, no charge, or outside the dates): ${missing.join(', ')}.`);
  }
  const billable = client.lines.filter((l) => l.charge != null && l.charge > 0 && (!only || only.has(l.id)));
  const extras = (Array.isArray(extraLines) ? extraLines : [])
    .map((x) => ({ description: String(x?.description || '').trim().slice(0, 300), amount: Number(x?.amount) }))
    .filter((x) => x.description);
  for (const x of extras) if (!(x.amount > 0)) throw new Error(`"${x.description}" needs an amount above zero.`);
  if (!billable.length) {
    throw new Error(`None of ${client.clientName}'s finished jobs have a charge on them yet.`);
  }

  // Claim the stops before raising the invoice: two clicks at once would otherwise
  // both read them as unbilled and bill the client twice. A claim left by a crashed
  // request lapses after ten minutes.
  const ids = billable.map((l) => l.id);
  const claimed = await query(
    `UPDATE jobs SET billing_claim = now()
      WHERE id = ANY($1) AND invoice_id IS NULL
        AND (billing_claim IS NULL OR billing_claim < now() - interval '10 minutes')
      RETURNING id`, [ids]);
  const release = () => query('UPDATE jobs SET billing_claim = NULL WHERE id = ANY($1)', [claimed.rows.map((r) => r.id)]);
  if (claimed.rows.length !== ids.length) {
    await release();
    throw new Error('Some of these stops are already being invoiced. Refresh, and check Invoices before trying again.');
  }

  let invoice;
  try {
    invoice = await createAndSendInvoice({
    name: client.clientName,
    email: client.contactEmail,
    phone: client.contactPhone || undefined,
    address: client.address || undefined,
    items: [
      ...billable.map((l) => ({ description: jobInvoiceLine(l), amount: l.charge, kind: 'service' })),
      ...extras.map((x) => ({ description: x.description, amount: x.amount, kind: 'service' }))
    ],
    invoiceDate: invoiceDate || undefined,
    addHst: !!addHst,
    memo: String(memo || '').trim().slice(0, 500) || `${client.contactName ? `Attn: ${client.contactName}. ` : ''}Services ${summary.from} to ${summary.to}.`,
    deliveryMethod: 'pickup',
    sendEmail: !!sendEmail,
    // Dispatch clients are RS SOLUTIONS clients. The invoice, the email it goes
    // out in, and the page they land on all carry that name — a Transource
    // invoice arriving from "Bargain Bay" is wrong in a way they notice.
    brand: 'rs_solutions',
    createdBy: by
    });
  } catch (e) {
    await release();
    throw e;
  }

  // Stamp them only after the invoice exists — a job marked billed against an
  // invoice that failed to save would silently vanish from the next week's run.
  await query('UPDATE jobs SET invoice_id = $2, billing_claim = NULL WHERE id = ANY($1) AND invoice_id IS NULL', [ids, invoice.id]);
  await withTransaction(async (c) => {
    for (const l of billable) await logEvent(c, l.id, 'invoiced', `${invoice.number} · $${l.charge.toFixed(2)}`, by);
  });

  return {
    invoiceNumber: invoice.number, invoiceId: invoice.id, total: invoice.total,
    jobs: billable.length, client: client.clientName, hostedUrl: invoice.hostedUrl
  };
}
