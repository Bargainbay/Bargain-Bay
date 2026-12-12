// The receptionist's own log (calls, unanswered questions, once-only claims) and
// its settings. Small on purpose: everything here soft-fails, a phone call must
// never drop because a log write did.
import { hasDb, query } from './db';
import { getSetting, setSetting } from './settings';
import { phoneKey } from './constants';

export const CONFIG_KEY = 'receptionist';
export const MODES = ['ai', 'after_hours', 'overflow', 'off'];
const MAIN_LINE = '+16479437714';

export function normalizeConfig(c = {}) {
  const key = phoneKey(String(c.backupNumber || '')) || '';
  // Never ring the receptionist itself.
  const own = phoneKey(process.env.RECEPTIONIST_TEST_NUMBER || '+12892128458');
  const backupNumber = key && key !== own ? key : '';
  const reps = [...new Set([].concat(c.reps || []).flatMap((r) => String(r).split(',')).map((r) => r.trim().toLowerCase()).filter((r) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r)))].slice(0, 10);
  // The main line (RingCentral) forwards to the receptionist, so it is only the
  // backup for when the AI is down. Ringing it first would go round in a circle.
  const mode = MODES.includes(c.mode) && (c.mode === 'ai' || (backupNumber && backupNumber !== MAIN_LINE)) ? c.mode : 'ai';
  const reportTo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(c.reportTo || '').trim()) ? String(c.reportTo).trim().toLowerCase() : '';
  return { mode, backupNumber, reps, reportTo };
}

export async function getReceptionistConfig() {
  try { return normalizeConfig((await getSetting(CONFIG_KEY, null)) || {}); } catch { return normalizeConfig({}); }
}
export async function saveReceptionistConfig(input) {
  const cfg = normalizeConfig(input);
  await setSetting(CONFIG_KEY, cfg);
  return cfg;
}

export async function logEvent(kind, { phone = '', detail = '', ref = null } = {}) {
  if (!hasDb()) return false;
  try {
    const { rows } = await query(
      'INSERT INTO receptionist_events (kind, ref, phone_key, detail) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id',
      [kind, ref, phoneKey(phone || '') || null, String(detail || '').slice(0, 500)]);
    return rows.length > 0;
  } catch (e) { console.error('receptionist log failed', e.message); return false; }
}
export const claim = (kind, ref) => logEvent(kind, { ref: String(ref) });

export async function countRecent(kind, phone, hours = 24) {
  const key = phoneKey(phone || '');
  if (!hasDb() || !key) return 0;
  try {
    const { rows } = await query(
      `SELECT count(*)::int AS n FROM receptionist_events WHERE kind=$1 AND phone_key=$2 AND at > now() - ($3 || ' hours')::interval`,
      [kind, key, String(hours)]);
    return rows[0].n;
  } catch { return 0; }
}
