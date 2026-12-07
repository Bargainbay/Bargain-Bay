import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { saveUnitVideo, deleteUnitVideo, videosBySku, videoFile } from '../lib/unit-videos.js';
import { videoProblem, boundedRange, isHevc, videoPrefix, CHUNK_BYTES, MAX_VIDEO_BYTES } from '../lib/video-rules.js';

suite('unit videos');

const mp4 = (codec) => {
  const box = (kind, body) => {
    const b = Buffer.alloc(8 + body.length);
    b.writeUInt32BE(b.length, 0); b.write(kind, 4); Buffer.from(body).copy(b, 8);
    return b;
  };
  // media data first and moov at the end, the way an iPhone writes it
  return new Blob([box('ftyp', 'qt  '), box('mdat', 'hvc1 in the pictures is not the codec'), box('moov', `....stsd....${codec}....`)]);
};

test('an HEVC video is spotted from its moov box, and H.264 is not refused', async () => {
  equal(await isHevc(mp4('hvc1')), true);
  equal(await isHevc(mp4('avc1')), false);
  equal(await isHevc(new Blob(['junk'])), false);
});

test('only phone video within the size limit is accepted', () => {
  equal(videoProblem({ size: 10, type: 'video/mp4' }), null);
  equal(videoProblem({ size: 10, type: '', name: 'IMG_1.MOV' }), null);
  assert(videoProblem({ size: 10, type: 'image/jpeg', name: 'a.mp4' }));
  assert(videoProblem({ size: MAX_VIDEO_BYTES + 1, type: 'video/mp4' }));
});

test('a player range is answered a chunk at a time', () => {
  equal(boundedRange('bytes=0-1'), 'bytes=0-1');
  equal(boundedRange('bytes=0-'), `bytes=0-${CHUNK_BYTES - 1}`);
  equal(boundedRange('bytes=-100'), 'bytes=-100');
  equal(boundedRange(null), null);
  equal(boundedRange('bytes=5-1'), null);
});

test('one video per unit, only from its own folder, and replacing removes the old file', async () => {
  const { done } = await withTestDb();
  try {
    const removed = [];
    const deps = { inspect: async () => ({ size: 1000, contentType: 'video/quicktime' }), remove: async (p) => removed.push(p) };
    let refused = false;
    await saveUnitVideo('SS-1-001', `${videoPrefix('SS-1-002')}a.mov`, deps).catch(() => { refused = true; });
    assert(refused, 'another unit’s folder');
    const first = await saveUnitVideo('SS-1-001', `${videoPrefix('SS-1-001')}a.mov`, deps);
    const second = await saveUnitVideo('SS-1-001', `${videoPrefix('SS-1-001')}b.mov`, deps);
    equal(removed, [`${videoPrefix('SS-1-001')}a.mov`]);
    equal((await videosBySku(['SS-1-001'])).get('SS-1-001').url, second.url);
    equal(await videoFile(first.id), null, 'the old address is gone');
    equal((await deleteUnitVideo(second.id, deps)).deleted, 1);
    equal((await videosBySku(['SS-1-001'])).size, 0);
  } finally { done(); }
});

test('the RS Ops door refuses anyone without the shared key', async () => {
  const route = await import('../app/api/ops/unit-videos/route.js');
  const had = process.env.RSOPS_INTAKE_KEY;
  process.env.RSOPS_INTAKE_KEY = 'test-key';
  try {
    const req = (headers) => new Request('http://x/api/ops/unit-videos', { headers });
    equal((await route.GET(req({}))).status, 401);
    equal((await route.POST(new Request('http://x/api/ops/unit-videos', { method: 'POST', headers: { 'x-rsops-key': 'wrong' }, body: '{}' }))).status, 401);
  } finally {
    if (had === undefined) delete process.env.RSOPS_INTAKE_KEY; else process.env.RSOPS_INTAKE_KEY = had;
  }
});

test('RS Ops: a unit on the bench can be filmed before it lists; the Videos tab cannot', async () => {
  const { done } = await withTestDb();
  const route = await import('../app/api/ops/unit-videos/route.js');
  const had = process.env.RSOPS_INTAKE_KEY;
  process.env.RSOPS_INTAKE_KEY = 'test-key';
  try {
    const save = async (floor) => (await (await route.POST(new Request('http://x/api/ops/unit-videos', {
      method: 'POST', headers: { 'x-rsops-key': 'test-key' },
      body: JSON.stringify({ action: 'save', sku: 'SS-9-001', pathname: 'videos/SS-9-002/a.mp4', ...(floor ? { floor: true } : {}) })
    }))).json()).error;
    assert(/available inventory list/.test(await save(false)), 'not listed: refused from the Videos tab');
    assert(/does not belong/.test(await save(true)), 'from the bench it gets past the listing check, and the folder rule still holds');
  } finally {
    done();
    if (had === undefined) delete process.env.RSOPS_INTAKE_KEY; else process.env.RSOPS_INTAKE_KEY = had;
  }
});
