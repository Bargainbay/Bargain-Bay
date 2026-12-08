// Insurance, plate and licence expiry dates by voice. The warnings come from the
// risk_expiry job (lib/manager-auto-risk.js), and only for dates recorded here.
import { query } from './db';
import { torontoToday } from './constants';
import { EXPIRY_KINDS, ensureExpirySchema, listExpiries } from './manager-auto-risk';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const T = (name, description, input_schema = S()) => ({ name, description, input_schema });
const BY = 'manager@bargainbay.ca';

export const TOOLS_M = [
  T('list_expiries', 'The insurance, plate and driver licence expiry dates you have been told. Nothing can warn about one that is not on this list. Read only.'),
  T('record_expiry', 'Record or replace when insurance, a plate sticker or a driver licence expires. Use the date HE gives; never guess one. Read back, runs after his yes.',
    S({ kind: { type: 'string', enum: Object.keys(EXPIRY_KINDS) }, subject: { type: 'string', description: 'The van (insurance, plate) or the driver (licence). For a business policy, its name.' }, expires_on: { type: 'string', description: 'YYYY-MM-DD.' } }, ['kind', 'subject', 'expires_on']))
];
export const NAMES_M = new Set(TOOLS_M.map((t) => t.name));

export function readBackM(name, i = {}) {
  if (name !== 'record_expiry') return name;
  return `record that the ${EXPIRY_KINDS[i.kind] || 'document'} for ${i.subject} expires on ${i.expires_on}`;
}

// Spoken names are matched to the van or driver on file, so one thing is not stored twice.
async function subjectFor(kind, said) {
  const sql = kind === 'licence'
    ? 'SELECT name FROM users WHERE is_driver = true AND name IS NOT NULL'
    : 'SELECT name FROM vehicles WHERE active = true';
  const names = [...new Set((await query(sql)).rows.map((r) => r.name))];
  const want = said.toLowerCase();
  const exact = names.filter((n) => n.toLowerCase() === want);
  const hits = exact.length ? exact : names.filter((n) => n.toLowerCase().includes(want));
  if (hits.length > 1) return { error: `More than one matches ${said}: ${hits.join(', ')}. Which one?` };
  return { subject: hits[0] || said };
}

export async function runToolM(name, i = {}, ctx = {}, said) {
  if (name === 'list_expiries') {
    const rows = await listExpiries();
    return {
      dates: rows.map((r) => ({ what: EXPIRY_KINDS[r.kind], for: r.subject, expires: r.expires_on, daysLeft: r.days })),
      ...(rows.length ? {} : { note: 'No dates have been entered, so no expiry warning can fire.' })
    };
  }
  if (name !== 'record_expiry') return { error: 'Unknown tool.' };
  if (!EXPIRY_KINDS[i.kind]) return { error: 'Insurance, plate or licence?' };
  const typed = String(i.subject || '').trim().slice(0, 80);
  if (!typed) return { error: 'For which van or driver?' };
  const date = String(i.expires_on || '').trim();
  const t = Date.parse(`${date}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== date) return { error: 'I need the date as year, month and day.' };
  const days = (t - Date.parse(`${torontoToday()}T12:00:00Z`)) / 86400_000;
  if (days < -366 || days > 3660) return { error: `${date} does not look right. Please check the year.` };
  const { subject, error } = await subjectFor(i.kind, typed);
  if (error) return { error };
  const line = `${EXPIRY_KINDS[i.kind]} for ${subject} expires ${date}`;
  if (ctx.dry) return { ok: true, said: `would record: ${line}` };
  await ensureExpirySchema();
  await query(
    `INSERT INTO manager_expiries (kind, subject, subject_key, expires_on, set_by) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (kind, subject_key) DO UPDATE SET subject = EXCLUDED.subject, expires_on = EXCLUDED.expires_on, set_by = EXCLUDED.set_by, set_at = now()`,
    [i.kind, subject, subject.toLowerCase().replace(/[^a-z0-9]/g, ''), date, BY]);
  if (said) await said(ctx.callId, ctx.dept, 'record_expiry', line, { kind: i.kind, subject, expiresOn: date });
  return { ok: true, said: line };
}
