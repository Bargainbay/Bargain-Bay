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
export function comingSoonLabel(eta, today) {
  const d = String(eta || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || (today && d < today)) return 'Coming soon';
  const when = new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `Coming soon · arriving ${when}`;
}
