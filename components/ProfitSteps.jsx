// How Profit 2 and Profit 3 are reached, line by line. Owner-only; the figures are handed in.
import { money } from '../lib/constants';

export default function ProfitSteps({ steps, period }) {
  if (!steps) {
    return (<div className="panel" style={{ marginTop: 18 }}><p className="hint" style={{ margin: 0 }}>Profit 2 and Profit 3 couldn&apos;t load. Try again in a moment.</p></div>);
  }
  const s = steps;
  const rows = [
    ['Sales before tax (appliances, delivery, services)', s.sales],
    ['Cost of the appliances sold', -s.cogs],
    ['Delivery costs (truck, fuel, carriers)', -s.delivery],
    ['Profit 1', s.profit1, true],
    ['Wages and contractors', -s.labour],
    ['Profit 2', s.profit2, true],
    ['Rent, ads and all other bills', -s.other],
    ...(s.otherIncome ? [['Scrap and other income', s.otherIncome]] : []),
    ['Profit 3', s.profit3, true]
  ];
  const share = (v) => (s.sales > 0 ? `${((v / s.sales) * 100).toFixed(1)}%` : '—');
  return (
    <div className="panel" style={{ marginTop: 18 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, color: 'var(--charcoal)' }}>Where the money goes · {period}</h2>
        <span className="hint" style={{ margin: 0 }}><a href="/admin/monthly-pnl" style={{ textDecoration: 'underline' }}>Week by week, with every bill</a></span>
      </div>
      <div className="table-wrap" style={{ marginTop: 10 }}><table className="admin" style={{ minWidth: 0 }}>
        <thead><tr><th>Line</th><th style={{ textAlign: 'right' }}>Amount</th><th style={{ textAlign: 'right' }}>Of sales</th></tr></thead>
        <tbody>
          {rows.map(([label, v, strong]) => (
            <tr key={label} style={strong ? { fontWeight: 800 } : undefined}>
              <td>{label}</td>
              <td style={{ textAlign: 'right', whiteSpace: 'nowrap', color: strong && v < 0 ? 'var(--danger)' : undefined }}>{v < 0 ? `(${money(-v)})` : money(v)}</td>
              <td style={{ textAlign: 'right' }}>{share(Math.abs(v))}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <h3 style={{ margin: '16px 0 6px', color: 'var(--charcoal)', fontSize: 15 }}>Gaps that could move these figures</h3>
      {s.gaps.length === 0 ? <p className="hint" style={{ margin: 0 }}>Nothing known missing.</p> : (
        <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7, fontSize: 13.5 }}>
          {s.gaps.map((g) => <li key={g.key}>{g.text} {g.href && <a href={g.href} style={{ textDecoration: 'underline' }}>{g.link}</a>}</li>)}
        </ul>
      )}
      {s.short && <p className="hint">Carrier bills count in the month, not a day or week, so they are not in these figures.</p>}
    </div>
  );
}
