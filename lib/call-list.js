// "Ring your customers": each driver's open stops for a day, who to ring and the
// time on file. Shared by the Manager's command and the morning job.
import { query } from './db';
import { formatPhone, phoneKey } from './constants';

const clock = (t) => {
  if (!t) return '';
  const [h, m] = String(t).split(':').map(Number);
  return `${h % 12 || 12}:${String(m || 0).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`;
};
const when = (s) => (s.window_start ? `${clock(s.window_start)}-${clock(s.window_end)}` : 'no time set');

/** [{ id, name, email, phone, stops }] - drivers with open stops on `date`. The run owner rings, not the rider. */
export async function driverRuns(date, { driverId = null } = {}) {
  const { ensureJobSchema } = await import('./jobs');
  await ensureJobSchema();
  const { rows } = await query(
    `SELECT u.id AS driver_id, u.name AS driver, u.email AS driver_email, u.phone AS driver_phone,
            j.job_number, j.customer_name, j.phone, j.city, j.window_start, j.window_end
       FROM jobs j JOIN users u ON u.id = j.driver_id
      WHERE j.job_date = $1::date AND j.status NOT IN ('done','failed','cancelled')
        AND ($2::bigint IS NULL OR u.id = $2 OR j.driver2_id = $2)
      ORDER BY u.id, j.seq NULLS LAST, j.window_start NULLS LAST, j.id`, [date, driverId]);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.driver_id)) by.set(r.driver_id, { id: r.driver_id, name: r.driver, email: r.driver_email, phone: r.driver_phone, stops: [] });
    by.get(r.driver_id).stops.push(r);
  }
  return [...by.values()];
}

export function callListText(run, day = 'today') {
  const lines = run.stops.map((s, i) => {
    const num = phoneKey(s.phone) ? formatPhone(s.phone) : 'no number, ask the office';
    return `${i + 1}. ${s.customer_name || s.job_number}${s.city ? `, ${s.city}` : ''}: ${num} (${when(s)})`;
  });
  return `Please call each customer ${day} and give them your delivery time:\n${lines.join('\n')}\nReply here with any new time.`.slice(0, 1400);
}
