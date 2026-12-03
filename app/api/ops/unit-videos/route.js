// RS Ops films units too: its crew and sales sign in there by PIN and have no
// account here. The video still lands in THIS app's records and store, so there
// is one video per unit whichever screen it was filmed on.
//
// Machine-to-machine on RSOPS_INTAKE_KEY, like /api/ops/warehouse. The file does
// not pass through either app: this hands out a short-lived upload token (RS Ops
// relays it to the phone), then `action: 'save'` records the finished upload.
// The person's name cannot be verified, so it is recorded as "<name> (RS Ops)".
import { NextResponse } from 'next/server';
import { handleUpload } from '@vercel/blob/client';
import { hasDb, query } from '../../../../lib/db';
import { findUnits, resolveUnitSku } from '../../../../lib/photo-queue';
import { unitsNeedingVideos } from '../../../../lib/video-queue';
import { saveUnitVideo, videosBySku, unitVideo } from '../../../../lib/unit-videos';
import { VIDEO_TYPES, MAX_VIDEO_BYTES, videoPrefix } from '../../../../lib/video-rules';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const bad = (error, status = 400) => NextResponse.json({ error }, { status });

function keyProblem(req) {
  const key = process.env.RSOPS_INTAKE_KEY;
  if (!key) return bad('Video sync is not switched on here — set RSOPS_INTAKE_KEY.', 503);
  const sent = req.headers.get('x-rsops-key') || '';
  if (sent.length !== key.length || sent !== key) return bad('Bad or missing key', 401);
  if (!hasDb()) return bad('Database not configured (POSTGRES_URL).', 503);
  return null;
}

// Which unit an upload is for. From RS Ops' Videos tab it must be on sale, like
// here. `floor` is RS Ops saying it looked the unit up on its own bench (the
// cleaning job): it may not be listed yet, and the video waits for it by SKU.
async function unitFor(raw, floor) {
  if (!floor) return resolveUnitSku(raw);
  const sku = String(raw || '').trim();
  if (!/^[A-Za-z0-9][\w .-]{1,79}$/.test(sku)) return { error: 'That is not a unit SKU.' };
  const { rows } = await query('SELECT sku FROM products WHERE lower(sku) = lower($1) LIMIT 1', [sku]);
  return { sku: rows[0]?.sku || sku };
}

export async function GET(req) {
  const problem = keyProblem(req);
  if (problem) return problem;
  const sp = new URL(req.url).searchParams;
  try {
    if (sp.get('sku')) return NextResponse.json({ video: await unitVideo(sp.get('sku')) });
    if (sp.get('find') != null) {
      const units = await findUnits(sp.get('find'));
      const videos = await videosBySku(units.map((u) => u.sku));
      return NextResponse.json({ units: units.map((u) => ({ ...u, video: videos.get(u.sku)?.url || null })) });
    }
    return NextResponse.json(await unitsNeedingVideos());
  } catch (e) {
    console.error('ops unit videos read failed', e?.message || e);
    return bad('Could not load the list.', 500);
  }
}

export async function POST(req) {
  const problem = keyProblem(req);
  if (problem) return problem;
  let body;
  try { body = await req.json(); } catch { return bad('Bad request.'); }
  try {
    if (body?.action === 'save') {
      const unit = await unitFor(body.sku, body.floor === true);
      if (unit.error) return bad(unit.error);
      const who = String(body.by || '').trim().slice(0, 60) || 'Someone';
      const video = await saveUnitVideo(unit.sku, body.pathname, { createdBy: `${who} (RS Ops)` });
      return NextResponse.json({ sku: unit.sku, video });
    }
    if (body?.type !== 'blob.generate-client-token') return bad('Bad request.');
    return NextResponse.json(await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const unit = await unitFor(clientPayload, body.floor === true);
        if (unit.error) throw new Error(unit.error);
        if (!pathname.startsWith(videoPrefix(unit.sku))) throw new Error('Unexpected upload location.');
        return { allowedContentTypes: VIDEO_TYPES, maximumSizeInBytes: MAX_VIDEO_BYTES, addRandomSuffix: true };
      }
    }));
  } catch (e) {
    return bad(e?.message || 'Could not save that video.');
  }
}
