import { redirect } from 'next/navigation';
import { getSession, isAdmin } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import AdminNav from '../../../components/AdminNav';
import { previewHstBackout } from '../../../lib/hst-backout';
import HstBackoutButton from '../../../components/HstBackoutButton';
import { money } from '../../../lib/constants';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Back out HST — Bargain Bay' };

export default async function HstBackoutPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/hst-backout');
  if (!isAdmin(session)) return (<div className="narrow"><div className="panel"><h1>Not authorized</h1></div></div>);
  if (!hasDb()) return <div><AdminNav active="reports" /><div className="panel">Database not configured.</div></div>;
  const p = await previewHstBackout().catch((e) => ({ error: e?.message }));
  if (p.error) return <div><AdminNav active="reports" /><div className="panel">Could not read: {p.error}</div></div>;
  const s = p.summary;
  return (
    <div>
      <AdminNav active="reports" />
      <div className="panel">
        <h1 style={{ marginTop: 0 }}>Back out HST — June to August sales</h1>
        <p className="hint">
          These invoices were saved with no HST. Each total stays exactly what the customer paid; the subtotal comes down and the HST
          takes the difference (13% included in the price). Payments, refunds, stock and costs do not change. A copy of every line before
          the change is saved. Running it again changes nothing.
        </p>
        <p><b>{s.invoices}</b> invoices · total {money(s.total)} · HST that will be stated: <b>{money(s.hstAdded)}</b></p>
        <p className="hint">By month: {Object.entries(s.byMonth).map(([m, v]) => `${m} ${money(v)}`).join(' · ') || 'none'} · By status: {Object.entries(s.byStatus).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}</p>
        {s.invoices > 0 && <HstBackoutButton expect={s.invoices} hst={money(s.hstAdded)} />}
        {p.skipped.length > 0 && (<>
          <h3>Left alone ({p.skipped.length}) — look at these by hand</h3>
          <div className="table-wrap"><table className="admin"><tbody>
            {p.skipped.map((r) => <tr key={r.number}><td>{r.number}</td><td>{r.status}</td><td>{money(r.total)}</td><td>{r.reason}</td></tr>)}
          </tbody></table></div></>)}
        <h3>Invoices that change</h3>
        <div className="table-wrap"><table className="admin">
          <thead><tr><th>Invoice</th><th>Date</th><th>Status</th><th>Customer</th><th>Total (unchanged)</th><th>New subtotal</th><th>HST</th><th>Order</th></tr></thead>
          <tbody>{p.rows.map((r) => (
            <tr key={r.number}><td>{r.number}</td><td>{r.date}</td><td>{r.status}</td><td>{r.name}</td><td>{money(r.total)}</td><td>{money(r.subtotal)}</td><td>{money(r.hst)}</td>
              <td>{r.orderNote || (r.orderUpdated ? 'updated' : 'none')}</td></tr>))}</tbody>
        </table></div>
      </div>
    </div>
  );
}
