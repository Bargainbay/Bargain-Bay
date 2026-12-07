// What the customer was actually charged for at the door. PURE and client-safe.
//
// Customers tell a crew they paid for installation or haul-away when they paid
// for delivery only. The driver's stop answers that from the invoice itself, so
// the one rule here is that "not on invoice" must never be said carelessly: if
// the stop or the cash note points the other way, it reads "check with office".
import { isCreditLine, isUnitLine } from './constants.js';

// Matched on the text because every one of these is an ordinary service line,
// typed by a rep or written by checkout. One line can name several.
export const CHARGE_TYPES = [
  { key: 'delivery', label: 'Delivery', tags: [], re: /\bdeliver(y|ies|ed)?\b/i },
  { key: 'install', label: 'Installation / hookup', tags: ['install'], re: /\binstall(?!\w*\s+(kit|parts?)\b)|\bhook(ing)?[\s-]?up\b|\bwater[\s-]?line\b|\bstacking\b/i },
  { key: 'haul_away', label: 'Haul-away of old appliance', tags: ['haul_away'], re: /\bhaul(ing)?[\s-]?(away|off)\b|\bdispos(al|e)\b|\bremov(e|al)( of)?( the| your)? old\b|\bold (appliance|unit) removal\b/i },
  { key: 'door_removal', label: 'Door / handrail removal', tags: ['door_removal'], re: /\b(door|hand[\s-]?rail)s?[\s-]?removal\b|\bremov(e|al)( of)?( the)? (door|hand[\s-]?rail)/i }
];

// "Delivery only, no installation" must not read as a paid installation.
const NEGATED = /\b(no|not including|excluding|excludes|without)\s+(the\s+)?(install\w*|hook[\s-]?up|haul[\s-]?(away|off)|door removal)/gi;

// An appliance picked from stock is never a service, whatever its title says.
const isChargeLine = (l) => !isCreditLine(l.kind) && !(isUnitLine(l.kind) && l.sku);
const matches = (type, l) => isChargeLine(l) && type.re.test(String(l.description || '').replace(NEGATED, ' '));

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * One row per charge type for a stop.
 * @param lines   invoice lines: { description, amount, kind, sku, refunded }
 * @param stop    { services: [tag], cashNote: string }
 * @returns [{ key, label, status: 'charged'|'check'|'refunded'|'none', amount, combined, why }]
 */
export function chargeSummary(lines = [], { services = [], cashNote = '' } = {}) {
  return CHARGE_TYPES.map((type) => {
    const all = lines.filter((l) => matches(type, l));
    const live = all.filter((l) => !l.refunded);
    const base = { key: type.key, label: type.label, amount: null, combined: false, why: null };
    if (live.length) {
      return {
        ...base,
        status: 'charged',
        amount: round2(live.reduce((a, l) => a + (Number(l.amount) || 0), 0)),
        // "Delivery and install $150" is one price for two things.
        combined: live.some((l) => CHARGE_TYPES.some((t) => t.key !== type.key && matches(t, l)))
      };
    }
    if (type.re.test(String(cashNote || '').replace(NEGATED, ' '))) {
      return { ...base, status: 'check', why: 'cash at the door mentions it' };
    }
    if (type.tags.some((t) => services.includes(t))) {
      return { ...base, status: 'check', why: 'the stop is tagged for it' };
    }
    return { ...base, status: all.length ? 'refunded' : 'none' };
  });
}
