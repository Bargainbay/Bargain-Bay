import { redirect, notFound } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../../../lib/auth';
import { hasDb, query } from '../../../../../lib/db';
import { getInvoiceByNumber, listLeadSenders } from '../../../../../lib/invoices';
import { sellingCatalog } from '../../../../../lib/selling-catalog';
import { stockForInvoicing } from '../../../../../lib/stock-reconcile';
import { money } from '../../../../../lib/constants';
import AdminNav from '../../../../../components/AdminNav';
import InvoiceEditor from '../../../../../components/InvoiceEditor';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Edit invoice — Bargain Bay' };

export default async function EditInvoicePage({ params }) {
  const { number } = await params;
  const session = await getSession();
  if (!session) redirect(`/login?next=/admin/invoices/${number}/edit`);
  if (!isStaff(session)) {
    return (<div className="narrow"><div className="panel">
      <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
    </div></div>);
  }
  if (!hasDb()) return <div className="narrow"><div className="panel">Database not configured.</div></div>;

  const invoice = await getInvoiceByNumber(number).catch(() => null);
  if (!invoice) return notFound();

  // void / refunded are closed records. Everything still live — open, partly
  // paid, or settled — can be corrected; a three-month-old sale is exactly the
  // kind that needs it.
  if (invoice.status === 'void' || invoice.status === 'refunded') {
    return (
      <div>
        <AdminNav active="invoices" salesOnly={!isAdmin(session)} />
        <h1 style={{ color: 'var(--charcoal)', margin: '4px 0 16px' }}>Edit {invoice.number}</h1>
        <div className="error-box">
          This invoice is <b>{invoice.status}</b> — a closed record, so it can&apos;t be edited.
          Raise a new invoice instead.
        </div>
        <p><a className="btn" href="/admin/invoices">← Back to invoices</a></p>
      </div>
    );
  }

  // Everything on the tracker that isn't sold — not just what's live on the
  // website. A unit sold while it is still in cleaning or repair has to be
  // pickable, or the rep types it and the sale never reaches stock.
  let inventory = [];
  try {
    inventory = await stockForInvoicing({ catalog: await sellingCatalog() });
  } catch { inventory = []; }

  // What we paid, shown to an admin so a wrong cost can be corrected here.
  let costs = new Map();
  if (isAdmin(session)) {
    const { rows } = await query('SELECT id, cost FROM invoice_items WHERE invoice_id = $1', [invoice.id]).catch(() => ({ rows: [] }));
    costs = new Map(rows.map((r) => [r.id, r.cost]));
  }

  const editorInvoice = {
    id: invoice.id, number: invoice.number, email: invoice.email,
    hst: invoice.hst, memo: invoice.memo, items: invoice.items.map((it) => ({ ...it, cost: costs.get(it.id) ?? null })),
    status: invoice.status,
    // Payment ledger, so the editor can say what changing the total will mean
    // (money still owing, or money that now needs handing back).
    amountPaid: invoice.amountPaid || 0,
    total: Number(invoice.total) || 0,
    // How the prices were TYPED. Stored amounts are always pre-tax; this only
    // decides whether the editor shows them back tax-in.
    taxInclusive: !!invoice.tax_inclusive,
    // Customer + fulfilment details — editable here for the first time; this is
    // the parity the BB order editor already had.
    name: invoice.name || '', phone: invoice.phone || '',
    deliveryMethod: invoice.delivery_method === 'delivery' ? 'delivery' : 'pickup',
    address: invoice.address || '', city: invoice.city || '', postal: invoice.postal || '',
    billingAddress: invoice.billing_address || '', billingCity: invoice.billing_city || '', billingPostal: invoice.billing_postal || '',
    // Issued date shown in the editor (Toronto), so the owner can backdate a
    // sale that was rung up late.
    invoiceDate: invoice.created_at
      ? new Date(invoice.created_at).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })
      : null,
    // Where the sale came from. Blank on an invoice raised before this existed,
    // which is the honest answer — nobody has said yet.
    leadSource: invoice.lead_source || '',
    leadBy: invoice.lead_by || '',
    brand: invoice.brand || 'bargain_bay'
  };
  const senders = await listLeadSenders().catch(() => []);

  return (
    <div>
      <AdminNav active="invoices" salesOnly={!isAdmin(session)} />
      <h1 style={{ color: 'var(--charcoal)', margin: '4px 0 8px' }}>Edit {invoice.number}</h1>
      <p className="hint" style={{ marginTop: 0 }}>
        For <b>{invoice.name || invoice.email}</b> · current total {money(invoice.total)}
        {invoice.amountPaid > 0 && <> · {money(invoice.amountPaid)} received</>}
        {' · '}<span className="pill">{invoice.status}</span>
        {(invoice.created_by_name || invoice.created_by) && (
          <> · raised by <b>{invoice.created_by_name || String(invoice.created_by).split('@')[0]}</b></>
        )}
      </p>
      <div className="panel">
        <InvoiceEditor admin={isAdmin(session)} invoice={editorInvoice} inventory={inventory} senders={senders} />
      </div>
    </div>
  );
}
