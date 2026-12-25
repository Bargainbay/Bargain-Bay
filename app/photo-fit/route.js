// Trim a remote stock photo's white margin and pad it to a 1000x1000 square (see lib/photo-fit).
// Only the hosts named there are fetched. Anything that goes wrong redirects to the original, so a
// failure here can never turn a working photo into a broken one.
import sharp from 'sharp';
import { canFit } from '../../lib/photo-fit';

export const runtime = 'nodejs';

const MAX_BYTES = 15 * 1024 * 1024;

export async function GET(req) {
  const src = new URL(req.url).searchParams.get('u') || '';
  if (!canFit(src)) return new Response('Not found', { status: 404 });
  try {
    const res = await fetch(src, { redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (Number(res.headers.get('content-length') || 0) > MAX_BYTES) throw new Error('too large');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('too large');
    const flat = await sharp(buf).flatten({ background: '#fff' }).toBuffer();
    const trimmed = await sharp(flat).trim({ background: '#fff', threshold: 15 }).toBuffer();
    const inner = await sharp(trimmed).resize(980, 980, { fit: 'inside' }).toBuffer();
    const out = await sharp({ create: { width: 1000, height: 1000, channels: 3, background: '#fff' } })
      .composite([{ input: inner, gravity: 'centre' }]).jpeg({ quality: 86 }).toBuffer();
    return new Response(out, {
      headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400, s-maxage=31536000' }
    });
  } catch (e) {
    console.error('photo-fit failed', src, e?.message || e);
    return new Response(null, { status: 302, headers: { location: src, 'cache-control': 'public, max-age=300' } });
  }
}
