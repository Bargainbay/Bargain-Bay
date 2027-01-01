import { redirect } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import AdminNav from '../../../components/AdminNav';
import { cardAttempts } from '../../../lib/card-pay';
import { money, torontoDate, torontoTime } from '../../../lib/constants';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Card payments — Bargain Bay' };

export default async function CardPaymentsPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/card-payments');
  if (!isStaff(session)) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0 }}>Not authorized</h1></div></div>);
  }
  const nav = <AdminNav active="card-payments" salesOnly={!isAdmin(session)} />;
  if (!hasDb()) return <div>{nav}<div className="panel">Database not configured.</div></div>;
  const rows = await cardAttempts().catch((e) => { console.error('card list failed', e.message); return null; });

  return (
    <div>
      {nav}
      <h1 style={{ color: 'var(--charcoal)', margin: '4px 0 8px' }}>Card payments</h1>
      <p className="hint" style={{ marginTop: 0 }}>
        Online card attempts in the last 60 days. Banks and Clover usually give no reason for a refusal; e-transfer is the way round it.
      </p>
      <div className="panel">
        {rows == null ? <p className="error-box">Could not load the list.</p> : rows.length === 0 ? <p>No card attempts yet.</p> : (
          <div className="table-wrap"><table className="admin">
            <thead><tr><th>When</th><th>Invoice</th><th>Customer</th><th style={{ textAlign: 'right' }}>Amount</th><th>Result</th><th>What happened</th></tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={i}>
                <td>{torontoDate(r.created_at)} {torontoTime(r.created_at)}</td>
                <td>{r.invoice_number ? <a href={`/invoice/${r.invoice_number}`}>{r.invoice_number}</a> : r.order_number}</td>
                <td>{r.customer}<div className="hint">{r.phone}</div></td>
                <td style={{ textAlign: 'right' }}>{r.amount_cents == null ? '' : money(r.amount_cents / 100)}</td>
                <td style={{ color: r.bad ? 'var(--danger)' : 'var(--ok)', fontWeight: 600 }}>{r.result}</td>
                <td>{r.why}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}
