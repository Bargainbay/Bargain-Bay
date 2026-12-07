// The Manager's ten habits (lib/elite.js). WHEN each may run is TOOL_TIER in
// lib/manager-policy.js: all are reads or records, done at once.
import { logAction } from './manager-actions';
import { scorecard, setScore, cashForecast, unitFlow, agingPlan, waitingLeads, unexplainedFailures, recordCause, pulseSummary, oneOnOne, logDecision, decisions, closeDecision, startTest, currentTest, finishTest } from './elite';
import { SCORE_METRICS } from './elite-rules';

const S = (props = {}, required = []) => ({ type: 'object', properties: props, required });
const str = (d) => ({ type: 'string', description: d });
const numb = (d) => ({ type: 'number', description: d });
const T = (name, description, input_schema = S()) => ({ name, description, input_schema });
const metric = { type: 'string', enum: SCORE_METRICS.map((m) => m.key) };

export const TOOLS_D = [
  T('scorecard', 'The weekly scorecard: each key number for the last 7 days against his target or the usual week, with owner and colour. Read only.'),
  T('set_scorecard', 'Set the target and/or owner of one scorecard number, when HE says. Done at once.', S({ metric, target: numb('Weekly target.'), owner: str('Who owns it.') }, ['metric'])),
  T('cash_forecast', 'Cash for the next 13 weeks from the bank balance and what the bank has actually done, with a slow case and the first week short. Read only.'),
  T('unit_flow', 'Appliances from arrival to delivery: the stages, today’s bottleneck, weeks of stock and orders waiting. Read only.'),
  T('aging_plan', 'Units old enough to earn a markdown on the age ladder, with a suggested price. Proposes only; use set_list_price after his yes. Read only.'),
  T('waiting_leads', 'Leads from the last 24 hours nobody has answered, oldest first. Read only.'),
  T('unexplained_failures', 'Failed deliveries and refunds with no cause recorded yet, and causes that keep repeating. Read only.'),
  T('record_cause', 'Record why one failure happened and the fix; with a person named, the fix becomes their task. Done at once.', S({ kind: { type: 'string', enum: ['stop', 'refund'] }, ref: numb('ref from unexplained_failures.'), cause: str('The real cause.'), fix: str('What changes so it does not repeat.'), who: str('Who does the fix.') }, ['kind', 'ref', 'cause'])),
  T('customer_ratings', 'Delivery ratings customers texted back: average and the unhappy ones. Read only.'),
  T('one_on_one', 'One person’s week for a one-on-one: hours, output, targets, open promises. Read only.', S({ who: str('Name. Empty lists people.') })),
  T('log_decision', 'Write down a decision HE made, what he expects it to do, and when to check. Use whenever he decides something that matters. Done at once.', S({ decision: str(''), expect: str('What should happen.'), check_in_days: numb('Default 30.') }, ['decision'])),
  T('decisions', 'Open decisions, and which are due to be checked. Read only.', S({ due_only: { type: 'boolean' } })),
  T('close_decision', 'Record whether a decision worked, in his words. Done at once.', S({ id: numb(''), worked: { type: 'string', enum: ['yes', 'no', 'dropped'] }, note: str('') }, ['id', 'worked'])),
  T('start_test', 'Start the one test running at a time (a price, an ad, a script) and the number it should move. Only when he agrees. It changes nothing by itself. Done at once.', S({ title: str('What we are trying.'), metric, days: numb('Default 7.') }, ['title', 'metric'])),
  T('current_test', 'The running test and how its number compares with before; or the last results. Read only.'),
  T('finish_test', 'Keep or kill the running test, on his word. Done at once.', S({ verdict: { type: 'string', enum: ['keep', 'kill'] }, note: str('') }, ['verdict']))
];
export const TOOL_D_NAMES = new Set(TOOLS_D.map((t) => t.name));

export async function runToolD(name, i = {}, { dept = 'gm', caller = 'Owner' } = {}) {
  const said = async (r, summary) => { if (r?.ok) { r.said = summary(r); await logAction({ kind: 'habit', summary: r.said, detail: { dept }, via: 'voice' }); } return r; };
  switch (name) {
    case 'scorecard': return scorecard();
    case 'set_scorecard': return said(await setScore(i), (r) => `${r.metric}: target ${r.target ?? 'not set'}, owner ${r.owner || 'nobody yet'}`);
    case 'cash_forecast': { const r = await cashForecast(); if (r.rows) r.rows = r.rows.filter((x) => [1, 2, 4, 8, 13].includes(x.week)); return r; }
    case 'unit_flow': return unitFlow();
    case 'aging_plan': return agingPlan({ limit: 8 });
    case 'waiting_leads': return { leads: (await waitingLeads()).slice(0, 12).map((l) => ({ id: l.id, who: l.contact_name || l.company, side: l.side, owner: l.owner_email, minutes: l.minutes })) };
    case 'unexplained_failures': { const r = await unexplainedFailures(); return { ...r, waiting: r.waiting.slice(0, 8), total: r.waiting.length }; }
    case 'record_cause': return said(await recordCause({ ...i, by: caller }), (r) => `the cause is recorded${r.task?.ok ? ` and the fix is with ${r.task.person}` : ''}`);
    case 'customer_ratings': return pulseSummary();
    case 'one_on_one': return oneOnOne(i);
    case 'log_decision': return said(await logDecision({ ...i, checkInDays: i.check_in_days, by: caller }), (r) => `decision ${r.id} is written down, to check on ${r.check_on}`);
    case 'decisions': return { decisions: await decisions({ dueOnly: !!i.due_only }) };
    case 'close_decision': return said(await closeDecision(i.id, i), (r) => `decision ${r.id} is marked ${r.status.replace('_', ' ')}`);
    case 'start_test': return said(await startTest(i), (r) => `the test is running until ${r.ends_on}`);
    case 'current_test': return currentTest();
    case 'finish_test': return said(await finishTest(i), (r) => `${r.title}: ${r.verdict}`);
    default: return { error: 'Unknown tool.' };
  }
}
