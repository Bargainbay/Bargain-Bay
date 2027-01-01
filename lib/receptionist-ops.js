// What the receptionist is watched by: a lead nobody has called, a daily report,
// and a check that the line is still wired up. Run by /api/cron/receptionist.
import { hasDb, query } from './db';
import { sendSms } from './sms';
import { sendEmail, esc } from './email';
import { SERVICE_EMAIL, SALES_EMAIL, formatPhone } from './constants';
import { staffNumbers, smsWindowOpen, postToTeam, clean } from './receptionist';
import { claim, getReceptionistConfig } from './receptionist-log';
import { PROMPT_TITLE } from './lead-brief';
import { healthCheck, RECEPTIONIST_AGENT_ID } from './voice-inbound';

const hourOf = (now) => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(now));
const dayOf = (now) => now.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const rowsOf = async (sql, params) => (await query(sql, params).catch((e) => { console.error('receptionist report', e.message); return { rows: [] }; })).rows;

/** A phone lead still open an hour later: the team is told once, in staffed hours. */
export async function chaseUncalled({ now = new Date() } = {}) {
  if (!hasDb() || hourOf(now) < 10 || hourOf(now) >= 20) return { chased: 0 };
  const rows = await rowsOf(
    `SELECT t.id, t.title, c.name, c.phone FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.created_by = 'phone receptionist' AND t.done_at IS NULL
        AND t.created_at < $1::timestamptz - interval '60 minutes' AND t.created_at > $1::timestamptz - interval '24 hours'
        AND t.title !~ $2
      ORDER BY t.id LIMIT 10`, [now.toISOString(), PROMPT_TITLE]);
  const late = [];
  for (const r of rows) if (await claim('uncalled', r.id)) late.push(r);
  if (!late.length) return { chased: 0 };
  const list = late.map((r) => `${r.name || 'Caller'} ${r.phone ? formatPhone(r.phone) : ''}`).join(', ');
  const body = clean(`Bargain Bay: ${late.length} phone lead${late.length === 1 ? '' : 's'} waiting over an hour: ${list}. Call and mark done on My Day.`, 420);
  if (smsWindowOpen(now)) for (const to of staffNumbers('sales')) await sendSms({ to, body }).catch(() => {});
  await postToTeam({ kind: 'sales', handoff: true, title: 'Phone leads not called yet', lines: late.map((r) => `${r.name || 'Caller'} - ${r.phone ? formatPhone(r.phone) : 'no number'}`) });
  return { chased: late.length };
}

export async function reportData({ now = new Date(), days = 1 } = {}) {
  const since = new Date(now.getTime() - days * 86400000).toISOString();
  const [calls, tasks, gaps, open, won] = await Promise.all([
    rowsOf(`SELECT count(*)::int AS n, count(DISTINCT phone_key)::int AS people FROM receptionist_events WHERE kind='call' AND at > $1`, [since]),
    rowsOf(`SELECT title, done_at FROM customer_tasks WHERE created_by='phone receptionist' AND created_at > $1`, [since]),
    rowsOf(`SELECT detail FROM receptionist_events WHERE kind='gap' AND at > $1 ORDER BY at DESC LIMIT 25`, [since]),
    rowsOf(`SELECT count(*)::int AS n FROM customer_tasks WHERE created_by='phone receptionist' AND done_at IS NULL`, []),
    // Sales to somebody who phoned in the month before they bought.
    rowsOf(`SELECT o.order_number, o.total::float8 AS total FROM orders o
             WHERE o.created_at > $1 AND o.status NOT IN ('cancelled','refunded','pending_payment')
               AND EXISTS (SELECT 1 FROM receptionist_events e WHERE e.kind='call' AND e.phone_key IS NOT NULL
                   AND right(regexp_replace(e.phone_key, '\\D', '', 'g'), 10) = right(regexp_replace(coalesce(o.phone,''), '\\D', '', 'g'), 10)
                   AND e.at < o.created_at AND e.at > o.created_at - interval '30 days')`, [since])
  ]);
  const has = (re) => tasks.filter((t) => re.test(t.title)).length;
  return {
    days, calls: calls[0]?.n || 0, people: calls[0]?.people || 0,
    leads: has(/phone lead/), delivery: has(/delivery/i), cases: has(/Case \(/), visits: has(/^Showroom visit/), holds: has(/^Hold request/),
    waiting: open[0]?.n || 0, gaps: gaps.map((g) => g.detail),
    sales: won.length, salesTotal: won.reduce((t, o) => t + (Number(o.total) || 0), 0)
  };
}

async function failedCalls(since) {
  try {
    const res = await fetch(`https://api.elevenlabs.io/v1/convai/conversations?agent_id=${RECEPTIONIST_AGENT_ID()}&page_size=100&call_start_after_unix=${Math.floor(since / 1000)}`,
      { headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY || '' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return [];
    return ((await res.json()).conversations || []).filter((c) => c.call_successful === 'failure' || c.status === 'failed')
      .slice(0, 15).map((c) => `${c.call_summary_title || 'Call'} (${c.call_duration_secs || 0}s)`);
  } catch { return []; }
}

export function reportHtml(d, extra = []) {
  const line = (k, v) => `<tr><td style="padding:2px 14px 2px 0">${k}</td><td><b>${esc(String(v))}</b></td></tr>`;
  const list = (title, items) => (items.length ? `<p><b>${title}</b></p><ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '');
  return `<table>${line('Calls', `${d.calls} (${d.people} people)`)}${line('Sales leads', d.leads)}${line('Delivery requests', d.delivery)}${line('Service cases', d.cases)}${line('Visits booked', d.visits)}${line('Hold requests', d.holds)}${line('Still waiting for a call back', d.waiting)}${line('Sales to recent callers', d.sales ? `${d.sales}, $${d.salesTotal.toFixed(2)}` : 'none yet')}</table>${list('Questions it could not answer', d.gaps)}${extra.map(([t, i]) => list(t, i)).join('')}`;
}

/** 8pm: today's report. Sundays add the week and the calls that went badly. */
export async function sendReports({ now = new Date(), email = sendEmail, sections = async () => [] } = {}) {
  if (!hasDb() || hourOf(now) < 20) return { sent: [] };
  const to = (await getReceptionistConfig()).reportTo || SERVICE_EMAIL || SALES_EMAIL;
  const sent = [];
  if (await claim('report', dayOf(now))) {
    const problems = await healthCheck();
    const d = await reportData({ now });
    await email({ to, subject: `${problems.length ? 'ACTION NEEDED - ' : ''}Receptionist today: ${d.calls} calls, ${d.leads} leads`, html: reportHtml(d, [['Problems with the phone line', problems], ...await sections({ now, days: 1 })]) });
    sent.push('daily');
  }
  if (new Date(`${dayOf(now)}T12:00:00Z`).getUTCDay() === 0 && await claim('weekly', dayOf(now))) {
    const d = await reportData({ now, days: 7 });
    await email({ to, subject: `Receptionist weekly review: ${d.calls} calls, ${d.leads} leads`, html: reportHtml(d, [['Calls marked unsuccessful: listen to these', await failedCalls(now.getTime() - 7 * 86400000)], ...await sections({ now, days: 7 })]) });
    sent.push('weekly');
  }
  return { sent };
}
