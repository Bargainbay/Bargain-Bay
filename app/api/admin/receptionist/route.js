// Admin only: the receptionist's switch (who answers), backup phone, which reps
// take leads and where the report goes; plus the numbers behind the report.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { getReceptionistConfig, saveReceptionistConfig } from '../../../../lib/receptionist-log';
import { reportData } from '../../../../lib/receptionist-ops';
import { healthCheck } from '../../../../lib/voice-inbound';
import { distanceLookupConfigured } from '../../../../lib/pickup-distance';
import { audit } from '../../../../lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function admin() {
  const s = await getSession();
  return s && isAdmin(s) ? s : null;
}

export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const [config, week, problems] = await Promise.all([getReceptionistConfig(), reportData({ days: 7 }), healthCheck()]);
  if (!distanceLookupConfigured()) problems.push('No Google server key: the receptionist cannot work out an exact delivery price.');
  return NextResponse.json({ config, week, problems });
}

export async function POST(req) {
  const s = await admin();
  if (!s) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const config = await saveReceptionistConfig(body);
  await audit(s, { action: 'receptionist.settings', entity: 'settings', entityId: 'receptionist', summary: `Receptionist set to "${config.mode}"`, detail: config });
  return NextResponse.json({ ok: true, config });
}
