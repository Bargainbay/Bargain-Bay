// Inventory intake.
//
// TWO paths with two different gates, deliberately kept apart:
//
//  * ADMIN — the purchase / haul-away path. A unit lands Untested and RS Ops
//    tests, grades and publishes it. Publishing and rejecting live here too.
//  * STAFF — the vendor drop-off path (`mode: 'consignment'`). A vendor leaves
//    appliances with us, no invoice, paid when they sell; they arrive working,
//    the rep photographs them and lists them. Sales can do the whole thing.
//
// A non-admin can reach NOTHING but the consignment POST. In particular they
// cannot publish an Untested unit — deciding a machine off the refurb floor is
// fit to sell is RS Ops's call, and this route must not become a way round it.
import { NextResponse } from 'next/server';
import { getSession, isAdmin, isStaff } from '../../../../lib/auth';
import {
  listIntakePending, addIntakeUnits, addConsignmentUnit, addNewStock,
  markIntakeTested, rejectIntake, intakeLiveStatus
} from '../../../../lib/intake';
import { addUnitPhotos, MAX_PHOTOS } from '../../../../lib/unit-photos';
import { setOverride } from '../../../../lib/member-rates';
import { audit } from '../../../../lib/audit';
import { heldUnitsLike } from '../../../../lib/stock-reconcile';
import { normModel } from '../../../../lib/stock-match';
import { torontoDate } from '../../../../lib/constants';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60; // a tracker append plus up to 8 photo uploads

async function admin() { const s = await getSession(); return s && isAdmin(s) ? s : null; }
async function staff() { const s = await getSession(); return s && isStaff(s) ? s : null; }
const denied = () => NextResponse.json({ error: 'Not authorized' }, { status: 403 });

export async function GET(req) {
  const s = await staff();
  if (!s) return denied();
  // "Did the units I just added make it onto the site?" — staff-level, because
  // it is the answer to the button they were just told to press.
  const skus = (new URL(req.url).searchParams.get('skus') || '').split(',').filter(Boolean);
  if (skus.length) return NextResponse.json({ units: await intakeLiveStatus(skus) });
  if (!isAdmin(s)) return denied(); // the Untested queue is RS Ops's, not sales'
  return NextResponse.json({ units: await listIntakePending() });
}

export async function POST(req) {
  const s = await staff();
  if (!s) return denied();

  // The vendor drop-off arrives as multipart, because it carries the photos.
  const ct = req.headers.get('content-type') || '';
  if (ct.includes('multipart/form-data')) {
    let form;
    try { form = await req.formData(); } catch { return NextResponse.json({ error: 'Invalid upload.' }, { status: 400 }); }
    if (String(form.get('mode') || '') !== 'consignment') {
      return NextResponse.json({ error: 'Unknown intake mode.' }, { status: 400 });
    }
    const f = (k) => String(form.get(k) || '').trim();
    // Consignment (we pay when it sells) and already-paid-without-a-receipt are different money. Never assumed.
    const arrangement = f('arrangement');
    if (arrangement !== 'consignment' && arrangement !== 'paid') {
      return NextResponse.json({ error: 'Say whether this is consignment or already paid for.' }, { status: 400 });
    }
    const paid = arrangement === 'paid';

    // Do we already have this machine? A vendor drop-off is a unit nobody bought,
    // so nothing else in the building knows about it — and on 2026-09-19 a
    // Hisense RQ22A4CSD went in this way while S-ORD115612 had already put three
    // on the tracker. A matching SERIAL is refused outright (it is the same
    // machine). A matching MODEL stops and shows what we hold; going ahead needs
    // the serial and an explicit "this is a different machine", and the row
    // records who said so and which units it was told about.
    if (normModel(f('model')).length < 5) {
      return NextResponse.json({ error: 'Enter the model number off the unit’s sticker — it is how we check we don’t already have it.' }, { status: 400 });
    }
    let held;
    try { held = await heldUnitsLike({ model: f('model'), serial: f('serial') }); }
    catch (e) { return NextResponse.json({ error: e?.message || 'Could not check the tracker.' }, { status: 500 }); }
    if (held.sameSerial.length) {
      const u = held.sameSerial[0];
      return NextResponse.json({
        duplicate: true, canOverride: false, sameSerial: held.sameSerial, sameModel: [], rsops: [],
        error: `Serial ${f('serial')} is already on the tracker as ${u.sku} (${u.status}). This machine is already booked in — nothing was added.`
      }, { status: 409 });
    }
    const already = [...held.sameModel, ...held.rsops.map(({ _unit, ...r }) => r)];
    let notes = '';
    if (already.length) {
      if (f('confirmDifferent') !== '1') {
        return NextResponse.json({
          duplicate: true, canOverride: true, sameSerial: [], sameModel: held.sameModel,
          rsops: held.rsops.map(({ _unit, ...r }) => r),
          error: `We already have ${already.length} ${f('model')} — check the serial against these before adding another.`
        }, { status: 409 });
      }
      if (normModel(f('serial')).length < 4) {
        return NextResponse.json({ error: 'Enter the serial off the sticker — it is what shows this is a different machine from the ones we already have.' }, { status: 400 });
      }
      notes = `${paid ? 'Paid unit (no invoice)' : 'Vendor drop-off'} booked in by ${s.name || s.email} on ${torontoDate(new Date())} although we already held ${already.length} of this model (${already.map((u) => u.sku).slice(0, 8).join(', ')}) — confirmed a different machine, serial ${f('serial')}.`;
    }

    let sku;
    let booked = true; // did the consignment liability get recorded?
    try {
      const r = await addConsignmentUnit({
        make: f('make'), model: f('model'), category: f('category'), condition: f('condition'),
        retail: f('retail'), cost: f('cost'), vendor: f('vendor'), serial: f('serial'),
        description: f('description'), note: f('note'), notes, paid,
        createdBy: s.email || null
      });
      sku = r.sku;
      booked = r.booked;
    } catch (e) {
      return NextResponse.json({ error: e?.message || 'Could not add.' }, { status: 400 });
    }
    // The tracker row exists from here on. A photo failure must therefore be
    // REPORTED against a real SKU, never turned into an error that makes the rep
    // think nothing happened and add the unit a second time.
    let photos = [];
    let failed = 0;
    let photoError = '';
    const files = form.getAll('photos').filter((p) => p && typeof p === 'object' && p.size > 0).slice(0, MAX_PHOTOS);
    if (files.length) {
      try {
        const r = await addUnitPhotos(sku, files, { createdBy: s.email || null });
        photos = r.photos; failed = r.failed;
      } catch (e) {
        photoError = e?.message || 'Photos could not be saved.';
        console.error('consignment photos failed', sku, photoError);
      }
    }
    return NextResponse.json({ ok: true, sku, booked, photosSaved: photos.length, photosFailed: failed, photoError });
  }

  let b; try { b = await req.json(); } catch { b = {}; }

  // Brand-new items at a set selling price: staff, like the drop-off.
  if (b.mode === 'new_stock') {
    try {
      if (b.confirmMore !== true && normModel(b.model)) {
        const held = await heldUnitsLike({ model: b.model, serial: '' });
        const have = held.sameModel.length + held.rsops.length;
        if (have) return NextResponse.json({ duplicate: true, have, error: `We already have ${have} of this model. Tick "these are more" if you are adding new ones.` }, { status: 409 });
      }
      // An optional member price: checked before anything is added, saved per SKU after.
      const member = String(b.memberPrice ?? '').trim() === '' ? null : Number(b.memberPrice);
      if (member !== null && !(member > 0 && member >= Number(b.cost) && member <= Number(b.price))) {
        return NextResponse.json({ error: 'The member price has to be between our cost and the selling price.' }, { status: 400 });
      }
      const added = await addNewStock(b);
      let memberFailed = false;
      if (member !== null) {
        for (const sku of added.created) {
          const saved = await setOverride(sku, member).catch(() => null);
          if (!saved?.ok) memberFailed = true;
        }
        await audit(s, { action: 'member.price', entity: 'product', entityId: added.created[0], summary: `Member price $${member} on ${added.created.length} new unit(s)`, detail: { skus: added.created, price: member } });
      }
      return NextResponse.json({ ok: true, ...added, memberFailed });
    } catch (e) {
      return NextResponse.json({ error: e?.message || 'Could not add.' }, { status: 400 });
    }
  }

  // Everything else is the RS Ops path: admin only.
  if (!isAdmin(s)) return denied();
  if (!b.make && !b.model) return NextResponse.json({ error: 'Enter at least a make or model.' }, { status: 400 });
  try {
    const r = await addIntakeUnits(b);
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not add.' }, { status: 500 });
  }
}

export async function PATCH(req) {
  if (!(await admin())) return denied();
  let b; try { b = await req.json(); } catch { b = {}; }
  const sku = String(b.sku || '');
  if (!sku) return NextResponse.json({ error: 'Missing sku' }, { status: 400 });
  try {
    if (b.action === 'reject') return NextResponse.json({ ok: true, ...(await rejectIntake(sku)) });
    return NextResponse.json({ ok: true, ...(await markIntakeTested(sku, { condition: b.condition })) });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not update.' }, { status: 500 });
  }
}
