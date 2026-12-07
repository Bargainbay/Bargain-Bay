import { redirect } from 'next/navigation';
import { getSession, isAdmin } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { monthlyPnl } from '../../../lib/monthly-pnl';
import { shiftMonth, PROFIT3_PER_WEEK } from '../../../lib/monthly-pnl-math';
import { money, torontoToday } from '../../../lib/constants';
import AdminNav from '../../../components/AdminNav';
import MonthlyPnlLines from '../../../components/MonthlyPnlLines';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Monthly P&L by week — Bargain Bay' };

const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-CA', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const short = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-CA', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const signed = (v) => (Math.abs(v) < 0.005 ? money(0) : v < 0 ? `(${money(-v)})` : money(v));
const R = { textAlign: 'right', whiteSpace: 'nowrap' };

export default async function MonthlyPnlPage({ searchParams }) {
  const sp = await searchParams;
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/monthly-pnl');
  if (!isAdmin(session)) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the admin list.</p></div></div>);
  }
  if (!hasDb()) return (<div><AdminNav active="monthly-pnl" /><div className="panel">Database not configured.</div></div>);

  const thisMonth = torontoToday().slice(0, 7);
  const r = await monthlyPnl(sp?.month);
  const cols = [...r.weeks, ...(r.carriers ? [r.carriers] : []), ...(r.outside ? [r.outside] : []), r.total];
  const t = r.target;
  const head = (c) => (c.key === 'month' ? 'Month so far' : c.key === 'outside' ? 'Paid outside the month' : c.key === 'carriers' ? 'Carrier bills (month)' : `${short(c.from)}–${short(c.to)}${c.current ? ' (this week)' : ''}`);
  const names = (block) => Object.keys(r.total.blocks[block]).sort((a, b) => r.total.blocks[block][b] - r.total.blocks[block][a]);

  const row = (label, get, { strong, target, key } = {}) => (
    <tr key={key || label} style={strong ? { fontWeight: 800, background: 'var(--okbg)' } : undefined}>
      <td>{label}</td>
      {cols.map((c) => <td key={c.key} style={{ ...R, color: strong && get(c) < 0 ? 'var(--danger)' : undefined }}>{signed(get(c))}</td>)}
      {t && <td style={{ ...R, color: 'var(--muted)' }}>{target == null ? '' : signed(target)}</td>}
    </tr>
  );
  const title = (label) => (<tr key={label}><td colSpan={cols.length + (t ? 2 : 1)} style={{ fontWeight: 700 }}>{label}</td></tr>);
  const block = (name) => names(name).map((n) => row(<span style={{ paddingLeft: 12 }}>{n}</span>, (c) => -(c.blocks[name][n] || 0), { key: `${name}:${n}` }));

  return (
    <div>
      <AdminNav active="monthly-pnl" />
      <div className="panel">
        <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>{monthName(r.month)} profit &amp; loss, week by week</h1>
        <p className="hint">
          Live: sales on the invoice date and delivery income as the <a href="/admin/daily-pnl">Daily P&amp;L</a> counts them,
          wages as earned (not when sent), carrier bills in the month only, rent by the day, other costs as really paid (bank, cash and own pocket, HST included). Sales are before HST. Stock payments, owner draws,
          loan repayments and passed-on money are not costs. A bill paid late for another month can be moved in the list below.
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '8px 0 16px' }}>
          <a className="dash-filter" href={`?month=${shiftMonth(r.month, -1)}`}>‹ {monthName(shiftMonth(r.month, -1))}</a>
          {r.month < thisMonth && <a className="dash-filter" href={`?month=${shiftMonth(r.month, 1)}`}>{monthName(shiftMonth(r.month, 1))} ›</a>}
          {r.month !== thisMonth && <a className="dash-filter" href="?">This month</a>}
        </div>

        {r.notes.length > 0 && (
          <div style={{ background: 'var(--warnbg)', color: 'var(--warn)', borderRadius: 10, padding: '10px 14px', marginBottom: 16, fontSize: 14 }}>
            <b>Check before trusting these numbers</b>
            <ul style={{ margin: '6px 0 0 18px' }}>{r.notes.map((n) => <li key={n.text}>{n.text} {n.href && <a href={n.href}>{n.link}</a>}</li>)}</ul>
          </div>
        )}

        <div className="table-wrap"><table className="admin">
          <thead><tr><th>Line</th>{cols.map((c) => <th key={c.key} style={R}>{head(c)}</th>)}{t && <th style={R}>Month target</th>}</tr></thead>
          <tbody>
            {row('Product revenue', (c) => c.productRevenue, { target: t?.productRevenue })}
            {row('Cost of goods', (c) => -c.cogs)}
            {row('Delivery & service income', (c) => c.deliveryIn, { target: t?.deliveryIn })}
            {title('Delivery costs')}
            {block('delivery')}
            {row('Total delivery costs', (c) => -c.deliveryTotal, { target: t ? -t.deliveryTotal : null })}
            {row('PROFIT 1', (c) => c.profit1, { strong: true })}
            {title('Labour')}
            {block('labour')}
            {row('Total labour', (c) => -c.labourTotal, { target: t ? -t.labourTotal : null })}
            {row('PROFIT 2', (c) => c.profit2, { strong: true })}
            {title('All other expenses')}
            {block('other')}
            {row('Total other expenses', (c) => -c.otherTotal, { target: t ? -t.otherTotal : null })}
            {row('Scrap & other income', (c) => c.otherIncome)}
            {row('PROFIT 3', (c) => c.profit3, { strong: true, target: t?.profit3 })}
            {title('Dividend check ($2,500 a week each)')}
            {row('Wage money sent (for reference)', (c) => c.wagesPaid)}
            <tr><td>Profit 3 needed</td>{cols.map((c) => <td key={c.key} style={R}>{c.profit3Needed == null ? '' : money(c.profit3Needed)}</td>)}{t && <td />}</tr>
            <tr style={{ fontWeight: 700 }}><td>Dividends this supports (both of you)</td>{cols.map((c) => <td key={c.key} style={R}>{c.draw == null ? '' : money(c.draw)}</td>)}{t && <td />}</tr>
          </tbody>
        </table></div>
        <p className="hint">
          A week needs about {money(PROFIT3_PER_WEEK)} of Profit 3 to pay $5,000. The figure supported takes off corporate tax
          (12.2%, confirm with the accountant) and the loan principal. Weeks that pay other monthly bills will look low.
        </p>

        {r.elsewhere.total > 0 && (
          <div style={{ border: '1px solid var(--line)', borderRadius: 14, padding: 14, margin: '16px 0' }}>
            <b>Paid this month for other months: {money(r.elsewhere.total)}</b> (not in the profit above)
            <ul style={{ margin: '6px 0 0 18px' }}>{Object.entries(r.elsewhere.byMonth).sort().map(([m, v]) => <li key={m}>{monthName(m)}: {money(v)}</li>)}</ul>
          </div>
        )}

        <h2 style={{ color: 'var(--charcoal)' }}>Every bill in this month</h2>
        <MonthlyPnlLines lines={r.lines} />
      </div>
    </div>
  );
}
