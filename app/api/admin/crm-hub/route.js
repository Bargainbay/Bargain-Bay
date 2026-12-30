// The CRM screen's reads and actions. STAFF: it is the customer's sale. Who sees which leads is decided by the
// session (lib/crm-hub): an admin sees all, anyone else their own.
import { NextResponse } from 'next/server';
import { getSession, isAdmin, isStaff } from '../../../../lib/auth';
import { listCrm, person, updateLead, mergeLeads, bulk, exportCsv } from '../../../../lib/crm-hub';
import { logLeadActivity, setLeadStage, convertLead, LeadError } from '../../../../lib/leads';
import { markNotLead } from '../../../../lib/lead-capture';
import { pullLeads, pullCalls } from '../../../../lib/lead-pull';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

async function viewer() {
  const s = await getSession();
  return s && isStaff(s) ? { email: s.email, name: s.name || '', admin: isAdmin(s) } : null;
}
const deny = () => NextResponse.json({ error: 'Not authorized' }, { status: 403 });
const fail = (e) => {
  if (!(e instanceof LeadError)) console.error('crm-hub failed', e?.message || e);
  return NextResponse.json({ error: e?.message || 'That did not work.', existingId: e?.existingId || null },
    { status: e?.code === 'notfound' ? 404 : e?.code === 'denied' ? 403 : 400 });
};

export async function GET(req) {
  const v = await viewer();
  if (!v) return deny();
  const sp = new URL(req.url).searchParams;
  try {
    if (sp.get('export') === '1') {
      return new NextResponse(await exportCsv(v), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="leads.csv"' } });
    }
    if (sp.get('id')) {
      const p = await person(sp.get('id'), v);
      return p ? NextResponse.json(p) : NextResponse.json({ error: 'Lead not found.' }, { status: 404 });
    }
    return NextResponse.json(await listCrm(Object.fromEntries(sp), v));
  } catch (e) { return fail(e); }
}

export async function POST(req) {
  const v = await viewer();
  if (!v) return deny();
  const b = await req.json().catch(() => ({}));
  try {
    switch (b.action) {
      case 'log': return NextResponse.json(await logLeadActivity(b.id, b.activity || {}, v));
      case 'stage': return NextResponse.json(await setLeadStage(b.id, b.stage, { lostReason: b.lostReason }, v));
      case 'update': return NextResponse.json(await updateLead(b.id, b.lead || {}, v));
      case 'convert': return NextResponse.json(await convertLead(b.id, v));
      case 'merge': return NextResponse.json(await mergeLeads(b.keepId, b.dropId, v));
      case 'bulk': return NextResponse.json(await bulk(b.ids, b.do, b.value, v));
      case 'notlead': {
        if (!(await person(b.id, v, { units: [] }))) return NextResponse.json({ error: 'Lead not found.' }, { status: 404 });
        return NextResponse.json({ ok: await markNotLead(b.id, v.email) });
      }
      case 'pull': return NextResponse.json(await pullLeads());
      case 'calls': return NextResponse.json(await pullCalls());
      default: return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
    }
  } catch (e) { return fail(e); }
}
