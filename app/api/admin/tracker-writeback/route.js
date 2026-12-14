// Admin write-back into the master tracker — mark units Sold (Status + Sold Price
// + Date Sold), reverse a sale after a refund (`unsold`), and/or correct a unit's
// Cost, matched exactly by Item ID. Used for
// the one-time historical Sold cleanup and ongoing manual corrections; also the
// building block for the nightly Sold catch-up sweep.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { loadGrades } from '../../../../lib/grade-pricing';
import { writeSoldRows, writeUnsoldRows, setTrackerCost, setTrackerInvoice, correctTrackerUnit, applyVendorUpliftToTracker, applyVendorListRuleToTracker, applyGradePricingToTracker, applyLikeNewRuleToTracker, applyReturnedStatusToTracker, typedPriceReport, appendTrackerUnits, highestSkuNumber, setTrackerConditions, sheetsConfigured } from '../../../../lib/sheets';
import { correctConsignmentCost, correctConsignmentVendor } from '../../../../lib/consignment';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req) {
  const s = await getSession();
  if (!(s && isAdmin(s))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!sheetsConfigured()) return NextResponse.json({ error: 'Tracker not configured (SHEET_ID / GOOGLE_CREDENTIALS).' }, { status: 400 });
  let b; try { b = await req.json(); } catch { b = {}; }
  const sold = Array.isArray(b.sold) ? b.sold : [];
  // Reverse a sale (refund/return): Status back to 'Tested Working', Sold Price
  // and Date Sold cleared. Accepts ['SKU', ...] or [{ sku }, ...].
  const unsold = (Array.isArray(b.unsold) ? b.unsold : []).map((u) => (typeof u === 'string' ? u : u?.sku));
  // Status written to the `unsold` rows. Default is the reversal of a sale
  // ('Tested Working'); 'Returned to Vendor' is a unit sent back (not our product cost);
  // 'Salvage For Parts Only' takes a unit off the storefront without it being a sale;
  // 'Tested Not Working - Needs Parts' is a unit waiting on a part. Only these
  // listed ones are accepted: a free-text status would silently take stock off the site.
  const UNSOLD_STATUSES = ['Tested Working', 'Salvage For Parts Only', 'Tested Not Working - Needs Parts', 'Returned to Vendor'];
  const unsoldStatus = UNSOLD_STATUSES.includes(b.unsoldStatus) ? b.unsoldStatus : 'Tested Working';
  const costs = Array.isArray(b.costs) ? b.costs : [];
  // Which purchase invoice a unit came in on: [{ sku, invoice, lot?, vendor? }].
  // For a lot RS Ops booked in by hand whose paperwork turned up later — nothing
  // else can write that cell, and until it is written the invoice's own cost
  // check has no units to check. `force` allows overwriting a cell that already
  // names a different invoice; without it, those rows are refused and named.
  const invoices = Array.isArray(b.invoices) ? b.invoices : [];
  // What the appliance IS: [{ sku, model?, make?, description?, category?, serial? }].
  // Identity only — this arm can move no money and can put nothing on sale.
  const corrections = Array.isArray(b.corrections) ? b.corrections : [];
  // Put a vendor's price uplift into the sheet's Suggested Sale Price formula:
  // { vendorUplift: { dryRun?: true (default), revert?: false, vendor?: 'abi' } }.
  // A dry run changes nothing and reports what it would.
  // { typedPrices: true }: READ-ONLY list of the hand-typed Suggested Sale Price
  // cells, each checked against the pricing rules. Writes nothing.
  // { vendorListRule: { dryRun?: true (default), revert?, fixTyped?, allRows?, rows?: [sheet row numbers], vendor? } }: write the
  // retail-percentage rule (VENDOR_LIST_RULES) into the Suggested Sale Price formula.
  // { gradePricing: { dryRun?: true (default), revert? } }: put the GA/GB New Scratch & Dent bump into the
  // Suggested Sale Price formula and fill the Grades tab from RS Ops (lib/grade-pricing.js).
  const gradeRule = b.gradePricing && typeof b.gradePricing === 'object' ? b.gradePricing : null;
  // { likeNewRule: { dryRun?: true (default), revert? } }: add the Like New tier to the Settings tab and
  // make Like New rows read a flat share of retail in the Suggested Sale Price formula.
  const likeRule = b.likeNewRule && typeof b.likeNewRule === 'object' ? b.likeNewRule : null;
  // { returnedStatus: { dryRun?: true (default) } }: add "Returned to Vendor" to the Status dropdown and
  // keep those units' product cost out of Total Cost and the per-lot sums.
  const returnedRule = b.returnedStatus && typeof b.returnedStatus === 'object' ? b.returnedStatus : null;
  // The Condition cell: [{ sku, condition }]. Changes what a unit lists at on the next sync.
  const conditions = Array.isArray(b.conditions) ? b.conditions : [];
  const typedPrices = b.typedPrices === true;
  const listRule = b.vendorListRule && typeof b.vendorListRule === 'object' ? b.vendorListRule : null;
  const vendorUplift = b.vendorUplift && typeof b.vendorUplift === 'object' ? b.vendorUplift : null;
  // Add units found on the floor to an EXISTING lot: { addToLot: { lot, units: [{ make, model,
  // category, description?, retail, condition, status?, invoice?, serial?, notes? }] } }. SKUs carry
  // on from the lot's highest number (appendTrackerUnits also refuses a SKU already on Main).
  // Cost is left blank: these are NEEDS INVOICE rows, same as the rest of a floor-count lot.
  const addToLot = b.addToLot && typeof b.addToLot === 'object' ? b.addToLot : null;
  const ADD_STATUSES = ['Tested Working', 'Untested'];
  try {
    let addRes = null;
    if (addToLot) {
      const lot = String(addToLot.lot || '').trim();
      const list = Array.isArray(addToLot.units) ? addToLot.units : [];
      if (!lot || !list.length || list.length > 20) return NextResponse.json({ error: 'addToLot needs a lot and 1-20 units.' }, { status: 400 });
      for (const u of list) {
        if (!u?.make || !u?.model || !u?.category || !(Number(u.retail) > 0) || !u?.condition) {
          return NextResponse.json({ error: 'Each unit needs make, model, category, retail and condition.' }, { status: 400 });
        }
      }
      const start = await highestSkuNumber(lot);
      const units = list.map((u, i) => ({
        lot, sku: `${lot}-${String(start + i + 1).padStart(3, '0')}`,
        category: u.category, make: u.make, model: u.model,
        description: String(u.description || '').trim() || [u.make, u.model, u.category].filter(Boolean).join(' '),
        serial: u.serial ? String(u.serial).trim() : null,
        invoice: u.invoice || null, retail: Number(u.retail), condition: u.condition, notes: u.notes || null,
        status: ADD_STATUSES.includes(u.status) ? u.status : 'Untested'
      }));
      addRes = await appendTrackerUnits(units);
    }
    // Before the `unsold` writes, so a unit marked returned in the same call has the status to land on.
    const returnedRes = returnedRule ? await applyReturnedStatusToTracker({ dryRun: returnedRule.dryRun !== false }) : null;
    const soldRes = sold.length ? await writeSoldRows(sold) : { written: 0 };
    const unsoldRes = unsold.length ? await writeUnsoldRows(unsold, { status: unsoldStatus }) : { written: 0, missing: [] };
    const costRes = [];
    for (const c of costs) {
      if (!c || !c.sku || c.amount == null) continue;
      const r = await setTrackerCost(String(c.sku), Number(c.amount));
      // A drop-off's cost is also what we owe the vendor and what its price floor is worked from.
      costRes.push({ ...r, consignment: await correctConsignmentCost(String(c.sku), Number(c.amount)) });
    }
    const invoiceRes = invoices.length ? await setTrackerInvoice(invoices, { force: !!b.force }) : null;
    // A vendor put right on the tracker is put right on what we owe, too. Rows
    // the sheet refused or could not find are left alone.
    const consignmentVendors = [];
    for (const u of invoiceRes?.updated || []) {
      const e = invoices.find((x) => x?.sku === u.sku);
      const r = e?.vendor ? await correctConsignmentVendor(u.sku, e.vendor) : null;
      if (r) consignmentVendors.push(r);
    }
    const correctionRes = corrections.length ? await correctTrackerUnit(corrections) : null;
    const conditionRes = conditions.length ? await setTrackerConditions(conditions) : null;
    const typedRes = typedPrices ? await typedPriceReport() : null;
    const upliftRes = vendorUplift
      ? await applyVendorUpliftToTracker({ dryRun: vendorUplift.dryRun !== false, revert: !!vendorUplift.revert, vendorKey: String(vendorUplift.vendor || 'abi').toLowerCase() })
      : null;
    const listRes = listRule
      ? await applyVendorListRuleToTracker({ dryRun: listRule.dryRun !== false, revert: !!listRule.revert, fixTyped: !!listRule.fixTyped, allRows: !!listRule.allRows, rows: Array.isArray(listRule.rows) ? listRule.rows : null, vendorKey: String(listRule.vendor || 'abi').toLowerCase() })
      : null;
    const likeRes = likeRule
      ? await applyLikeNewRuleToTracker({ dryRun: likeRule.dryRun !== false, revert: !!likeRule.revert })
      : null;
    let gradeRes = null;
    if (gradeRule) {
      const { grades, error } = await loadGrades();
      if (error && !Object.keys(grades).length) return NextResponse.json({ error: `RS Ops grades unavailable: ${error}` }, { status: 502 });
      gradeRes = await applyGradePricingToTracker({ grades, dryRun: gradeRule.dryRun !== false, revert: !!gradeRule.revert });
      gradeRes.gradesKnown = Object.keys(grades).length;
    }
    return NextResponse.json({
      ok: true, conditions: conditionRes, returnedStatus: returnedRes, likeNewRule: likeRes, gradePricing: gradeRes, added: addRes, vendorListRule: listRes, soldWritten: soldRes.written, unsoldWritten: unsoldRes.written,
      unsoldMissing: unsoldRes.missing, costsUpdated: costRes, invoices: invoiceRes, consignmentVendors, corrections: correctionRes, vendorUplift: upliftRes, typedPrices: typedRes
    });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Write-back failed.' }, { status: 500 });
  }
}
