// Stock that is on the way: listed on the site, not yet orderable.
// NO IMPORTS — the product panel and the member portal run these in the browser.

export const normSku = (s) => String(s || '').trim().toUpperCase();

// RS Ops's "nobody has looked at this yet" report: the stamp it sends when a
// manifest arrives, on check-in and on "re-assert the lot". For a unit listed
// ahead of processing that must NOT be written, or it blanks the Condition and
// takes the unit off the site.
export const isUntestedStamp = (status) => /^untested$/i.test(String(status || '').trim());

// "Coming soon · arriving Tue, Dec 1". A date that has passed is dropped rather
// than left on the page promising a day that is gone.
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const dayName = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

export function comingSoonLabel(eta, today) {
  if (!isDate(eta) || (today && eta < today)) return 'Coming soon';
  return `Coming soon · arriving ${dayName(eta)}`;
}

// What the order, the receipt, the invoice and the packing slip say about the line.
export function preorderTitle(title, eta) {
  return `${title} (Pre-order${isDate(eta) ? `, due ${dayName(eta)}` : ''})`;
}

// An order with units still on the way: the date its holds count from (the latest
// arrival in it, never earlier than today), or null when nothing is on the way.
export function preorderDate(units, today) {
  const soon = (units || []).filter((u) => u?.comingSoon);
  if (!soon.length) return null;
  return soon.map((u) => u.comingSoon.eta).filter(isDate).reduce((a, b) => (b > a ? b : a), today);
}

// How long an unpaid pre-order holds its units: the usual hold, starting on arrival.
export function preorderHoldMinutes(date, today, holdMinutes) {
  const days = Math.max(0, Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000));
  return holdMinutes + days * 24 * 60;
}

export const PREORDER_TERMS = 'We contact you to arrange pickup or delivery after it arrives and passes testing. If it does not pass, we contact you to swap it or refund you in full.';
