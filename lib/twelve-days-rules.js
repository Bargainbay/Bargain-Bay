// The 12 Days of Giveaways rules, as arithmetic. No imports: the admin screen and
// the server use the same test of "who is in today's draw". The wording the public
// sees is app/giveaway/TwelveDays.jsx; keep the two in step.
export const ENTRY_OPENS = '2026-12-04';
export const FIRST_DRAW = '2026-12-13';
export const LAST_DRAW = '2026-12-24';

export const REQUIRED = [
  ['followed_on', 'Follows @bargainbayinc on Instagram'],
  ['shared_on', 'Shared the 12 Days reel to their Story and tagged us'],
  ['tagged_on', 'Tagged 3 different real friends in the reel comments']
];
export const BONUS = [
  ['fb_on', 'Bonus +1: follows the Facebook page (screenshot sent by DM)'],
  ['yt_on', 'Bonus +1: subscribes on YouTube (screenshot sent by DM)']
];
export const RULE_FIELDS = [...REQUIRED, ...BONUS].map(([k]) => k);

export const OTHER_CHECKS = [
  'Ontario resident, 18 or older',
  'Not an employee of Bargain Bay / RS Solutions or in their household',
  'One prize per person',
  'Must reply within 48 hours and answer the skill-testing question'
];

export const DRAW_DATES = Array.from({ length: 12 }, (_, i) => `2026-12-${13 + i}`);

export function normHandle(v) {
  const h = String(v || '').trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/^@/, '').replace(/[/?].*$/, '').toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(h) ? h : null;
}

const by = (d, day) => !!d && d <= day;

/** A buyer is entered by NAME (no Instagram account), noted 'bought:YYYY-MM-DD'. One entry. */
export const boughtOn = (e) => /^bought:(\d{4}-\d{2}-\d{2})/.exec(e?.note || '')?.[1] || null;

/** Dates are 'YYYY-MM-DD' strings. */
export function qualified(e, day) { return boughtOn(e) ? by(boughtOn(e), day) : REQUIRED.every(([k]) => by(e[k], day)); }
export function ticketsOn(e, day) { if (boughtOn(e)) return qualified(e, day) ? 1 : 0; return qualified(e, day) ? 1 + BONUS.filter(([k]) => by(e[k], day)).length : 0; }
export function missing(e) { return boughtOn(e) ? [] : REQUIRED.filter(([k]) => !e[k]).map(([k]) => ({ followed_on: 'follow', shared_on: 'story', tagged_on: 'tags' }[k])); }

/** What a winner's reply says about the skill question and whether they are eligible. Pure.
 *  It only reads; a person still decides. `answered` = the right number appears in the reply. */
export function readReply(text, expected) {
  const t = String(text || '').toLowerCase();
  const nums = (t.match(/\d+/g) || []).map(Number);
  return {
    answered: nums.includes(Number(expected)),
    ontario: /ontario/.test(t),
    adult: /\b(18\+?|19|older|adult|of age|over 18)\b/.test(t)
  };
}

export const ANSWER_HOURS = 48;
