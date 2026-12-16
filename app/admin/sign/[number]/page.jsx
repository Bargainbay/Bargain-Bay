import { redirect, notFound } from 'next/navigation';
import { getSession, isStaff } from '../../../../lib/auth';
import { getInvoiceByNumber } from '../../../../lib/invoices';
import { canSign } from '../../../../lib/signoff';
import { signoffStatements, signoffFingerprint } from '../../../../lib/signoff-rules';
import { money } from '../../../../lib/constants';
import SignScreen from '../SignScreen';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign your invoice' };

export default async function SignPage({ params }) {
  const { number } = await params;
  const session = await getSession();
  if (!session) redirect(`/login?next=/admin/sign/${encodeURIComponent(number)}`);
  if (!isStaff(session)) return <div className="narrow"><div className="panel">Not authorized.</div></div>;
  const invoice = await getInvoiceByNumber(number);
  if (!canSign(invoice)) return notFound();
  // Only what the customer may see is sent to the browser: no costs, no notes.
  const view = {
    number: invoice.number,
    items: invoice.items.filter((i) => !i.refunded_at).map((i) => ({ description: i.description, amount: money(i.amount) })),
    subtotal: money(invoice.subtotal),
    hst: Number(invoice.hst) > 0 ? money(invoice.hst) : null,
    total: money(invoice.total)
  };
  return <SignScreen invoice={view} statements={signoffStatements(invoice)} fingerprint={signoffFingerprint(invoice)} />;
}
