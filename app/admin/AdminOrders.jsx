'use client';
import { Fragment, useRef, useState } from 'react';
import OrderNotes from '../../components/OrderNotes';
import EmailInvoice from '../../components/EmailInvoice';
import { money, STATUS_LABELS } from '../../lib/constants';
import { pageList } from '../../lib/paging';

const STATUSES = ['pending_payment', 'confirmed', 'ready', 'out_for_delivery', 'delivered', 'cancelled'];

// The order the header's count chips read in: the lifecycle, then the two ways a
// sale comes back off the books. Separate from STATUSES above, which is what an
// admin may SET on a row — 'refunded' is deliberately absent there (a refund has
// to go through refundOrder so the units relist) and must still be COUNTED here.
// A pickup order never goes out on a van: it is "Ready for pickup" then "Picked up".
// Same stored statuses (ready / delivered) so revenue, HST, stock and the web invoice
// mirror all behave exactly as before — only the words and the choices change.
const statusLabel = (o, s) =>
  o.delivery_method === 'delivery' ? STATUS_LABELS[s]
    : s === 'ready' ? 'Ready for pickup' : s === 'delivered' ? 'Picked up' : STATUS_LABELS[s];
const statusChoices = (o) =>
  o.delivery_method === 'delivery' ? STATUSES : STATUSES.filter((s) => s !== 'out_for_delivery' || o.status === s);

const STATUS_ORDER = ['pending_payment', 'confirmed', 'ready', 'out_for_delivery', 'delivered', 'cancelled', 'refunded'];

// Format a stored pickup slot ("YYYY-MM-DDTHH:MM", store-local) for display.
function fmtPickup(value) {
  if (!value) return '';
  const [date, time] = String(value).split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = (time || '00:00').split(':').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const h12 = ((hh + 11) % 12) + 1;
  return `${wd} · ${h12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`;
}

export default function AdminOrders({ initialOrders, total: initialTotal = null, byStatus: initialByStatus = null, pageSize = 25, drivers = [], reps = [] }) {
  const [notesFor, setNotesFor] = useState(null);
  const [orders, setOrders] = useState(initialOrders);
  // The REAL number of orders in the window being looked at, which is not the
  // same thing as how many are on screen. The heading used to print
  // orders.length, so once the shop passed the 200-row cap it read "Orders (200)"
  // forever and the orders falling off the bottom were invisible.
  const [total, setTotal] = useState(initialTotal == null ? initialOrders.length : initialTotal);
  // What state those orders are in. The bare total counts cancelled orders,
  // refunded ones and checkouts nobody paid for, so on its own it reads as a
  // sales figure and isn't one — these chips are what stop it being misread.
  const [byStatus, setByStatus] = useState(initialByStatus || {});
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [q, setQ] = useState('');
  // The window the rows on screen actually came from — NOT the boxes, which the
  // user may have typed in and not applied yet. The pager has to page through
  // the same window that produced the rows above it.
  const [window_, setWindow] = useState({ from: '', to: '', q: '' });
  const [page, setPage] = useState(1);
  const top = useRef(null);
  const [loading, setLoading] = useState('');
  const [savingId, setSavingId] = useState(null);
  const [error, setError] = useState('');
  // Per-order "don't email the customer on this status change" — for quiet
  // in-person payments where the owner doesn't want the thank-you/status email.
  const [silent, setSilent] = useState({});
  const driverName = (id) => { const d = drivers.find((x) => x.id === id); return d ? (d.name || d.email) : null; };

  async function setStatus(id, status) {
    setSavingId(id); setError('');
    try {
      const res = await fetch('/api/admin/orders', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status, notify: !silent[id] })
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Update failed'); return; }
      setOrders((os) => {
        // Move the header's chips with the row, or marking an order cancelled
        // leaves the breakdown above it claiming otherwise until a reload.
        const was = os.find((o) => o.id === id)?.status;
        if (was && was !== status) {
          setByStatus((b) => ({
            ...b,
            [was]: Math.max((b[was] || 0) - 1, 0),
            [status]: (b[status] || 0) + 1
          }));
        }
        return os.map((o) => (o.id === id ? { ...o, status } : o));
      });
    } catch {
      setError('Network error');
    } finally {
      setSavingId(null);
    }
  }

  async function setRep(id, rep) {
    setSavingId(id); setError('');
    try {
      const res = await fetch('/api/admin/order-rep', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: id, rep })
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Update failed'); return; }
      setOrders((os) => os.map((o) => (o.id === id ? { ...o, sales_rep: rep || null } : o)));
    } catch {
      setError('Network error');
    } finally {
      setSavingId(null);
    }
  }

  async function schedule(id, deliveryDate, driverId) {
    setSavingId(id); setError('');
    try {
      const res = await fetch('/api/admin/schedule-delivery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: id, deliveryDate, driverId })
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Update failed'); return; }
      setOrders((os) => os.map((o) => (o.id === id ? { ...o, delivery_date: deliveryDate || null, driver_id: driverId || null } : o)));
      // Saved on the order but not on the dispatch board: say so, or the driver never gets it.
      if (data.board && data.board.ok === false) setError(`Saved on the order, but NOT on the dispatch board: ${data.board.reason}`);
    } catch {
      setError('Network error');
    } finally {
      setSavingId(null);
    }
  }

  // One trip to /api/admin/orders for one page. Rows replace what is on screen.
  async function fetchPage({ from: f, to: t, q: qq, page: n = 1 }) {
    setLoading('page'); setError('');
    try {
      const qs = new URLSearchParams({ limit: String(pageSize), offset: String((n - 1) * pageSize) });
      if (f) qs.set('from', f);
      if (t) qs.set('to', t);
      if (qq) qs.set('q', qq);
      const res = await fetch(`/api/admin/orders?${qs}`);
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Could not load orders'); return false; }
      setOrders(data.orders);
      if (data.total != null) setTotal(data.total);
      if (data.byStatus) setByStatus(data.byStatus);
      setWindow({ from: f || '', to: t || '', q: qq || '' });
      setPage(n);
      setNotesFor(null);
      return true;
    } catch {
      setError('Network error');
      return false;
    } finally {
      setLoading('');
    }
  }

  async function goTo(n) {
    if (await fetchPage({ ...window_, page: n })) top.current?.scrollIntoView({ block: 'start' });
  }

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const first = orders.length ? (page - 1) * pageSize + 1 : 0;
  const last = (page - 1) * pageSize + orders.length;
  const filtered = Boolean(window_.from || window_.to || window_.q);

  return (
    <div>
      <h1 style={{ color: 'var(--charcoal)' }}>Orders ({total})</h1>
      {Object.keys(byStatus).length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
          {/* Fixed order, and only the states that actually occur — a row of
              zeroes is noise. An unrecognised status still shows rather than
              being dropped, or the chips would stop adding up to the total. */}
          {STATUS_ORDER.filter((st) => byStatus[st] > 0).map((st) => (
            <span key={st} className={`status-chip status-${st}`} style={{ fontSize: 12 }}>
              {byStatus[st]} {STATUS_LABELS[st] || st}
            </span>
          ))}
          {Object.keys(byStatus).filter((st) => !STATUS_ORDER.includes(st) && byStatus[st] > 0).map((st) => (
            <span key={st} className="pill" style={{ fontSize: 12 }}>{byStatus[st]} {st}</span>
          ))}
          <span className="hint" style={{ fontSize: 11.5 }} title="Cancelled, refunded and unpaid orders are counted in the total above. What counts as revenue is a narrower question — the Sales dashboard answers it.">
            all {total} order records, not {total} sales — revenue is on the dashboard
          </span>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 10 }}>
        <label style={{ fontSize: 12, color: 'var(--muted)', flex: '1 1 240px', maxWidth: 360 }}>
          Search<br />
          <input type="search" value={q} placeholder="Name, email, phone, BB- number, address, SKU, item…"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') fetchPage({ from, to, q }); }}
            style={{ width: '100%', padding: '4px 7px', fontSize: 13 }} />
        </label>
        <label style={{ fontSize: 12, color: 'var(--muted)' }}>
          From<br />
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 'auto', padding: '4px 7px', fontSize: 13 }} />
        </label>
        <label style={{ fontSize: 12, color: 'var(--muted)' }}>
          To<br />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 'auto', padding: '4px 7px', fontSize: 13 }} />
        </label>
        <button className="btn" style={{ padding: '5px 11px', fontSize: 12.5 }} disabled={Boolean(loading)}
          onClick={() => fetchPage({ from, to, q })}>
          {loading ? 'Loading…' : 'Apply'}
        </button>
        {(filtered || from || to || q) && (
          <button className="btn" style={{ padding: '5px 11px', fontSize: 12.5 }} disabled={Boolean(loading)}
            onClick={() => { setFrom(''); setTo(''); setQ(''); fetchPage({ from: '', to: '', q: '' }); }}>
            Clear
          </button>
        )}
        <span style={{ fontSize: 12.5, color: 'var(--muted)' }}>
          {pages > 1
            ? <>Showing <b>{first}–{last}</b> of <b>{total}</b>{filtered ? ' matching' : ''}, newest first.</>
            : <>Showing all <b>{total}</b>{filtered ? ' matching' : ''}.</>}
        </span>
      </div>
      <p className="hint" style={{ marginBottom: 14 }}>
        Card payments are paused — orders come in <b>Confirmed · Pending payment</b> (paid by e-transfer; pickup orders
        can also pay in person). When the money lands, click <b>Mark paid</b> — the customer gets a payment-received
        email and the unit drops off the site. Then click <b>Mark ready</b> when it's ready (the customer is notified;
        pickup customers can book a time). Uncheck <b>Email customer</b> on a row first to change its status silently
        (no thank-you/status email). Unpaid orders auto-cancel and relist after 7 days, or after 12 hours if the
        customer never confirms their email (<b>⚠ Email unconfirmed</b>) — that badge is your best fake-order signal.
      </p>
      {error && <div className="error-box">{error}</div>}
      <div className="table-wrap" ref={top} style={{ scrollMarginTop: 12 }}>
        <table className="admin">
          <thead>
            <tr>
              <th>Order</th><th>Customer</th><th>Items</th><th>Fulfilment</th><th>Total</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <Fragment key={o.id}>
              <tr>
                <td>
                  <a href={`/order/${o.order_number}?email=${encodeURIComponent(o.email)}`} style={{ fontWeight: 700, color: 'var(--charcoal)' }}>{o.order_number}</a>
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>{new Date(o.created_at).toLocaleString('en-CA')}</div>
                  <a href={`/admin/orders/${o.order_number}/edit`} style={{ fontSize: 12, textDecoration: 'underline' }}
                    title="Edit contact/address, change line items, or refund — even after payment.">Edit / refund</a>
                  <div>
                    <button type="button" className="onotes-link" style={{ fontSize: 12 }}
                      onClick={() => setNotesFor(notesFor === o.id ? null : o.id)}>
                      {notesFor === o.id ? 'Hide notes' : 'Internal notes'}
                    </button>
                  </div>
                  {o.invoice && <div><EmailInvoice invoice={o.invoice} /></div>}

                </td>
                <td>
                  {o.name}<br />
                  <a href={`mailto:${o.email}`} style={{ color: 'var(--muted)' }}>{o.email}</a>
                  {o.phone && <div><a href={`tel:${o.phone}`} style={{ color: 'var(--muted)' }}>{o.phone}</a></div>}
                  {reps.length > 0 && (
                    <div style={{ marginTop: 6 }} title="Salesperson credited for this order (Sales dashboard).">
                      <select value={o.sales_rep || ''} disabled={savingId === o.id} onChange={(e) => setRep(o.id, e.target.value)} style={{ width: 'auto', padding: '3px 6px', fontSize: 12 }}>
                        <option value="">— rep —</option>
                        {reps.map((r) => <option key={r} value={r}>{r}</option>)}
                      </select>
                    </div>
                  )}
                </td>
                <td>
                  {o.items.map((it) => (
                    <div key={it.id} style={{ marginBottom: 2 }}>
                      <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{it.sku}</span> {it.title}
                      {it.location && (
                        <a href={`/admin/warehouse?loc=${encodeURIComponent(it.location)}`} title="Where it is in the warehouse"
                          style={{ marginLeft: 6, fontFamily: 'monospace', fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap' }}>
                          @ {it.location}
                        </a>
                      )}
                    </div>
                  ))}
                </td>
                <td>
                  {o.delivery_method === 'delivery'
                    ? <>Delivery<br /><span style={{ color: 'var(--muted)', fontSize: 12 }}>{o.address}, {o.city} {o.postal}</span></>
                    : 'Pickup'}
                  {o.delivery_method === 'delivery' && (
                    <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <input
                        type="date"
                        defaultValue={o.delivery_date ? String(o.delivery_date).slice(0, 10) : ''}
                        id={`dd-${o.id}`}
                        style={{ width: 'auto', padding: '3px 6px', fontSize: 12 }}
                      />
                      <select id={`dv-${o.id}`} defaultValue={o.driver_id || ''} style={{ width: 'auto', padding: '3px 6px', fontSize: 12 }}>
                        <option value="">— driver —</option>
                        {drivers.map((d) => <option key={d.id} value={d.id}>{d.name || d.email}</option>)}
                      </select>
                      <button
                        className="btn" style={{ padding: '3px 9px', fontSize: 12 }}
                        disabled={savingId === o.id}
                        onClick={() => schedule(o.id, document.getElementById(`dd-${o.id}`).value, document.getElementById(`dv-${o.id}`).value)}
                      >
                        {savingId === o.id ? '…' : 'Assign'}
                      </button>
                    </div>
                  )}
                  {o.delivery_method === 'delivery' && o.driver_id && (
                    <div style={{ fontSize: 12, color: 'var(--charcoal)', marginTop: 2 }}>
                      🚚 {driverName(o.driver_id) || 'Driver'}{o.delivery_date ? ` · ${String(o.delivery_date).slice(0, 10)}` : ''}
                    </div>
                  )}
                  {o.stops?.length > 0 && (
                    <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }} title="Every dispatch stop this order has had">
                      {o.stops.map((s) => (
                        <div key={s.number}>
                          <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>{s.number}</span>{' '}
                          {s.status}{s.date ? ` · ${s.date}` : ''}{s.driver ? ` · ${s.driver}` : ''}{s.reason ? ` (${s.reason})` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                  {o.payment_method && (
                    <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                      Pay:{o.payment_method === 'in_person' ? 'In person' : 'E-transfer'}
                    </div>
                  )}
                  {o.pickup_slot && (
                    <div style={{ fontSize: 12, color: 'var(--charcoal)', marginTop: 2, fontWeight: 600 }}>
                      🕑 Pickup: {fmtPickup(o.pickup_slot)}
                    </div>
                  )}
                </td>
                <td><b>{money(o.total)}</b><div style={{ color: 'var(--muted)', fontSize: 12 }}>incl. HST {money(o.hst)}</div></td>
                <td>
                  {o.status === 'pending_payment' ? (
                    <>
                      <span className="status-chip status-confirmed" style={{ display: 'inline-block' }}>Confirmed</span>
                      <span className="pill warn" style={{ marginLeft: 6 }}>Pending payment</span>
                      {/* Guest orders get a "confirm it's really you" email. Never
                          clicked = the address behind the order isn't reachable,
                          which is the strongest fake-order signal we have. */}
                      {o.verify_token && !o.verified_at && (
                        <span
                          className="pill warn"
                          style={{ marginLeft: 6 }}
                          title={`Email never confirmed${o.ip ? ` — placed from ${o.ip}` : ''}. Auto-cancels and relists if it stays unconfirmed.`}
                        >
                          ⚠ Email unconfirmed
                        </span>
                      )}
                      <div style={{ marginTop: 6 }}>
                        <button
                          className="btn primary"
                          style={{ padding: '5px 10px', fontSize: 12.5 }}
                          disabled={savingId === o.id}
                          onClick={() => setStatus(o.id, 'confirmed')}
                        >
                          {savingId === o.id ? 'Saving…' : 'Mark paid'}
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <span className={`status-chip status-${o.status}`} style={{ marginBottom: 6, display: 'inline-block' }}>{statusLabel(o, o.status)}</span>
                      {o.status === 'confirmed' && (
                        <div style={{ marginTop: 6 }}>
                          <button
                            className="btn primary"
                            style={{ padding: '5px 10px', fontSize: 12.5 }}
                            disabled={savingId === o.id}
                            onClick={() => setStatus(o.id, 'ready')}
                          >
                            {savingId === o.id ? 'Saving…' : `Mark ready${o.delivery_method === 'delivery' ? ' for delivery' : ' for pickup'}`}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                  {o.status !== 'refunded' && (
                    <>
                      <br />
                      <select
                        value={o.status}
                        disabled={savingId === o.id}
                        onChange={(e) => setStatus(o.id, e.target.value)}
                      >
                        {statusChoices(o).map((s) => <option key={s} value={s}>{statusLabel(o, s)}</option>)}
                      </select>
                      <label style={{ display: 'block', marginTop: 6, fontSize: 11.5, color: 'var(--muted)' }} title="Uncheck to change status without emailing the customer (e.g. a quiet in-person payment).">
                        <input type="checkbox" style={{ width: 'auto', marginRight: 4 }} checked={!silent[o.id]} onChange={(e) => setSilent((s) => ({ ...s, [o.id]: !e.target.checked }))} />
                        Email customer
                      </label>
                    </>
                  )}
                  <div style={{ marginTop: 8, fontSize: 12, color: 'var(--muted)' }}>
                  {o.status === 'cancelled'
                      ? 'Cancelled — unit released back to the site.'
                      : o.status === 'refunded'
                        ? 'Refunded — unit(s) relisted, money off the books.'
                        : o.status === 'pending_payment'
                          ? 'Confirmed, awaiting payment — click Mark paid once it lands.'
                          : 'Sold — see Tracker reconciliation below.'}
                    {(o.pod_signature || (o.pod_photo_ids && o.pod_photo_ids.length > 0)) && (
                      <div style={{ marginTop: 6, color: 'var(--charcoal)' }}>
                        <b>POD:</b>{' '}
                        {o.pod_signature && (
                          <a href={`/api/admin/pod?sig=${o.id}`} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>signature</a>
                        )}
                        {(o.pod_photo_ids || []).map((pid, i) => (
                          <span key={pid}>{(o.pod_signature || i > 0) ? ' · ' : ''}<a href={`/api/admin/pod?photo=${pid}`} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>photo {i + 1}</a></span>
                        ))}
                      </div>
                    )}
                  </div>
                </td>
              </tr>
              {notesFor === o.id && (
                <tr><td colSpan={6} style={{ background: 'var(--cream, #faf7f2)' }}><OrderNotes orderId={o.id} /></td></tr>
              )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <>
          <nav className="pager" aria-label="Order pages">
            <button type="button" className="btn" disabled={page === 1 || Boolean(loading)} onClick={() => goTo(page - 1)}>← Newer</button>
            {pageList(page, pages).map((n, i) => (n === null
              ? <span key={`gap-${i}`} className="pager-gap">…</span>
              : <button key={n} type="button" className={'btn' + (n === page ? ' primary' : '')} aria-current={n === page ? 'page' : undefined}
                  disabled={Boolean(loading)} onClick={() => goTo(n)}>{n}</button>))}
            <button type="button" className="btn" disabled={page >= pages || Boolean(loading)} onClick={() => goTo(page + 1)}>Older →</button>
          </nav>
          <div className="hint" style={{ marginTop: 6, textAlign: 'center' }}>
            {loading ? 'Loading…' : <>Page {page} of {pages}. Search a name or <b>BB-</b> number to jump straight to an order.</>}
          </div>
        </>
      )}
    </div>
  );
}
