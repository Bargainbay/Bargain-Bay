// The top of the Money page: where you stand, each number saying how far to trust it, then what needs doing,
// biggest dollars first. Server component; every figure is handed in.
import { money } from '../lib/constants';
import { salesTarget } from '../lib/monthly-pnl-math';

const COMPANY = { bargain_bay: 'Bargain Bay', rs_solutions: 'RS Solutions' };
const sum = (list, key) => list.reduce((a, r) => a + Number(r[key] || 0), 0);

function Card({ label, value, sub, trust, tone }) {
  return (
    <div className="kpi-card">
      <div className="kpi-value" style={tone === 'bad' ? { color: 'var(--danger, #ff6b6b)' } : null}>{value}</div>
      <div className="kpi-label">{label}</div>
      {sub ? <div className="kpi-sub">{sub}</div> : null}
      {trust ? <div className="kpi-sub" style={{ opacity: .75 }}>{trust}</div> : null}
    </div>
  );
}

export default function MoneyHeadline({ d, period, periodLabel, bankroll, owing, consOwed, goal, today }) {
  const k = d.kpis;
  const ag = d.aging;
  const t = period === 'month' ? salesTarget(today.slice(0, 7), today, goal) : null;
  const overdue = ag.d30 + ag.d60 + ag.d90;
  const gaps = d.notes.filter((n) => ['unsorted', 'missingCost', 'check'].includes(n.key));
  const weOwe = owing == null || consOwed == null ? null : sum(owing, 'total') + sum(consOwed, 'cost');

  const todo = [
    ...d.notes.filter((n) => n.key && n.key !== 'vendorTax'),
    ...(overdue > 0 ? [{ amount: overdue, text: `${money(overdue)} of invoices is past due.`, href: '/admin/invoices', link: 'Chase them' }] : []),
    ...(bankroll?.bankSignIn || []).map((b) => ({ amount: Infinity, text: `${b.institution || 'A bank'} has stopped sending until somebody signs in again.`, href: '/admin/bookkeeping', link: 'Sign in' }))
  ].sort((a, b) => b.amount - a.amount);

  return (
    <>
      <div className="dash-kpis">
        <Card label="Net profit" value={money(k.netProfit)} tone={k.netProfit < 0 ? 'bad' : null}
          sub={`${money(k.revenue)} sales · ${k.marginPct.toFixed(1)}% gross margin`}
          trust={gaps.length ? `${gaps.length} thing${gaps.length === 1 ? '' : 's'} below could move it` : 'nothing known missing'} />
        <Card label={t ? 'Sales against target' : `Sales · ${periodLabel}`} value={money(k.revenue)}
          tone={t && k.revenue < t.byNow ? 'bad' : null}
          sub={t ? `${money(Math.abs(k.revenue - t.byNow))} ${k.revenue >= t.byNow ? 'ahead of' : 'behind'} pace · target ${money(t.target)}` : 'invoiced, before HST'}
          trust={d.brands.length > 1 ? d.brands.map((b) => `${COMPANY[b.brand] || b.brand} ${money(b.sales)}`).join(' · ') : null} />
        <Card label="Bank and cash now" value={<a href="/admin/bookkeeping" style={{ color: 'inherit' }}>{bankroll?.bankKnown ? money(bankroll.total) : 'Not known'}</a>}
          sub={bankroll?.bankKnown ? (bankroll.cashKnown ? 'bank, cash and card money on the way' : 'cash not counted') : 'no bank figure'}
          trust={bankroll?.bankSignIn?.length ? 'a bank needs signing in' : null} />
        <Card label="Owed to us now" value={money(ag.total)} sub={overdue > 0 ? `${money(overdue)} past due` : 'nothing past due'} />
        <Card label="We owe for stock now" value={weOwe == null ? 'Not known' : money(weOwe)}
          sub={weOwe == null ? null : `${money(sum(owing, 'total'))} supplier invoices · ${money(sum(consOwed, 'cost'))} sold drop-offs`}
          trust="only invoices that have been entered" />
      </div>

      <div className="panel" style={{ marginTop: 14 }}>
        <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Needs you</h2>
        {todo.length === 0 ? <p className="hint" style={{ margin: 0 }}>Nothing waiting.</p> : (
          <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.7 }}>
            {todo.map((n) => <li key={n.text}>{n.text} {n.href && <a href={n.href} style={{ textDecoration: 'underline' }}>{n.link}</a>}</li>)}
          </ol>
        )}
        {d.notes.filter((n) => n.key === 'vendorTax').map((n) => <p key={n.text} className="hint" style={{ marginBottom: 0 }}>{n.text}</p>)}
      </div>
    </>
  );
}
