import { redirect } from 'next/navigation';
import Link from 'next/link';
import { getSession, canKeepBooks } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import AdminNav from '../../../components/AdminNav';
import { bankReconciliation } from '../../../lib/bank-reconcile';
import { money } from '../../../lib/constants';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Is the bank reconciled? — Bargain Bay' };

const Cell = ({ c, bad }) => (<td style={bad && c.n ? { color: '#b00020', fontWeight: 600 } : undefined}>{c.n ? `${c.n} · ${money(c.amt)}` : '—'}</td>);

export default async function BankReconcilePage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/bank-reconcile');
  if (!(await canKeepBooks(session))) return (<div className="narrow"><div className="panel"><h1>Not authorized</h1></div></div>);
  if (!hasDb()) return <div><AdminNav active="reports" /><div className="panel">Database not configured.</div></div>;
  const r = await bankReconciliation();
  return (
    <div>
      <AdminNav active="reports" />
      <div className="panel">
        <h1 style={{ marginTop: 0 }}>Is the bank reconciled?</h1>
        <p className="hint">Every bank line has to be tied to what it was for. Money in: matched to an order, an invoice or a payment already recorded.
          Money out: sorted into a category by a person. Reconciled means the red numbers below are zero. Counting from {r.start}.</p>
        <p style={{ fontSize: 18 }}>
          {r.open === 0 ? <b style={{ color: '#0a7d33' }}>Everything is matched.</b>
            : <b style={{ color: '#b00020' }}>{r.open} bank lines ({money(r.openAmt)}) are not matched to anything yet.</b>}
          {' '}<Link href="/admin/payments-in">Match deposits</Link> · <Link href="/admin/categorize">Sort sent money</Link>
        </p>
        <div className="table-wrap"><table className="admin">
          <thead><tr><th>Month</th><th>In: matched</th><th>In: set aside</th><th>In: NOT matched</th><th>Other money in</th><th>Out: sorted</th><th>Out: bank&rsquo;s guess</th><th>Out: NOT sorted</th></tr></thead>
          <tbody>{r.rows.map((m) => (
            <tr key={m.month}><td>{m.month}</td><Cell c={m.inMatched} /><Cell c={m.inSetAside} /><Cell c={m.inUnmatched} bad /><Cell c={m.otherIn} /><Cell c={m.outSorted} /><Cell c={m.outGuessed} bad /><Cell c={m.outUnsorted} bad /></tr>))}</tbody>
        </table></div>
      </div>
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Suppliers: invoiced against paid</h2>
        <p><Link href="/admin/apply-payments">Apply payments to invoices and units</Link></p>
        <p className="hint">&ldquo;Paid at the bank&rdquo; is what bank lines filed as a payment to that supplier add up to. Payments rarely equal one invoice, so the honest
          check is the running balance: invoiced minus paid, compared with the supplier&rsquo;s own statement. &ldquo;Marked unpaid&rdquo; is what the books still list as owed.</p>
        <div className="table-wrap"><table className="admin">
          <thead><tr><th>Supplier</th><th>Invoices</th><th>Invoiced</th><th>Paid at the bank</th><th>Balance (invoiced − paid)</th><th>Books say unpaid</th></tr></thead>
          <tbody>{r.suppliers.map((s) => (
            <tr key={s.vendor}><td>{s.vendor}</td><td>{s.invoices}</td><td>{money(s.invoiced)}</td><td>{s.bankPayments ? `${money(s.bankPaid)} (${s.bankPayments})` : '—'}</td>
              <td><b>{money(s.gap)}</b></td><td>{s.unpaidCount ? `${money(s.unpaidMarked)} (${s.unpaidCount})` : '—'}</td></tr>))}</tbody>
        </table></div>
        {r.unnamedSupplierPaid && <p className="hint">{money(r.unnamedSupplierPaid.amt)} in {r.unnamedSupplierPaid.n} supplier payments has no supplier named, so it cannot be counted against any supplier above. Name them on Sort money.</p>}
      </div>
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Consignment vendors: owed on sold units</h2>
        <div className="table-wrap"><table className="admin">
          <thead><tr><th>Vendor</th><th>Sold units not settled</th><th>Owed</th><th>Paid at the bank (same period)</th></tr></thead>
          <tbody>{r.consignment.map((c) => (
            <tr key={c.vendor}><td>{c.vendor}</td><td>{c.units}</td><td><b>{money(c.owed)}</b></td><td>{c.bankPayments ? `${money(c.bankPaid)} (${c.bankPayments})` : '—'}</td></tr>))}</tbody>
        </table></div>
      </div>
    </div>
  );
}
