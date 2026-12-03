import { chargeSummary } from '../lib/invoice-charges';
import { money } from '../lib/constants';

const STATUS = { paid: 'Paid', partial: 'Partly paid', open: 'Not paid yet', refunded: 'Refunded' };

// The invoice on the stop: which services were charged and for how much, then
// every line. Rides with the stop list, so it works with no signal.
export default function DriverInvoice({ stop, cashNote }) {
  const invoices = stop.invoices || [];
  if (!invoices.length) return null;
  const lines = invoices.flatMap((i) => i.lines);
  const taxed = invoices.some((i) => i.hst > 0);
  const rows = chargeSummary(lines, { services: stop.services || [], cashNote });
  return (
    <div className="drv-inv">
      <div className="drv-inv-h">
        🧾 Charged on {invoices.map((i) => `${i.number} · ${STATUS[i.status] || i.status}`).join(', ')}
      </div>
      {rows.map((r) => (
        <div key={r.key} className={`drv-inv-row is-${r.status}`}>
          <span>{r.label}</span>
          <span>
            {r.status === 'charged' ? (
              <>
                ✓ {r.amount > 0 ? `${money(r.amount)}${taxed ? ' + HST' : ''}` : 'No charge'}
                {r.combined && <span className="drv-inv-why">one price with another service</span>}
              </>
            ) : r.status === 'check' ? (
              <>⚠ Check with office<span className="drv-inv-why">not on invoice, but {r.why}</span></>
            ) : r.status === 'refunded' ? '✕ Refunded'
              // No delivery line is common when the price included it: not a refusal to deliver.
              : r.key === 'delivery' ? 'No separate charge' : '✕ NOT on invoice'}
          </span>
        </div>
      ))}
      <details>
        <summary>All invoice lines ({lines.length})</summary>
        {invoices.map((inv) => (
          <div key={inv.number}>
            {inv.lines.map((l) => (
              <div key={l.id} className={'drv-inv-row' + (l.refunded ? ' is-refunded' : '')}>
                <span className="drv-inv-desc">{l.description}{l.refunded ? ' (refunded)' : ''}</span>
                <span>{money(l.amount)}</span>
              </div>
            ))}
            <div className="drv-inv-row"><span>Subtotal</span><span>{money(inv.subtotal)}</span></div>
            {inv.hst > 0 && <div className="drv-inv-row"><span>HST</span><span>{money(inv.hst)}</span></div>}
            <div className="drv-inv-row"><span><b>Total · {inv.number}</b></span><span>{money(inv.total)}</span></div>
          </div>
        ))}
      </details>
    </div>
  );
}
