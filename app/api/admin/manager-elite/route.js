import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { scorecard, cashForecast, unitFlow, agingPlan, waitingLeads, unexplainedFailures, pulseSummary, decisions, currentTest, eliteConfig, saveEliteConfig, setScore, logDecision, closeDecision, recordCause, startTest, finishTest } from '../../../../lib/elite';
import { rehearse, rehearsalReport, setRehearsalCap, peekTool, tryTool } from '../../../../lib/manager-rehearse';
import { addSheet } from '../../../../lib/manager-five';
import { saveMarketingSnapshot } from '../../../../lib/manager-marketing';
import { overdueLook, handOffOverdue } from '../../../../lib/overdue-handoff';
import { audit } from '../../../../lib/audit';
import { realtimeStatus, setupRealtime, setRealtimeOn, realtimeCheck, tuneRealtime } from '../../../../lib/realtime';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function admin() { const s = await getSession(); return s && isAdmin(s) ? s : null; }
const denied = () => NextResponse.json({ error: 'Not authorized' }, { status: 403 });

export async function GET() {
  if (!(await admin())) return denied();
  // Each part fails alone, and says so.
  const part = (fn) => fn().catch((e) => ({ error: e?.message || 'could not be read' }));
  const [score, cash, flow, aging, leads, failures, pulse, open, test, config, realtime] = await Promise.all([
    part(scorecard), part(cashForecast), part(unitFlow), part(() => agingPlan({ limit: 10 })), part(async () => ({ list: await waitingLeads() })),
    part(unexplainedFailures), part(pulseSummary), part(async () => ({ list: await decisions() })), part(currentTest), part(eliteConfig), part(realtimeStatus)
  ]);
  return NextResponse.json({ score, cash, flow, aging, leads, failures, pulse, decisions: open, test, config, realtime });
}

export async function POST(req) {
  const s = await admin();
  if (!s) return denied();
  let b = {};
  try { b = await req.json(); } catch { /* empty */ }
  const by = s.name || s.email;
  const actions = {
    config: async () => ({ ok: true, ...(await saveEliteConfig(b)) }),
    score: () => setScore(b),
    decide: () => logDecision({ ...b, by }),
    close_decision: () => closeDecision(b.id, b),
    cause: () => recordCause({ ...b, by }),
    start_test: () => startTest(b),
    finish_test: () => finishTest(b),
    realtime_setup: () => setupRealtime(),
    realtime_tune: () => tuneRealtime(),
    realtime_check: () => realtimeCheck(),
    rehearsal_cap: () => setRehearsalCap(b.usd),
    rehearse: () => rehearse(b.scenario),
    marketing_snapshot: () => saveMarketingSnapshot({ text: b.text, covers: b.covers, by: by }),
    invoice_sheet: () => addSheet({ sheet: b.sheet, client: b.client, sheetDate: b.date, lines: b.lines }),
    peek: () => peekTool(b.tool, b.input || {}),
    try_command: () => tryTool(String(b.tool || ''), b.input || {}),
    rehearsals: () => rehearsalReport({ id: b.id, limit: b.limit }),
    realtime_on: () => setRealtimeOn(b.on === true),
    overdue_look: () => overdueLook(),
    overdue_handoff: () => handOffOverdue()
  };
  if (!actions[b.action]) return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  try {
    const r = await actions[b.action]();
    if (r.error) return NextResponse.json(r, { status: 400 });
    await audit(s, { action: `manager.elite.${b.action}`, entity: 'manager', entityId: String(b.id || b.ref || b.metric || ''), summary: `Manager page: ${b.action}`, detail: b });
    return NextResponse.json(r);
  } catch (e) { return NextResponse.json({ error: e?.message || 'Failed.' }, { status: 500 }); }
}
