// The spoken PIN. Caller ID and a text's sender can both be faked, so anything
// that moves money or changes a price also needs a PIN the owner chose.
//
// He sets it on the Manager page; only a salted hash is kept. The words he speaks
// are checked and BLANKED here, before they reach the model or the transcript.
// With no PIN set nothing changes: the read-back and later yes still apply.
import crypto from 'crypto';
import { getSettingStrict, setSetting } from './settings';

const KEY = 'manager_pin';
const FAILS = 'manager_pin_fails';
export const PIN_OK_MINUTES = 10;
export const PIN_MAX_FAILS = 5;
export const PIN_LOCK_MINUTES = 60;

const MONEY = new Set(['set_list_price', 'set_reseller_price', 'back_to_tracker_price', 'set_stop_charge', 'set_stop_pay',
  'mark_invoice_paid', 'record_payment', 'match_flagged_payment', 'edit_tracker_price_cell', 'set_tracker_status',
  'void_invoice', 'refund_invoice', 'apply_discount', 'issue_store_credit', 'apply_store_credit', 'convert_quote',
  'set_coupon_active', 'decide_reseller', 'confirm_door_money', 'reject_door_money', 'approve_fill_requests',
  'reject_fill_requests', 'mark_supplier_bill_paid', 'record_affiliate_payout']);
export function needsPin(name, input = {}) {
  if (name === 'resolve_invoice') return input.outcome === 'paid';
  return MONEY.has(name);
}

const WORDS = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
// Runs of digits in what was heard ("one two three four", "12 34", "double five one two").
export function digitRuns(text) {
  const runs = []; let run = null; let times = 1;
  const re = /[A-Za-z]+|\d+/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const w = m[0].toLowerCase();
    if (w === 'double' || w === 'triple') { times = w === 'double' ? 2 : 3; if (run) run.end = re.lastIndex; else run = { digits: '', start: m.index, end: re.lastIndex }; continue; }
    const d = /^\d+$/.test(w) ? w : WORDS[w];
    if (d === undefined) { if (run?.digits) runs.push(run); run = null; times = 1; continue; }
    if (!run) run = { digits: '', start: m.index, end: re.lastIndex };
    run.digits += d.length === 1 ? d.repeat(times) : d;
    run.end = re.lastIndex; times = 1;
  }
  if (run?.digits) runs.push(run);
  return runs;
}
// Is this utterance nothing but an attempt at the PIN?
const FILLER = /\b(yes|yeah|ok|okay|sure|pin|code|my|is|it|its|the|s|go|ahead|do|please)\b/gi;
export function looksLikeAttempt(text, run) {
  if (/\bpin\b/i.test(text)) return true;
  const rest = (text.slice(0, run.start) + text.slice(run.end)).replace(FILLER, '').replace(/[^a-z0-9]/gi, '');
  return !rest;
}

const hashOf = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');

// Unreadable settings must not read as "no PIN": these throw, and the caller refuses.
const stored = () => getSettingStrict(KEY, null);
export async function pinIsSet() { return !!(await stored())?.hash; }

export async function setPin(pin) {
  const p = String(pin || '').trim();
  if (!/^\d{4,8}$/.test(p)) throw new Error('The PIN is 4 to 8 numbers.');
  if (/^(\d)\1+$/.test(p) || '0123456789'.includes(p)) throw new Error('Pick a PIN that is harder to guess.');
  const salt = crypto.randomBytes(16).toString('hex');
  await setSetting(KEY, { salt, hash: hashOf(p, salt), length: p.length });
  await setSetting(FAILS, { count: 0, until: null });
}

/**
 * Look for the PIN in what was just said or texted.
 * Returns { text, result } — result: null | 'ok' | 'wrong' | 'locked'.
 */
export async function takePin(text, { wanted = false, now = Date.now() } = {}) {
  const s = await stored();
  const said = String(text || '');
  if (!s?.hash || (!wanted && !/\bpin\b/i.test(said))) return { text: said, result: null };
  const run = digitRuns(said).find((r) => r.digits.length === s.length);
  if (!run) return { text: said, result: null };
  const blank = (tag) => `${said.slice(0, run.start)}${tag}${said.slice(run.end)}`;
  const fails = (await getSettingStrict(FAILS, null)) || { count: 0, until: null };
  if (fails.until && Date.parse(fails.until) > now) return { text: blank('[PIN locked]'), result: 'locked' };
  const good = crypto.timingSafeEqual(Buffer.from(hashOf(run.digits, s.salt), 'hex'), Buffer.from(s.hash, 'hex'));
  if (good) {
    if (fails.count) await setSetting(FAILS, { count: 0, until: null });
    return { text: blank('[PIN accepted]'), result: 'ok' };
  }
  if (!looksLikeAttempt(said, run)) return { text: said, result: null };
  const count = (fails.until ? 0 : fails.count) + 1;
  const locked = count >= PIN_MAX_FAILS;
  await setSetting(FAILS, { count: locked ? 0 : count, until: locked ? new Date(now + PIN_LOCK_MINUTES * 60_000).toISOString() : null });
  return { text: blank(locked ? '[PIN locked]' : '[wrong PIN]'), result: locked ? 'locked' : 'wrong' };
}

export const pinFresh = (at, now = Date.now()) => !!at && now - new Date(at).getTime() < PIN_OK_MINUTES * 60_000;
