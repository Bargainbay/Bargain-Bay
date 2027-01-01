// A photo the customer texted in, for the technician the request is assigned to.
import { NextResponse } from 'next/server';
import { get } from '@vercel/blob';
import { getSession } from '../../../../lib/auth';
import { hasDb, query } from '../../../../lib/db';
import { isDriver } from '../../../../lib/drivers';
import { jobBelongsToDriver } from '../../../../lib/driver-jobs';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req) {
  const s = await getSession();
  if (!s || !hasDb() || !(await isDriver(s))) return new NextResponse('Not authorized', { status: 403 });
  const id = Number(new URL(req.url).searchParams.get('id')) || 0;
  const { rows } = await query('SELECT job_id, pathname FROM job_photos WHERE id = $1', [id]);
  if (!rows[0] || !(await jobBelongsToDriver(rows[0].job_id, s.userId))) return new NextResponse('Not found', { status: 404 });
  const res = await get(rows[0].pathname, { access: 'private' }).catch(() => null);
  if (!res || res.statusCode !== 200 || !res.stream) return new NextResponse('Not found', { status: 404 });
  return new NextResponse(res.stream, { headers: { 'content-type': res.blob?.contentType || 'image/jpeg', 'cache-control': 'private, no-store' } });
}
