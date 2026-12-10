// The day's invoices split between the sales team and RS Solutions, with each
// rep's daily commission beside them. Amounts are before HST.
import { money } from '../lib/constants';

const R = { textAlign: 'right' };

export default function SalesByWho({ split, idle = [], showCommission }) {
  const cell = (count, amount) => (
    <td style={R}>{money(amount)} <span className="hint">({count})</span></td>
  );
  const pay = (c) => (
    <td style={R}>{c ? <><b>{money(c.commission)}</b> <span className="hint">{c.pct}% of {money(c.total)}</span></> : <span className="hint">—</span>}</td>
  );
  const line = (label, t, { bold, indent, plan, key } = {}) => (
    <tr key={key || label} style={bold ? { fontWeight: 800 } : undefined}>
      <td style={indent ? { paddingLeft: 24 } : undefined}>{label}</td>
      {cell(t.createdCount, t.created)}
      {cell(t.paidCount, t.paid)}
      {showCommission && (plan === undefined ? <td /> : pay(plan))}
    </tr>
  );
  const none = { createdCount: 0, created: 0, paidCount: 0, paid: 0 };
  const plans = [...split.team.map((p) => p.plan), ...idle].filter(Boolean);
  const teamPay = plans.reduce((a, c) => a + c.commission, 0);
  const ownRule = plans.filter((c) => c.ownRule).map((c) => c.name);

  return (
    <div style={{ marginTop: 14 }}>
      <b>Team vs RS Solutions</b> <span className="hint">by who raised the invoice, before HST</span>
      <div className="table-wrap"><table className="admin" style={{ marginTop: 6 }}>
        <thead><tr>
          <th></th><th style={R}>Invoices created</th><th style={R}>Invoices paid</th>
          {showCommission && <th style={R}>Daily commission</th>}
        </tr></thead>
        <tbody>
          <tr style={{ fontWeight: 800 }}>
            <td>Team</td>
            {cell(split.teamTotal.createdCount, split.teamTotal.created)}
            {cell(split.teamTotal.paidCount, split.teamTotal.paid)}
            {showCommission && <td style={R}>{money(teamPay)}</td>}
          </tr>
          {split.team.map((p) => line(p.name, p, { indent: true, plan: p.plan, key: p.key }))}
          {idle.map((c) => line(c.name, none, { indent: true, plan: c, key: `idle-${c.key}` }))}
          {line('RS Solutions', split.usTotal, { bold: true })}
          {split.other.map((p) => line(p.name, p, { key: p.key }))}
          {line('Total', split.total, { bold: true })}
        </tbody>
      </table></div>
      {showCommission && (
        <p className="hint" style={{ marginTop: 4 }}>
          Commission is on what each person closed that was paid in full that day, so it can differ from what they invoiced.
          {ownRule.length > 0 && <> {ownRule.join(' and ')}: under their own agreement it counts only money received from customers they brought in, plus sales raised and paid the same day while clocked in at the shop.</>}
        </p>
      )}
    </div>
  );
}
