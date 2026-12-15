// What the Instagram assistant may never answer by itself. No imports: pure, tested.
//
// Written after a canned auto reply greeted the giveaway winner as a stranger
// (2026-12-14). The rule is the reverse of a canned reply: when in any doubt,
// say nothing and put a person on it.

export const REPLY_WINDOW_HOURS = 24;   // Meta: we may only reply inside 24h of their message
export const PERSON_QUIET_HOURS = 24;   // a person wrote in the thread: the assistant stays out
export const MAX_BYTES = 1000;          // Meta's limit for one message
export const DISCLOSURE = '(Automated reply - a team member can jump in any time.)';

const PATTERNS = [
  [/\b(winner|won|prize|skill.?testing|the answer is|answer is \d+|ontario resident|naming me)\b/i, 'Giveaway winner or prize'],
  [/\b(refund|return|cancel|broken|not working|doesn'?t work|stopped working|leak|damaged|scratch(ed)? (it|on arrival)|warranty|complain|scam|never (arrived|came)|where is my|still waiting)\b/i, 'Complaint, warranty or return'],
  [/\b(my order|my invoice|order (number|#)|BB-\d+|INV-\d+|e-?transfer|i paid|deposit)\b/i, 'About their order or a payment'],
  [/\b(would you (take|accept|do)|can you do|best price|lowest|discount|deal on|offer you|\$\s?\d+\s*(cash|firm)?\?)/i, 'Price offer or haggling'],
  [/\b(human|real person|someone|manager|owner|call me|phone me)\b/i, 'Asked for a person']
];

export function handoffFromText(text) {
  const t = String(text || '').trim();
  if (!t) return 'Sent a photo, story or attachment';
  for (const [re, why] of PATTERNS) if (re.test(t)) return why;
  return null;
}

const hoursSince = (at, now) => (now - new Date(at)) / 3600000;

/** `history` oldest first: [{ source, body, at }]. `draw` = this handle's giveaway draw status. */
export function handoffReason({ history, draw = null, now = new Date(), auto = true }) {
  const last = [...history].reverse().find((m) => m.source === 'customer');
  if (!last) return 'Nothing to answer';
  if (draw === 'selected' || draw === 'winner') return 'Giveaway winner';
  if (auto && history.some((m) => m.source === 'person' && hoursSince(m.at, now) < PERSON_QUIET_HOURS)) {
    return 'A team member is already talking to them';
  }
  return handoffFromText(last.body);
}

export function windowOpen(lastInboundAt, now = new Date()) {
  return !!lastInboundAt && hoursSince(lastInboundAt, now) < REPLY_WINDOW_HOURS;
}

const amounts = (s) => (String(s || '').match(/\$\s?\d[\d,]*(\.\d{2})?/g) || [])
  .map((a) => Number(a.replace(/[$,\s]/g, '')));

/** Why a drafted reply must not be used, or null. Prices and links must come from the facts. */
export function replyProblem(reply, facts) {
  const r = String(reply || '').trim();
  if (!r) return 'No reply could be written';
  if (Buffer.byteLength(r) > MAX_BYTES) return 'Reply too long';
  const known = new Set(amounts(facts));
  if (amounts(r).some((n) => !known.has(n))) return 'Reply quoted a price that is not on the site';
  const links = r.match(/(https?:\/\/|www\.)\S+/gi) || [];
  if (links.some((l) => !/^https:\/\/(www\.)?bargainbay\.ca([/?#]|$)/i.test(l))) return 'Reply had a link that is not ours';
  return null;
}
