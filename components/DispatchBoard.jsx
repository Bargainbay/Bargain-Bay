'use client';
import DoorScope from './DoorScope';
import { useCallback, useEffect, useRef, useState } from 'react';
import JobForm from './JobForm';
import ServiceVisitForm from './ServiceVisitForm';
import TicketQueue from './TicketQueue';
import DispatchSetup from './DispatchSetup';
import DispatchTour from './DispatchTour';
import StaleStops from './StaleStops';
import StopImport from './StopImport';
import BulkClient from './BulkClient';
import PayReport from './PayReport';
import ClientBilling from './ClientBilling';
import StopTimes from './StopTimes';
import OrderNotes from './OrderNotes';
import { cashAtTheDoor } from '../lib/cash-at-the-door';
import { ROUTE_BASES, torontoToday } from '../lib/constants';
import ProfitReport from './ProfitReport';
import LiveMap from './LiveMap';
import DayRouteMap from './DayRouteMap';

// The day's run sheet, on screen. One unassigned pile plus a column per driver.
// Assignment is by tap, not drag: drag is pleasant on a desktop and miserable on
// a phone, and this gets used on a phone in a warehouse.
const STATUS_TONE = {
  unscheduled: 'warn', scheduled: 'warn', on_the_way: 'ok',
  arrived: 'ok', done: 'ok', failed: 'sold', cancelled: 'sold'
};
const STATUS_LABEL = {
  unscheduled: 'Unscheduled', scheduled: 'Scheduled', on_the_way: 'On the way',
  arrived: 'Arrived', done: 'Done', failed: "Couldn't complete", cancelled: 'Cancelled'
};
const TYPE_LABEL = { delivery: 'Delivery', service_call: 'Service', pickup: 'Pickup' };
const SHIPMENT_LABEL = { white_glove: 'White glove', threshold: 'Threshold' };
const SERVICE_LABEL = {
  delivery_only: 'Delivery only', install: 'Install', haul_away: 'Haul away',
  exchange: 'Exchange', return_pickup: 'Return pickup',
  parts_drop: 'Parts drop-off', warranty: 'Warranty'
};
const FAIL_REASONS = {
  no_answer: 'Nobody home', refused: 'Customer refused', wrong_address: 'Wrong / bad address',
  no_access: "Wouldn't fit / no access", damaged: 'Item damaged',
  rescheduled: 'Customer rescheduled', other: 'Other'
};

const shiftDate = (iso, days) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-CA');
};
const prettyDate = (iso) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric' });
const windowLabel = (j) => (j.windowStart && j.windowEnd ? `${j.windowStart}–${j.windowEnd}` : 'Any time');

const PAY_METHODS = { cash: 'Cash', etransfer: 'E-transfer', card: 'Card (manual)', cheque: 'Cheque', other: 'Other' };

// ── The clock ────────────────────────────────────────────────────────────────
// Formatted in the BROWSER, which is already on Toronto time — the same reason
// the run sheet's server-rendered times have to name their zone and these don't.
const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-CA', { hour: '2-digit', minute: '2-digit' }) : null);
const minsBetween = (a, b) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000));
const asDuration = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`);
// What a <input type="time"> wants: 24-hour, local.
const timeField = (iso) =>
  (iso ? new Date(iso).toLocaleTimeString('en-CA', { hour12: false, hour: '2-digit', minute: '2-digit' }) : '');

// Re-render while a stop is running so "on site 42m" is actually true. Half a
// minute: the number only moves in minutes, and this board is left open all day
// on a warehouse screen.
function useTicking(active) {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    const t = setInterval(() => bump((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, [active]);
}

// A date box reports every half-typed date as a change, so the stop only moves
// when the button is pressed (or Enter).
function DayPicker({ value, disabled, onMove }) {
  const [day, setDay] = useState(value);
  useEffect(() => { setDay(value); }, [value]);
  const move = () => { if (day !== value) onMove(day || null); };
  return (
    <label>
      Day
      <input type="date" value={day} disabled={disabled} onChange={(e) => setDay(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); move(); } }} />
      {day !== value && (
        <button type="button" className="btn accent" disabled={disabled} onClick={move}>Move</button>
      )}
    </label>
  );
}

// Correcting the clock by hand. A driver who forgets to tap Done is the most
// common thing that happens to these times, and the real ones are sitting in the
// WhatsApp group — so the fix has to be four keystrokes on the card, not a
// close-out that records whatever time the office happened to notice.
function TimesForm({ job, busy, onTimes, onDone }) {
  const [timeIn, setTimeIn] = useState(timeField(job.timeIn));
  const [timeOut, setTimeOut] = useState(timeField(job.timeOut));
  const [note, setNote] = useState('');
  const open = !['done', 'failed', 'cancelled'].includes(job.status);
  const [markDone, setMarkDone] = useState(true);
  return (
    <form
      className="disp-times-form"
      onSubmit={(e) => {
        e.preventDefault();
        onTimes(job.id, { date: job.jobDate, timeIn, timeOut, note, markDone: open && markDone && !!timeOut })
          .then((ok) => { if (ok) onDone(); });
      }}
    >
      <label>Got there<input type="time" value={timeIn} onChange={(e) => setTimeIn(e.target.value)} /></label>
      <label>Finished<input type="time" value={timeOut} onChange={(e) => setTimeOut(e.target.value)} /></label>
      <input className="disp-collect-note" value={note} placeholder="Where the times came from (optional)"
        onChange={(e) => setNote(e.target.value)} />
      {open && (
        <label className="disp-times-close">
          <input type="checkbox" checked={markDone && !!timeOut} disabled={!timeOut}
            onChange={(e) => setMarkDone(e.target.checked)} />
          and mark the stop done{timeOut ? '' : ' (needs a finish time)'}
        </label>
      )}
      <button type="submit" className="btn accent" disabled={busy}>Save times</button>
    </form>
  );
}

// Both sides of a stop's money, on the stop.
//
// There was nowhere to do this for the jobs that needed it most. A charge could
// only be set on the Billing tab, which lists **finished** jobs belonging to a
// **client company** — so an imported Bargain Bay delivery, which has no client
// and hasn't happened yet, could never appear there and had no reachable charge
// at all. Pay was worse: it was only offered inside the close-out form, so a
// stop that was already done couldn't be priced either.
//
// Both still go through their own guarded functions, one call each — setJobCharge
// refuses to move a charge that is already on an invoice, and both are admin.
// A stop that was closed as fully delivered but one of the units never left the
// warehouse. Tick what is still to deliver, pick who and when, and it becomes a
// stop of its own; the order goes back to out-for-delivery. Nothing is unsold and
// no money moves: the unit was paid for, it just has not arrived.
function PartialForm({ job, drivers, busy, onPartial, onDone }) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  const [ids, setIds] = useState([]);
  const [driverId, setDriverId] = useState('');
  const [day, setDay] = useState(today);
  const toggle = (id) => setIds((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]));
  return (
    <div className="disp-form">
      <b>Which item(s) were NOT delivered?</b>
      {(job.items || []).map((i) => (
        <label key={i.id} className="drv-check">
          <input type="checkbox" checked={ids.includes(i.id)} onChange={() => toggle(i.id)} /> {i.description}
        </label>
      ))}
      <div className="disp-row">
        <select value={driverId} onChange={(e) => setDriverId(e.target.value)} aria-label="Driver for the rest">
          <option value="">Assign later</option>
          {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label="Day for the rest" />
      </div>
      <button type="button" className="btn" disabled={busy || !ids.length}
        onClick={async () => {
          const r = await onPartial(job.id, { remainingItemIds: ids, driverId: driverId ? Number(driverId) : null, jobDate: day || null });
          if (r) onDone();
        }}>
        Save — put the rest on {driverId ? 'that driver\u2019s run' : 'the board'}
      </button>
    </div>
  );
}

function MoneyForm({ job, busy, onCharge, onPay, onDone }) {
  const [charge, setCharge] = useState(job.chargeAmount == null ? '' : String(job.chargeAmount));
  const [pay, setPay] = useState(job.payAmount == null ? '' : String(job.payAmount));
  const [note, setNote] = useState('');
  const was = (v) => (v == null ? '' : String(v));

  async function submit(e) {
    e.preventDefault();
    let ok = true;
    // Only what actually moved is sent: re-posting an unchanged charge on an
    // invoiced job would be refused, and refused for something nobody asked for.
    if (charge !== was(job.chargeAmount)) ok = await onCharge(job.id, charge, note) && ok;
    if (ok && pay !== was(job.payAmount)) ok = await onPay(job.id, pay, note) && ok;
    if (ok) onDone();
  }

  return (
    <form className="disp-times-form" onSubmit={submit}>
      <label>
        Client pays
        {job.invoiceId
          ? <input value={charge} disabled title="Already on an invoice — credit the invoice instead" />
          : <input inputMode="decimal" value={charge} placeholder="150.00"
              onChange={(e) => setCharge(e.target.value)} />}
      </label>
      <label>
        Driver paid
        <input inputMode="decimal" value={pay} placeholder="60.00"
          onChange={(e) => setPay(e.target.value)} />
      </label>
      <input className="disp-collect-note" value={note} placeholder="What for (optional)"
        onChange={(e) => setNote(e.target.value)} />
      <button type="submit" className="btn accent" disabled={busy}>Save</button>
      {job.invoiceId && (
        <span className="hint" style={{ margin: 0, flexBasis: '100%' }}>
          This stop is already on an invoice, so its charge is the customer&apos;s now — credit the
          invoice rather than moving the number.
        </span>
      )}
      {!job.orderId && !job.clientName && (
        <span className="hint" style={{ margin: 0, flexBasis: '100%' }}>
          No client on this stop, so it won&apos;t appear on the Billing tab — but what you type here
          still counts on the Profit tab.
        </span>
      )}
    </form>
  );
}

// What the day cost, recorded on the day. Gas by default because gas is what it
// almost always is. Dated to the board's day rather than to "now", so filling in
// Tuesday's receipt on Thursday puts it on Tuesday where it belongs.
const DAY_COSTS = {
  gas: 'Gas', tolls: 'Tolls / 407', parking: 'Parking',
  maintenance: 'Van / maintenance', rental: 'Truck rental',
  helper: 'Helper (cash)', other: 'Other'
};
function DayCostForm({ date, drivers, busy, onSave }) {
  const [kind, setKind] = useState('gas');
  const [amount, setAmount] = useState('');
  const [driverId, setDriverId] = useState('');
  const [note, setNote] = useState('');
  // Receipts say "$45.20" and "1,200.00"; Number() of either is NaN, which left
  // Record disabled with no hint why. Strip the dressing before judging it.
  const amt = Number(String(amount).replace(/[$,\s]/g, ''));
  return (
    <form
      className="disp-setup-form"
      style={{ margin: '0 0 12px' }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!(amt > 0)) return;
        onSave({ date, kind, amount: amt, driverId: driverId || null, note });
      }}
    >
      <span className="hint" style={{ margin: 0, alignSelf: 'center' }}>{prettyDate(date)}</span>
      <select value={kind} onChange={(e) => setKind(e.target.value)}>
        {Object.entries(DAY_COSTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
      <input inputMode="decimal" value={amount} placeholder="Amount *" autoFocus
        onChange={(e) => setAmount(e.target.value)} />
      <select value={driverId} onChange={(e) => setDriverId(e.target.value)}>
        <option value="">Which van (optional)</option>
        {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
      <input value={note} placeholder="Note (optional)" onChange={(e) => setNote(e.target.value)} />
      <button className="btn accent" disabled={busy || !(amt > 0)}>Record</button>
    </form>
  );
}

// Everything that has ever happened to one stop, in the words it was logged in.
// `job_events` has recorded every assignment, status move, payment and
// correction since dispatch was built, and nothing ever showed it — so when a
// driver's name came off a stop there was no screen anybody could go and read.
function JobHistory({ jobId }) {
  const [events, setEvents] = useState(null);
  useEffect(() => {
    let live = true;
    fetch(`/api/admin/dispatch?view=history&jobId=${jobId}`)
      .then((r) => r.json())
      .then((d) => { if (live) setEvents(Array.isArray(d.events) ? d.events : []); })
      .catch(() => { if (live) setEvents([]); });
    return () => { live = false; };
  }, [jobId]);

  if (events === null) return <p className="hint" style={{ margin: '6px 0 0' }}>Loading…</p>;
  if (!events.length) return <p className="hint" style={{ margin: '6px 0 0' }}>Nothing logged against this stop.</p>;
  return (
    <ol className="disp-history">
      {events.map((e, i) => (
        <li key={i}>
          <b>{e.event.replace(/_/g, ' ')}</b>
          {e.detail ? ` — ${e.detail}` : ''}
          <span className="disp-history-when">
            {new Date(e.at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
            {e.byName ? ` · ${e.byName}` : ''}
          </span>
        </li>
      ))}
    </ol>
  );
}

// The money drivers say they took, waiting on somebody in the office to say it
// is actually in.
//
// Nothing here has touched an invoice yet. A stop being finished used to mark
// its invoice PAID off a tick box on a phone — revenue booked, receipt emailed,
// ledger locked — and if the cash never made it back to the office, unpicking
// that was a refund and an argument. So the driver reports, and this is where
// the office agrees.
//
// Deliberately NOT scoped to the day on screen: money reported at 7pm gets
// confirmed the next morning, and a queue that empties at midnight loses money.
// Extra work the crew did that wasn't on the job, still waiting for somebody to
// decide whether the bill changes. Not scoped to the day on screen: an extra
// noted on Friday is billed on Monday. "Mark billed" moves no money — it just
// clears the line once the invoice reflects it.
function ExtrasToBill({ rows, onChanged }) {
  const [busy, setBusy] = useState(false);
  if (!rows?.length) return null;
  async function billed(id) {
    setBusy(true);
    await fetch('/api/admin/order-notes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'billed', noteId: id, billed: true })
    }).catch(() => {});
    setBusy(false);
    onChanged?.();
  }
  return (
    <div className="disp-extras">
      <h3>Extras to bill ({rows.length})</h3>
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {rows.map((r) => (
          <li key={r.id}>
            <b>{r.customer || r.jobNumber}</b>
            {r.orderNumber ? ` · ${r.orderNumber}` : r.jobNumber ? ` · ${r.jobNumber}` : ''}
            {r.jobDate ? ` · ${r.jobDate}` : ''} — {r.body}
            <span className="onotes-meta">{r.author}{r.role === 'driver' ? ' (driver)' : ''} · {new Date(r.at).toLocaleDateString('en-CA')} ·{' '}
              <button type="button" className="onotes-link" disabled={busy} onClick={() => billed(r.id)}>mark billed</button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MoneyToConfirm({ rows, busy, canConfirm, onConfirm, onReject }) {
  if (!rows?.length) return null;
  const total = rows.reduce((a, r) => a + Number(r.amount || 0), 0);
  return (
    // data-tour is the walkthrough's anchor and lives here rather than on a
    // wrapper outside, so it appears exactly when this panel does — the rule for
    // "is there money to confirm" stays written once, on the line above.
    <div className="disp-confirm" data-tour="money">
      <div className="disp-confirm-head">
        <b>Money to confirm — ${total.toFixed(2)}</b>
        <span className="hint" style={{ margin: 0 }}>
          {canConfirm
            ? 'Reported at the door. The invoice stays open until you say it landed.'
            : 'Reported at the door. An admin confirms it before the invoice is marked paid.'}
        </span>
      </div>
      {rows.map((r) => (
        <div key={r.id} className="disp-confirm-row">
          <span className="disp-confirm-amt">${Number(r.amount).toFixed(2)}</span>
          <span className="disp-confirm-what">
            {PAY_METHODS[r.method] || r.method}
            {' · '}{r.customerName || r.jobNumber}
            {r.invoiceNumber ? ` · ${r.invoiceNumber}` : ''}
            {r.byName ? ` · ${r.byName}` : ''}
            {r.jobDate ? ` · ${r.jobDate}` : ''}
            {r.note ? <span className="disp-confirm-note"> — {r.note}</span> : null}
          </span>
          {canConfirm && (
            <span className="disp-confirm-acts">
              <button type="button" className="btn accent" disabled={busy} onClick={() => onConfirm(r)}>
                Confirm ${Number(r.amount).toFixed(2)}
              </button>
              <button type="button" className="disp-collect-btn" disabled={busy} onClick={() => onReject(r)}>
                Not received
              </button>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

// Taking the balance at the door. Deliberately on the card and not behind a trip
// to the Invoices page: the money is counted while the driver is still on the
// phone, and anything else means it gets logged tomorrow from a note in a pocket.
function CollectForm({ job, busy, onRecord }) {
  const [amount, setAmount] = useState(Number(job.balanceDue).toFixed(2));
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');
  return (
    <form
      className="disp-collect-form"
      onSubmit={(e) => { e.preventDefault(); onRecord(job.id, { amount: Number(amount), method, note }); }}
    >
      <label>
        Amount
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label>
        How
        <select value={method} onChange={(e) => setMethod(e.target.value)}>
          {Object.entries(PAY_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <input className="disp-collect-note" value={note} placeholder="Note (optional)"
        onChange={(e) => setNote(e.target.value)} />
      <button type="submit" className="btn accent" disabled={busy || !(Number(amount) > 0)}>
        Record ${Number(amount || 0).toFixed(2)}
      </button>
    </form>
  );
}

// One driver's column. The stop list scrolls inside the column rather than
// stretching the page, so every driver's column starts at the same height and
// you can compare the day across them — and the arrows exist because a warehouse
// touchscreen has no trackpad and a nested scroll area is invisible without them.
function BoardColumn({ title, count, children, bodyKey }) {
  const body = useRef(null);
  const [over, setOver] = useState(false);
  const [at, setAt] = useState({ top: true, bottom: false });

  const measure = useCallback(() => {
    const el = body.current;
    if (!el) return;
    const room = el.scrollHeight - el.clientHeight;
    setOver(room > 4);
    setAt({ top: el.scrollTop <= 2, bottom: el.scrollTop >= room - 2 });
  }, []);

  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure, bodyKey]);

  // Plain assignment, NOT scrollBy({behavior:'smooth'}): a smooth scroll is an
  // animation, and where the browser doesn't run one — reduced-motion settings,
  // some managed/kiosk browsers — the call is a silent no-op and the arrow is a
  // dead button. Moving instantly always works, which is the whole job here.
  const nudge = (dir) => {
    const el = body.current;
    if (!el) return;
    el.scrollTop += dir * 260;
    measure();
  };

  return (
    <section className="disp-col">
      <h3 className="disp-col-head">
        {title}
        <span className="disp-count">{count}</span>
      </h3>
      {over && (
        <button type="button" className="disp-scroll up" disabled={at.top}
          onClick={() => nudge(-1)} aria-label={`Scroll ${title} up`}>▲</button>
      )}
      <div className="disp-col-body" ref={body} onScroll={measure}>{children}</div>
      {over && (
        <button type="button" className="disp-scroll down" disabled={at.bottom}
          onClick={() => nudge(1)} aria-label={`Scroll ${title} down`}>▼</button>
      )}
    </section>
  );
}

// A filename someone can find again six weeks later: the job, the order it came
// from, and which photo — never a blob id.
const podName = (job, what) =>
  encodeURIComponent([job.jobNumber, job.orderNumber, what].filter(Boolean).join('-'));

// Browsers only honour one programmatic download at a time, so they're spaced.
function savePod(job) {
  const items = [
    ...(job.hasSignature ? [{ q: `jobsig=${job.id}`, what: 'signature' }] : []),
    ...(job.photoIds || []).map((pid, i) => ({ q: `jobphoto=${pid}`, what: `photo-${i + 1}` }))
  ];
  items.forEach((it, i) => setTimeout(() => {
    const a = document.createElement('a');
    a.href = `/api/admin/pod?${it.q}&download=1&name=${podName(job, it.what)}`;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, i * 400));
}

// The stop being dragged, shared between cards (drag events carry no React state).
let draggedStop = null;

function JobCard({ job, drivers, busy, onAssign, onStatus, onUndoStart, onCancel, onServiceDone, onRecord, onReopen, onPartial, onEdit, onMove, onReorder, onTimes, onCharge, onPay, onNotesChanged, seat, helpingFor }) {
  const [dropAt, setDropAt] = useState(null); // 'before' | 'after' while a stop is dragged over this card
  const [open, setOpen] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [timing, setTiming] = useState(false);
  const [history, setHistory] = useState(false);
  const [money, setMoney] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [partial, setPartial] = useState(false);
  const closed = ['done', 'failed', 'cancelled'].includes(job.status);
  // Clocked in and not yet out: the stop is live and the card has to say so in
  // a number that keeps moving.
  const live = !!job.timeIn && !job.timeOut;
  useTicking(live);
  const running = live ? minsBetween(job.timeIn, Date.now()) : 0;
  return (
    <div className={'disp-card' + (closed ? ' is-closed' : '') + (dropAt ? ' drop-' + dropAt : '')}
      onDragOver={seat && onReorder ? (e) => {
        if (!draggedStop || draggedStop.driverId !== job.driverId || draggedStop.id === job.id) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        setDropAt(e.clientY < r.top + r.height / 2 ? 'before' : 'after');
      } : undefined}
      onDragLeave={() => setDropAt(null)}
      onDrop={seat && onReorder ? (e) => {
        const at = dropAt; setDropAt(null);
        if (!draggedStop || draggedStop.driverId !== job.driverId || !at) return;
        e.preventDefault();
        const id = draggedStop.id; draggedStop = null;
        onReorder(id, job.id, at);
      } : undefined}>
      <div className="disp-card-top">
        {/* The run order. Drag the numbered grip to put a stop anywhere in the
            run in one move; ▲▼ stay for one-handed touchscreen use. */}
        {seat && (
          <span className="disp-seat">
            {onReorder && (
              <span className="disp-grip" draggable={!busy} title="Drag to reorder"
                onDragStart={(e) => {
                  draggedStop = { id: job.id, driverId: job.driverId };
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(job.id));
                  const card = e.currentTarget.closest('.disp-card');
                  if (card) e.dataTransfer.setDragImage(card, 20, 20);
                }}
                onDragEnd={() => { draggedStop = null; }}>⠿</span>
            )}
            <b>{seat.n}</b>
            <button type="button" disabled={busy || seat.first} title="Earlier in the run"
              onClick={() => onMove(job, -1)}>▲</button>
            <button type="button" disabled={busy || seat.last} title="Later in the run"
              onClick={() => onMove(job, 1)}>▼</button>
          </span>
        )}
        <span className="disp-win">{windowLabel(job)}</span>
        <span className={'pill ' + (STATUS_TONE[job.status] || 'warn')}>{STATUS_LABEL[job.status]}</span>
      </div>
      {helpingFor && <div className="disp-helping">Riding with {helpingFor}</div>}
      <div className="disp-who">{job.customerName || '(no name)'}</div>
      <div className="disp-addr">
        {job.pickupAddress
          ? <>
              {[job.pickupAddress, job.pickupCity].filter(Boolean).join(', ')}
              {(job.pickupCompany || job.pickupName || job.pickupPhone) && (
                <span className="disp-pickup-who">
                  {' ('}{[job.pickupCompany, job.pickupName, job.pickupPhone].filter(Boolean).join(' · ')}{')'}
                </span>
              )}
              {' '}<b>→</b> {[job.address, job.city].filter(Boolean).join(', ')}
            </>
          : [job.address, job.city].filter(Boolean).join(', ')}
      </div>
      {job.balanceDue > 0 && (
        // Once the stop is done and the money still isn't recorded, this stops
        // being an instruction to the driver and becomes a nudge to the office.
        <div className="disp-collect">
          <div className="disp-collect-head">
            <span>
              {job.status === 'done' ? 'Still owing' : 'Collect'} ${Number(job.balanceDue).toFixed(2)}
              {job.invoiceNumber ? <span className="disp-collect-ref"> · {job.invoiceNumber}</span> : null}
            </span>
            <button type="button" className="disp-collect-btn" onClick={() => setCollecting((v) => !v)}>
              {collecting ? 'Cancel' : 'Record payment'}
            </button>
          </div>
          {/* Reported by the driver, not yet counted by the office. It sits
              INSIDE the amount owing rather than replacing it, because until
              somebody confirms the money is in, it is still owing. */}
          {job.pendingCollections?.map((c) => (
            <div key={c.id} className="disp-collect-pending">
              ${Number(c.amount).toFixed(2)} {PAY_METHODS[c.method] || c.method} reported
              {c.byName ? ` by ${c.byName}` : ''} — waiting on the office to confirm it
            </div>
          ))}
          {collecting && (
            <CollectForm job={job} busy={busy}
              onRecord={async (id, payload) => { const ok = await onRecord(id, payload); if (ok) setCollecting(false); }} />
          )}
        </div>
      )}
      <DoorScope scope={job.scope} />
      {(job.tradeIns?.length > 0 || job.services?.includes('trade_in')) && (
        // An appliance we have BOUGHT and have to come back with. It gets the
        // same weight as the money to collect, because a van that leaves without
        // it has left behind something already paid for.
        <div className={'disp-tradein' + (job.tradeInCollected ? ' is-done' : '')}>
          <b>{job.tradeInCollected ? 'TRADE-IN COLLECTED' : 'TRADE-IN TO COLLECT'}</b>
          {job.tradeIns?.length
            ? job.tradeIns.map((t, i) => (
                <div key={i}>{t.description}{t.allowance > 0 ? ` — $${t.allowance.toFixed(2)} allowed` : ''}</div>
              ))
            /* Tagged by hand on a job with no Bargain Bay order behind it — the
               unit is in the notes, so point at them rather than saying nothing. */
            : <div>See the notes for what to pick up.</div>}
          {job.tradeInNote && <div className="disp-tradein-note">{job.tradeInNote}</div>}
        </div>
      )}
      <div className="disp-meta">
        <span className="disp-tag">{TYPE_LABEL[job.type] || job.type}</span>
        {job.shipmentType && (
          <span className={'disp-tag' + (job.shipmentType === 'white_glove' ? ' is-glove' : '')}>
            {SHIPMENT_LABEL[job.shipmentType] || job.shipmentType}
          </span>
        )}
        {job.services?.map((k) => <span key={k} className="disp-tag">{SERVICE_LABEL[k] || k}</span>)}
        {/* Who the work is FOR. A board that mixes Bargain Bay deliveries with
            three other companies' service calls is unreadable if the cards don't
            say which is which. */}
        <span className={'disp-tag is-src' + (job.source === 'bargain_bay' ? ' is-bb' : '')}>
          {job.clientName || (job.source === 'bargain_bay' ? 'Bargain Bay' : 'Own job')}{job.source === 'client_portal' ? ' · requested by client' : ''}
        </span>
        {job.driver2Name && <span className="disp-tag is-pair">2 crew</span>}
        {job.extraCount > 0 && <span className="onotes-badge is-extra" title="The crew did extra work on this stop — check the bill">
          {job.extraCount} extra{job.extraCount === 1 ? '' : 's'} to bill
        </span>}
        <span className="disp-num">
          {job.ticketNumber || job.jobNumber}
          {job.orderNumber && <b className="disp-order"> · {job.orderNumber}</b>}
        </span>
      </div>
      {job.type === 'service_call'
        ? (job.appliance || job.issue) && (
            <div className="disp-items">
              {job.appliance}{job.appliance && job.issue ? ' — ' : ''}{job.issue}
            </div>
          )
        : job.items?.length > 0 && (
            <div className="disp-items">
              {job.items.map((i) => `${i.loadedAt && !['done', 'failed'].includes(job.status) ? '✓ ' : ''}${i.description}`).join(' · ')}
              {/* What the crew has ticked onto the van, once they have started. */}
              {!['done', 'failed', 'cancelled'].includes(job.status) && job.items.some((i) => i.loadedAt) && (
                <div style={{ fontWeight: 700 }}>
                  📦 {job.items.filter((i) => i.loadedAt).length} of {job.items.length} loaded
                  {` · ${[...new Set(job.items.map((i) => i.loadedBy).filter(Boolean))].join(', ')}`}
                </div>
              )}
            </div>
          )}
      {job.createdByName && (
        <div className="hint" style={{ margin: 0 }}>
          Booked by {['RS Solutions', 'Operations'].includes(job.createdByName) ? 'shared login (name not recorded)' : job.createdByName}
        </div>
      )}
      {job.partsNeeded && <div className="disp-fail">Waiting on: {job.partsNeeded}</div>}
      {/* The clock stays on the card for everyone — a stop that has been running
          ninety minutes is a dispatch problem, not a financial one. What it
          COSTS and what it BILLS is the owner's, so it rides on `onCharge`,
          which is the admin signal this card already carries. */}
      {(job.timeIn || (onCharge && (job.payAmount != null || job.chargeAmount != null))) && (
        <div className="disp-times">
          {job.timeIn && (
            <>
              {hhmm(job.timeIn)}
              {job.timeOut
                ? <>–{hhmm(job.timeOut)} · <b>{asDuration(minsBetween(job.timeIn, job.timeOut))}</b></>
                /* Running. The number that matters at a glance is how long they
                   have been standing there — an hour and a half on a threshold
                   drop is either a problem or a forgotten Done tap, and either
                   way somebody should be ringing the van. */
                : <> · <b className={running > 150 ? 'disp-late' : ''}>on site {asDuration(running)}</b></>}
            </>
          )}
          {/* Finished with no clock on it: nothing can cost this stop until
              somebody types the times in. */}
          {!job.timeIn && closed && job.status === 'done' && <span className="disp-late">no times recorded</span>}
          {onCharge && job.payAmount != null && <> · pays ${Number(job.payAmount).toFixed(2)}</>}
          {onCharge && job.chargeAmount != null && <> · bills ${Number(job.chargeAmount).toFixed(2)}</>}
          {onCharge && job.invoiceId && <> · invoiced</>}
        </div>
      )}
      {/* Cash at the door — not the invoice balance below it, and not a price
          we charge. It reads off the client's own note when nobody typed one. */}
      {cashAtTheDoor(job) && (
        <div className="disp-cash">
          💵 Collect ${cashAtTheDoor(job).amount.toFixed(2)} cash
          {!cashAtTheDoor(job).typed && <span className="disp-cash-src"> — read from the notes, check it</span>}
        </div>
      )}
      {job.failReason && <div className="disp-fail">{FAIL_REASONS[job.failReason] || job.failReason}</div>}

      {/* What the driver captured at the door. Links, not thumbnails: the office
          opens one when a customer disputes something, not on every card. */}
      {(job.hasSignature || job.photoIds?.length > 0) && (
        <div className="disp-pod">
          Proof:{' '}
          {job.hasSignature && (
            <>
              <a href={`/api/admin/pod?jobsig=${job.id}`} target="_blank" rel="noopener noreferrer">signature</a>
              <a className="disp-dl" title="Save the signature"
                 href={`/api/admin/pod?jobsig=${job.id}&download=1&name=${podName(job, 'signature')}`}>⤓</a>
            </>
          )}
          {job.photoIds?.map((pid, i) => (
            <span key={pid}>{(job.hasSignature || i > 0) ? ' · ' : ''}
              <a href={`/api/admin/pod?jobphoto=${pid}`} target="_blank" rel="noopener noreferrer">photo {i + 1}</a>
              {/* ⤓ SAVES it. Proof of delivery has to be able to leave the
                  building — attached to a damage claim, or sent to the client
                  arguing about it — and "right-click, Save image as" is not a
                  thing on the phone the office is holding. */}
              <a className="disp-dl" title={`Save photo ${i + 1}`}
                 href={`/api/admin/pod?jobphoto=${pid}&download=1&name=${podName(job, `photo-${i + 1}`)}`}>⤓</a>
            </span>
          ))}
          {job.photoIds?.length > 1 && (
            <button type="button" className="disp-dl-all" onClick={() => savePod(job)}>save all</button>
          )}
          {/* The signed form itself, on paper — what actually goes to a client
              who is arguing about a dent. */}
          {job.hasPodForm && (
            <> · <a href={`/admin/dispatch/pod/${job.id}`} target="_blank" rel="noopener noreferrer">POD form</a></>
          )}
        </div>
      )}

      {/* What the crew and the office have written about this stop. Extras are
          the ones that may change the bill, so they are listed before anything
          else on the card can be pressed. */}
      {job.crewNotes?.length > 0 && (
        <div className="onotes onotes-inline">
          {job.crewNotes.map((n) => (
            <div key={n.id} className={'onotes-item' + (n.kind === 'extra' ? ' is-extra' : '') + (n.billedAt ? ' is-billed' : '')}>
              {n.kind === 'extra' && <b className="onotes-tag">EXTRA{n.billedAt ? ' · billed' : ' — check the bill'}</b>} {n.body}
              <span className="onotes-meta">{n.author}{n.role === 'driver' ? ' (driver)' : ''}</span>
            </div>
          ))}
        </div>
      )}

      <button type="button" className="disp-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? 'Hide' : 'Actions'}
      </button>

      {open && (
        <div className="disp-actions">
          <label>
            Driver
            <select value={job.driverId || ''} disabled={busy || closed}
              onChange={(e) => onAssign(job.id, { driverId: e.target.value || null })}>
              <option value="">Unassigned</option>
              {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          {/* Two sent together are one van on one run, so this is a second name
              on the stop and not a second copy of it — the running order, the
              money and the proof of delivery all stay single. */}
          {job.driverId && (
            <label>
              With
              <select value={job.driver2Id || ''} disabled={busy || closed}
                onChange={(e) => onAssign(job.id, { driver2Id: e.target.value || null })}>
                <option value="">Nobody</option>
                {drivers.filter((d) => d.id !== job.driverId)
                  .map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>
          )}
          {/* Moving a stop to another day was only possible by cancelling it and
              typing it in again. A customer rescheduling is the single most
              ordinary thing that happens to a delivery. */}
          <DayPicker value={job.jobDate || ''} disabled={busy || closed}
            onMove={(d) => onAssign(job.id, { jobDate: d })} />
          {closed && (
            <span className="disp-closed-note">
              {STATUS_LABEL[job.status]} — reopen it to change the driver or the day.
            </span>
          )}
          {job.phone && <a className="btn" href={`tel:${job.phone}`}>Call{job.pickupPhone ? ' drop-off' : ''}</a>}
          {job.pickupPhone && <a className="btn" href={`tel:${job.pickupPhone}`}>Call pickup</a>}
          <a className="btn" target="_blank" rel="noopener noreferrer"
             href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent([job.address, job.city, job.postal].filter(Boolean).join(', '))}`}>
            Map
          </a>
          {!closed && (
            <>
              {job.status === 'scheduled' && (
                <button type="button" className="btn" disabled={busy}
                  onClick={() => onStatus(job.id, 'on_the_way')}>Start</button>
              )}
              {/* The driver forgot to tap Arrived. Stamps the on-site clock as of now;
                  "Set times" fixes it to the real moment afterwards. */}
              {(job.status === 'scheduled' || job.status === 'on_the_way') && (
                <button type="button" className="btn" disabled={busy}
                  onClick={() => onStatus(job.id, 'arrived')}>Mark arrived</button>
              )}
              {job.status === 'on_the_way' && (
                <button type="button" className="btn" disabled={busy}
                  onClick={() => onUndoStart(job.id)}>Back to scheduled</button>
              )}
              <button type="button" className="btn" disabled={busy} onClick={() => onServiceDone(job)}>
                {job.type === 'service_call' ? 'Close out visit' : 'Close out'}
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => onStatus(job.id, 'failed')}>Couldn&apos;t complete</button>
              <button type="button" className="btn danger" disabled={busy} onClick={() => onCancel(job.id)}>Cancel</button>
            </>
          )}
          {closed && (
            <button type="button" className="btn" disabled={busy} onClick={() => onReopen(job.id)}>
              Reopen
            </button>
          )}
          {/* Closed as delivered, but one of the units never left. */}
          {job.status === 'done' && job.type === 'delivery' && job.orderNumber && onPartial && (job.items?.length || 0) > 0 && (
            <button type="button" className="btn" disabled={busy} onClick={() => setPartial((v) => !v)}>
              {partial ? 'Hide partial' : 'Partial delivery'}
            </button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={() => onEdit(job)}>Edit</button>
          {/* Fixing the clock is not the same job as closing a stop out, and it
              happens long after: the times arrive in the WhatsApp group and get
              typed in that evening, or the next morning. */}
          {onTimes && (
            <button type="button" className="btn" disabled={busy} onClick={() => setTiming((v) => !v)}>
              {timing ? 'Hide times' : (job.timeIn && job.timeOut ? 'Fix times' : 'Set times')}
            </button>
          )}
          {/* The charge, on the stop. It used to be reachable only from the
              Billing tab, which a job with no client company never reaches. */}
          {onCharge && (
            <button type="button" className="btn" disabled={busy} onClick={() => setMoney((v) => !v)}>
              {money ? 'Hide money' : (job.chargeAmount == null ? 'Set charge' : 'Charge / pay')}
            </button>
          )}
          <button type="button" className="btn" onClick={() => setNotesOpen((v) => !v)}>
            {notesOpen ? 'Hide notes' : 'Add note / extra'}
            {job.noteCount > 0 && <span className={'onotes-badge' + (job.extraCount ? ' is-extra' : '')}>
              {job.extraCount ? `${job.extraCount} extra${job.extraCount === 1 ? '' : 's'}` : job.noteCount}
            </span>}
          </button>
          <button type="button" className="btn" onClick={() => setHistory((v) => !v)}>
            {history ? 'Hide history' : 'History'}
          </button>
          {(job.phone || job.pickup_phone || job.pickupPhone) && (
            <a className="btn" href={`/admin/delivery-calls?job=${job.id}`} target="_blank" rel="noopener noreferrer">Calls</a>
          )}
          {job.notes && <p className="disp-notes">{job.notes}</p>}
          {timing && onTimes && (
            <TimesForm job={job} busy={busy} onTimes={onTimes} onDone={() => setTiming(false)} />
          )}
          {money && onCharge && (
            <MoneyForm job={job} busy={busy} onCharge={onCharge} onPay={onPay} onDone={() => setMoney(false)} />
          )}
          {partial && onPartial && (
            <PartialForm job={job} drivers={drivers} date={job.jobDate} busy={busy} onPartial={onPartial} onDone={() => setPartial(false)} />
          )}
          {history && <JobHistory jobId={job.id} />}
          {notesOpen && <OrderNotes jobId={job.id} onChanged={() => onNotesChanged?.()} />}
        </div>
      )}
    </div>
  );
}

export default function DispatchBoard({ initial, canManageClients, canConfirmMoney, isOwner = false, openTickets, initialView = 'board', showTour = false, tourName = '' }) {
  const [board, setBoard] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [adding, setAdding] = useState(false);
  const [routeBase, setRouteBase] = useState('auto');
  const [routeWho, setRouteWho] = useState('');       // '' = the unassigned column
  const [routeMsg, setRouteMsg] = useState('');
  const [routeFirst, setRouteFirst] = useState('');     // a stop to do first, '' = let the route decide
  const [editing, setEditing] = useState(null);      // the job being corrected
  const editPanel = useRef(null);
  // The form renders above the columns. On a phone the columns stack, so Edit on
  // a card halfway down opened the form off-screen and looked like a dead button.
  useEffect(() => {
    if (editing && editPanel.current) editPanel.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [editing]);
  const [closing, setClosing] = useState(null);   // the service visit being closed out
  // Everything dispatch does happens on this page — no tab-hopping to add a
  // client or chase a service call mid-shift.
  const [view, setView] = useState([...['board', 'tickets', 'setup', 'import', 'stale', 'live'], ...(canManageClients ? ['times', 'billing', 'pay', 'profit'] : [])].includes(initialView) ? initialView : 'board');
  const [tickets, setTickets] = useState(openTickets);
  const [pull, setPull] = useState(null);        // what the last Bargain Bay pull did
  const [addNum, setAddNum] = useState('');      // order number typed into "add by number"
  const [gassing, setGassing] = useState(false); // the day-cost box, open on the bar
  const [bulking, setBulking] = useState(false); // "these are all for X"
  // The walkthrough. Opens by itself the first time a coordinator lands here
  // (the server decides that, off dispatch_access.tour_seen_at — never the
  // browser, which is shared) and is replayable from the tab row afterwards.
  const [touring, setTouring] = useState(!!showTour);

  async function refresh(date = board.date) {
    setErr('');
    try {
      const res = await fetch(`/api/admin/dispatch?date=${encodeURIComponent(date)}`);
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'Could not load the board.'); return; }
      setBoard(d);
    } catch { setErr('Network error — the board may be out of date.'); }
  }

  // A board left open must not show this morning's picture all day: catch up when
  // somebody comes back to it, unless a form is open.
  const catchUp = useRef(() => {});
  catchUp.current = () => { if (!busy && !adding && !editing && !closing && document.visibilityState === 'visible') refresh(); };
  useEffect(() => {
    const go = () => catchUp.current();
    window.addEventListener('focus', go);
    const t = setInterval(go, 120000);
    return () => { window.removeEventListener('focus', go); clearInterval(t); };
  }, []);

  async function send(method, body) {
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/admin/dispatch', {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'That didn’t work.'); return false; }
      await refresh();
      return true;
    } catch {
      setErr('Network error — nothing was changed.'); return false;
    } finally { setBusy(false); }
  }

  // Unlike `send`, this hands the answer back: the bulk panel reports which
  // stops moved and which were refused for being on an invoice, and "true"
  // cannot say that.
  async function sendFor(body) {
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/admin/dispatch', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'That didn’t work.'); return null; }
      await refresh();
      return d;
    } catch {
      setErr('Network error — nothing was changed.'); return null;
    } finally { setBusy(false); }
  }

  // jobDate defaults to the day being looked at, but an explicit one in `patch`
  // wins — that's what makes the Day picker able to move a stop off this board.
  const onAssign = (jobId, patch) => send('PATCH', { action: 'assign', jobId, jobDate: board.date, ...patch });

  const onReopen = (jobId) => send('PATCH', { action: 'reopen', jobId });
  const onUndoStart = (jobId) => send('PATCH', { action: 'undo_start', jobId });
  const onPartial = (jobId, patch) => send('PATCH', { action: 'partial_delivery', jobId, ...patch });

  // Moving a stop up or down its driver's run. The whole run is sent back in its
  // new order — seq is a position, and renumbering the one card that moved would
  // leave two stops claiming the same place.
  //
  // The run is the stops that driver OWNS, not everything in their column. A
  // column also shows the stops they are riding on as somebody's second man, and
  // those belong to the other driver's running order: including them here made a
  // reorder hand them over.
  function onMove(job, delta) {
    const run = ownedBy(job.driverId);
    const from = run.findIndex((j) => j.id === job.id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= run.length) return;
    const ids = run.map((j) => j.id);
    [ids[from], ids[to]] = [ids[to], ids[from]];
    return send('PATCH', { action: 'resequence', driverId: job.driverId, date: board.date, jobIds: ids });
  }

  // Drag a stop to any place in its driver's run: it lands before or after the
  // card it was dropped on. Same `resequence` call as ▲▼, whole run sent back.
  function onReorder(dragId, targetId, where) {
    const targetJob = board.jobs.find((j) => j.id === targetId);
    if (!targetJob) return;
    const run = ownedBy(targetJob.driverId);
    const ids = run.map((j) => j.id).filter((id) => id !== dragId);
    if (ids.length === run.length) return; // dragged stop is not in this run
    const at = ids.indexOf(targetId) + (where === 'after' ? 1 : 0);
    ids.splice(at, 0, dragId);
    if (ids.every((id, i) => id === run[i].id)) return;
    return send('PATCH', { action: 'resequence', driverId: targetJob.driverId, date: board.date, jobIds: ids });
  }

  // Put a driver's open stops in the best driving order, keeping the delivery windows.
  async function optimizeRoute(driverId, firstJobId = null) {
    setRouteMsg('');
    const d = await sendFor({ action: 'route_day', date: board.date, driverId: driverId || null, baseKey: routeBase, firstJobId });
    const p = d?.plan;
    if (!p) return;
    const who = board.drivers.find((x) => x.id === Number(p.driverId || driverId))?.name;
    if (!p.order.length) {
      setRouteMsg(driverId ? 'No open stops to order for that driver on this day.' : 'Nothing open under "To assign". Choose a driver first.');
    } else {
      setRouteMsg(`${who ? `${who}'s route` : 'Unassigned stops'}: ${p.order.map((id, i) => `${i + 1}. ${p.names?.[id] || id}`).join(' → ')}. `
        + `${p.totalKm} km, about ${p.totalMin} min driving from ${p.startedFrom || p.base.name}`
        + `${p.source === 'approx' ? ' (rough, city to city)' : p.traffic ? (board.date === torontoToday() ? ' with current traffic' : ' with expected traffic') : ' (traffic not available)'}.`
        + (p.late?.length ? ` Will miss the window for: ${p.late.map((l) => `${p.names?.[l.id] || l.id} (${l.minutes} min late)`).join(', ')}.` : '')
        + (p.beyond?.length ? ` Too many stops to order at once: ${p.beyond.length} were left at the end.` : '')
        + (p.unplaced?.length ? ` Check the address, put last: ${p.unplaced.map((id) => p.names?.[id] || id).join(', ')}.` : ''));
    }
    await refresh();
  }

  // Put the base on this column's day as its first stop.
  async function headToBase() {
    setRouteMsg('');
    const cda = board.jobs.some((j) => String(j.driverId || '') === String(routeWho || '') && /canadian discount/i.test(j.clientName || ''));
    const baseKey = routeBase === 'auto' ? (cda ? 'cda' : 'warehouse') : routeBase;
    const d = await sendFor({ action: 'base_stop', date: board.date, driverId: routeWho || null, baseKey });
    if (d) setRouteMsg(d.existed ? 'That base is already on this run.' : `Added ${d.job.jobNumber}: head to the base first.`);
  }

  // The times, corrected from the office.
  const [basing, setBasing] = useState(null);   // { bases, rows:[{id,name,baseId,on}] }

  const onTimes = (jobId, patch) => send('PATCH', { action: 'times', jobId, ...patch });

  // Opening the picker is a READ. Nothing is written until the office says who
  // is going back to which yard — with two bases there is no sensible default
  // to apply silently, and guessing would put a driver's last stop in the wrong
  // city.
  async function openBasePicker() {
    setErr('');
    try {
      const [b, o] = await Promise.all([
        fetch('/api/admin/dispatch?view=bases').then((r) => r.json()),
        fetch(`/api/admin/dispatch?view=drivers_out&date=${board.date}`).then((r) => r.json())
      ]);
      if (!(b.bases || []).length) {
        setErr('No yards set yet — add them under People & access.'); return;
      }
      const out = (o.drivers || []).filter((d) => !d.hasOne);
      if (!out.length) {
        setErr((o.drivers || []).length
          ? 'Everybody out today already has a return to base.'
          : 'Nobody has stops on this day, so there is nothing to end.');
        return;
      }
      setBasing({ bases: b.bases, rows: out.map((d) => ({ ...d, baseId: b.bases[0].id, on: true })) });
    } catch { setErr('Could not load the yards.'); }
  }

  async function addReturnStops() {
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/admin/dispatch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'return_to_base', date: board.date,
          assignments: basing.rows.filter((r) => r.on).map((r) => ({ driverId: r.id, baseId: r.baseId }))
        })
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'Could not add those.'); return; }
      setBasing(null);
      await refresh();
    } catch { setErr('Network error — nothing was added.'); }
    finally { setBusy(false); }
  }

  // Both halves of a stop's money, each through its own guarded action. '' means
  // clear it, which is why the amount is passed through rather than Number()'d
  // here — setJobCharge and setJobPay both read '' as "no figure".
  const onCharge = (jobId, amount, note) => send('PATCH', { action: 'charge', jobId, amount, note });
  const onPay = (jobId, amount, note) => send('PATCH', { action: 'pay', jobId, amount, note });

  // The pull used to refresh in silence, so an order it declined to take looked
  // exactly like an order it had taken. It now says what it did and, for
  // anything it left behind, what to do about it.
  async function pullBargainBay() {
    setBusy(true); setErr(''); setPull(null);
    try {
      const res = await fetch('/api/admin/dispatch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'import_bb' })
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'Could not pull the orders.'); return; }
      setPull(d);
      await refresh();
    } catch {
      setErr('Network error — nothing was pulled.');
    } finally { setBusy(false); }
  }

  // Recording the balance the driver came back with. It lands on the ORDER'S
  // INVOICE — the same ledger the Invoices page writes to — so there is one
  // record of the money, not a dispatch copy of it.
  async function onRecord(jobId, payload) {
    const ok = await send('PATCH', { action: 'record_payment', jobId, ...payload });
    if (ok) setPull(null);
    return ok;
  }

  // Saying the driver's money is in. This — not the delivery, and not the
  // driver's own tick box — is what marks the invoice paid.
  async function onConfirmMoney(row) {
    if (!window.confirm(
      `Confirm $${Number(row.amount).toFixed(2)} ${PAY_METHODS[row.method] || row.method} received`
      + `${row.invoiceNumber ? ` on ${row.invoiceNumber}` : ''}? This records the payment and, if it clears the balance, marks the invoice paid.`
    )) return;
    await send('PATCH', { action: 'confirm_collection', collectionId: row.id });
  }

  // It never arrived. The invoice keeps its balance owing.
  async function onRejectMoney(row) {
    const note = window.prompt(
      `$${Number(row.amount).toFixed(2)} reported${row.invoiceNumber ? ` on ${row.invoiceNumber}` : ''} was not received. What happened? (optional)`,
      ''
    );
    if (note === null) return;
    await send('PATCH', { action: 'reject_collection', collectionId: row.id, note });
  }

  // The escape hatch: put this one order on the board regardless of what the
  // pull thought of it. A pickup order carries no delivery address, so ask for
  // one rather than refusing — it goes on the job, not back onto the order.
  async function addOrderAnyway(orderNumber, needsAddress) {
    const num = String(orderNumber || '').trim();
    if (!num) return;
    let address;
    if (needsAddress) {
      address = window.prompt(`${num} has no delivery address on it. Where is it going?`);
      if (!address?.trim()) return;
    }
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/admin/dispatch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'import_order', orderNumber: num, address })
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'Could not add that order.'); return; }
      setPull((p) => (p ? { ...p, skipped: p.skipped.filter((sk) => sk.order !== num) } : p));
      setAddNum('');
      await refresh();
    } catch {
      setErr('Network error — nothing was added.');
    } finally { setBusy(false); }
  }

  // Putting a stop back. RS-1023 is a job, BB-1078 is an order, and whoever is
  // holding one number should not have to know which of the two it is — so the
  // one box takes both. This is the only way back for a cancelled stop that has
  // no order behind it: cancelled stops are off the board, so their card, and
  // the Reopen button on it, is not there to click.
  async function reopenByNumber(num) {
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/admin/dispatch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reopen_number', jobNumber: num })
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'Could not put that stop back.'); return; }
      setAddNum('');
      // It comes back on the day it was booked for, which is often not the day
      // on screen — so say so, and go to that day. A board that looked exactly
      // the same afterwards would read as nothing having happened.
      const on = d.job?.jobDate;
      setPull({
        note: `${d.job.jobNumber} is back on the board${on ? ` for ${prettyDate(on)}` : ', waiting for a day'}.`
      });
      await refresh(on || board.date);
    } catch {
      setErr('Network error — nothing was changed.');
    } finally { setBusy(false); }
  }

  // Typing a number is the way in for an order the pull never looked at — it
  // only scans the recent weeks, and a special order sold in June still gets
  // delivered in August.
  async function addByNumber(e) {
    e.preventDefault();
    const num = addNum.trim();
    if (!num) return;
    // A bare number stays an order number, which is what this box has always
    // meant. Only an explicit RS is a stop.
    if (/^rs/i.test(num)) return reopenByNumber(num);
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/admin/dispatch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'import_order', orderNumber: num })
      });
      const d = await res.json();
      // The one failure worth handling here rather than reporting: no address on
      // the order. Ask for it and go again.
      if (!res.ok && /no address/i.test(d.error || '')) { setBusy(false); return addOrderAnyway(num, true); }
      if (!res.ok) { setErr(d.error || 'Could not add that order.'); return; }
      setAddNum('');
      setPull({ imported: 1, created: d.created, alreadyOnBoard: 0, skipped: [] });
      await refresh();
    } catch {
      setErr('Network error — nothing was added.');
    } finally { setBusy(false); }
  }

  async function onServiceComplete({ pay, payNote, ...payload }) {
    const ok = await send('PATCH', { action: 'complete', jobId: closing.id, ...payload });
    // Pay is a separate, admin-only call — a failure there must not undo the
    // close-out, which is the part the crew is waiting on.
    if (ok && pay !== undefined) {
      await fetch('/api/admin/dispatch', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pay', jobId: closing.id, amount: pay, note: payNote })
      }).catch(() => {});
      await refresh();
    }
    if (ok) setClosing(null);
  }

  function onStatus(jobId, status) {
    if (status !== 'failed') return send('PATCH', { action: 'status', jobId, status });
    const keys = Object.keys(FAIL_REASONS);
    const answer = window.prompt(
      `Why couldn't it be completed?\n${keys.map((k, i) => `${i + 1}. ${FAIL_REASONS[k]}`).join('\n')}\n\nEnter a number:`
    );
    const pick = keys[Number(answer) - 1];
    if (!pick) return;
    const note = window.prompt('Anything to add? (optional)') || '';
    return send('PATCH', { action: 'status', jobId, status: 'failed', failReason: pick, note });
  }

  function onCancel(jobId) {
    const reason = window.prompt('Cancel this job? Add a short reason:');
    if (reason === null) return;
    return send('PATCH', { action: 'cancel', jobId, reason });
  }

  // Paging the columns sideways. Columns are a fixed width, so one page IS one
  // column — the board never stops half way across a driver's day.
  const strip = useRef(null);
  const [stripOver, setStripOver] = useState(false);
  const [stripAt, setStripAt] = useState({ start: true, end: false });

  const measureStrip = useCallback(() => {
    const el = strip.current;
    if (!el) return;
    const room = el.scrollWidth - el.clientWidth;
    setStripOver(room > 4);
    setStripAt({ start: el.scrollLeft <= 2, end: el.scrollLeft >= room - 2 });
  }, []);

  useEffect(() => {
    measureStrip();
    window.addEventListener('resize', measureStrip);
    return () => window.removeEventListener('resize', measureStrip);
  }, [measureStrip, board.drivers.length, board.jobs.length]);

  const pageColumns = (dir) => {
    const el = strip.current;
    if (!el) return;
    const col = el.querySelector('.disp-col');
    const step = (col?.getBoundingClientRect().width || 300) + 14;   // + the gap
    el.scrollLeft += dir * step;                                     // see nudge()
    measureStrip();
  };

  const inOrder = (list) => [...list]
    .sort((a, b) => (a.seq ?? 99) - (b.seq ?? 99) || String(a.windowStart).localeCompare(String(b.windowStart)));
  // Both people's columns show the stop. A dispatcher looking at Ravi's day has
  // to see the run he is actually on, even when the card "belongs" to Nicholas.
  const byDriver = (id) => inOrder(board.jobs.filter((j) => j.driverId === id || j.driver2Id === id));
  // ...but only the stops a driver OWNS are their run. Everything that numbers,
  // reorders or counts a route has to ask this one, not the column.
  const ownedBy = (id) => inOrder(board.jobs.filter((j) => j.driverId === id));
  const unassignedToday = board.jobs.filter((j) => !j.driverId);
  const openCount = board.jobs.filter((j) => !['done', 'failed', 'cancelled'].includes(j.status)).length;
  // The map redraws when anything about a stop's place in a run changes, and numbers its pins as
  // the cards do: the position in the run of whoever owns the stop.
  const routeVersion = board.jobs.map((j) => `${j.id}.${j.seq ?? ''}.${j.driverId ?? ''}.${j.driver2Id ?? ''}.${j.status}.${j.address}`).join('|');
  const routeLabels = Object.fromEntries(board.drivers.flatMap((d) => ownedBy(d.id).map((j, i) => [j.id, i + 1])));

  const Tab = ({ id, children }) => (
    <button type="button" className={'disp-tab' + (view === id ? ' is-on' : '')}
      data-tour={'tab-' + id}
      aria-current={view === id} onClick={() => setView(id)}>{children}</button>
  );

  return (
    <div>
      <div className="disp-tabs">
        <Tab id="board">Board</Tab>
        <Tab id="tickets">Service calls{tickets ? ` (${tickets})` : ''}</Tab>
        <Tab id="import">Import</Tab>
        <Tab id="live">Live</Tab>
        {/* Stops whose day has gone that nobody closed. The count is on the tab
            because a list nobody knows about is a list nobody opens. */}
        <Tab id="stale">Loose ends{board.staleCount ? ` (${board.staleCount})` : ''}</Tab>
        {/* The hours, what we bill a client, what we pay a driver, and what a
            run made. A sales associate schedules and dispatches; none of this is
            theirs, and it is the half of the board that has always been the
            owner's. Gated on the SERVER too — a hidden tab is not a permission. */}
        {canManageClients && <Tab id="times">Times</Tab>}
        {canManageClients && <Tab id="billing">Billing</Tab>}
        {canManageClients && <Tab id="pay">Pay</Tab>}
        {canManageClients && <Tab id="profit">Profit</Tab>}
        <Tab id="setup">People &amp; access</Tab>
        <button type="button" className="tour-open" onClick={() => setTouring(true)}
          title="Walk through what everything on this page does">Take the tour</button>
      </div>

      <DispatchTour open={touring} name={tourName} onClose={() => {
        setTouring(false);
        // Best-effort and deliberately unawaited: if this never lands she is
        // offered the walkthrough once more tomorrow, which is a far better
        // failure than a close button that hangs on a request.
        fetch('/api/admin/dispatch', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'tour_done' })
        }).catch(() => {});
      }} />

      {view === 'tickets' && <TicketQueue onChanged={() => refresh()} />}

      {view === 'import' && (
        <StopImport canSeeMoney={canManageClients} clients={board.clients} date={board.date} onDone={() => refresh()} />
      )}

      {view === 'billing' && <ClientBilling canBill={canManageClients} />}

      {view === 'pay' && <PayReport canSetPay={canManageClients} />}

      {/* The clock, as a history — and the place a forgotten Done tap gets
          corrected in bulk rather than one card at a time. */}
      {view === 'live' && <LiveMap />}

      {view === 'times' && <StopTimes drivers={board.drivers} />}

      {view === 'stale' && <StaleStops onChanged={() => refresh()} />}

      {view === 'profit' && <ProfitReport drivers={board.drivers} date={board.date} />}

      {view === 'setup' && (
        <DispatchSetup clients={board.clients} drivers={board.drivers}
          canManageDrivers={canManageClients} isOwner={isOwner} onChanged={() => refresh()} />
      )}

      {view !== 'board' ? null : (
      <div>
      <div className="disp-bar">
        <div className="disp-nav" data-tour="date">
          <button type="button" className="btn" onClick={() => refresh(shiftDate(board.date, -1))}>←</button>
          <input type="date" value={board.date} onChange={(e) => e.target.value && refresh(e.target.value)} />
          <button type="button" className="btn" onClick={() => refresh(shiftDate(board.date, 1))}>→</button>
          <span className="disp-daylabel">{prettyDate(board.date)}</span>
        </div>
        <div className="disp-bar-actions">
          <span className="hint" style={{ margin: 0 }}>{openCount} still to do</span>

          <button type="button" className="btn" disabled={busy}
            title="Pull in Bargain Bay delivery orders that aren't on the board yet"
            data-tour="pull"
            onClick={pullBargainBay}>Pull Bargain Bay orders</button>
          <form className="disp-addnum" onSubmit={addByNumber}>
            <input value={addNum} onChange={(e) => setAddNum(e.target.value)}
              placeholder="BB-1078 or RS-1023" aria-label="Add an order, or put a stop back, by number"
              title="BB-1078 puts one Bargain Bay order on the board, including orders older than the pull looks back. RS-1023 puts a stop back that was cancelled or finished — it returns on the day it was booked for." />
            <button type="submit" className="btn" disabled={busy || !addNum.trim()}>Add order</button>
          </form>
          <a className="btn" href={`/admin/dispatch/print?date=${board.date}`} target="_blank" rel="noopener noreferrer">Print run sheet</a>
          {/* Gas, on the day, from the screen the office is already looking at.
              It can be entered any time from the Profit tab as well — a receipt
              comes out of the glovebox on Friday as often as it goes in at the
              pump — but a cost nobody can record where they are standing is a
              cost that gets remembered as "about a hundred". */}
          {canManageClients && (
            <button type="button" className="btn" disabled={busy}
              title={`Record gas or another cost against ${board.date}`}
              onClick={() => setGassing((v) => !v)}>{gassing ? 'Close' : '⛽ Gas'}</button>
          )}
          <span className="disp-route-controls" title="Put a driver's stops in the best driving order">
            <select value={routeWho} onChange={(e) => { setRouteWho(e.target.value); setRouteFirst(''); }} aria-label="Driver to route">
              <option value="">To assign</option>
              {board.drivers.map((dr) => <option key={dr.id} value={dr.id}>{dr.name}</option>)}
            </select>
            <select value={routeBase} onChange={(e) => setRouteBase(e.target.value)}>
              <option value="auto">start: automatic</option>
              {ROUTE_BASES.map((b) => <option key={b.key} value={b.key}>from {b.name}</option>)}
            </select>
            <select value={routeFirst} onChange={(e) => setRouteFirst(e.target.value)} title="A stop that has to go first (a big load, say)">
              <option value="">no stop pinned first</option>
              {board.jobs.filter((j) => String(j.driverId || '') === String(routeWho || '') && !['done', 'failed', 'cancelled'].includes(j.status))
                .map((j) => <option key={j.id} value={j.id}>first: {j.customerName || j.address}</option>)}
            </select>
            <button type="button" className="btn" disabled={busy} onClick={() => optimizeRoute(routeWho, routeFirst || null)}>🧭 Optimize route</button>
            <button type="button" className="btn" disabled={busy} onClick={headToBase}
              title="Add the base as the first stop so the crew loads there before heading out">➕ Head to base first</button>
          </span>
          {/* A sheet that landed under the wrong company is fixed here, not by
              opening every card. */}
          <button type="button" className="btn" disabled={busy}
            title="Set which client several of this day's stops belong to"
            onClick={() => setBulking((v) => !v)}>{bulking ? 'Close' : 'Set client'}</button>
          {/* The last stop of the night, on every driver who is out. Its Done
              tap is the only independent record of what time the day actually
              ended — which is exactly what is missing every time somebody
              forgets to clock off, and what the shift editor then has to
              guess at. One per driver per day; pressing it twice does nothing. */}
          {canManageClients && (
            <button type="button" className="btn" disabled={busy}
              title="Put a 'return to base' on the end of every driver's run for this day"
              onClick={() => (basing ? setBasing(null) : openBasePicker())}>
              {basing ? 'Close' : '🏁 End runs at base'}</button>
          )}
          <button type="button" className="btn accent" onClick={() => setAdding((v) => !v)}>
            {adding ? 'Close' : '+ Add job'}
          </button>
        </div>
      </div>

      {err && <div className="error-box">{err}</div>}
      {routeMsg && <div className="notice-box" role="status">{routeMsg}</div>}

      <DayRouteMap date={board.date} version={routeVersion} labels={routeLabels} isToday={board.date === torontoToday()} />

      {basing && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>End runs at base</h3>
          <p className="hint" style={{ marginTop: 0 }}>
            Puts a <b>Return to base</b> stop at the end of each run. It sits after everything else on the
            driver&apos;s phone, and their Done tap on it is what tells you when the day actually ended.
          </p>
          {basing.rows.map((r, i) => (
            <div key={r.id} className="disp-setup-form" style={{ marginBottom: 6 }}>
              <label style={{ minWidth: 240 }}>
                <input type="checkbox" checked={r.on}
                  onChange={(e) => setBasing((b) => ({ ...b,
                    rows: b.rows.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)) }))} />
                {' '}<b>{r.name}</b>
                {/* Somebody on the clock with no stops of their own is riding
                    with another crew. Worth saying out loud: it is also the
                    driver whose day has nothing else to date-stamp it. */}
                {!r.hasStops && (
                  <span className="hint" style={{ margin: 0 }}> · on shift, no stops of their own</span>
                )}
              </label>
              <select value={r.baseId} disabled={!r.on} style={{ minWidth: 220 }}
                onChange={(e) => setBasing((b) => ({ ...b,
                  rows: b.rows.map((x, j) => (j === i ? { ...x, baseId: Number(e.target.value) } : x)) }))}>
                {basing.bases.map((bs) => (
                  <option key={bs.id} value={bs.id}>{bs.name} — {bs.address}</option>
                ))}
              </select>
            </div>
          ))}
          <div className="disp-setup-form">
            <button type="button" className="btn accent" disabled={busy || !basing.rows.some((r) => r.on)}
              onClick={addReturnStops}>
              {busy ? 'Adding…' : `Add to ${basing.rows.filter((r) => r.on).length} driver(s)`}
            </button>
            <button type="button" className="btn" onClick={() => setBasing(null)}>Cancel</button>
          </div>
        </div>
      )}

      {bulking && (
        <BulkClient jobs={board.jobs} clients={board.clients} busy={busy}
          onApply={(jobIds, clientId) => sendFor({ action: 'client_bulk', jobIds, clientId })}
          onClose={() => setBulking(false)} />
      )}

      {gassing && (
        <DayCostForm date={board.date} drivers={board.drivers} busy={busy}
          onSave={async (body) => {
            const ok = await send('POST', { action: 'expense', ...body });
            if (ok) setGassing(false);
          }} />
      )}

      {pull && (
        <div className="disp-pull">
          <button type="button" className="disp-pull-x" onClick={() => setPull(null)} aria-label="Dismiss">×</button>
          <b>
            {pull.note
              || (pull.imported
                ? `Added ${pull.imported} order${pull.imported === 1 ? '' : 's'} to the board: ${pull.created.map((c) => `${c.order} → ${c.job}`).join(', ')}.`
                : 'Nothing new to add.')}
          </b>
          {pull.alreadyOnBoard > 0 && (
            <div className="hint" style={{ margin: '4px 0 0' }}>
              {pull.alreadyOnBoard} already on the board.
            </div>
          )}
          {pull.skipped?.length > 0 && (
            <>
              <div className="hint" style={{ margin: '6px 0 2px' }}>Not pulled in:</div>
              <ul className="disp-pull-list">
                {pull.skipped.map((sk) => (
                  <li key={sk.order}>
                    <b>{sk.order}</b> — {sk.reason}
                    {sk.canForce && (
                      <button type="button" className="disp-pull-add" disabled={busy}
                        onClick={() => addOrderAnyway(sk.order, sk.needsAddress)}>Add anyway</button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {closing && (
        <div className="panel">
          <ServiceVisitForm key={closing.id} job={closing} busy={busy} canSetPay={canManageClients}
            onSubmit={onServiceComplete} onCancel={() => setClosing(null)} />
        </div>
      )}

      {adding && (
        <div className="panel">
          <JobForm date={board.date} clients={board.clients} drivers={board.drivers}
            canManageClients={canManageClients}
            onClientAdded={(c) => setBoard((b) => ({ ...b, clients: [...b.clients, c].sort((x, y) => x.name.localeCompare(y.name)) }))}
            onDone={() => { setAdding(false); refresh(); }} />
        </div>
      )}

      {/* Correcting a stop that exists — same form, prefilled. A wrong number or
          a customer who moved shouldn't mean cancel-and-retype. */}
      {editing && (
        <div className="panel" ref={editPanel} style={{ scrollMarginTop: 12 }}>
          <JobForm key={editing.id} job={editing} date={editing.jobDate || board.date}
            clients={board.clients} drivers={board.drivers} canManageClients={canManageClients}
            onClientAdded={(c) => setBoard((b) => ({ ...b, clients: [...b.clients, c].sort((x, y) => x.name.localeCompare(y.name)) }))}
            onDone={() => { setEditing(null); refresh(); }} />
        </div>
      )}

      <ExtrasToBill rows={board.extras} onChanged={() => refresh()} />

      <MoneyToConfirm rows={board.moneyToConfirm} busy={busy} canConfirm={!!canConfirmMoney}
        onConfirm={onConfirmMoney} onReject={onRejectMoney} />

      <div className="disp-strip">
        {stripOver && (
          <button type="button" className="disp-page left" disabled={stripAt.start}
            onClick={() => pageColumns(-1)} aria-label="Previous column">‹</button>
        )}
        <div className="disp-cols" ref={strip} onScroll={measureStrip}>
        <BoardColumn title="To assign" bodyKey={`${unassignedToday.length}-${board.unscheduled.length}`}
          count={unassignedToday.length + board.unscheduled.length}>
          {unassignedToday.length === 0 && board.unscheduled.length === 0 && (
            <p className="hint">Nothing waiting. Everything on {prettyDate(board.date)} has a driver.</p>
          )}
          {unassignedToday.map((j) => (
            <JobCard key={j.id} job={j} drivers={board.drivers} busy={busy}
              onAssign={onAssign} onStatus={onStatus} onCancel={onCancel} onServiceDone={setClosing}
              onRecord={onRecord} onUndoStart={onUndoStart} onReopen={onReopen} onPartial={onPartial} onEdit={setEditing} onTimes={onTimes}
              onCharge={canManageClients ? onCharge : null} onPay={onPay} onNotesChanged={() => refresh()} />
          ))}
          {board.unscheduled.length > 0 && (
            <>
              <h4 className="disp-sub">No date yet</h4>
              {board.unscheduled.map((j) => (
                <JobCard key={j.id} job={j} drivers={board.drivers} busy={busy}
                  onAssign={onAssign} onStatus={onStatus} onCancel={onCancel} onServiceDone={setClosing}
                  onRecord={onRecord} onUndoStart={onUndoStart} onReopen={onReopen} onPartial={onPartial} onEdit={setEditing} onTimes={onTimes}
              onCharge={canManageClients ? onCharge : null} onPay={onPay} onNotesChanged={() => refresh()} />
              ))}
            </>
          )}
        </BoardColumn>

        {board.drivers.length === 0 && (
          <section className="disp-col">
            <h3 className="disp-col-head">No drivers yet</h3>
            <p className="hint">Add a driver under Operations, then they&apos;ll get a column here.</p>
          </section>
        )}

        {board.drivers.filter((d) => byDriver(d.id).length > 0).map((d) => {
          const stops = byDriver(d.id);
          const own = ownedBy(d.id);
          const riding = stops.length - own.length;
          const left = stops.filter((j) => !['done', 'failed', 'cancelled'].includes(j.status)).length;
          return (
            <BoardColumn key={d.id} title={d.name} bodyKey={String(stops.length)}
              count={stops.length ? `${left}/${stops.length}` : '0'}>
              {stops.length === 0 && <p className="hint">No stops on this day.</p>}
              {/* A column that quietly mixes "your run" with "you're the second
                  man on someone else's" reads as a driver having fewer stops
                  than they do, or more. Say which is which. */}
              {own.filter((j) => !['done', 'failed', 'cancelled'].includes(j.status)).length > 1 && (
                <button type="button" className="btn block" disabled={busy} style={{ marginBottom: 8 }}
                  onClick={() => optimizeRoute(d.id)}>🧭 Optimize {d.name.split(' ')[0]}&apos;s route</button>
              )}
              {riding > 0 && (
                <p className="hint" style={{ marginTop: 0 }}>
                  {own.length} own {own.length === 1 ? 'stop' : 'stops'} · riding on {riding} of someone else&apos;s
                </p>
              )}
              {stops.map((j) => {
                // The number on the card is the position in the run it belongs
                // to, so ▲▼ move it inside that run and nothing else.
                const k = own.findIndex((o) => o.id === j.id);
                return (
                  <JobCard key={j.id} job={j} drivers={board.drivers} busy={busy}
                    onAssign={onAssign} onStatus={onStatus} onCancel={onCancel} onServiceDone={setClosing}
                    onRecord={onRecord} onUndoStart={onUndoStart} onReopen={onReopen} onPartial={onPartial} onEdit={setEditing} onMove={onMove} onReorder={onReorder} onTimes={onTimes}
                    onCharge={canManageClients ? onCharge : null} onPay={onPay} onNotesChanged={() => refresh()}
                    helpingFor={j.driver2Id === d.id ? j.driverName : null}
                    seat={k >= 0 ? { n: k + 1, first: k === 0, last: k === own.length - 1 } : null} />
                );
              })}
            </BoardColumn>
          );
        })}
        {/* Drivers with nothing on this day: one slim column of names rather than a full empty column each. */}
        {board.drivers.some((d) => byDriver(d.id).length === 0) && (
          <section className="disp-col disp-col-idle">
            <h3 className="disp-col-head">No stops</h3>
            <div className="disp-idle-list">
              {board.drivers.filter((d) => byDriver(d.id).length === 0).map((d) => (
                <span key={d.id} className="pill">{d.name}</span>
              ))}
            </div>
          </section>
        )}
        </div>
        {stripOver && (
          <button type="button" className="disp-page right" disabled={stripAt.end}
            onClick={() => pageColumns(1)} aria-label="Next column">›</button>
        )}
      </div>
      </div>
      )}
    </div>
  );
}
