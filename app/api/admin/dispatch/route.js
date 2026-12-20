import { NextResponse } from 'next/server';
import { actorName } from '../../../../lib/actor';
import { isOn } from '../../../../lib/flow-switches';
import { SW } from '../../../../lib/flow-office-common';
import { stopMissing } from '../../../../lib/flow-office-dispatch';
import { routeDay, addBaseStop } from '../../../../lib/route-plan';
import { dayRoutes } from '../../../../lib/route-map';
import { isAdmin, validEmail, normalizeEmail } from '../../../../lib/auth';
import { dispatchAccess } from '../../../../lib/dispatch-access';
import { listDispatchers, grantDispatcher, revokeDispatcher, markTourSeen } from '../../../../lib/dispatchers';
import {
  setDriverByEmail, addDriverByPhone, createDriverSignInLink,
  listDriversForOffice, driverSmsNumber, changeDriverPhone, mergeDrivers
} from '../../../../lib/drivers';
import { markOrderDeliveredForJob } from '../../../../lib/driver-jobs';
import {
  profitReport, stopTimes, addExpense, listExpenses, deleteExpense, EXPENSE_KINDS
} from '../../../../lib/dispatch-money';
import {
  shiftReport, mileageReport, listVehicles, upsertVehicle, setDriverRate, setPaidAsOwner, setShiftTimes, createShift, mergeShifts } from '../../../../lib/shifts';
import { livePositions, driverTrail, vehicleTrail } from '../../../../lib/driver-location';
import { pollTrackers, trackerStatus } from '../../../../lib/tracker-watch';
import { sendSms, smsConfigured } from '../../../../lib/sms';
import { SITE_URL } from '../../../../lib/site';
import { hasDb } from '../../../../lib/db';
import { getSetting, setSetting } from '../../../../lib/settings';
import { addReturnToBase, saveBases, listBases, driversOut } from '../../../../lib/return-to-base';
import {
  createJob, assignJob, resequence, setJobStatus, undoOnTheWay, cancelJob,
  upsertClient, importReadyBargainBayOrders, importOneBargainBayOrder, dispatchBoard,
  jobInvoiceForPayment, noteJobEvent,
  setTicketStatus, listTickets, reopenJob, updateJob, recordPartialDelivery,
  findServiceCustomers, ordersForServiceCall,
  completeJob, setJobPay, payReport, bookRevisit, setJobTimes,
  setJobCharge, setJobsClient, billingSummary, invoiceClientJobs, jobHistory,
  reopenJobByNumber, staleStops
} from '../../../../lib/jobs';
import { recordInvoicePayment, PAYMENT_METHODS } from '../../../../lib/invoices';
import { confirmDoorCollection, rejectDoorCollection } from '../../../../lib/door-money';
import {
  stageBatch, resolveBatch, patchBatch, setBatchClient, approveBatch, cancelBatch,
  listOpenBatches, addClientAlias, openQuestions
} from '../../../../lib/import-batches';
import { startImportCall, callConfigured, callTarget } from '../../../../lib/import-call';
import { watchFreightcom } from '../../../../lib/freightcom-watch';
import { oneDriveStatus, listShared, setCdaFile, setCdaShareLink, oneDriveDisconnect } from '../../../../lib/onedrive';
import { watchCdaSheet } from '../../../../lib/cda-watch';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Dispatch is open to all back-office staff, not admins only: the whole point is
// that whoever picks up the phone can put the job on the board while the customer
// is still talking. It is also open to the dispatch COORDINATOR, who is not staff
// at all and for whom this is the only surface in the app (lib/dispatchers.js).
//
// `s.full` is the old `isAdmin(s)` test, renamed because two different people now
// pass it: the owner, and the coordinator whose whole job this is. Read it off the
// session object the gate returns so the database is asked once per request, not
// once per money check. `isAdmin(s)` still means strictly the owner — it guards
// granting access, which is not a dispatch operation.
async function staff() {
  const { session, allowed, full } = await dispatchAccess();
  if (!allowed) return null;
  // isAdmin() only ever reads .email, so the spread keeps it working.
  return { ...session, name: await actorName(session), full };
}

const who = (s) => ({ email: s?.email, name: s?.name });
const noDb = () => NextResponse.json({ error: 'Database not configured (set POSTGRES_URL).' }, { status: 503 });
const fail = (e) => NextResponse.json({ error: e?.message || 'Something went wrong.' }, { status: 400 });

export async function GET(req) {
  const s = await staff();
  if (!s) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return noDb();
  const sp = new URL(req.url).searchParams;
  try {
    // Raising a service call against something we sold: find the buyer, then
    // pick which of their orders needs the visit.
    if (sp.get('view') === 'customers') {
      return NextResponse.json({ customers: await findServiceCustomers(sp.get('q') || '') });
    }
    if (sp.get('view') === 'orders') {
      return NextResponse.json({ orders: await ordersForServiceCall(sp.get('email') || '') });
    }
    // What we bill a client and what we pay a driver. Admin — the same line the
    // Profit tab is on, and the reason is the same: a sales associate dispatches
    // the work, they don't price it or pay for it.
    if (sp.get('view') === 'billing') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can see client billing.' }, { status: 403 });
      return NextResponse.json(await billingSummary({ from: sp.get('from'), to: sp.get('to') }));
    }
    if (sp.get('view') === 'pay') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can see driver pay.' }, { status: 403 });
      return NextResponse.json(await payReport({ from: sp.get('from'), to: sp.get('to') }));
    }
    // What the delivery side made, against what it cost. Admin only — it is the
    // one screen that puts what we charge and what we pay side by side.
    if (sp.get('view') === 'profit') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can see the delivery P&L.' }, { status: 403 });
      return NextResponse.json({
        ...(await profitReport({ from: sp.get('from'), to: sp.get('to'), group: sp.get('group') })),
        kinds: EXPENSE_KINDS
      });
    }
    // The clock on every stop: when they got there, when they finished, and the
    // two things worth chasing — no times at all, and never clocked out.
    if (sp.get('view') === 'times') {
      // Hours. They are what pay is calculated from, so they sit with pay.
      if (!s.full) return NextResponse.json({ error: 'Only an admin can see the hours.' }, { status: 403 });
      return NextResponse.json(await stopTimes({
        from: sp.get('from'), to: sp.get('to'), driverId: sp.get('driverId')
      }));
    }
    if (sp.get('view') === 'expenses') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can see costs.' }, { status: 403 });
      return NextResponse.json({
        expenses: await listExpenses({ from: sp.get('from'), to: sp.get('to') }), kinds: EXPENSE_KINDS
      });
    }
    // Everything that has ever happened to one stop. There was no way to look
    // this up, which is why "his name got erased and I don't know how" had no
    // answer — job_events had recorded it all along and nothing rendered it.
    if (sp.get('view') === 'history') {
      return NextResponse.json({ events: await jobHistory(sp.get('jobId')) });
    }
    // A staged sheet, and what it still needs answered. Readable from anywhere,
    // which is the point of staging it — the tab it was uploaded in is not the
    // only place the review can happen.
    if (sp.get('view') === 'import') {
      const batch = await resolveBatch(sp.get('batchId'));
      if (!batch) return NextResponse.json({ error: 'That import is no longer here.' }, { status: 404 });
      return NextResponse.json({ batch, questions: openQuestions(batch) });
    }
    // The CDA connection: whether Microsoft is linked, and which workbook.
    if (sp.get('view') === 'cda') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can see the CDA connection.' }, { status: 403 });
      const status = await oneDriveStatus();
      // The file list is only fetched when asked for — it is a round trip to
      // Microsoft and the panel renders without it.
      if (sp.get('files') === '1' && status.connected) {
        try { return NextResponse.json({ ...status, files: await listShared() }); }
        catch (e) { return NextResponse.json({ ...status, filesError: e.message }); }
      }
      return NextResponse.json(status);
    }
    if (sp.get('view') === 'imports') {
      return NextResponse.json({
        batches: await listOpenBatches({ limit: sp.get('limit') }),
        // Whether the Import tab can offer "ring me about it", and where it
        // would ring. Both are needed to decide what to render: configured but
        // with no number set is a button that would fail on the press.
        call: { configured: callConfigured(), to: await callTarget() }
      });
    }
    // Who holds a dispatch portal login. Strictly the owner: `s.full` is true for
    // a coordinator too, and a coordinator must not be able to see — or edit —
    // the list of people who can reach the board.
    if (sp.get('view') === 'access') {
      if (!isAdmin(s)) return NextResponse.json({ error: 'Only an admin can see who has dispatch access.' }, { status: 403 });
      return NextResponse.json({ dispatchers: await listDispatchers() });
    }
    // The day AROUND the stops: who clocked on, for how long, and how far the
    // van went. Deliberately separate from the pay report's "hours on site" —
    // shift hours are what a person is paid for, time on site is what a delivery
    // costs, and adding them up would be wrong in both directions.
    if (sp.get('view') === 'shifts') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can see shift hours.' }, { status: 403 });
      return NextResponse.json(await shiftReport({
        from: sp.get('from'), to: sp.get('to'), driverId: sp.get('driverId')
      }));
    }
    if (sp.get('view') === 'mileage') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can see running costs.' }, { status: 403 });
      return NextResponse.json(await mileageReport({ from: sp.get('from'), to: sp.get('to') }));
    }
    if (sp.get('view') === 'bases') {
      return NextResponse.json({ bases: await listBases() });
    }
    // Who is out today, and who already has a return-to-base on them — the
    // board's picker needs both to avoid offering a driver twice.
    if (sp.get('view') === 'drivers_out') {
      return NextResponse.json({ drivers: await driversOut(sp.get('date')) });
    }
    if (sp.get('view') === 'route_map') {
      return NextResponse.json(await dayRoutes(sp.get('date')));
    }
    if (sp.get('view') === 'review_link') {
      return NextResponse.json({ url: (await getSetting('google_review_url', '')) || '' });
    }
    if (sp.get('view') === 'vehicles') {
      return NextResponse.json({ vehicles: await listVehicles({ includeInactive: true }) });
    }
    // Where the vans are. Staff, not admin: this is the dispatcher's job, and
    // it is the same information they already get by ringing the driver.
    if (sp.get('view') === 'live') {
      // The dispatcher looking at the board is what pays for the API call. The
      // poll is throttled to once every 45s inside pollTrackers, so LiveMap's
      // 20-second refresh cannot run up PAJ's bill, and nothing is asked at all
      // while nobody has this tab open — the cron owns the trail for that.
      // Best-effort on purpose: a tracker we cannot reach must not take the
      // board's own positions down with it, and trackerStatus says so on screen.
      await pollTrackers().catch(() => {});
      const [live, tracker] = await Promise.all([livePositions(), trackerStatus().catch(() => null)]);
      return NextResponse.json({ ...live, tracker });
    }
    if (sp.get('view') === 'trail') {
      return NextResponse.json({ trail: await driverTrail(sp.get('driverId'), { date: sp.get('date') }) });
    }
    if (sp.get('view') === 'van_trail') {
      return NextResponse.json({ trail: await vehicleTrail(sp.get('vehicleId'), { date: sp.get('date') }) });
    }
    if (sp.get('view') === 'drivers') {
      return NextResponse.json({ drivers: await listDriversForOffice() });
    }
    // Every stop whose day has gone that nobody closed. Staff, like the board
    // itself: whoever notices it is whoever should be able to deal with it.
    if (sp.get('view') === 'stale') {
      return NextResponse.json(await staleStops());
    }
    if (sp.get('view') === 'tickets') {
      return NextResponse.json(await listTickets({ status: sp.get('status') || 'open_states' }));
    }
    return NextResponse.json(await dispatchBoard(sp.get('date') || ''));
  } catch (e) {
    return fail(e);
  }
}

export async function POST(req) {
  const s = await staff();
  if (!s) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return noDb();
  let body;
  try { body = await req.json(); } catch { body = {}; }

  try {
    if (body.action === 'import_bb') {
      return NextResponse.json({ ok: true, ...(await importReadyBargainBayOrders({ by: who(s) })) });
    }
    // A client's spreadsheet, as stops. The rows have already been previewed by
    // whoever pasted them; this re-validates every one anyway, because a payload
    // is a payload no matter which screen it came from.
    if (body.action === 'import_stops') {
      const stops = Array.isArray(body.stops) ? body.stops.slice(0, 300) : [];
      if (!stops.length) return NextResponse.json({ error: 'Nothing to import.' }, { status: 400 });
      const created = [];
      const failed = [];
      for (const stop of stops) {
        try {
          const job = await createJob({ ...stop, source: 'import', createdBy: who(s) });
          created.push({ job: job.jobNumber, customerName: stop.customerName || null });
        } catch (e) {
          // One bad row must not cost the other twenty-nine.
          failed.push({ customerName: stop.customerName || null, address: stop.address || null, error: e?.message || 'could not be added' });
        }
      }
      return NextResponse.json({ ok: true, added: created.length, created, failed });
    }
    // ── Staged imports ──────────────────────────────────────────────────────
    // A sheet is STAGED first and approved second, so the review can happen
    // somewhere other than the tab it was uploaded in — including over the
    // phone. Nothing here puts a stop on the board except `import_approve`.
    if (body.action === 'stage_import') {
      const rows = Array.isArray(body.rows) ? body.rows.slice(0, 1000) : [];
      const batch = await stageBatch({
        headers: Array.isArray(body.headers) ? body.headers : [],
        rows,
        sourceName: body.sourceName,
        readAs: body.readAs || 'paste',
        jobDate: body.jobDate || null,
        clientId: body.clientId || null,
        createdBy: who(s)
      });
      return NextResponse.json({ ok: true, batch, questions: openQuestions(batch) });
    }
    if (body.action === 'import_patch') {
      const batch = await patchBatch(body.batchId, body.patch || {}, who(s));
      return NextResponse.json({ ok: true, batch, questions: openQuestions(batch) });
    }
    // "This whole sheet is for X" — the one that answers a day of stops filed
    // under the wrong company one card at a time.
    if (body.action === 'import_client') {
      const batch = await setBatchClient(body.batchId, body.clientId, { everyRow: body.everyRow !== false });
      return NextResponse.json({ ok: true, batch, questions: openQuestions(batch) });
    }
    if (body.action === 'import_alias') {
      await addClientAlias(body.clientId, body.alias, who(s));
      const batch = body.batchId ? await resolveBatch(body.batchId) : null;
      return NextResponse.json({ ok: true, batch, questions: batch ? openQuestions(batch) : [] });
    }
    // "Ring me and read it to me." The number is NOT taken from the request —
    // a review call that can be pointed at an arbitrary number is a robocaller
    // with our name on it. It is an env var or a setting, and nothing else.
    if (body.action === 'import_call') {
      if (!callConfigured()) {
        return NextResponse.json({ error: 'Calling is not set up on this deployment.' }, { status: 400 });
      }
      return NextResponse.json({ ok: true, ...(await startImportCall(body.batchId, { by: who(s) })) });
    }
    // "Check now" on the Import tab. The same function the cron runs, so there
    // is one code path and the button can never disagree with the schedule.
    // Which shared workbook is CDA's. Chosen from what Microsoft says is shared
    // with us rather than typed: the ids in a OneDrive share URL are not the ids
    // Graph wants, and pasting one is half an hour of nobody's time well spent.
    if (body.action === 'cda_file') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can change the CDA workbook.' }, { status: 403 });
      await setCdaFile({ fileId: body.fileId, driveId: body.driveId, name: body.name });
      return NextResponse.json({ ok: true, ...(await oneDriveStatus()) });
    }
    // The workbook named by the LINK CDA sent, rather than picked off a list.
    // The picker needs /me/drive/sharedWithMe, which needs the signed-in account
    // to own a OneDrive; the dispatch desk's does not. Graph resolves the link
    // itself — lib/onedrive.js.
    if (body.action === 'cda_link') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can change the CDA workbook.' }, { status: 403 });
      const out = await setCdaShareLink(body.url);
      return NextResponse.json({ ok: true, ...(await oneDriveStatus()), resolved: out });
    }
    if (body.action === 'cda_disconnect') {
      if (!isAdmin(s)) return NextResponse.json({ error: 'Only the owner can disconnect Microsoft.' }, { status: 403 });
      await oneDriveDisconnect();
      return NextResponse.json({ ok: true, ...(await oneDriveStatus()) });
    }
    // "Check now" for the sheet. Same function the schedule runs.
    if (body.action === 'cda_check') {
      return NextResponse.json(await watchCdaSheet({ dryRun: body.dry === true }));
    }
    if (body.action === 'freightcom_check') {
      return NextResponse.json(await watchFreightcom({ max: 15 }));
    }
    // WHERE THE PHONE RINGS IS THE OWNER'S, not the coordinator's. `s.full` is
    // true for a coordinator, and everything else on this page is deliberately
    // theirs — but this one decides who the company's outbound caller dials, and
    // whoever holds it can move the review off the owner's phone without anyone
    // being told. Kept beside granting portal access for the same reason.
    if (body.action === 'call_number') {
      if (!isAdmin(s)) return NextResponse.json({ error: 'Only the owner can change the number dispatch rings.' }, { status: 403 });
      const raw = String(body.number || '').trim();
      // E.164 only. A number the phone system can't dial is a call that fails
      // silently at Twilio rather than on the screen somebody is looking at.
      if (raw && !/^\+[1-9]\d{7,14}$/.test(raw)) {
        return NextResponse.json({ error: 'Give it as +1 then the ten digits, e.g. +14165551234.' }, { status: 400 });
      }
      await setSetting('dispatch_call_to', raw.slice(0, 20));
      return NextResponse.json({ ok: true, number: raw });
    }
    if (body.action === 'import_approve') {
      return NextResponse.json({ ok: true, ...(await approveBatch(body.batchId, who(s), { routeBase: body.routeBase || null })) });
    }
    if (body.action === 'import_cancel') {
      return NextResponse.json({ ok: true, batch: await cancelBatch(body.batchId, who(s)) });
    }
    // "Add anyway": one order the pull declined — a pickup that does need a
    // driver, a cancelled job coming back, an order still at Pending payment.
    if (body.action === 'import_order') {
      return NextResponse.json({ ok: true, ...(await importOneBargainBayOrder(body.orderNumber, {
        by: who(s), address: body.address, city: body.city, postal: body.postal
      })) });
    }
    // Same box, the other kind of number: RS-1023 is a stop that was cancelled
    // (or finished) and needs to come back. Cancelled stops are off the board,
    // so the Reopen button on the card cannot be got at for them.
    if (body.action === 'reopen_number') {
      return NextResponse.json({ ok: true, job: await reopenJobByNumber(body.jobNumber, who(s)) });
    }
    if (body.action === 'invoice_client') {
      // Raising an invoice is money leaving the building — admin only.
      if (!s.full) return NextResponse.json({ error: 'Only an admin can invoice a client.' }, { status: 403 });
      return NextResponse.json({ ok: true, ...(await invoiceClientJobs(body.clientId, body, who(s))) });
    }
    // The password a client's people enter to open their delivery portal. Admin
    // only: it decides who can see a company's deliveries and invoices. Setting a
    // new one signs everyone out of the portal; an empty password switches it off.
    if (body.action === 'client_portal_password') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can set a portal password.' }, { status: 403 });
      const { setClientPassword, clearClientPassword } = await import('../../../../lib/client-portal-auth');
      if (body.clear) await clearClientPassword(body.clientId);
      else await setClientPassword(body.clientId, body.password);
      return NextResponse.json({ ok: true });
    }
    if (body.action === 'client') {
      // Open to all staff on purpose. A client is a company name — gating it
      // behind an admin is the exact friction that sends someone back to paper
      // when a new company calls mid-shift.
      return NextResponse.json({ ok: true, client: await upsertClient(body) });
    }
    // Add a driver from a name and a mobile number, and text them the link that
    // signs their phone in. No account for them to create, no password for them
    // to forget — that friction is exactly what kept drivers on paper.
    if (body.action === 'driver_phone' || body.action === 'driver_link') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can add or remove a driver.' }, { status: 403 });
      let d;
      try {
        d = body.action === 'driver_phone'
          ? await addDriverByPhone({ name: body.name, phone: body.phone, force: body.force === true })
          : (await listDriversForOffice()).find((x) => x.id === Number(body.driverId));
      } catch (e) {
        // A name we already have is not an error to shrug at: the page has to be
        // able to offer the change-number button instead of the add button.
        if (e?.code === 'DRIVER_NAME_TAKEN') {
          return NextResponse.json({ error: e.message, code: e.code, driver: e.driver }, { status: 409 });
        }
        throw e;
      }
      if (!d) return NextResponse.json({ error: 'No such driver.' }, { status: 400 });

      const { token } = await createDriverSignInLink(d.id);
      // The link must point at the dispatch host, not the storefront: an RS
      // Solutions driver following a bargainbay.ca link is the brand leak the
      // separate domain exists to prevent.
      const base = process.env.RS_SITE_URL || `https://${(process.env.DISPATCH_HOSTS || 'dispatch.rssolutions.ca').split(',')[0].trim()}` || SITE_URL;
      const url = `${base.replace(/\/$/, '')}/d/${token}`;
      const host = base.replace(/^https?:\/\//, '').replace(/\/$/, '');
      const text = `RS Solutions - your stops: ${url}\n`
        + `Lost this text? Go to ${host}/driver and sign in with your mobile number.`;

      let sms = { ok: false, skipped: true };
      if (d.phone) sms = await sendSms({ to: driverSmsNumber(d.phone), body: text });
      // The link is ALWAYS returned so the office can read it out or paste it
      // into WhatsApp when Twilio is unconfigured or a send fails — a driver
      // must never be stuck because a text didn't land.
      return NextResponse.json({
        ok: true, driver: d, url,
        texted: !!sms.ok,
        smsConfigured: smsConfigured(),
        smsError: sms.ok ? null : (sms.error || sms.reason || null)
      });
    }
    // A driver's new phone. The account, and everything hanging off it, stays.
    if (body.action === 'driver_rephone') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can change a driver’s number.' }, { status: 403 });
      try {
        const driver = await changeDriverPhone(body.driverId, body.phone);
        return NextResponse.json({ ok: true, driver });
      } catch (e) {
        if (e?.code === 'PHONE_TAKEN') {
          return NextResponse.json({ error: e.message, code: e.code, driver: e.driver }, { status: 409 });
        }
        throw e;
      }
    }
    // The repair for a driver who was already added twice.
    // What an hour of a driver costs is PAY, so it sits behind the same gate as
    // the hours and the Profit tab — not the staff-level gate the van rates use.
    // A truck's day rate is a fact about a truck; a person's rate is their wage.
    if (body.action === 'driver_owner') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can change that.' }, { status: 403 });
      try { return NextResponse.json({ ok: true, driver: await setPaidAsOwner(body.driverId, body.paidAsOwner) }); }
      catch (e) { return NextResponse.json({ error: e?.message || 'Could not save that.' }, { status: 400 }); }
    }
    // "Head to base first": put the base on this driver's day as their first stop.
    if (body.action === 'base_stop') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ''))) return NextResponse.json({ error: 'Which day?' }, { status: 400 });
      try { return NextResponse.json({ ok: true, ...(await addBaseStop(body.date, body.driverId || null, body.baseKey || 'cda', who(s))) }); }
      catch (e) { return NextResponse.json({ error: e?.message || 'Could not add the base stop.' }, { status: 400 }); }
    }
    if (body.action === 'driver_rate') {
      if (!s.full) {
        return NextResponse.json({ error: 'Only an admin can set a driver\'s rate.' }, { status: 403 });
      }
      try {
        return NextResponse.json({ ok: true, driver: await setDriverRate(body.driverId, body.hourlyRate) });
      } catch (e) {
        return NextResponse.json({ error: e?.message || 'Could not save that rate.' }, { status: 400 });
      }
    }
    // The yard, and the stop that ends a run there.
    if (body.action === 'bases') {
      try {
        return NextResponse.json({ ok: true, bases: await saveBases(body.bases) });
      } catch (e) {
        return NextResponse.json({ error: e?.message || 'Could not save those.' }, { status: 400 });
      }
    }
    if (body.action === 'return_to_base') {
      try {
        return NextResponse.json({
          ok: true,
          ...(await addReturnToBase({
            date: body.date, assignments: body.assignments, createdBy: s?.name || s?.email || null
          }))
        });
      } catch (e) {
        return NextResponse.json({ error: e?.message || 'Could not add that.' }, { status: 400 });
      }
    }
    // A shift for somebody who never clocked on. Same gate as the hours: it is
    // pay, not a board setting.
    if (body.action === 'shift_create') {
      if (!isAdmin(s)) {
        return NextResponse.json({ error: 'Only an admin can add shift hours.' }, { status: 403 });
      }
      try {
        return NextResponse.json({
          ok: true, shift: await createShift(body, s?.name || s?.email || null)
        });
      } catch (e) {
        return NextResponse.json({ error: e?.message || 'Could not add that shift.' }, { status: 400 });
      }
    }
    // Give deliveries already on the board the amount their sale billed for the
    // services on them. Preview first (the default); `apply: true` writes. Admin.
    if (body.action === 'fill_charges') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can set what a delivery bills.' }, { status: 403 });
      try {
        const { fillDeliveryCharges } = await import('../../../../lib/jobs');
        return NextResponse.json({ ok: true, ...(await fillDeliveryCharges({ dryRun: body.apply !== true, by: s?.name || s?.email || null })) });
      } catch (e) {
        return NextResponse.json({ error: e?.message || 'Could not do that.' }, { status: 400 });
      }
    }
    // Correcting a shift the driver's taps got wrong.
    if (body.action === 'shift_times') {
      if (!s.full) {
        return NextResponse.json({ error: 'Only an admin can change shift hours.' }, { status: 403 });
      }
      try {
        // `who()` returns an OBJECT, and every other caller takes it as one.
        // `edited_by` is a text column, so passing it straight through wrote
        // the literal "[object Object]" against every correction.
        return NextResponse.json({
          ok: true, shift: await setShiftTimes(body.shiftId, body, s?.name || s?.email || null)
        });
      } catch (e) {
        return NextResponse.json({ error: e?.message || 'Could not save that shift.' }, { status: 400 });
      }
    }
    // Two shifts that were one day. Same gate as correcting the hours: it is pay.
    if (body.action === 'shift_merge') {
      if (!s.full) {
        return NextResponse.json({ error: 'Only an admin can merge shifts.' }, { status: 403 });
      }
      try {
        return NextResponse.json({
          ok: true, shift: await mergeShifts(body.firstId, body.secondId, s?.name || s?.email || null)
        });
      } catch (e) {
        return NextResponse.json({ error: e?.message || 'Could not merge those shifts.' }, { status: 400 });
      }
    }
    if (body.action === 'driver_merge') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can merge driver accounts.' }, { status: 403 });
      return NextResponse.json({ ok: true, ...(await mergeDrivers(body.keepId, body.dropId)) });
    }
    // Gas, and anything else the day cost that isn't attached to one stop.
    if (body.action === 'expense') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can record costs.' }, { status: 403 });
      return NextResponse.json({ ok: true, expense: await addExpense(body, who(s)) });
    }
    if (body.action === 'delete_expense') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can remove a cost.' }, { status: 403 });
      return NextResponse.json({ ok: true, ...(await deleteExpense(body.id)) });
    }
    // A van. Staff-level like a client — it is a name for a truck, not an
    // access grant — and the odometer readings are meaningless without it.
    // The Google review link the driver's QR code points at. Admin — it is the
    // address customers are sent to, and a wrong one sends every review of the
    // month somewhere else.
    if (body.action === 'review_link') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can set the review link.' }, { status: 403 });
      const raw = String(body.url || '').trim();
      if (raw && !/^https:\/\/\S+$/i.test(raw)) {
        return NextResponse.json({ error: 'Paste the full https:// link from Google.' }, { status: 400 });
      }
      await setSetting('google_review_url', raw.slice(0, 500));
      return NextResponse.json({ ok: true, url: raw });
    }
    if (body.action === 'vehicle') {
      return NextResponse.json({ ok: true, vehicle: await upsertVehicle(body) });
    }
    if (body.action === 'driver') {
      // Making someone a driver IS a permission, so this one stays admin-only.
      if (!s.full) return NextResponse.json({ error: 'Only an admin can add or remove a driver.' }, { status: 403 });
      const email = normalizeEmail(body.email);
      if (!validEmail(email)) return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
      const r = await setDriverByEmail(email, body.on !== false);
      if (!r.ok) return NextResponse.json({ error: r.reason || 'No account with that email — have them sign up first.' }, { status: 400 });
      return NextResponse.json({ ok: true, driver: r.user });
    }
    // Dispatch portal access. ADMIN ONLY, deliberately not `s.full`: handing
    // somebody a login is an access grant, not a dispatch job, and a coordinator
    // appointing another coordinator is how a revoked hire gets back in.
    if (body.action === 'access_grant') {
      if (!isAdmin(s)) return NextResponse.json({ error: 'Only an admin can give someone dispatch access.' }, { status: 403 });
      const email = normalizeEmail(body.email);
      if (!validEmail(email)) return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
      await grantDispatcher({ email, name: body.name, note: body.note, by: s.email });
      return NextResponse.json({ ok: true, dispatchers: await listDispatchers() });
    }
    if (body.action === 'access_revoke') {
      if (!isAdmin(s)) return NextResponse.json({ error: 'Only an admin can take dispatch access away.' }, { status: 403 });
      await revokeDispatcher(body.email, s.email);
      return NextResponse.json({ ok: true, dispatchers: await listDispatchers() });
    }
    // The walkthrough is finished (or was skipped). Written for the person whose
    // session this is and nobody else, and it only ever moves forward.
    //
    // THIS SITS ABOVE THE FALL-THROUGH ON PURPOSE. Everything below is
    // `createJob`, so an action this handler does not recognise does not 400 —
    // it silently books a stop. A new setup-style action added underneath would
    // put a nameless job on the board every time somebody closed a welcome card.
    if (body.action === 'tour_done') {
      await markTourSeen(s);
      return NextResponse.json({ ok: true });
    }
    const job = await createJob({ ...body, createdBy: who(s) });
    return NextResponse.json({ ok: true, job });
  } catch (e) {
    return fail(e);
  }
}

export async function PATCH(req) {
  const s = await staff();
  if (!s) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return noDb();
  let body;
  try { body = await req.json(); } catch { body = {}; }
  const jobId = Number(body.jobId);

  try {
    if (body.action === 'revisit') {
      return NextResponse.json({ ok: true, ...(await bookRevisit(body.ticketId, who(s))) });
    }
    if (body.action === 'ticket_status') {
      return NextResponse.json({ ok: true, ticket: await setTicketStatus(body.ticketId, body.status, who(s)) });
    }
    // Put one column of the day (a driver's, or the unassigned ones) in driving
    // order from a base. Writes the running order and nothing else.
    if (body.action === 'route_day') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ''))) return NextResponse.json({ error: 'Which day?' }, { status: 400 });
      return NextResponse.json({ ok: true, plan: await routeDay(body.date, body.driverId || null, body.baseKey || 'auto', body.firstJobId || null, { dryRun: body.dryRun === true }) });
    }
    if (body.action === 'resequence') {
      return NextResponse.json({ ok: true, ...(await resequence(body.driverId, body.date, body.jobIds, who(s))) });
    }
    // The money the driver said they took, once somebody in the office has it in
    // front of them. THIS is what marks the invoice paid — the driver's report
    // never does. Admin only: it is the moment revenue is booked and a receipt
    // goes to the customer, and that is the line the rest of the app draws
    // around money.
    if (body.action === 'confirm_collection') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can confirm money received.' }, { status: 403 });
      const r = await confirmDoorCollection(body.collectionId, who(s), {
        amount: body.amount, method: body.method
      });
      return NextResponse.json({ ok: true, ...r });
    }
    // It never arrived. The invoice keeps its balance owing, which is the point.
    if (body.action === 'reject_collection') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can write off money the driver reported.' }, { status: 403 });
      const r = await rejectDoorCollection(body.collectionId, who(s), body.note);
      return NextResponse.json({ ok: true, ...r });
    }
    if (!jobId) return NextResponse.json({ error: 'jobId is required.' }, { status: 400 });
    if (body.action === 'assign') {
      if (body.driverId && await isOn(SW.blockUnready)) {
        const missing = await stopMissing(jobId).catch(() => []);
        if (missing.length) return NextResponse.json({ error: `Not ready: ${missing.join(', ')}` }, { status: 400 });
      }
      return NextResponse.json({ ok: true, job: await assignJob(jobId, body, who(s)) });
    }
    // "On the way" pressed on the wrong stop: back to Scheduled, start time cleared.
    if (body.action === 'undo_start') {
      const job = await undoOnTheWay(jobId, who(s));
      if (!job) return NextResponse.json({ error: 'That stop is not on the way.' }, { status: 409 });
      return NextResponse.json({ ok: true, job });
    }
    if (body.action === 'status') {
      const job = await setJobStatus(jobId, body.status, body, who(s));
      // The office finishing a stop has to mean what the driver's Done means.
      // It didn't: the board could mark a delivery done and the Bargain Bay
      // order behind it stayed 'out for delivery' — no delivered email, no
      // units in the sold ledger — because only the phone ever called this.
      // Idempotent, best-effort, and a no-op on a job with no order.
      if (body.status === 'done') markOrderDeliveredForJob(jobId).catch(() => {});
      return NextResponse.json({ ok: true, job });
    }
    // The times, typed in. A driver who forgets to tap Done leaves a stop with
    // no finish time, and the office has been closing those out at whatever
    // moment they noticed — which recorded a two-hour delivery as a five-hour
    // one. The real times are in the WhatsApp group; this is where they land.
    if (body.action === 'times') {
      const job = await setJobTimes(jobId, body, who(s));
      if (job.status === 'done' && body.markDone === true) markOrderDeliveredForJob(jobId).catch(() => {});
      return NextResponse.json({ ok: true, job });
    }
    // The balance collected at the door, recorded against the order's invoice
    // from the board. Staff-level, like recording a payment on the Invoices page
    // — the person who takes the money has to be the person who can log it, or
    // it gets logged tomorrow from a note in someone's pocket.
    if (body.action === 'record_payment') {
      const target = await jobInvoiceForPayment(jobId);
      const payMethod = String(body.method || '').trim();
      const { withPaymentCheck, PaymentCheckError } = await import('../../../../lib/manager-payments');
      let r;
      try {
        r = await withPaymentCheck(target.invoiceId, { method: payMethod, amount: body.amount, isAdmin: false, apply: () => recordInvoicePayment(target.invoiceId, {
          amount: body.amount, method: payMethod, note: body.note
        }) });
      } catch (e) {
        if (e instanceof PaymentCheckError) return NextResponse.json({ error: `${e.message} Nothing was recorded. The owner can record it on the invoice.` }, { status: 409 });
        throw e;
      }
      await noteJobEvent(
        jobId, 'payment',
        `${PAYMENT_METHODS[String(body.method || '').trim()] || 'Payment'} $${Number(body.amount).toFixed(2)} on ${target.invoiceNumber}`
        + (r.fullyPaid ? ' — paid in full' : ` — $${Number(r.balance).toFixed(2)} still owing`),
        who(s)
      );
      return NextResponse.json({ ok: true, invoice: r, invoiceNumber: target.invoiceNumber });
    }
    if (body.action === 'service_complete' || body.action === 'complete') {
      return NextResponse.json({ ok: true, job: await completeJob(jobId, body, who(s)) });
    }
    if (body.action === 'charge') {
      if (!s.full) return NextResponse.json({ error: 'Only an admin can set what a job charges.' }, { status: 403 });
      return NextResponse.json({ ok: true, job: await setJobCharge(jobId, body, who(s)) });
    }
    // Whose work a stop is, on many stops at once. Staff — a client is a company
    // name, the same gate that lets staff add one from inside the job form.
    if (body.action === 'client_bulk') {
      return NextResponse.json({ ok: true, ...(await setJobsClient(body.jobIds, body.clientId, who(s))) });
    }
    if (body.action === 'pay') {
      // Money, so admin only — same line the rest of the app draws.
      if (!s.full) return NextResponse.json({ error: 'Only an admin can set what a job pays.' }, { status: 403 });
      return NextResponse.json({ ok: true, job: await setJobPay(jobId, body, who(s)) });
    }
    // Putting a closed stop back on the board — the counterpart to Cancel and
    // to a driver tapping Done on the wrong card.
    // Correcting a job that already exists — name, phone, address, what's on it.
    // Staff, like creating one: whoever takes the call that says "actually we've
    // moved" has to be able to fix it while the customer is still talking.
    if (body.action === 'edit') {
      // The edit form carries a charge box, and updateJob now honours it — so the
      // money gate has to be applied HERE, where every other money gate is.
      // Editing a job is staff-level on purpose; setting what a client is charged
      // is not, and routing it through a staff action would quietly widen it.
      const patch = s.full ? body : { ...body, chargeAmount: undefined };
      return NextResponse.json({ ok: true, job: await updateJob(jobId, patch, who(s)) });
    }
    if (body.action === 'reopen') {
      return NextResponse.json({ ok: true, job: await reopenJob(jobId, who(s)) });
    }
    // A closed delivery that was really only part of the order. Staff-level: it is
    // the dispatcher's correction, and it moves no money or stock.
    if (body.action === 'partial_delivery') {
      return NextResponse.json({ ok: true, ...(await recordPartialDelivery(jobId, body, who(s))) });
    }
    if (body.action === 'cancel') {
      return NextResponse.json({ ok: true, job: await cancelJob(jobId, body.reason, who(s)) });
    }
    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  } catch (e) {
    return fail(e);
  }
}
