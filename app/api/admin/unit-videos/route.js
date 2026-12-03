// The video of one physical unit. Staff-level, like the unit's photos.
//
// The file never passes through this function: POST hands the browser a
// short-lived token to upload straight to the private store (a video is far over
// a function's request limit), then `action: 'save'` records it.
import { NextResponse } from 'next/server';
import { handleUpload } from '@vercel/blob/client';
import { getSession, isStaff } from '../../../../lib/auth';
import { resolveUnitSku } from '../../../../lib/photo-queue';
import { unitsNeedingVideos } from '../../../../lib/video-queue';
import { saveUnitVideo, deleteUnitVideo, unitVideo } from '../../../../lib/unit-videos';
import { VIDEO_TYPES, MAX_VIDEO_BYTES, videoPrefix } from '../../../../lib/video-rules';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

async function staff() { const s = await getSession(); return s && isStaff(s) ? s : null; }
const denied = () => NextResponse.json({ error: 'Not authorized' }, { status: 403 });
const bad = (error, status = 400) => NextResponse.json({ error }, { status });

export async function GET(req) {
  if (!(await staff())) return denied();
  const params = new URL(req.url).searchParams;
  if (params.get('queue')) {
    try { return NextResponse.json(await unitsNeedingVideos()); }
    catch (e) { return bad(e?.message || 'Could not load the list.', 500); }
  }
  const sku = (params.get('sku') || '').trim();
  if (!sku) return bad('Missing sku');
  return NextResponse.json({ sku, video: await unitVideo(sku) });
}

export async function POST(req) {
  const s = await staff();
  if (!s) return denied();
  let body;
  try { body = await req.json(); } catch { return bad('Bad request.'); }
  try {
    if (body?.action === 'save') {
      const unit = await resolveUnitSku(body.sku);
      if (unit.error) return bad(unit.error);
      const video = await saveUnitVideo(unit.sku, body.pathname, { createdBy: s.email || null });
      return NextResponse.json({ ok: true, sku: unit.sku, video });
    }
    const json = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const unit = await resolveUnitSku(clientPayload);
        if (unit.error) throw new Error(unit.error);
        if (!pathname.startsWith(videoPrefix(unit.sku))) throw new Error('Unexpected upload location.');
        return { allowedContentTypes: VIDEO_TYPES, maximumSizeInBytes: MAX_VIDEO_BYTES, addRandomSuffix: true };
      }
    });
    return NextResponse.json(json);
  } catch (e) {
    return bad(e?.message || 'Could not save that video.');
  }
}

export async function DELETE(req) {
  if (!(await staff())) return denied();
  const id = Number(new URL(req.url).searchParams.get('id'));
  if (!Number.isInteger(id) || id <= 0) return bad('Missing id');
  try { return NextResponse.json({ ok: true, ...(await deleteUnitVideo(id)) }); }
  catch (e) { return bad(e?.message || 'Could not remove that video.', 500); }
}
