// Opening balances, and the ledger as CSV. Setting the opening balances is
// ADMIN only — it defines what every statement is measured from. Reading is
// open to a granted accountant, which is the point of them being here.
import { NextResponse } from 'next/server';
import { getSession, isAdmin, canKeepBooks } from '../../../../lib/auth';
import { setOpeningBalances, journal, trialBalance, getOpeningBalances } from '../../../../lib/ledger';
import { audit } from '../../../../lib/audit';
import { reader, partialWarning } from '../../../../lib/partial';
import { setPurchaseInvoicePaid, unpaidPurchaseInvoices, renumberPurchaseInvoice } from '../../../../lib/finance';
import { markConsignmentPaid, consignmentOwed, removeConsignmentUnit, addExistingConsignmentUnit } from '../../../../lib/consignment';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req) {
  const s = await getSession();
  if (!(s && isAdmin(s))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  let b; try { b = await req.json(); } catch { b = {}; }
  try {
    if (b.action === 'opening') return NextResponse.json({ ok: true, ...(await setOpeningBalances(b)) });
    // Settling a supplier invoice: it leaves payables and the cash leaves the
    // bank, both dated to the day it was actually paid.
    if (b.action === 'pay_purchase') {
      await setPurchaseInvoicePaid(b.id, b.paidAt);
      return NextResponse.json({ ok: true, unpaid: await unpaidPurchaseInvoices() });
    }
    // The supplier re-wrote an unpaid invoice under a new number.
    if (b.action === 'renumber_purchase') {
      const changed = await renumberPurchaseInvoice(b.id, b.invoiceNumber, b.note);
      await audit(s, { action: 'purchase.renumber', entity: 'purchase_invoice', entityId: String(changed.id), summary: `${changed.was} renumbered ${changed.invoiceNumber}`, detail: changed });
      return NextResponse.json({ ok: true, changed, unpaid: await unpaidPurchaseInvoices() });
    }
    // Settling a consignment vendor: per UNIT, because that is how the deal
    // works — they are paid for the appliance that went out, not for the ones
    // still standing here. Clears 2150 and takes the cash out on the day it
    // actually moved.
    if (b.action === 'pay_consignment') {
      await markConsignmentPaid(b.sku, { paidOn: b.paidOn, amount: b.amount });
      return NextResponse.json({ ok: true, owed: await consignmentOwed() });
    }
    // It was never consigned: booked in as a vendor drop-off when it was our own
    // stock all along (VD-MU7671R18FL, 2026-09-22 — an RQ22A4CSD from
    // S-ORD115612 that we had already paid SecondShop for). The liability never
    // existed, so the row goes rather than being settled: marking it paid would
    // put money in the ledger that never left the bank. Refused once it HAS been
    // settled — that is a real payment and a different conversation.
    if (b.action === 'not_consigned') {
      const gone = await removeConsignmentUnit(b.sku);
      return NextResponse.json({ ok: true, removed: gone, owed: await consignmentOwed() });
    }
    // A vendor's unit that is already on the tracker (booked in some other way) and has to be owed for when it sells.
    if (b.action === 'add_consigned') {
      return NextResponse.json({ ok: true, added: await addExistingConsignmentUnit({ sku: b.sku, vendor: b.vendor, cost: b.cost, createdBy: s.email || null }), owed: await consignmentOwed() });
    }
    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not save.' }, { status: 400 });
  }
}

// Every journal line in the period, one row per line — the general ledger detail
// an accountant works from.
export async function GET(req) {
  const s = await getSession();
  if (!(await canKeepBooks(s))) return new Response('Not authorized', { status: 403 });
  const opening = await getOpeningBalances();
  if (!opening.set) return new Response('Opening balances have not been set.', { status: 400 });
  const to = new URL(req.url).searchParams.get('to')
    || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });

  // One reader for the export, so an unreadable section shows up IN THE FILE.
  // This is the CSV an accountant actually works from; a section silently
  // missing from it is the worst version of the bug lib/partial describes.
  const read = reader('ledger-csv');
  const entries = await journal(opening.asOf, to, read);
  const cell = (v) => {
    const str = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const rows = [];
  // Row 1, before the headers, where Excel opens. A warning three hundred rows
  // down is a warning nobody reads.
  const warning = partialWarning(read.problems);
  if (warning) {
    rows.push([`*** INCOMPLETE — DO NOT FILE FROM THIS FILE. ${warning.text} ***`]);
    rows.push([]);
  }
  rows.push(['Date', 'Account', 'Account name', 'Memo', 'Reference', 'Debit', 'Credit']);
  const { ACCOUNTS } = await import('../../../../lib/ledger');
  for (const e of entries) {
    for (const l of e.lines) {
      rows.push([e.date, l.code, ACCOUNTS[l.code]?.name || '', e.memo, e.ref || '',
                 l.debit ? l.debit.toFixed(2) : '', l.credit ? l.credit.toFixed(2) : '']);
    }
  }
  const tb = await trialBalance(to);
  rows.push([], ['', '', '', 'TOTALS', '', tb.debits.toFixed(2), tb.credits.toFixed(2)]);
  // The totals above balance whether or not a section was dropped — every entry
  // is a balanced pair, so losing a query loses both halves. Say so, rather
  // than letting "it balances" be read as "it is right".
  if (warning) rows.push([], [`*** ${warning.text} ***`]);

  return new Response(rows.map((r) => r.map(cell).join(',')).join('\n'), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="bargain-bay-general-ledger-${opening.asOf}-to-${to}${warning ? '-INCOMPLETE' : ''}.csv"`
    }
  });
}
