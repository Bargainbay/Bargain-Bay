// What the team has already done by phone. RingCentral's call log is read every
// few minutes, so a "call them" follow-up closes once somebody has, and nobody
// is chased for a call that was already made. Calls from personal phones are not
// in that log.
import { hasDb, query } from './db';
import { phoneKey } from './constants';
import { ringCentralKeys, callLog } from './ringcentral';
import { logActivity, completeTask } from './crm';
import { claim } from './receptionist-log';

export const TEAM_CALL = 'ringcentral';
const SPOKE_SECS = 60; // shorter is as likely to be voicemail
const ASKS_FOR_A_CALL = /call back|call them|ring them|^(urgent )?reschedule delivery/i; // a reschedule is settled on that call
const KEEP_OPEN = /^(urgent )?booked call back/i; // they asked for a set time

export async function sweepTeamCalls({ now = new Date(), log = callLog, ready = ringCentralKeys, force = false } = {}) {
  if (!hasDb() || !ready()) return { skipped: true };
  if (!force && !await claim('team_calls', Math.floor(now.getTime() / 300000))) return { skipped: true };
  const since = new Date(now.getTime() - 7 * 86400000);
  const { rows: tasks } = await query(
    `SELECT t.id, t.title, t.note, t.created_at, t.customer_id, c.phone_key, c.phone
       FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.done_at IS NULL AND t.created_at > $1::timestamptz - interval '30 days'`, [now.toISOString()]);
  const wanted = tasks.filter((t) => ASKS_FOR_A_CALL.test(`${t.title} ${t.note || ''}`) && (t.phone_key || phoneKey(t.phone || '')));
  if (!wanted.length && !force) return { logged: 0, closed: 0 };
  const calls = (await log(since)).filter((c) => c.direction === 'Outbound' && c.to?.phoneNumber && c.startTime);
  let logged = 0, closed = 0;
  for (const t of wanted) {
    const key = t.phone_key || phoneKey(t.phone);
    for (const c of calls) {
      if (phoneKey(c.to.phoneNumber) !== key || new Date(c.startTime) < new Date(t.created_at)) continue;
      const who = c.from?.name || 'The team';
      const spoke = Number(c.duration) >= SPOKE_SECS && /connected|accepted/i.test(c.result || '');
      if (await claim('team_call', `${c.id}:${t.customer_id}`)) {
        await logActivity({
          customerId: t.customer_id, kind: 'call', byEmail: TEAM_CALL, byName: who, at: c.startTime,
          body: spoke ? `Called them from RingCentral, ${Math.ceil(c.duration / 60)} min.` : `Tried calling them from RingCentral (${c.result || 'no answer'}).`
        });
        logged++;
      }
      if (spoke && !KEEP_OPEN.test(t.title)) {
        const r = await completeTask(t.id, { by: who, outcome: 'called (seen in RingCentral)' });
        if (r.ok) closed++;
        break;
      }
    }
  }
  return { logged, closed, waiting: wanted.length, teamCalls: calls.length };
}
