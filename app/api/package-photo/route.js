// A unit's stock photo with the white border cut off, for package cards: side by
// side, the border baked into each file leaves a washer and dryer far apart.
// Takes a SKU, never a URL. Anything that can't be trimmed shows the original.
import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { getById } from '../../../lib/inventory';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req) {
  const sku = (new URL(req.url).searchParams.get('sku') || '').trim();
  const unit = sku ? await getById(sku).catch(() => null) : null;
  if (!unit?.image) return new NextResponse(null, { status: 404 });
  const source = new URL(unit.image, req.url);
  try {
    const res = await fetch(source, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const flat = await sharp(Buffer.from(await res.arrayBuffer())).flatten({ background: '#fff' }).toBuffer();
    const out = await sharp(flat)
      .trim({ background: '#fff', threshold: 15 })
      .resize(600, 600, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toBuffer();
    return new NextResponse(out, {
      headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=3600, s-maxage=86400' }
    });
  } catch (e) {
    console.error('package photo not trimmed', sku, e?.message || e);
    return NextResponse.redirect(source, 302);
  }
}
