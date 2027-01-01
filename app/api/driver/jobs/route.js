import { NextResponse } from 'next/server';
import { put } from '@vercel/blob';
import { getSession } from '../../../../lib/auth';
import { hasDb, query } from '../../../../lib/db';
import { isDriver, touchDriverSeen } from '../../../../lib/drivers';
import {
  driverJobs, jobBelongsToDriver, podAlreadyRecorded, jobPhotoCount,
  jobPhotosWithRef, saveJobSignature, addJobPhoto, markOrderDeliveredForJob, setItemLoaded
} from '../../../../lib/driver-jobs';
import {
  setJobStatus, undoOnTheWay, completeJob, markReviewAsked
} from '../../../../lib/jobs';
import { getSetting } from '../../../../lib/settings';
import { recordDoorCollection } from '../../../../lib/door-money';
import { markRecordedCalls } from '../../../../lib/delivery-calls';
import { addNote, listNotes } from '../../../../lib/order-notes';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Everything the driver's phone talks to. One route: the app is a stop list and
// three verbs, and a driver in a basement retrying a request should be retrying
// one shape of request.
async function driver() {
  const s = await getSession();
  if (!s || !hasDb()) return null;
  return (await isDriver(s)) ? s : null;
}
const who = (s) => ({ email: s?.email, name: s?.name });
const nope = () => NextResponse.json({ error: 'Not a driver account.' }, { status: 403 });
const fail = (e) => NextResponse.json({ error: e?.message || 'That didn\'t work.' }, { status: 400 });

export async function GET(req) {
  const s = await driver();
  if (!s) return nope();
  const sp = new URL(req.url).searchParams;
  // One stop's notes, for the notes box on its card.
  if (sp.get('notes')) {
    const id = Number(sp.get('notes'));
    if (!(await jobBelongsToDriver(id, s.userId))) return NextResponse.json({ error: 'That stop is not assigned to you.' }, { status: 403 });
    return NextResponse.json({ notes: await listNotes({ jobId: id }) });
  }
  const date = sp.get('date') || '';
  touchDriverSeen(s.userId).catch(() => {});
  try {
    // The review link rides along with the stop list so it is on the phone
    // BEFORE the driver is standing at a door with one bar of signal.
    const reviewUrl = await getSetting('google_review_url', '').catch(() => '');
    const day = await driverJobs(s.userId, { date, details: true });
    await markRecordedCalls(day);
    return NextResponse.json({
      ...day,
      driver: { name: s.name || '' },
      reviewUrl: typeof reviewUrl === 'string' ? reviewUrl : ''
    });
  } catch (e) {
    return fail(e);
  }
}

// Start / arrive / couldn't-complete, and the balance taken at the door.
// Deliberately idempotent: the phone queues these when there's no signal and
// replays them later, and the same "arrived" arriving twice must be a no-op.
export async function PATCH(req) {
  const s = await driver();
  if (!s) return nope();
  let body;
  try { body = await req.json(); } catch { body = {}; }
  const jobId = Number(body.jobId);
  if (!jobId) return NextResponse.json({ error: 'Which stop?' }, { status: 400 });
  if (!(await jobBelongsToDriver(jobId, s.userId))) {
    return NextResponse.json({ error: 'That stop is not assigned to you.' }, { status: 403 });
  }

  try {
    // A note for the next person on this customer, or an extra the crew did that
    // was not on the job. Allowed on a finished stop too: it is remembered after.
    if (body.action === 'note') {
      const note = await addNote({
        jobId, kind: body.kind === 'extra' ? 'extra' : 'note', body: body.body, by: who(s), role: 'driver'
      });
      return NextResponse.json({ ok: true, note });
    }
    // One item ticked onto (or off) the van.
    if (body.action === 'load') {
      const itemId = Number(body.itemId);
      if (!itemId) return NextResponse.json({ error: 'Which item?' }, { status: 400 });
      const r = await setItemLoaded(jobId, itemId, body.loaded === true, { by: s.name || s.email, at: body.at });
      return NextResponse.json({ ok: true, ...r });
    }
    if (body.action === 'undo_start') {
      const job = await undoOnTheWay(jobId, who(s));
      return NextResponse.json({ ok: true, job, unchanged: !job });
    }
    if (body.action === 'status') {
      // The only taps the driver app has. Done goes through the close-out form (proof),
      // and cancelling or unscheduling a stop is the office's call.
      if (!['on_the_way', 'arrived', 'failed'].includes(body.status)) {
        return NextResponse.json({ error: 'That can only be changed by the office.' }, { status: 403 });
      }
      const { rows } = await query('SELECT status FROM jobs WHERE id = $1', [jobId]);
      // Replay of something already done, or of a step the stop has moved past:
      // report success rather than an error the driver can do nothing about.
      if (['done', 'failed', 'cancelled'].includes(rows[0]?.status)) {
        return NextResponse.json({ ok: true, alreadyClosed: true });
      }
      if (rows[0]?.status === body.status) return NextResponse.json({ ok: true, unchanged: true });
      const job = await setJobStatus(jobId, body.status, body, who(s));
      return NextResponse.json({ ok: true, job });
    }
    // The review code was shown. Idempotent by construction — the column only
    // ever moves forward — so a replay costs nothing.
    if (body.action === 'review_asked') {
      return NextResponse.json({ ok: true, job: await markReviewAsked(jobId) });
    }
    // What the driver came back with. REPORTED, not recorded: this used to mark
    // the invoice paid the instant the phone said so — revenue booked and a
    // receipt emailed off a tick box in a van — so it now waits for the office
    // to confirm the money is actually in. lib/door-money.js does the waiting.
    if (body.action === 'payment') {
      const r = await recordDoorCollection(
        jobId,
        { amount: body.amount, method: String(body.method || '').trim(), note: body.note, ref: body.ref },
        who(s)
      );
      return NextResponse.json({
        ok: true, pending: true, amount: r.amount,
        invoiceNumber: r.invoiceNumber || null, duplicate: !!r.duplicate
      });
    }
    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  } catch (e) {
    return fail(e);
  }
}

// Finishing a stop: signature (+ photos) to the private Blob store, then the
// completion itself. Multipart because it carries images.
export async function POST(req) {
  const s = await driver();
  if (!s) return nope();

  let form;
  try { form = await req.formData(); } catch { return NextResponse.json({ error: 'Invalid upload.' }, { status: 400 }); }
  const jobId = Number(form.get('jobId'));
  const ref = String(form.get('ref') || '').slice(0, 80);
  if (!jobId) return NextResponse.json({ error: 'Which stop?' }, { status: 400 });
  if (!(await jobBelongsToDriver(jobId, s.userId))) {
    return NextResponse.json({ error: 'That stop is not assigned to you.' }, { status: 403 });
  }
  // Two shapes come through here: a completion, and photos added to a stop that
  // is already finished. The second exists because the pictures are the one part
  // of a stop a driver reliably remembers AFTER walking away from it — and the
  // alternative is the office asking them to text photos to a phone.
  const photosOnly = String(form.get('mode') || '') === 'photos';

  // The offline queue can send the same thing twice. The second one is answered,
  // not written — otherwise a lost signal costs the customer a duplicate set of
  // photos and the office a duplicate stop history.
  if (ref && !photosOnly && await podAlreadyRecorded(jobId, ref)) {
    return NextResponse.json({ ok: true, duplicate: true, photoCount: await jobPhotoCount(jobId) });
  }

  const { rows: j } = await query('SELECT job_number, type FROM jobs WHERE id = $1', [jobId]);
  if (!j.length) return NextResponse.json({ error: 'That stop no longer exists.' }, { status: 404 });

  const signature = form.get('signature');
  const photos = form.getAll('photos').filter((f) => f && typeof f === 'object' && f.size > 0);

  // Photos onto an already-closed stop: store them and nothing else. No
  // completion, no signature, no delivered email — the stop already said all of
  // that, and re-saying it would email the customer twice.
  if (photosOnly) {
    if (!photos.length) return NextResponse.json({ error: 'No photos in that.' }, { status: 400 });
    try {
      const base = `pod/jobs/${j[0].job_number}`;
      // Resume a batch that died partway; what already landed is not sent twice.
      const done = ref ? await jobPhotosWithRef(jobId, ref) : 0;
      const already = (await jobPhotoCount(jobId)) - done;
      for (let i = done; i < photos.length && i < 8; i++) {
        const p = photos[i];
        const r = await put(`${base}/photo-${already + i}.jpg`, p, {
          access: 'private', addRandomSuffix: true, contentType: p.type || 'image/jpeg'
        });
        await addJobPhoto(jobId, r.url, r.pathname, ref || null);
      }
      return NextResponse.json({ ok: true, added: photos.length, photoCount: await jobPhotoCount(jobId) });
    } catch (e) {
      console.error('late photo upload failed', e?.message || e);
      return NextResponse.json({ error: e?.message || 'Could not save those.' }, { status: 500 });
    }
  }

  // A pickup is proof we took the customer's goods: it needs their signature, or
  // the driver's stated reason there is none. Refused BEFORE anything is stored.
  if (j[0].type === 'pickup' && !(signature && typeof signature === 'object' && signature.size)) {
    let reason = '';
    try { reason = String(JSON.parse(String(form.get('podForm') || '{}')).noSignatureReason || '').trim(); } catch { /* none */ }
    if (!reason) {
      return NextResponse.json({ error: 'A pickup needs the customer’s signature, or a reason there is none.' }, { status: 400 });
    }
  }

  try {
    const base = `pod/jobs/${j[0].job_number}`;
    if (signature && typeof signature === 'object' && signature.size) {
      const sig = await put(`${base}/signature.png`, signature, {
        access: 'private', addRandomSuffix: true, contentType: 'image/png'
      });
      await saveJobSignature(jobId, sig.pathname, ref);
    } else if (ref) {
      // No signature (a threshold drop nobody was home to sign for) still needs
      // the ref recorded, or a replay writes the photos a second time.
      await saveJobSignature(jobId, null, ref);
    }
    // Resume rather than restart. The phone re-sends the whole close-out on a
    // retry, so a run that died on photo six used to store the first five twice.
    // Tagging them with the completion's own ref makes the upload restartable
    // and the duplicate impossible.
    const alreadyIn = ref ? await jobPhotosWithRef(jobId, ref) : 0;
    for (let i = alreadyIn; i < photos.length && i < 8; i++) {
      const p = photos[i];
      const r = await put(`${base}/photo-${i}.jpg`, p, {
        access: 'private', addRandomSuffix: true, contentType: p.type || 'image/jpeg'
      });
      await addJobPhoto(jobId, r.url, r.pathname, ref || null);
    }

    const job = await completeJob(jobId, {
      timeIn: form.get('timeIn') || null,
      timeOut: form.get('timeOut') || null,
      outcome: form.get('outcome') || null,
      partsUsed: form.get('partsUsed') || null,
      partsNeeded: form.get('partsNeeded') || null,
      signedBy: form.get('signedBy') || null,
      note: form.get('note') || null,
      podForm: form.get('podForm') || null,
      // Three states, and the difference matters: 'yes' the old unit is on the
      // van, 'no' it isn't and the office has to chase it, absent because the
      // stop had no trade-in at all. Only a literal 'yes'/'no' is an answer.
      tradeInCollected: form.get('tradeInCollected') === 'yes' ? true
        : (form.get('tradeInCollected') === 'no' ? false : undefined),
      tradeInNote: form.get('tradeInNote') || null
    }, who(s));

    // The customer's side of the same fact: their order is delivered, they get
    // the email, and the unit is off the site.
    await markOrderDeliveredForJob(jobId);

    return NextResponse.json({ ok: true, job, photos: photos.length });
  } catch (e) {
    console.error('driver completion failed', e?.message || e);
    return NextResponse.json({ error: e?.message || 'Could not save that.' }, { status: 500 });
  }
}
