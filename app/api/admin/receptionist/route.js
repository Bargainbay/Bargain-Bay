// Admin only: the receptionist's switch (who answers), backup phone, which reps
// take leads and where the report goes; plus the numbers behind the report.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { getReceptionistConfig, saveReceptionistConfig } from '../../../../lib/receptionist-log';
import { reportData } from '../../../../lib/receptionist-ops';
import { getNotices, saveNotices } from '../../../../lib/rx-ops';
import { getSetting, setSetting } from '../../../../lib/settings';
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
  const [config, week, problems, notices, visit] = await Promise.all([getReceptionistConfig(), reportData({ days: 7 }), healthCheck(), getNotices(), getSetting('receptionist_visit_info', null)]);
  if (!distanceLookupConfigured()) problems.push('No Google server key: the receptionist cannot work out an exact delivery price.');
  return NextResponse.json({ config, week, problems, notices, visit: visit || { door: '', parking: '' } });
}

export async function POST(req) {
  const s = await admin();
  if (!s) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  // The second form on the page: what the receptionist should say today.
  if (body.notices || body.visit) {
    const notices = await saveNotices(body.notices || {});
    const visit = { door: String(body.visit?.door || '').trim().slice(0, 160), parking: String(body.visit?.parking || '').trim().slice(0, 160) };
    await setSetting('receptionist_visit_info', visit);
    await audit(s, { action: 'receptionist.notices', entity: 'settings', entityId: 'receptionist_notices', summary: 'Receptionist announcements saved', detail: { notices, visit } });
    return NextResponse.json({ ok: true, notices, visit });
  }
  const config = await saveReceptionistConfig(body);
  await audit(s, { action: 'receptionist.settings', entity: 'settings', entityId: 'receptionist', summary: `Receptionist set to "${config.mode}"`, detail: config });
  return NextResponse.json({ ok: true, config });
}
