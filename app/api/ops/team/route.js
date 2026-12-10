// The team board for RS Ops crew (repair, cleaning, techs). They sign in there by
// PIN and have no account here, so this authenticates with RSOPS_INTAKE_KEY and
// takes the person's NAME, recorded as "<name> (RS Ops)" like the warehouse scan.
// Floor roles get General and Warehouse; RS Ops sales/admin logins get all four, like
// office staff here. RS Ops sends the person's role from their PIN session.
import { NextResponse } from 'next/server';
import { memberFromRsops, handleTeamRequest, photoResponse, readTeamBody } from '../../../../lib/team-board';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function run(req, method, body) {
  const key = process.env.RSOPS_INTAKE_KEY;
  if (!key) return NextResponse.json({ error: 'Team board is not switched on here — set RSOPS_INTAKE_KEY.' }, { status: 503 });
  const sent = req.headers.get('x-rsops-key') || '';
  if (sent.length !== key.length || sent !== key) return NextResponse.json({ error: 'Bad or missing key' }, { status: 401 });
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const name = body?.name || params.name;
  const member = await memberFromRsops(name, body?.role || params.role);
  if (!member) return NextResponse.json({ error: 'Send the name of the person.' }, { status: 400 });
  if (method === 'GET' && params.photo) return photoResponse(member, params.photo);
  const r = await handleTeamRequest(member, { method, params, body });
  return NextResponse.json(r.json, { status: r.status });
}

export const GET = (req) => run(req, 'GET');
export const POST = async (req) => run(req, 'POST', await readTeamBody(req));
