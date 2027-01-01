'use client';
// The flat sales plan: a rep's own commission, and (admin) everybody on the plan
// with the control that puts a rep on it. No cost or profit figures anywhere.
import { useCallback, useEffect, useState } from 'react';

const $ = (v) => `$${Number(v || 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const $0 = (v) => `$${Number(v || 0).toLocaleString('en-CA')}`;
const right = { textAlign: 'right' };

// `perSaleOnly` is a rep's OWN screen where only the per-sale amounts come from
// this plan: showing them the daily tiers, bonus and discount limit would
// describe terms that are not theirs.
function Rules({ data, perSaleOnly = false }) {
  const t = data.rules.perSale;
  const table = t.map((r, i) => `${i === 0 ? `under ${$0(t[1].from)}` : `${$0(r.from)}+`} ${$0(r.pays)}`).join(' · ');
  if (perSaleOnly) {
    return (
      <p className="hint" style={{ marginTop: 4 }}>
        <b>Your own leads, per sale:</b> {table}.{' '}
        <b>Month:</b> {$0(data.rules.bonus)} when your own leads reach {$0(data.rules.bonusAt)}.
        Before tax, paid in full, refunds don’t count. The same customer on the same day is one sale.
        No item more than 10% under the website price without the owner’s OK.
      </p>
    );
  }
  return (
    <p className="hint" style={{ marginTop: 4 }}>
      <b>Your own leads, per sale:</b>{' '}
      {table}.{' '}
      <b>Day total (everything you close):</b>{' '}
      {(data.tiers || []).map((r) => `${r.inclusive ? '' : 'over '}${$0(r.over)}${r.inclusive ? '+' : ''} pays ${r.pct}%`).join(' · ')}.{' '}
      <b>Month:</b> {$0(data.rules.bonus)} when your own leads reach {$0(data.rules.bonusAt)}.
      Before tax, paid in full, refunds don’t count. The same customer on the same day is one sale.
      No item more than 10% under the website price without the owner’s OK.
    </p>
  );
}

function Detail({ r }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap', marginTop: 10 }}>
        {[['Per sale (own leads)', r.perSale], ['Daily commission', r.daily], ['Monthly bonus', r.bonus], ['Total this month', r.total]].map(([label, v]) => (
          <div key={label}>
            <div className="hint" style={{ margin: 0 }}>{label}</div>
            <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--charcoal)' }}>{$(v)}</div>
          </div>
        ))}
      </div>
      {r.perSaleOnly && <p className="hint" style={{ marginBottom: 0 }}>Per sale comes from this plan. Daily commission is from their own Sales Hub plan (payments collected).</p>}
      <p className="hint">
        Today: {$(r.today.perSale)} per sale, {$(r.today.total)} paid in full, {$(r.today.commission)} daily commission
        {r.today.next ? ` — ${$(r.today.next.moreNeeded)} more makes it ${$(r.today.next.wouldPay)}` : ''}.
        Own-lead sales this month: {$(r.ownCollected)}.
        {r.waiting.length > 0 && ` Waiting for payment: ${r.waiting.length} sale${r.waiting.length === 1 ? '' : 's'} worth ${$(r.waitingCommission)} in per-sale commission.`}
      </p>
      <h3 style={{ margin: '10px 0 4px', fontSize: 14, color: 'var(--charcoal)' }}>Live · latest sales</h3>
      {r.feed.length === 0 ? <p className="hint">No sales entered since {r.startDate} yet. A new one appears here within seconds.</p> : (
        <div className="table-wrap">
          <table className="admin" style={{ minWidth: 0 }}>
            <thead><tr><th>Sale</th><th>Entered</th><th>Customer</th><th>Closed by</th><th>Whose lead</th><th style={right}>Before tax</th><th style={right}>Per sale</th></tr></thead>
            <tbody>
              {(all ? r.feed : r.feed.slice(0, 5)).map((s) => (
                <tr key={s.numbers.join()}>
                  <td>{s.numbers.join(', ')}</td>
                  <td>{s.at}</td>
                  <td>{s.customer}</td>
                  <td>{s.closer}</td>
                  <td>{s.mine ? <span className="pill ok">{r.name}</span> : (s.leadBy || 'Company')}</td>
                  <td style={right}>{$(s.amount)}</td>
                  <td style={right}>
                    {!s.mine ? '—' : s.paid ? <b>{$(s.commission)}</b> : <>{$(s.commission)} <span className="pill warn">when paid</span></>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {r.feed.length > 5 && (
            <button type="button" className="btn ghost" style={{ marginTop: 6, fontSize: 12.5 }} onClick={() => setAll(!all)}>
              {all ? 'Show only the last 5' : `Show all ${r.feed.length}`}
            </button>
          )}
        </div>
      )}
      {r.days.some((d) => d.commission > 0) && (
        <p className="hint">Days that paid: {r.days.filter((d) => d.commission > 0).map((d) => `${d.day} ${$(d.total)} → ${$(d.commission)}`).join(' · ')}</p>
      )}
    </>
  );
}

export default function FlatCommission({ initial, admin = false, repNames = [], live = true }) {
  const [data, setData] = useState(initial || null);
  const [month, setMonth] = useState(initial?.month || '');
  const [open, setOpen] = useState('');
  const [name, setName] = useState('');
  const [start, setStart] = useState('');
  const [email, setEmail] = useState('');
  const [perSaleOnly, setPerSaleOnly] = useState(false);
  const [updated, setUpdated] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => fetch(`/api/admin/flat-commission${month ? `?month=${month}` : ''}`, { cache: 'no-store' })
    .then((r) => r.json())
    .then((d) => { if (d?.ready) { setData(d); setUpdated(new Date().toLocaleTimeString('en-CA')); } })
    .catch(() => {}), [month]);

  useEffect(() => { if (!live) return undefined; load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [load, live]);

  async function change(body) {
    setBusy(true); setMsg('');
    try {
      const res = await fetch('/api/admin/flat-commission', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || 'Could not save.');
      else { setName(''); setStart(''); setEmail(''); setPerSaleOnly(false); await load(); }
    } catch { setMsg('Network error — try again.'); }
    setBusy(false);
  }

  if (!data) return null;
  const me = data.me;
  if (!admin && !me) return null;

  return (
    <div className="panel" style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, color: 'var(--charcoal)' }}>{admin ? 'Sales commission · flat plan' : 'Your commission'}</h2>
        <input type="month" value={month || data.month} max={data.today.slice(0, 7)} onChange={(e) => setMonth(e.target.value)} aria-label="Month" />
      </div>
      <Rules data={data} perSaleOnly={!admin && !!me?.perSaleOnly} />
      <p className="hint" style={{ margin: 0 }}>Live: refreshes every 15 seconds{updated ? ` · updated ${updated}` : ''}.</p>

      {!admin && me && <Detail r={me} />}

      {admin && (
        <>
          {data.team?.length > 0 ? (
            <div className="table-wrap">
              <table className="admin">
                <thead><tr><th>Rep</th><th>Since</th><th style={right}>Own-lead sales</th><th style={right}>Per sale</th><th style={right}>Daily</th><th style={right}>Bonus</th><th style={right}>To pay</th><th /></tr></thead>
                <tbody>
                  {data.team.map((r) => (
                    <tr key={r.key}>
                      <td><button type="button" className="linklike" onClick={() => setOpen(open === r.key ? '' : r.key)} style={{ background: 'none', border: 0, padding: 0, textDecoration: 'underline', cursor: 'pointer', font: 'inherit', color: 'inherit' }}>{r.name}</button></td>
                      <td>{r.startDate}{r.perSaleOnly && <div className="hint" style={{ margin: 0 }}>per sale only</div>}</td>
                      <td style={right}>{$(r.ownCollected)}</td>
                      <td style={right}>{$(r.perSale)}</td>
                      <td style={right}>{$(r.daily)}</td>
                      <td style={right}>{$(r.bonus)}</td>
                      <td style={right}><b>{$(r.total)}</b></td>
                      <td style={right}><button type="button" className="btn ghost" disabled={busy} onClick={() => window.confirm(`Take ${r.name} off this plan?`) && change({ action: 'remove', name: r.name })}>Remove</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="hint">Nobody is on this plan yet.</p>}
          {data.team?.filter((r) => (open ? r.key === open : true)).map((r) => (
            <div key={r.key}><h3 style={{ margin: '14px 0 0', color: 'var(--charcoal)' }}>{r.name}</h3><Detail r={r} /></div>
          ))}
          <form onSubmit={(e) => { e.preventDefault(); change({ action: 'add', name, startDate: start, email, perSaleOnly }); }}
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
            <input list="flat-rep-names" value={name} onChange={(e) => setName(e.target.value)} placeholder="Rep’s name, as on their invoices" aria-label="Rep name" style={{ minWidth: 260 }} />
            <datalist id="flat-rep-names">{repNames.map((n) => <option key={n} value={n} />)}</datalist>
            <input type="date" value={start} onChange={(e) => setStart(e.target.value)} aria-label="Start date" />
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Their sign-in email" aria-label="Rep email" style={{ minWidth: 220 }} />
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13.5 }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={perSaleOnly} onChange={(e) => setPerSaleOnly(e.target.checked)} />
              Per sale only (already has a daily plan)
            </label>
            <button className="btn" disabled={busy || !name || !start}>Put on this plan</button>
          </form>
          <p className="hint">A rep on this plan leaves the older gross-profit commission table. Don’t add someone whose signed agreement says something else.</p>
        </>
      )}
      {msg && <p className="error-box">{msg}</p>}
    </div>
  );
}
