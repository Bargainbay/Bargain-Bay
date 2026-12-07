import { NextResponse } from 'next/server';
import { audit } from '../../../../lib/audit';
import { getSession, isAdmin } from '../../../../lib/auth';
import { getBuildRules, saveBuildRules } from '../../../../lib/build-bundle';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// These rates change what the storefront charges, so ADMIN, like packages and coupons.
async function admin() {
  const s = await getSession();
  return s && isAdmin(s) ? s : null;
}
const deny = () => NextResponse.json({ error: 'Not authorized' }, { status: 403 });

export async function GET() {
  if (!(await admin())) return deny();
  return NextResponse.json({ rules: await getBuildRules() });
}

export async function POST(req) {
  const s = await admin();
  if (!s) return deny();
  let body; try { body = await req.json(); } catch { body = {}; }
  try {
    const rules = await saveBuildRules(body);
    await audit(s, {
      action: 'bundle.build_rules', entity: 'setting', entityId: 'build_bundle',
      summary: `Build-your-own package ${rules.enabled ? 'on' : 'off'}: ${rules.tiers.map((t) => `${t.pieces}=${t.pct}%`).join(', ')}, same brand +${rules.brandPct}%`,
      detail: rules
    });
    return NextResponse.json({ ok: true, rules });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not save.' }, { status: 400 });
  }
}
