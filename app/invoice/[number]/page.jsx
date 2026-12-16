import { notFound } from 'next/navigation';
import { hasDb } from '../../../lib/db';
import { getInvoiceByNumber } from '../../../lib/invoices';
import { groupInvoiceLines } from '../../../lib/group-lines';
import { withModels } from '../../../lib/line-models';
import { modelNote } from '../../../lib/stock-match';
import { getSession, isAdmin } from '../../../lib/auth';
import { verifyLinkToken } from '../../../lib/links';
import { query } from '../../../lib/db';
import { clientPortalPath, jobsForInvoice, takeJobFor } from '../../../lib/client-portal';
import { linkToken } from '../../../lib/links';
import RsInvoiceDocument from '../../../components/RsInvoiceDocument';
import { signoffFor } from '../../../lib/signoff';
import DeliveryScope from '../../../components/DeliveryScope';
import { brandFor } from '../../../lib/brands';
import { money, SALES_EMAIL, ETRANSFER_EMAIL, warrantyLabel,
         publicSku, BUSINESS_NAME, BUSINESS_LEGAL, BUSINESS_ADDRESS, HST_NUMBER, PICKUP_ADDRESS, SERVICE_EMAIL, returnTermsFor, isQuickSaleEmail } from '../../../lib/constants';
import { cardPaymentsOn } from '../../../lib/clover';
import { CARD_MAX_ONLINE } from '../../../lib/constants';
import { FINAL_SALE_LABEL } from '../../../lib/return-rules';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Invoice' };

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-CA', { month: 'long', day: 'numeric', year: 'numeric' }) : null);

export default async function InvoicePage({ params, searchParams }) {
  const { number } = await params;
  const sParams = await searchParams;
  if (!hasDb()) {
    return <div className="narrow"><div className="panel">Invoices are not available — database not configured.</div></div>;
  }
  const invoice = await getInvoiceByNumber(number).catch(() => null);
  if (!invoice) return notFound();
  // Which business this invoice belongs to. An RS Solutions client following the
  // link must land on RS Solutions letterhead, not the storefront's.
  const B = brandFor(invoice.brand);

  // Access: logged-in admin, or anyone with the matching ?email= (as in the
  // confirmation email link). Keeps invoice amounts from being enumerable.
  const session = await getSession();
  const guestEmail = String(sParams?.email || '').trim().toLowerCase();
  const owns =
    (session && isAdmin(session)) ||
    (session && session.email?.toLowerCase() === invoice.email?.toLowerCase()) ||
    verifyLinkToken('invoice', invoice.number, sParams?.t) ||
    (guestEmail && guestEmail === invoice.email?.toLowerCase());
  if (!owns) {
    return (
      <div className="narrow">
        <div className="panel">
          <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Find your invoice</h1>
          <p style={{ fontSize: 14, color: 'var(--muted)' }}>
            To view invoice <b>{number}</b>, open the link from your invoice email (it includes your email), or enter it below.
          </p>
          <form method="GET" action={`/invoice/${number}`}>
            <div className="field">
              <label htmlFor="inv-email">Email on the invoice</label>
              <input id="inv-email" name="email" type="email" required placeholder="you@example.com" />
            </div>
            <button className="btn primary block">View invoice</button>
          </form>
        </div>
      </div>
    );
  }

  // An RS Solutions client billed for deliveries can open each one: times, POD,
  // photos. Found through the jobs this invoice billed.
  let portalHref = null;
  if (invoice.brand === 'rs_solutions') {
    const r = await query('SELECT client_id FROM jobs WHERE invoice_id = $1 AND client_id IS NOT NULL LIMIT 1', [invoice.id]).catch(() => null);
    if (r?.rows[0]) portalHref = clientPortalPath(r.rows[0].client_id);
  }

  const open = invoice.status === 'open';
  const partial = invoice.status === 'partial';
  const paid = invoice.status === 'paid';
  const voided = invoice.status === 'void';
  const refunded = invoice.status === 'refunded';
  const delivery = invoice.delivery_method === 'delivery';
  const refundTotal = Number(invoice.refund_total) || 0;
  const partialRefund = paid && refundTotal > 0;
  const amountPaid = Number(invoice.amountPaid) || 0;
  const balance = Number(invoice.balance) || 0;
  const pdfQs = sParams?.t ? `?t=${encodeURIComponent(sParams.t)}` : guestEmail ? `?email=${encodeURIComponent(guestEmail)}` : '';
  const pdfHref = `/invoice/${encodeURIComponent(invoice.number)}/pdf${pdfQs}`;
  const statusLabel = paid ? (partialRefund ? 'Paid · partial refund' : 'Paid') : refunded ? 'Refunded' : voided ? 'Void' : partial ? 'Partially paid' : 'Open';

  // RS Solutions client invoices use the client-facing layout, with a link from
  // each delivery line to its proof of delivery.
  if (invoice.brand === 'rs_solutions') {
    const { clientId, byDescription } = await jobsForInvoice(invoice.id).catch(() => ({ clientId: null, byDescription: new Map() }));
    const ct = clientId ? linkToken('client', String(clientId)) : '';
    const rows = invoice.items.map((it) => {
      const jid = clientId ? takeJobFor(byDescription, it.description) : null;
      return {
        id: it.id, amount: it.amount,
        lines: String(it.description || '').split('\n').map((x) => x.trim()).filter(Boolean),
        href: jid ? `/client/${clientId}/job/${jid}?t=${ct}` : null
      };
    });
    return (
      <RsInvoiceDocument
        invoice={invoice} B={B} rows={rows}
        portalHref={clientId ? `/client/${clientId}?t=${ct}` : null}
        pdfHref={pdfHref} statusLabel={statusLabel}
        paid={paid} open={open} partial={partial} amountPaid={amountPaid} balance={balance}
      />
    );
  }
  const items = groupInvoiceLines(await withModels(invoice.items));
  const signoff = await signoffFor(invoice);

  return (
    <div style={{ maxWidth: 720, margin: '0 auto' }}>
      {/* Business letterhead */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '2px solid var(--charcoal)', paddingBottom: 10, marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: 22, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--charcoal)' }}>{B.name}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>{B.legal} · {B.address}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>{B.contactEmail}{invoice.hide_hst_number ? '' : ` · GST/HST# ${B.hst}`}</div>
        </div>
        <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--charcoal)' }}>INVOICE</div>
          <div style={{ fontSize: 13 }}>{invoice.number}</div>
        </div>
      </div>

      <div style={{ marginBottom: 8 }}>
        <a href={pdfHref} className="btn accent" style={{ float: 'right', fontSize: 13 }}>Download PDF</a>
        <span className={'pill ' + (paid ? 'ok' : (voided || refunded) ? 'sold' : 'warn')}>{statusLabel}</span>
        <span style={{ fontSize: 13, color: 'var(--muted)', marginLeft: 10 }}>
          Issued {fmtDate(invoice.created_at)}{invoice.due_date && open ? ` · due ${fmtDate(invoice.due_date)}` : ''}
        </span>
      </div>

      {/* Bill To / Ship To */}
      <div className="panel" style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 220px' }}>
          <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.05em', color: 'var(--muted)', marginBottom: 3 }}>Bill to</div>
          {invoice.name && <div style={{ fontWeight: 700 }}>{invoice.name}</div>}
          {!isQuickSaleEmail(invoice.email) && <div>{invoice.email}</div>}
          {invoice.phone && <div>{invoice.phone}</div>}
          {invoice.billing_address && <div>{invoice.billing_address}</div>}
          {(invoice.billing_city || invoice.billing_postal) && <div>{[invoice.billing_city, invoice.billing_postal].filter(Boolean).join(' ')}</div>}
        </div>
        <div style={{ flex: '1 1 220px' }}>
          <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.05em', color: 'var(--muted)', marginBottom: 3 }}>{delivery ? 'Ship to (delivery)' : 'Fulfilment'}</div>
          {delivery ? (
            <>
              {invoice.name && <div style={{ fontWeight: 700 }}>{invoice.name}</div>}
              {invoice.address && <div>{invoice.address}</div>}
              {(invoice.city || invoice.postal) && <div>{[invoice.city, invoice.postal].filter(Boolean).join(' ')}</div>}
            </>
          ) : (
            <>
              <div>Pickup by appointment</div>
              <div style={{ color: 'var(--muted)' }}>{PICKUP_ADDRESS}</div>
            </>
          )}
        </div>
      </div>

      {paid && <div className="notice-box">Paid{invoice.paid_at ? ` on ${fmtDate(invoice.paid_at)}` : ''}{invoice.payment_method ? ` · ${invoice.payment_method}` : ''} — thank you!</div>}
      {partialRefund && (
        <div className="notice-box">
          {money(refundTotal)} of this invoice was refunded — the refunded item(s) are shown struck through below.
          Questions? Email {B.contactEmail}.
        </div>
      )}
      {refunded && <div className="notice-box">This invoice was refunded{invoice.refunded_at ? ` on ${fmtDate(invoice.refunded_at)}` : ''}. Questions? Email {B.contactEmail}.</div>}
      {voided && <div className="error-box">This invoice was voided. Questions? Email {B.contactEmail}.</div>}

      {(open || partial) && (
        <div className="notice-box" style={{ lineHeight: 1.6 }}>
          <b>Pay by Interac e-Transfer (no extra fees).</b><br />
          {partial && <>We&apos;ve received <b>{money(amountPaid)}</b> so far — thank you! </>}
          Send <b>{money(partial ? balance : invoice.total)}</b> to <b>{B.etransferEmail}</b> (auto-deposit — no security question).
          Put invoice number <b>{invoice.number}</b> in the message so we can match it. Prefer to pay in person?
          Reply to your invoice email and we&apos;ll arrange it.
        </div>
      )}

      {(open || partial) && cardPaymentsOn() && Number(partial ? balance : invoice.total) <= CARD_MAX_ONLINE && (
        <form method="POST" action="/api/invoice-pay" className="panel">
          <input type="hidden" name="number" value={invoice.number} />
          <input type="hidden" name="t" value={linkToken('invoice', invoice.number)} />
          {sParams?.card === 'done' && <div className="notice-box">Thank you. Your payment is being confirmed; refresh in a minute. Please don&apos;t pay twice.</div>}
          {sParams?.card === 'failed' && <div className="error-box">The card payment didn&apos;t go through. You can try again.</div>}
          {sParams?.card !== 'done' && <button className="btn accent block">Pay {money(partial ? balance : invoice.total)} by card</button>}
          <p className="hint" style={{ marginBottom: 0 }}>Or pay by card. Secure payment page: Bargain Bay, powered by RS Solutions.</p>
        </form>
      )}

      {delivery && !voided && !refunded && <div style={{ marginBottom: 14 }}><DeliveryScope /></div>}

      <div className="panel">
        <h2>Items</h2>
        {items.map((it) => {
          const w = warrantyLabel(it.warranty_months);
          const model = modelNote(it.description, it.model);
          const lineRefunded = !!it.refunded_at && (partialRefund || refunded);
          return (
            <div className="summary-row" key={it.id} style={{ alignItems: 'flex-start', opacity: lineRefunded ? 0.6 : 1 }}>
              <span style={{ textDecoration: lineRefunded ? 'line-through' : 'none' }}>
                {it.qty > 1 ? <b>{it.qty} × </b> : null}{it.description}{it.sku ? <span style={{ color: 'var(--muted)', fontSize: 12 }}> ({publicSku(it.sku)})</span> : null}
                {lineRefunded && <span className="pill sold" style={{ fontSize: 11, marginLeft: 6 }}>Refunded</span>}
                {it.qty > 1 && it.each != null && <span style={{ display: 'block', fontSize: 12.5, color: 'var(--muted)' }}>{money(it.each)} each</span>}
                {model && <span style={{ display: 'block', fontSize: 12.5, color: 'var(--muted)' }}>Model: {model}</span>}
                {it.final_sale && !lineRefunded && <span style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: 'var(--danger, #b3261e)' }}>{FINAL_SALE_LABEL}</span>}
                {w && !lineRefunded && <span style={{ display: 'block', fontSize: 12.5, color: 'var(--green, #0f6e56)' }}>✓ {w}</span>}
                {it.kind === 'trade_in' && (
                  <span style={{ display: 'block', fontSize: 12.5, color: 'var(--muted)' }}>
                    Trade-in — we collect this unit from you.
                  </span>
                )}
              </span>
              <span style={{ textDecoration: lineRefunded ? 'line-through' : 'none' }}>{money(it.amount)}</span>
            </div>
          );
        })}
        <div className="summary-row" style={{ borderTop: '1px solid var(--line)', marginTop: 6, paddingTop: 10 }}>
          <span>Subtotal</span><span>{money(invoice.subtotal)}</span>
        </div>
        {Number(invoice.hst) > 0 && (
          <div className="summary-row"><span>HST (13%)</span><span>{money(invoice.hst)}</span></div>
        )}
        <div className="summary-row total"><span>Total</span><span>{money(invoice.total)}</span></div>
        {partial && (
          <>
            <div className="summary-row"><span>Paid so far</span><span>−{money(amountPaid)}</span></div>
            <div className="summary-row total"><span>Balance owing</span><span>{money(balance)}</span></div>
          </>
        )}
        {partialRefund && (
          <>
            <div className="summary-row"><span>Refunded</span><span>−{money(refundTotal)}</span></div>
            <div className="summary-row total"><span>Net after refund</span><span>{money(Math.max(0, Number(invoice.total) - refundTotal))}</span></div>
          </>
        )}
        <p style={{ margin: '10px 0 0', fontSize: 12.5, fontWeight: 600 }}>{returnTermsFor(invoice.created_at).note}</p>
        {portalHref && (
          <p style={{ margin: '10px 0 0' }}><a className="btn" href={portalHref}>View each delivery — times, proof of delivery &amp; photos →</a></p>
        )}
        {invoice.memo && <p style={{ margin: '10px 0 0', fontSize: 13.5, color: 'var(--muted)' }}>{invoice.memo}</p>}
        <p style={{ margin: '10px 0 0', fontSize: 12.5, color: 'var(--muted)' }}>
          {B.legal}{invoice.hide_hst_number ? '' : ` — GST/HST # ${B.hst}`}.
        </p>
      </div>

      {signoff && (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Signed by {signoff.signed_name}</h2>
          <p className="hint" style={{ marginTop: 0 }}>
            {new Date(signoff.signed_at).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'long', timeStyle: 'short' })}
            {signoff.staff_name ? ` · with ${signoff.staff_name}` : ''}
          </p>
          {signoff.stale && <div className="error-box">This invoice was changed after it was signed.</div>}
          <ul style={{ paddingLeft: 18, fontSize: 13 }}>{signoff.statements.map((s) => <li key={s.key}>☑ {s.text}</li>)}</ul>
          <img src={signoff.signature} alt={`Signature of ${signoff.signed_name}`} style={{ maxWidth: 320, width: '100%', border: '1px solid var(--line)' }} />
        </div>
      )}

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Returns &amp; warranty</h2>
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--muted)', lineHeight: 1.55 }}>
          {returnTermsFor(invoice.created_at).summary.map((p, i) => <li key={i} style={{ marginBottom: 5 }}>{p}</li>)}
        </ul>
        <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 0 }}>
          Returns &amp; warranty claims: <a href={`mailto:${SERVICE_EMAIL}`} style={{ textDecoration: 'underline' }}>{SERVICE_EMAIL}</a> (with your invoice number, model, issue &amp; photos).
          Full policy: <a href="/policies/returns" style={{ textDecoration: 'underline' }}>bargainbay.ca/policies/returns</a>.
        </p>
      </div>

      <p className="hint">Questions about this invoice? Email <a href={`mailto:${B.contactEmail}`} style={{ textDecoration: 'underline' }}>{B.contactEmail}</a> with your invoice number.</p>
    </div>
  );
}
