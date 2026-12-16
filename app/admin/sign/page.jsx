import { redirect } from 'next/navigation';
import { getSession, isStaff } from '../../../lib/auth';
import { listInvoices } from '../../../lib/invoices';
import { signedInvoiceIds, canSign } from '../../../lib/signoff';
import { money } from '../../../lib/constants';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign — Bargain Bay' };

// The tablet's home screen: the rep raises the invoice anywhere, then taps it here.
export default async function SignList() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/sign');
  if (!isStaff(session)) return <div className="narrow"><div className="panel">Not authorized.</div></div>;
  const invoices = (await listInvoices({ limit: 40 })).invoices.filter(canSign);
  const signed = await signedInvoiceIds(invoices.map((i) => i.id));
  return (
    <div className="narrow">
      <div className="panel">
        <h1 style={{ marginTop: 0 }}>Customer signature</h1>
        <p className="hint">Tap the customer&apos;s invoice, then hand them the tablet. <a href="/admin/invoices">All invoices</a></p>
        {invoices.map((i) => (
          <a key={i.id} className="signoff-row" href={`/admin/sign/${encodeURIComponent(i.number)}`}>
            <span><b>{i.number}</b> {i.name || i.email}</span>
            <span>{money(i.total)} {signed.has(i.id) ? <span className="pill ok">Signed</span> : <span className="pill warn">Not signed</span>}</span>
          </a>
        ))}
      </div>
    </div>
  );
}
