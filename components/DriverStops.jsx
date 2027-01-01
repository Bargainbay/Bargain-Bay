'use client';
import DoorScope from './DoorScope';
import DriverCall from './DriverCall';
import DriverText from './DriverText';
import DriverTeamLink from './DriverTeamLink';
import { useCallback, useEffect, useRef, useState } from 'react';
import { queueOrSend, flush, queueState, newRef, pending, drop } from '../lib/driver-outbox';
import { applyQueued } from '../lib/driver-queued';
import { cashAtTheDoor } from '../lib/cash-at-the-door';
import { formatPhone } from '../lib/constants';
import { native, nativeApp } from '../lib/native-app';
import { startSharing, stopSharing, markNow, geoSupported } from '../lib/driver-geo';
import DriverFinish from './DriverFinish';
import DriverPhotos from './DriverPhotos';
import DriverShift from './DriverShift';
import DriverRouteMap from './DriverRouteMap';
import ReviewQr from './ReviewQr';
import FlowDeliveryCrew from './FlowDeliveryCrew';
import OrderNotes from './OrderNotes';
import DriverInvoice from './DriverInvoice';
import { LoadItem, LoadSheet, PhotoViewer, loadCount } from './DriverLoad';

// The driver's day. Designed for one hand, in a van, in the sun: big targets,
// one obvious next action per stop, and no screen that needs reading.
//
// Nothing here waits on the network to feel finished. Every action is written to
// the offline queue and applied to what's on screen straight away; the queue
// drains whenever there's signal. A driver never sees a spinner they can't get
// out of.

const SHIPMENT = { white_glove: 'WHITE GLOVE — into the room', threshold: 'THRESHOLD — to the door' };
const SERVICE_LABEL = {
  delivery_only: 'Delivery', install: 'Install', haul_away: 'Haul away',
  exchange: 'Exchange', return_pickup: 'Return pickup', parts_drop: 'Parts drop-off', warranty: 'Warranty'
};
const FAIL_REASONS = {
  no_answer: 'Nobody home', refused: 'Customer refused', wrong_address: 'Wrong / bad address',
  no_access: "Wouldn't fit / no access", damaged: 'Item damaged',
  rescheduled: 'Customer rescheduled', other: 'Other'
};

const PICKUP_FAIL_REASONS = {
  not_as_described: 'Unit does not match the listing (model / serial / condition)',
  no_answer: 'Nobody there to hand it over',
  no_access: "Wouldn't fit / no access",
  damaged: 'Item damaged',
  rescheduled: 'Seller rescheduled',
  other: 'Other'
};

const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-CA', { hour: '2-digit', minute: '2-digit' }) : null);
const minsBetween = (a, b) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000));
const asDuration = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`);

const fullAddress = (s) => [s.address, s.city, s.postal].filter(Boolean).join(', ');
const mapsUrl = (a) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(a)}`;
const windowLabel = (s) => (s.windowStart && s.windowEnd ? `${s.windowStart}–${s.windowEnd}` : 'Any time');

export default function DriverStops({ initial, driverName, driverId }) {
  const [stops, setStops] = useState(initial.stops || []);
  // Tomorrow's work, so the night before is plannable. Kept apart from `stops`
  // on purpose: nothing here can be started, finished or failed today.
  const [tomorrow, setTomorrow] = useState(initial.tomorrow || []);
  const [showNext, setShowNext] = useState(false);
  // Service requests waiting for a day: read only until the office schedules them.
  const [requests, setRequests] = useState(initial.requests || []);
  // Stops from before today that nobody ever closed. Held apart from the day's
  // work — they used to sit inline above this morning's first delivery, and the
  // "to go" count at the top was counting them.
  const [earlier, setEarlier] = useState(initial.earlier || []);
  const [showEarlier, setShowEarlier] = useState(false);
  // The day being looked at. Today unless the driver walks it back — "what did
  // we do Tuesday" is a question they get asked at a door, and the app had no
  // answer to it.
  const [date, setDate] = useState(initial.date || '');
  // The server says what today is — never the phone. A driver's clock can be a
  // day out and the run sheet cannot.
  const [today, setToday] = useState(initial.today || initial.date || '');
  const todayRef = useRef(today);
  const [refused, setRefused] = useState([]);         // work the office system said no to
  const viewingToday = !date || date === today;
  const [online, setOnline] = useState(true);
  const [queued, setQueued] = useState(0);
  // Work the phone has given up on getting through, and a phone that can't hold
  // a queue at all. Both used to be invisible — which is the worst thing they
  // could be, because the driver's screen went on saying Done either way.
  const [stuck, setStuck] = useState(0);
  const [storageBroken, setStorageBroken] = useState(false);
  const [finishing, setFinishing] = useState(null);   // the stop being closed out
  const [adding, setAdding] = useState(null);         // a finished stop getting more photos
  const [err, setErr] = useState('');
  const timer = useRef(null);
  const [loading, setLoading] = useState(null);       // 'today' | 'tomorrow': the checklist is open
  const [viewing, setViewing] = useState(null);       // the item whose pictures are open
  // Counts the driver's own changes, so a list that was asked for BEFORE a tick
  // cannot arrive afterwards and untick it on screen.
  const changes = useRef(0);
  const [reviewFor, setReviewFor] = useState(null);   // the stop we're asking on
  const [reviewUrl, setReviewUrl] = useState(initial.reviewUrl || '');
  const [geo, setGeo] = useState({ state: 'off' });

  // Reload from the server, but never over the top of unsent work — the queue is
  // the truth until it has drained.
  const refresh = useCallback(async () => {
    try {
      const before = changes.current;
      const q = await queueState();
      setQueued(q.total);
      setStuck(q.stuck);
      setStorageBroken(!q.ok);
      const waiting = await pending().catch(() => []);
      setRefused(waiting.filter((r) => r.refused));
      const paint = (xs) => applyQueued(xs, waiting);
      // Only work that is still going somewhere holds the list. An item the
      // phone has given up on would otherwise freeze this screen permanently —
      // no new stop the office added all day would ever appear on it.
      if (q.total - q.stuck > 0) { setStops(paint); setEarlier(paint); return; }
      const res = await fetch(`/api/driver/jobs?date=${encodeURIComponent(date)}`, { cache: 'no-store' });
      if (!res.ok) return;
      const d = await res.json();
      if (changes.current !== before) return;
      // Left open overnight: move on to the new day rather than sit on yesterday.
      if (d.today && d.today !== todayRef.current) {
        const wasToday = !date || date === todayRef.current;
        todayRef.current = d.today;
        setToday(d.today);
        if (wasToday) { setStops([]); setDate(d.today); return; }
      }
      if (Array.isArray(d.stops)) setStops(paint(d.stops));
      if (Array.isArray(d.tomorrow)) setTomorrow(d.tomorrow);
      if (Array.isArray(d.requests)) setRequests(d.requests);
      if (Array.isArray(d.earlier)) setEarlier(paint(d.earlier));
      if (typeof d.reviewUrl === 'string') setReviewUrl(d.reviewUrl);
    } catch { /* offline: keep what's on screen */ }
  }, [date]);

  // Inside the phone app: tell the driver when the office changes their stops.
  useEffect(() => { if (nativeApp()) native('watchChanges', { driverId: String(driverId || '') }); }, [driverId]);

  // Location sharing, while the app is open.
  //
  // It is announced, never silent: a chip at the top of the driver's own screen
  // says it is on and lets them see it. Tracking somebody who has not been told
  // is a different thing from dispatching them, and the difference is one line
  // of UI.
  //
  // It cannot run in the background — iOS suspends the page the moment the
  // screen locks or they switch to Maps — so this starts when the app is on
  // screen and stops when it isn't, rather than pretending otherwise.
  useEffect(() => {
    if (!geoSupported()) { setGeo({ state: 'unsupported' }); return undefined; }
    const live = () => stops.find((x) => ['on_the_way', 'arrived'].includes(x.status))?.id || null;
    const begin = () => { startSharing({ jobId: live, onStatus: setGeo }); markNow('foreground'); };
    const end = () => stopSharing();
    if (document.visibilityState === 'visible') begin();
    // Coming BACK to the app is the other end of every gap: the driver has just
    // arrived somewhere, and a fix taken now is the most useful one of the trip.
    const onVis = () => (document.visibilityState === 'visible' ? begin() : end());
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', end);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', end);
      end();
    };
    // stops is read through a closure so the watcher isn't torn down every load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const push = useCallback(async () => {
    const { left, stuck: jammed, storageBroken: broken } = await flush();
    setQueued(left);
    setStuck(jammed || 0);
    if (broken) setStorageBroken(true);
    refresh();   // holds off by itself while something is still waiting
  }, [refresh]);

  async function discard(row) {
    if (!window.confirm('Delete this from the phone? It was NOT saved at the office.')) return;
    await drop(row.ref).catch(() => {});
    push();
  }

  // Walking the day back or forward. The list on screen belongs to the old day,
  // so it is cleared rather than left there looking like the new day's work.
  function goToDay(next) {
    if (!next || next > today) return;
    setStops([]);
    setDate(next);
    setShowEarlier(false);
  }
  const shiftDay = (days) => {
    const d = new Date(`${date}T12:00:00`);
    d.setDate(d.getDate() + days);
    goToDay(d.toLocaleDateString('en-CA'));
  };

  useEffect(() => {
    const on = () => { setOnline(true); push(); };
    const off = () => setOnline(false);
    setOnline(navigator.onLine !== false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    push();
    // A van drives in and out of signal without firing an 'online' event, so the
    // queue also gets a nudge on a timer.
    timer.current = setInterval(push, 30000);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
      clearInterval(timer.current);
    };
  }, [push]);

  // Optimistic local update + queued action.
  //
  // The optimistic part is only honest if the failure is put back. This used to
  // paint "Arrived" on the card and then throw away the error from a queue write
  // that never happened — so a driver could start a stop, watch the screen agree,
  // and the office never hear a word about it.
  async function act(stop, patch, body) {
    setErr('');
    // The stop can be in the day's list or in the unfinished pile below it, and
    // an optimistic update that only knows about one of them paints nothing at
    // all on a card from the other.
    const before = stops.find((s) => s.id === stop.id) || earlier.find((s) => s.id === stop.id);
    const apply = (xs) => xs.map((s) => (s.id === stop.id ? { ...s, ...patch } : s));
    changes.current += 1;
    setStops(apply);
    setEarlier(apply);
    try {
      // The tap's own time travels with it: sent later, it must not be stamped then.
      await queueOrSend({ kind: 'patch', jobId: stop.id, body: { jobId: stop.id, at: new Date().toISOString(), ...body }, ref: newRef() });
    } catch (e) {
      const undo = (xs) => xs.map((s) => (s.id === stop.id ? before : s));
      if (before) { setStops(undo); setEarlier(undo); }
      setErr(`${e?.message || 'That didn’t save.'} Try again where you have signal.`);
      return;
    }
    push();
  }

  // Ticking an item onto the van (or taking the tick back). Painted at once and
  // queued like everything else; the stop can be in any of the three lists.
  async function toggleLoaded(stop, item) {
    setErr('');
    const loaded = !item.loadedAt;
    const at = new Date().toISOString();
    const paint = (patch) => {
      const apply = (xs) => xs.map((s) => (s.id !== stop.id ? s
        : { ...s, items: s.items.map((i) => (i.id === item.id ? { ...i, ...patch } : i)) }));
      changes.current += 1;
      setStops(apply);
      setEarlier(apply);
      setTomorrow(apply);
    };
    paint({ loadedAt: loaded ? at : null, loadedBy: loaded ? driverName || null : null });
    try {
      await queueOrSend({ kind: 'patch', jobId: stop.id, ref: newRef(),
        body: { jobId: stop.id, action: 'load', itemId: item.id, loaded, at } });
    } catch (e) {
      paint({ loadedAt: item.loadedAt || null, loadedBy: item.loadedBy || null });
      setErr(`${e?.message || 'That tick didn’t save.'} Try again where you have signal.`);
      return;
    }
    push();
  }

  // Photos onto a stop that's already done. Same queue as everything else, so a
  // driver standing in a basement can still add them and drive off.
  async function addPhotos(stop, blobs) {
    setErr('');
    try {
      await queueOrSend({ kind: 'photos', jobId: stop.id, photos: blobs, fields: { mode: 'photos' }, ref: newRef() });
    } catch (e) {
      setErr(`${e?.message || 'Those photos didn’t save.'} Try again where you have signal.`);
      return;
    }
    changes.current += 1;
    setStops((xs) => xs.map((s) => (s.id === stop.id ? { ...s, photoCount: (s.photoCount || 0) + blobs.length } : s)));
    setAdding(null);
    push();
  }

  // Asking is what gets recorded. Whether a review was actually left is
  // something Google never tells us, and "we asked on 12 of 15" is a number the
  // office can act on in a way "we got 3 reviews" is not.
  function askedForReview(stop) {
    if (!stop?.id) return;
    // queueOrSend, not queueAction — same reason as DriverFinish: a phone whose
    // storage refuses the write still sends it. And never let recording this
    // get in the way of showing the code to a customer standing at the door.
    queueOrSend({
      kind: 'patch', jobId: stop.id, ref: newRef(),
      body: { jobId: stop.id, action: 'review_asked' }
    }).then(push).catch(() => {});
  }

  const start = (s) => act(s, { status: 'on_the_way' }, { action: 'status', status: 'on_the_way' });
  // Tapped On the way on the wrong stop: put it back so the office and the
  // customer aren't told the driver is heading somewhere they aren't.
  const undoStart = (s) => act(s, { status: 'scheduled' }, { action: 'undo_start' });
  // Arriving starts the clock, and the driver has to be able to SEE that it
  // started — the whole reason the office was retyping these times out of the
  // group chat is that nothing on either screen ever showed them.
  const arrive = (s) => act(
    s,
    { status: 'arrived', timeIn: s.timeIn || new Date().toISOString() },
    { action: 'status', status: 'arrived' }
  );

  function couldNot(stop) {
    // A collection from a vendor has its own reasons: "customer refused" makes no sense at a loading
    // dock, and "does not match the listing" is the one that matters there.
    const reasons = stop.vendorOrderId ? PICKUP_FAIL_REASONS : FAIL_REASONS;
    const keys = Object.keys(reasons);
    const answer = window.prompt(
      `Why couldn't it be completed?\n${keys.map((k, i) => `${i + 1}. ${reasons[k]}`).join('\n')}\n\nEnter a number:`
    );
    const pick = keys[Number(answer) - 1];
    if (!pick) return;
    const note = window.prompt('Anything to add? (optional)');
    if (note === null) return;
    act(stop, { status: 'failed', failReason: pick }, { action: 'status', status: 'failed', failReason: pick, note });
  }

  const left = stops.filter((s) => !['done', 'failed'].includes(s.status));
  const closed = stops.filter((s) => ['done', 'failed'].includes(s.status));
  // Left running: started on an earlier day and never clocked out. Forgetting to
  // tap Done is the single most common thing that happens on this screen, and
  // the driver used to be the last person to find out — the office noticed days
  // later and closed the stop at whatever time they happened to look.
  const running = earlier.filter((s) => s.timeIn);
  // What the driver should come back with TODAY, both kinds of money together.
  // Scoped to this day's stops on purpose: it used to include every unfinished
  // stop from every earlier day, so the figure at the top of the screen was
  // money nobody was going to hand over this afternoon.
  const owed = left.reduce(
    (sum, s) => sum + (Number(s.balanceDue) || 0) + (cashAtTheDoor(s)?.amount || 0), 0
  );

  const toLoad = loadCount(left);
  const loadTomorrow = loadCount(tomorrow);

  return (
    <div className="drv">
      <div className="drv-top">
        <div>
          <div className="drv-hello">{driverName ? `${driverName}` : 'Your stops'}</div>
          <div className="drv-date">
            {date ? new Date(`${date}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric' }) : ''}
          </div>
        </div>
        <DriverTeamLink />
        <div className="drv-left">
          {viewingToday ? `${left.length} to go` : `${stops.length} stop${stops.length === 1 ? '' : 's'}`}
          {viewingToday && owed > 0 && <div className="drv-owed">${owed.toFixed(2)} to collect</div>}
        </div>
      </div>

      {/* The day, and the way back through it. A driver gets asked "when did you
          bring ours?" standing at a door — before this there was nowhere on the
          phone to look, because yesterday simply stopped existing at midnight. */}
      {today && (
      <div className="drv-days">
        <button type="button" className="drv-day-btn" onClick={() => shiftDay(-1)} aria-label="The day before">‹</button>
        <input type="date" className="drv-day-pick" value={date} max={today}
          onChange={(e) => goToDay(e.target.value)} aria-label="Pick a day" />
        <button type="button" className="drv-day-btn" onClick={() => shiftDay(1)}
          disabled={viewingToday} aria-label="The day after">›</button>
        {!viewingToday && (
          <button type="button" className="drv-day-today" onClick={() => goToDay(today)}>Today</button>
        )}
      </div>
      )}

      {!viewingToday && (
        <div className="drv-past">
          This is a day that has already been. It is here to look at — finish anything on it that
          never got closed, and tap <b>Today</b> for today&apos;s run.
        </div>
      )}

      {!online && (
        <div className="drv-offline">
          No signal — everything you tap is saved on the phone{queued > 0 ? ` (${queued} waiting)` : ''} and sent when you&apos;re back.
        </div>
      )}
      {online && queued - stuck > 0 && (
        <div className="drv-sending">Sending {queued - stuck} saved {queued - stuck === 1 ? 'update' : 'updates'}…</div>
      )}
      {/* Something the phone has tried and tried and cannot get through. It is
          still held and still being retried, but the driver is told rather than
          left believing the office has it. */}
      {refused.map((r) => (
        <div className="drv-stuck" key={r.ref}>
          The office system refused something you sent: <b>{r.refused}</b> Tell the office.{' '}
          <button type="button" className="btn" onClick={() => discard(r)}>Delete it</button>
        </div>
      ))}
      {stuck > refused.length && (
        <div className="drv-stuck">
          {stuck === 1 ? 'One thing you did isn’t' : `${stuck} things you did aren’t`} getting through to the office.
          Nothing is lost — it keeps trying. <b>Tell the office</b> so they can check the stop.
        </div>
      )}
      {storageBroken && (
        <div className="drv-stuck">
          This phone won’t save anything offline right now, so <b>stay on signal</b> — everything is being sent as you tap it.
        </div>
      )}

      {/* Said out loud, on the driver's own screen. */}
      {geo.state !== 'unsupported' && (
        <div className={'drv-geo is-' + geo.state}>
          {geo.state === 'denied'
            ? <>📍 Location is off — the office can&apos;t see where you are. Turn it on for this site in your
                phone&apos;s settings if they&apos;ve asked you to.</>
            : geo.state === 'starting' || geo.state === 'searching'
              ? <>📍 Finding your location…</>
              : <>📍 The office and the other drivers can see where you are while this app is open.</>}
        </div>
      )}
      {err && <div className="error-box">{err}</div>}

      {/* The day AROUND the stops: clocking on, the van's odometer, and a
          fill-up on the road. Above the stop list because it is the first and
          last thing touched, and because a shift nobody started is a day nobody
          gets paid for. */}
      {viewingToday && <DriverShift onChanged={push} driverId={driverId} />}

      {toLoad.total > 0 && (
        <button type="button" className={'drv-btn drv-load-open' + (toLoad.loaded < toLoad.total ? ' go' : '')}
          onClick={() => setLoading('today')}>
          📦 Load checklist · {toLoad.loaded === toLoad.total ? `all ${toLoad.total} loaded ✓` : `${toLoad.loaded} of ${toLoad.total} loaded`}
        </button>
      )}

      {/* The whole run at a glance, so a stop that is on the way is seen before it is driven past. */}
      <DriverRouteMap date={date} stops={stops} online={online} isToday={viewingToday} />

      {stops.length === 0 && (
        <div className="drv-card"><p className="hint" style={{ margin: 0 }}>
          {viewingToday
            ? 'No stops today. The office will text you if that changes.'
            : 'Nothing on this day.'}
        </p></div>
      )}

      {viewingToday && requests.length > 0 && (
        <>
          <h2 className="drv-sub">Service requests · no date yet</h2>
          {requests.map((r) => (
            <div key={r.id} className="drv-card">
              <b>{[r.jobNumber, r.appliance].filter(Boolean).join(' · ')}</b>
              <p style={{ margin: '4px 0' }}>{r.issue}</p>
              <p className="hint" style={{ margin: 0 }}>{r.customerName} · <a href={`tel:${r.phone}`}>{r.phone}</a><br />
                <a href={mapsUrl(r.address)} target="_blank" rel="noreferrer">{r.address}</a></p>
              {r.photos.length > 0 && (
                <p style={{ margin: '6px 0 0' }}>{r.photos.map((id, n) => (
                  <a key={id} href={`/api/driver/request-photo?id=${id}`} target="_blank" rel="noreferrer" style={{ marginRight: 12 }}>Photo {n + 1}</a>
                ))}</p>
              )}
            </div>
          ))}
        </>
      )}

      {left.map((s, i) => (
        <StopCard key={s.id} stop={s} n={i + 1} onView={setViewing}
          onStart={() => start(s)} onUndo={() => undoStart(s)} onArrive={() => arrive(s)}
          onFinish={() => setFinishing(s)} onFail={() => couldNot(s)} />
      ))}

      {closed.length > 0 && (
        <>
          <h2 className="drv-sub">Finished</h2>
          {closed.map((s) => (
            <StopCard key={s.id} stop={s} done me={driverName} onView={setViewing}
              onAddPhotos={() => setAdding(s)}
              onReview={reviewUrl && s.status === 'done' ? () => setReviewFor(s) : null} />
          ))}
        </>
      )}

      {reviewFor && reviewUrl && (
        <ReviewQr key={reviewFor.id} url={reviewUrl} onClose={() => setReviewFor(null)}
          onAsked={() => askedForReview(reviewFor)} />
      )}

      {adding && (
        <DriverPhotos
          stop={adding}
          onClose={() => setAdding(null)}
          onAdded={(blobs) => addPhotos(adding, blobs)}
        />
      )}

      {/* Stops from before today that were never closed. At the BOTTOM and folded
          shut: they are real work that still has to be dealt with, but they are
          not today's run, and putting them in it is what made a driver open the
          app to last week's leftovers above this morning's first delivery. */}
      {earlier.length > 0 && (
        <>
          <button type="button" className="drv-next-head" onClick={() => setShowEarlier((v) => !v)} aria-expanded={showEarlier}>
            <span>Not finished from earlier · {earlier.length}</span>
            <span>{showEarlier ? 'hide' : 'show'}</span>
          </button>
          {showEarlier && (
            <>
              <p className="hint" style={{ margin: '0 0 8px' }}>
                {running.length > 0
                  ? `${running.length === 1 ? 'One of these is' : `${running.length} of these are`} still counting — you clocked in and never clocked out. `
                  : ''}
                Finish {earlier.length === 1 ? 'it' : 'them'} here, or tell the office the real time you left and
                they&apos;ll put it in.
              </p>
              {earlier.map((s, i) => (
                <StopCard key={s.id} stop={s} n={i + 1} onView={setViewing}
                  onStart={() => start(s)} onUndo={() => undoStart(s)} onArrive={() => arrive(s)}
                  onFinish={() => setFinishing(s)} onFail={() => couldNot(s)} />
              ))}
            </>
          )}
        </>
      )}

      {tomorrow.length > 0 && (
        <>
          <button type="button" className="drv-next-head" onClick={() => setShowNext((v) => !v)} aria-expanded={showNext}>
            <span>Tomorrow · {tomorrow.length} stop{tomorrow.length === 1 ? '' : 's'}</span>
            <span>{showNext ? 'hide' : 'show'}</span>
          </button>
          {showNext && (
            <>
              <p className="hint" style={{ margin: '0 0 8px' }}>
                For planning tonight. You can&apos;t start these until tomorrow.
              </p>
              {loadTomorrow.total > 0 && (
                <button type="button" className="drv-btn drv-load-open" onClick={() => setLoading('tomorrow')}>
                  📦 Tomorrow&apos;s load checklist · {loadTomorrow.loaded} of {loadTomorrow.total} loaded
                </button>
              )}
              {tomorrow.map((s, i) => <StopCard key={s.id} stop={s} n={i + 1} preview onView={setViewing} />)}
            </>
          )}
        </>
      )}

      {loading && (
        <LoadSheet
          title={loading === 'tomorrow' ? 'Tomorrow’s load' : 'Load checklist'}
          stops={loading === 'tomorrow' ? tomorrow : left}
          onToggle={toggleLoaded} onView={setViewing} onClose={() => setLoading(null)}
        />
      )}
      {viewing && <PhotoViewer item={viewing} onClose={() => setViewing(null)} />}

      {finishing && (
        <DriverFinish
          stop={finishing}
          onClose={() => setFinishing(null)}
          onDone={(patch) => {
            // The stop may be in either list — a close-out from the earlier pile
            // has to leave that pile, not sit there still saying Finish.
            changes.current += 1;
            const applied = (s) => (s.id === finishing.id ? { ...s, status: 'done', ...patch } : s);
            setStops((xs) => xs.map(applied));
            setEarlier((xs) => xs.filter((s) => s.id !== finishing.id));
            setFinishing(null);
            push();
          }}
        />
      )}
    </div>
  );
}

// Recorded through the company number when that is switched on; the phone's own
// dialler when it is not.
function CallLink({ stop, phone, end = 'customer', label = '📞 Call' }) {
  if (stop.recordedCalls) return <DriverCall jobId={stop.id} phone={phone} end={end} label={label} />;
  return <a className="drv-btn" href={`tel:${phone}`}>{label}</a>;
}

function StopCard({ stop, n, done, preview, me, onView, onStart, onUndo, onArrive, onFinish, onFail, onAddPhotos, onReview }) {
  const [notesOpen, setNotesOpen] = useState(false);
  const addr = fullAddress(stop);
  const isService = stop.type === 'service_call';
  const cash = cashAtTheDoor(stop);
  // Closed by the other man on the van, not by whoever is holding this phone.
  const byMate = !!(stop.closedBy && String(stop.closedBy).trim() !== String(me || '').trim());
  return (
    <div className={'drv-card' + (done ? ' is-done' : '') + (preview ? ' is-preview' : '')}>
      <div className="drv-card-top">
        <span className="drv-n">{done ? (stop.status === 'failed' ? '✕' : '✓') : n}</span>
        <span className="drv-win">{windowLabel(stop)}</span>
        {stop.overdue && <span className="drv-late">from {stop.jobDate}</span>}
      </div>

      <div className="drv-who">{stop.customerName || '(no name)'}</div>
      {/* Readable, not just dialable. A driver reads this number out to whoever
          answers the door, or to the office — a Call button alone can't be read
          aloud, and 5483335001 can't be read at all. */}
      {stop.phone && (
        <div className="drv-phone">{stop.recordedCalls ? formatPhone(stop.phone) : <a href={`tel:${stop.phone}`}>{formatPhone(stop.phone)}</a>}</div>
      )}
      {/* Two on one van: both see the stop and either can close it out. Saying
          who else is on it stops both of them finishing it twice. */}
      {stop.mateName && (
        <div className="drv-mate">
          {stop.helping ? `Riding with ${stop.mateName}` : `With ${stop.mateName}`}
        </div>
      )}
      {stop.pickupAddress && (
        <div className="drv-addr">
          <b>FROM</b> {[stop.pickupAddress, stop.pickupCity].filter(Boolean).join(', ')}
          {/* Who to ring at the pickup end. A locked door with nobody to call is
              how a transfer turns into a wasted morning. */}
          {(stop.pickupCompany || stop.pickupName || stop.pickupPhone) && (
            <div className="drv-pickup-who">
              {[stop.pickupCompany, stop.pickupName].filter(Boolean).join(' · ')}
              {stop.pickupPhone && (
                <> · {stop.recordedCalls ? formatPhone(stop.pickupPhone) : <a href={`tel:${stop.pickupPhone}`}>{formatPhone(stop.pickupPhone)}</a>}</>
              )}
            </div>
          )}
        </div>
      )}
      <div className="drv-addr">{stop.pickupAddress ? <b>TO </b> : null}{addr}</div>

      {stop.balanceDue > 0 && (
        // The one number on this screen that costs money to miss — until the
        // driver has said they took it, at which point it stops being an
        // instruction and becomes a receipt. The balance itself stays owing:
        // the office confirms the money before the invoice is marked paid.
        Number(stop.reported) > 0
          ? <div className="drv-collect is-reported">
              ${Number(stop.reported).toFixed(2)} REPORTED{stop.invoiceNumber ? ` · ${stop.invoiceNumber}` : ''}
              <span className="drv-collect-sub">office to confirm</span>
            </div>
          : <div className="drv-collect">COLLECT ${Number(stop.balanceDue).toFixed(2)}{stop.invoiceNumber ? ` · ${stop.invoiceNumber}` : ''}</div>
      )}

      {/* Cash the customer hands over that is nothing to do with an invoice —
          a haul-away they pay for at the door, a client's own surcharge. The
          driver is the one holding the bag if it is missed, and until now it
          was one clause inside the grey notes paragraph. */}
      {cash && (
        <>
          {/* The loud block holds the AMOUNT and nothing else, exactly as the
              run sheet's black box does — quoting the client's sentence inside
              it made the one thing that has to be read at a glance into three
              lines of dense italic, and that sentence is printed in full lower
              down this same card anyway. "CASH AT THE DOOR" rather than another
              "COLLECT", so a stop carrying both an invoice balance and cash
              doesn't show two near-identical blocks. */}
          <div className="drv-cash">${cash.amount.toFixed(2)} CASH AT THE DOOR</div>
          <div className="drv-cash-src">
            {cash.typed ? (cash.note || 'agreed with the office') : 'read off the note — check it before you ask'}
          </div>
        </>
      )}

      <DoorScope scope={stop.scope} />

      {(stop.tradeIns?.length > 0 || stop.services?.includes('trade_in')) && (
        // The other thing on this screen that costs money to miss: an appliance
        // we have already bought and have to come back with.
        <div className={'drv-tradein' + (stop.tradeInCollected ? ' is-done' : '')}>
          {stop.tradeInCollected ? 'TRADE-IN ON THE VAN' : 'BRING BACK'}
          {stop.tradeIns?.length
            ? stop.tradeIns.map((t, i) => <div key={i} className="drv-tradein-unit">{t.description}</div>)
            : <div className="drv-tradein-unit">See the notes</div>}
        </div>
      )}

      {stop.shipmentType && <div className="drv-glove">{SHIPMENT[stop.shipmentType] || stop.shipmentType}</div>}

      {!isService && stop.items?.length ? (
        stop.items.map((it) => <LoadItem key={it.id} item={it} onView={onView} />)
      ) : (
        <div className="drv-what">
          {isService ? [stop.appliance, stop.issue].filter(Boolean).join(' — ') || 'Service call' : '—'}
        </div>
      )}
      {stop.services?.length > 0 && (
        <div className="drv-svc">{stop.services.map((k) => SERVICE_LABEL[k] || k).join(' · ')}</div>
      )}
      {stop.notes && <div className="drv-note">{stop.notes}</div>}
      <DriverInvoice stop={stop} cashNote={cash ? cash.note : ''} />
      {!preview && (
        <>
          <button type="button" className="drv-btn small" onClick={() => setNotesOpen((v) => !v)}>
            📝 {notesOpen ? 'Hide notes' : 'Notes / extras'}
          </button>
          {notesOpen && <OrderNotes mode="driver" jobId={stop.id} />}
        </>
      )}
      {stop.invoiceNumber && (
        <a href={`/admin/packing-slip/${stop.invoiceNumber}`} target="_blank" rel="noopener noreferrer" className="drv-svc">
          📄 Packing slip — installation / haul-away
        </a>
      )}
      <div className="drv-ref">
        {stop.ticketNumber || stop.jobNumber}
        {stop.orderNumber ? ` · ${stop.orderNumber}` : ''}
        {stop.clientName ? ` · ${stop.clientName}` : ''}
      </div>
      {/* The clock, where the person running it can see it. */}
      {stop.timeIn && (
        <div className="drv-clock">
          {stop.timeOut
            ? `⏱ ${hhmm(stop.timeIn)}–${hhmm(stop.timeOut)} · ${asDuration(minsBetween(stop.timeIn, stop.timeOut))}`
            : `⏱ on site since ${hhmm(stop.timeIn)} · ${asDuration(minsBetween(stop.timeIn, Date.now()))}`}
        </div>
      )}

      {preview ? (
        // Look, plan, ring ahead — but not start. The buttons that change a
        // stop's state are deliberately absent until it's actually today.
        <div className="drv-row">
          <a className="drv-btn" href={mapsUrl(addr)} target="_blank" rel="noopener noreferrer"
            onClick={() => markNow('navigate')}>🧭 Navigate</a>
          {stop.phone && <CallLink stop={stop} phone={stop.phone} />}
          {stop.pickupPhone && <CallLink stop={stop} phone={stop.pickupPhone} end="pickup" label="📞 Call pickup" />}
        </div>
      ) : done ? (
        <>
          <div className="drv-doneline">
            {stop.status === 'failed'
              ? (FAIL_REASONS[stop.failReason] || PICKUP_FAIL_REASONS[stop.failReason] || "Couldn't complete")
              : `Done${stop.hasSignature ? ' · signed' : ''}${stop.photoCount ? ` · ${stop.photoCount} photo${stop.photoCount === 1 ? '' : 's'}` : ''}`}
            {/* Two men ride one stop. When the mate closes it, this card is the
                only thing on the other's phone that can say so — without it, a
                stop somebody else finished just looks like one that didn't
                go anywhere. */}
            {byMate ? <span className="drv-doneby"> · by {stop.closedBy}</span> : null}
          </div>
          {/* The pictures are what a driver remembers after walking away. Without
              this the only route was texting them to the office. */}
          {onReview && (
            <button type="button" className="drv-btn go" onClick={onReview}>
              ⭐ Ask for a Google review
            </button>
          )}
          {onAddPhotos && (
            <button type="button" className="drv-btn small" onClick={onAddPhotos}>
              📷 {stop.photoCount ? 'Add more photos' : 'Add photos'}
            </button>
          )}
        </>
      ) : (
        <>
          <div className="drv-row">
            {(stop.status === 'on_the_way' || stop.status === 'arrived') && (
              <a className="drv-btn" href={mapsUrl(addr)} target="_blank" rel="noopener noreferrer"
            onClick={() => markNow('navigate')}>🧭 Navigate</a>
            )}
            {stop.phone && <CallLink stop={stop} phone={stop.phone} label={stop.pickupPhone ? '📞 Call drop-off' : '📞 Call'} />}
            {stop.pickupPhone && <CallLink stop={stop} phone={stop.pickupPhone} end="pickup" label="📞 Call pickup" />}
          </div>
          {(stop.phone || stop.pickupPhone) && (
            <div className="drv-row" style={{ flexWrap: 'wrap' }}>
              {stop.phone && <DriverText stop={stop} me={me} phone={stop.phone} label={stop.pickupPhone ? '💬 Text drop-off' : '💬 Text client'} />}
              {stop.pickupPhone && <DriverText stop={stop} me={me} phone={stop.pickupPhone} end="pickup" label="💬 Text pickup" />}
            </div>
          )}
          <div className="drv-row">
            {stop.status === 'scheduled' || stop.status === 'unscheduled' ? (
              <button type="button" className="drv-btn go" onClick={() => {
                // Directions open from this tap only, so the client is always told.
                window.open(mapsUrl(addr), '_blank', 'noopener');
                markNow('navigate');
                onStart();
              }}>🚚 On the way</button>
            ) : stop.status === 'on_the_way' ? (
              <button type="button" className="drv-btn go" onClick={onArrive}>📍 Arrived</button>
            ) : (
              <button type="button" className="drv-btn go" onClick={onFinish}>✅ Finish stop</button>
            )}
            {stop.status === 'on_the_way' && onUndo && (
              <button type="button" className="drv-btn" onClick={() => {
                if (window.confirm('Not heading to this stop? This puts it back to Scheduled.')) onUndo();
              }}>↩ Not on the way</button>
            )}
            {stop.status === 'arrived' ? null : (
              <button type="button" className="drv-btn" onClick={onFinish}>✅ Finish</button>
            )}
            <button type="button" className="drv-btn bad" onClick={onFail}>✕ Couldn&apos;t</button>
          </div>
          <FlowDeliveryCrew jobId={stop.id} />
        </>
      )}
    </div>
  );
}
