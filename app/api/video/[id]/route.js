import { NextResponse } from 'next/server';
import { get } from '@vercel/blob';
import { videoFile } from '../../../../lib/unit-videos';
import { boundedRange } from '../../../../lib/video-rules';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Public player for a unit's video, out of the private store. Byte ranges are
// REQUIRED: an iPhone will not play a video from a server that ignores them, and
// nobody could skip to the back of the appliance without them.
export async function GET(req, { params }) {
  const { id } = await params;
  const file = await videoFile(id);
  if (!file) return new NextResponse('Not found', { status: 404 });
  const range = boundedRange(req.headers.get('range'));
  try {
    const res = await get(file.path, { access: 'private', ...(range ? { headers: { range } } : {}) });
    if (!res?.stream) return new NextResponse('Not found', { status: 404 });
    const contentRange = res.headers.get('content-range');
    const length = res.headers.get('content-length');
    // A .mov holding H.264 plays everywhere when it is called mp4; "quicktime" is refused by some browsers.
    const type = file.content_type === 'video/webm' ? 'video/webm' : 'video/mp4';
    return new Response(res.stream, {
      status: contentRange ? 206 : 200,
      headers: {
        'Content-Type': type,
        'Accept-Ranges': 'bytes',
        ...(contentRange ? { 'Content-Range': contentRange } : {}),
        ...(length ? { 'Content-Length': length } : {}),
        // `private`: the shared CDN kept a DELETED video playing for up to an hour under `public`.
        'Cache-Control': 'private, max-age=600'
      }
    });
  } catch (e) {
    if (/416/.test(e?.message || '')) return new NextResponse(null, { status: 416 });
    console.error('video proxy failed', id, e?.message || e);
    return new NextResponse('Not found', { status: 404 });
  }
}
