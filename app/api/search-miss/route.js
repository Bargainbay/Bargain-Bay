import { NextResponse } from 'next/server';
import { recordEmptySearch } from '../../../lib/manager-third-web';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  await recordEmptySearch(body?.q);
  return NextResponse.json({ ok: true });
}
