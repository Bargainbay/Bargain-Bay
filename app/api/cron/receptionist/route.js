import { NextResponse } from 'next/server';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';
import { chaseUncalled, sendReports } from '../../../../lib/receptionist-ops';
import { rxCronTick, rxReportSections } from '../../../../lib/rx-registry';
import { flowReportSections } from '../../../../lib/flow-registry';
import { isProduction } from '../../../../lib/environment';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

// Every ten minutes: chase a phone lead nobody has called; at 8pm, send the report.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  if (!isProduction()) return NextResponse.json({ ok: true, skipped: 'not production' });
  const one = (fn) => fn().catch((e) => ({ error: e?.message || 'failed' }));
  const chase = await one(chaseUncalled);
  const report = await one(() => sendReports({ sections: async (o) => [...await rxReportSections(o), ...await flowReportSections(o)] }));
  const skills = await one(rxCronTick);
  const failed = !!(chase.error || report.error || skills.error);
  return NextResponse.json({ ok: !failed, chase, report, skills }, { status: failed ? 500 : 200 });
}

const beat = withHeartbeat('receptionist', run);
export const GET = beat;
export const POST = beat;
