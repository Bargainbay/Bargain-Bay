'use client';
// The offline queue. Basements, freight elevators and rural stops lose signal,
// and a completion that fails and loses the signature sends drivers back to
// paper — so nothing the driver does is allowed to depend on there being a
// network at that second.
//
// Every action is written to IndexedDB first and sent afterwards. IndexedDB
// rather than localStorage because the queue carries photo and signature BLOBS,
// which localStorage cannot hold. Each item has a `ref` the server uses to
// recognise a replay, so sending twice is safe.

const DB = 'bb-driver';
const STORE = 'outbox';

// After this many failed attempts an item stops being treated as "about to go"
// and starts being treated as a problem: it is shown to the driver, it stops
// holding the stop list hostage, and it is retried slowly in the background
// instead of on every tick.
const GIVE_UP_AFTER = 6;

// Clocking on and off. These travel as ONE line, in the order tapped.
export const SHIFT_URL = '/api/driver/shift';

// Nothing on this screen may wait forever. Safari's offline storage is known to
// simply never answer (typically right after the app is reopened), and a request
// on a dying connection can hang for minutes. Either one used to leave the tap
// doing nothing at all: no error, and no request ever reaching the office.
const OPEN_MS = 5000;
const TX_MS = 15000;
const SEND_MS = 20000;
const UPLOAD_MS = 180000;   // photos on a weak connection; past this it is hung

// Nothing is ever thrown away, but there is no sense hammering. Attempt n waits
// this long after the last try before it is worth another go.
const BACKOFF_MS = [0, 15e3, 45e3, 120e3, 300e3, 600e3];
const backoffFor = (tries) => BACKOFF_MS[Math.min(tries, BACKOFF_MS.length - 1)];

export const isStuck = (row) => (row?.tries || 0) >= GIVE_UP_AFTER;

// What went wrong with the phone's own storage, in words a driver can act on.
// The raw DOMException is useless on a doorstep ("UnknownError") and, worse,
// often has no message at all — which is how the close-out screen ended up
// showing nothing but "Could not save that on the phone."
function storageError(e) {
  const name = e?.name || '';
  if (name === 'QuotaExceededError') {
    return new Error('This phone is out of storage, so the stop could not be saved offline.');
  }
  if (name === 'SecurityError' || name === 'InvalidStateError') {
    return new Error('This browser is blocking offline storage — open the app in Chrome or Safari itself, not inside another app.');
  }
  return new Error(`The phone would not save it (${name || e?.message || 'unknown storage error'}).`);
}

function open() {
  return new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(DB, 1); } catch (e) { reject(storageError(e)); return; }
    const late = setTimeout(() => reject(storageError({ name: 'TimeoutError' })), OPEN_MS);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'ref' });
    };
    req.onsuccess = () => { clearTimeout(late); resolve(req.result); };
    req.onerror = () => { clearTimeout(late); reject(storageError(req.error)); };
    // A second tab (or an install prompt) holding the old version open leaves
    // this hanging forever otherwise, and the driver watches a dead spinner.
    req.onblocked = () => { clearTimeout(late); reject(new Error('Offline storage is busy — close the app’s other tabs and try again.')); };
  });
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    let t;
    try { t = db.transaction(STORE, mode); } catch (e) { reject(storageError(e)); return; }
    const store = t.objectStore(STORE);
    const out = fn(store);
    const late = setTimeout(() => reject(storageError({ name: 'TimeoutError' })), TX_MS);
    const end = (done, value) => { clearTimeout(late); done(value); };
    t.oncomplete = () => end(resolve, out?.result !== undefined ? out.result : out);
    t.onerror = () => end(reject, storageError(t.error));
    t.onabort = () => end(reject, storageError(t.error));
  });
}

export const newRef = () =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

// Queue an action. `kind` is 'patch' (JSON) or 'complete'/'photos' (multipart
// with blobs). `photoField` renames the blob part for a route that calls it
// something other than `photos`.
export async function queueAction(item) {
  const db = await open();
  const row = { ...item, ref: item.ref || newRef(), queuedAt: Date.now(), tries: 0 };
  await tx(db, 'readwrite', (s) => s.put(row));
  return row;
}

export async function pending() {
  const db = await open();
  const rows = await tx(db, 'readonly', (s) => s.getAll());
  return (rows || []).sort((a, b) => a.queuedAt - b.queuedAt);
}

// What the screen needs to know: how much is waiting, and how much of it has
// stopped moving. Never throws — a phone whose storage is broken must still be
// able to draw the stop list.
export async function queueState() {
  try {
    const rows = await pending();
    return { total: rows.length, stuck: rows.filter(isStuck).length, ok: true };
  } catch {
    return { total: 0, stuck: 0, ok: false };
  }
}

export async function drop(ref) {
  const db = await open();
  await tx(db, 'readwrite', (s) => s.delete(ref));
}

async function bump(row) {
  const db = await open();
  await tx(db, 'readwrite', (s) => s.put({ ...row, tries: (row.tries || 0) + 1, lastTry: Date.now() }));
}

// Send one item. Four answers, and the difference between the last two is the
// difference between "the van is in a basement" and "this will never work":
//
//   'sent'    it landed
//   'drop'    refused, and nothing is lost by forgetting it (a tick, "review
//             asked", a clock tap that says so on screen)
//   'refused' the server said no to real work (a close-out, photos, money, fuel,
//             a note). NEVER deleted: kept, shown to the driver with the reason,
//             and removed only when they say so
//   'retry'   the server answered, badly (5xx, 429, a timeout). Worth another
//             go, and worth COUNTING: enough of these and the phone should stop
//             pretending the office has it.
//   'offline' nothing answered at all. Not the item's fault and never counted
//             against it — a driver with no signal for an hour must not be told
//             their work is failing.
//
// Exported because it is also the escape hatch: when the phone's own storage
// refuses to hold something, the close-out is sent straight down the wire
// instead of being lost.
const DISPOSABLE = ['load', 'review_asked'];
const disposable = (row) => row.url === SHIFT_URL || DISPOSABLE.includes(row.body?.action);

async function verdict(res, row) {
  const s = res.status;
  // 4xx that isn't a timeout is a decision, not a hiccup. Keep 408/429.
  if (!(s >= 400 && s < 500) || [408, 429].includes(s)) return 'retry';
  if (disposable(row)) return 'drop';
  const j = await res.json().catch(() => ({}));
  row.refused = j.error || (s === 401 || s === 403
    ? 'This phone is signed out, or the stop is no longer yours.'
    : 'The office system would not accept it.');
  return 'refused';
}

export async function sendNow(row) {
  try {
    if (row.kind === 'patch') {
      // `url` lets a queued item go somewhere other than the stop list — a
      // shift, a fuel receipt — without a second queue. There is only ever one
      // outbox on this phone, because two would drain in an order nobody
      // controls and a fuel entry could land before the shift it belongs to.
      const giveUp = new AbortController();
      const late = setTimeout(() => giveUp.abort(), SEND_MS);
      let res;
      try {
        res = await fetch(row.url || '/api/driver/jobs', {
          method: row.method || 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...row.body, ref: row.ref }),
          signal: giveUp.signal
        });
      } finally { clearTimeout(late); }
      if (res.ok) return 'sent';
      const v = await verdict(res, row);
      // A refusal is discarded, so say why: a clock-in that vanished in silence
      // reads to the driver as a button that does nothing.
      if (v === 'drop' && row.url === SHIFT_URL && typeof window !== 'undefined') {
        const j = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent('rs-shift-refused', {
          detail: {
            message: res.status === 403
              ? 'This phone is signed out. Sign in again, then retry.'
              : j.error || 'The office system would not accept that. Sign in again, then retry.'
          }
        }));
      }
      return v;
    }
    const fd = new FormData();
    if (row.jobId) fd.append('jobId', String(row.jobId));
    fd.append('ref', row.ref);
    for (const [k, v] of Object.entries(row.fields || {})) if (v != null && v !== '') fd.append(k, String(v));
    if (row.signature) fd.append('signature', row.signature, 'signature.png');
    // The field NAME is the item's to choose. A stop's photos go up as `photos`
    // because that is what the jobs route reads; a fuel receipt has to go up as
    // `receipt` because that is what the fuel route reads. Hard-coding `photos`
    // here is how every fuel receipt so far was accepted, uploaded and dropped.
    const field = row.photoField || 'photos';
    (row.photos || []).forEach((b, i) =>
      fd.append(field, b, row.photoField ? `${field}.jpg` : `photo-${i}.jpg`));
    const giveUp = new AbortController();
    const late = setTimeout(() => giveUp.abort(), UPLOAD_MS);
    let res;
    try {
      res = await fetch(row.url || '/api/driver/jobs', { method: 'POST', body: fd, signal: giveUp.signal });
    } finally { clearTimeout(late); }
    return res.ok ? 'sent' : await verdict(res, row);
  } catch {
    return 'offline';        // no signal
  }
}

// Save it on the phone, and if the phone won't, send it now.
//
// The queue was a hard dependency: if IndexedDB refused the write — storage
// full, a browser that won't allow it, Safari losing its database connection
// after the app has sat in a pocket all afternoon — the driver simply could not
// finish the stop, on any amount of signal, for the rest of the day. The phone
// is still tried first (that is what makes a basement work), but a phone that
// can't remember is not a reason to refuse a driver who has five bars.
export async function queueOrSend(item) {
  const row = { ...item, ref: item.ref || newRef(), queuedAt: Date.now(), tries: 0 };
  try {
    await queueAction(row);
    return { queued: true, row };
  } catch (storeErr) {
    const result = await sendNow(row);
    if (result === 'sent' || result === 'drop') return { queued: false, sentDirect: true, row, result };
    if (result === 'refused') throw new Error(row.refused);
    // Neither the phone nor the network would take it. Nothing has been lost —
    // it is all still on the screen — but the driver has to be told.
    throw storeErr;
  }
}

// Clock-ins and clock-outs still on this phone, oldest first. Never throws.
export async function waitingShift() {
  try { return (await pending()).filter((r) => r.url === SHIFT_URL); } catch { return []; }
}

// Send them NOW rather than behind whatever photos are ahead in the queue: the
// driver is watching the button. Strictly in order — an "end" that overtakes its
// own "start" finds no open shift, is accepted as nothing, and the shift that
// opens afterwards never closes. Answers for `ref`: 'sent', 'drop' (the office
// refused it) or 'waiting' (still on the phone, will go later).
const oneAtATime = () => {
  let chain = Promise.resolve();
  return (fn) => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };
};
const shiftLine = oneAtATime();
const jobLine = oneAtATime();

export const flushShift = (ref) => shiftLine(() => sendShift(ref));

async function sendShift(ref) {
  let outcome = 'sent';
  for (const row of await waitingShift()) {
    const r = await sendNow(row);
    if (r !== 'sent' && r !== 'drop') {
      if (r === 'retry') await bump(row).catch(() => {});
      return 'waiting';
    }
    await drop(row.ref).catch(() => {});
    if (row.ref === ref) outcome = r;
  }
  return outcome;
}

// Push whatever is queued. Safe to call often — on load, when the phone comes
// back online, and after every action.
//
// Items are attempted oldest first and ONE STOP AT A TIME: a payment has to land
// before the completion that follows it on the same stop. What changed is that a
// stop that won't go through no longer takes the rest of the day with it. It
// used to `break` on the first failure, so a single item the server kept
// refusing — a deterministic 500, which this route returns for every error —
// silently froze the entire queue behind it AND froze the stop list, which
// refuses to refresh while anything is waiting. A driver in that state could
// finish stops all afternoon and the office would hear about none of them.
export const flush = () => jobLine(sendAll);

async function sendAll() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const s = await queueState();
    return { sent: 0, left: s.total, stuck: s.stuck };
  }
  // Clock taps go first and down their own line, so a slow photo upload can't
  // hold them and two senders can't send one twice.
  await flushShift().catch(() => {});

  let rows;
  try { rows = (await pending()).filter((r) => r.url !== SHIFT_URL); } catch { return { sent: 0, left: 0, stuck: 0, storageBroken: true }; }

  let sent = 0;
  // Jobs whose queue is jammed this pass. Order is only ever guaranteed WITHIN
  // one stop, so another stop's work carries on past it.
  const blocked = new Set();
  for (const row of rows) {
    const job = String(row.jobId ?? row.ref);
    if (blocked.has(job)) continue;
    // Not due yet — a failing item is retried on a widening delay rather than
    // on every thirty-second tick.
    if (row.lastTry && Date.now() - row.lastTry < backoffFor(row.tries || 0)) {
      if (!(row.refused && ['payment', 'note'].includes(row.body?.action))) blocked.add(job);
      continue;
    }
    const r = await sendNow(row);
    if (r === 'sent' || r === 'drop') {
      await drop(row.ref).catch(() => {});
      if (r === 'sent') sent += 1;
    } else {
      // Only a real answer counts against the item. A silent connection is the
      // van's problem, not the stop's, and counting it would put a driver who
      // spent the morning in rural Ontario in front of a red "this isn't getting
      // through" banner for work that was perfectly fine.
      if (r === 'retry') await bump(row).catch(() => {});
      // Refused is shown to the driver at once rather than after six goes.
      if (r === 'refused') await bump({ ...row, tries: GIVE_UP_AFTER }).catch(() => {});
      // A refused payment or note must not hold the signature and photos behind it.
      if (!(r === 'refused' && ['payment', 'note'].includes(row.body?.action))) blocked.add(job);
    }
  }
  const s = await queueState();
  return { sent, left: s.total, stuck: s.stuck };
}
