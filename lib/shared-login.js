// Logins that more than one person uses. A job booked from one of these has to
// say WHO booked it, so the screens ask and this cookie carries the answer.
// No imports: the browser uses it too.
export const WHO_COOKIE = 'bb_who';
export const WHO_HOURS = 2;
const SHARED = ['service@rssolutions.ca', 'dispatch@rssolutions.ca'];
const NOT_A_PERSON = ['rs solutions', 'operations', 'bargain bay', 'office', 'dispatch', 'service', 'admin'];

export const isSharedLogin = (email) => SHARED.includes(String(email || '').trim().toLowerCase());

export function cleanPerson(name) {
  const n = String(name || '').replace(/[<>;=]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return n.length >= 2 && !NOT_A_PERSON.includes(n.toLowerCase()) ? n : '';
}
