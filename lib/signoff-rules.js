// What the customer is asked to agree to, built from the invoice itself.
// The server rebuilds these at signing time, so a browser can never decide what
// was "shown". Only imports files that import nothing.
import { money, isInstallLine, isHaulAwayLine, isDoorRemovalLine, returnTermsFor } from './constants.js';

const isDeliveryLine = (kind, text) => kind === 'service' && /deliver/i.test(String(text || ''));

const EXTRAS = [
  ['install', 'Installation / hookup (water, gas, electrical, venting, stacking, mounting)', isInstallLine],
  ['haul', 'Haul-away of my old appliance', isHaulAwayLine],
  ['door', 'Door or handrail removal', isDoorRemovalLine]
];

export function signoffStatements(invoice) {
  const items = (invoice.items || []).filter((i) => !i.refunded_at);
  const tax = Number(invoice.hst) > 0 ? ' before tax' : '';
  const sum = (rows) => money(rows.reduce((a, r) => a + Number(r.amount || 0), 0));
  const out = [{ key: 'total', ok: true, text: `I checked the items. My total is ${money(invoice.total)}${tax ? ', tax included' : ''}.` }];

  const delivery = items.filter((i) => isDeliveryLine(i.kind, i.description));
  if (invoice.delivery_method !== 'delivery') {
    out.push({ key: 'delivery', ok: false, text: 'I am picking this up. Delivery is NOT included.' });
  } else if (delivery.length) {
    out.push({ key: 'delivery', ok: true, text: `Delivery costs ${sum(delivery)}${tax}. Delivery is not free.` });
  } else {
    out.push({ key: 'delivery', ok: true, text: 'Delivery is booked. There is no separate delivery charge on this invoice.' });
  }

  for (const [key, label, match] of EXTRAS) {
    const paid = items.filter((i) => match(i.kind, i.description));
    out.push(paid.length
      ? { key, ok: true, text: `${label}: INCLUDED (${sum(paid)}${tax}).` }
      : { key, ok: false, text: `${label}: NOT included.` });
  }

  out.push({ key: 'promises', ok: true, text: 'Anything not written on this invoice was not promised and is not included.' });
  const note = returnTermsFor(invoice.created_at).note;
  out.push({ key: 'returns', ok: true, text: `Returns: ${note}` });
  return out;
}

// Changes when anything the customer signed for changes (items, prices, total, delivery).
export function signoffFingerprint(invoice) {
  const lines = (invoice.items || []).filter((i) => !i.refunded_at)
    .map((i) => `${i.kind || 'unit'}|${i.sku || ''}|${i.description}|${Number(i.amount).toFixed(2)}`).sort();
  return JSON.stringify([Number(invoice.total).toFixed(2), invoice.delivery_method || '', lines]);
}
