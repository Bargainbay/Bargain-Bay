// The one sorting list (lib/sort-queue.js). Admins and granted accountants, like the categorizer it sits beside.
import { NextResponse } from 'next/server';
import { getSession, canKeepBooks } from '../../../../lib/auth';
import { audit } from '../../../../lib/audit';
import { sortQueue, sortItems, undoSort, nameItems } from '../../../../lib/sort-queue';
import { splitActivity } from '../../../../lib/bank-activity';
import { addCustomCategory } from '../../../../lib/finance';
import { nameTransfersFromEmail, possibleRecipients, LOOK_BACK_DAYS } from '../../../../lib/interac-names';
import { setSetting } from '../../../../lib/settings';

const MAYBE_KEY = 'sort_possible_names';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 200;

export async function GET() {
  const session = await getSession();
  if (!(await canKeepBooks(session))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  try { return NextResponse.json({ ok: true, ...(await sortQueue()) }); }
  catch (e) { return NextResponse.json({ error: e?.message || 'Could not load.' }, { status: 500 }); }
}

export async function POST(req) {
  const session = await getSession();
  if (!(await canKeepBooks(session))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  let b; try { b = await req.json(); } catch { b = {}; }
  const by = session?.email || '';
  try {
    let out = {};
    if (b.action === 'sort') {
      out = await sortItems({ items: b.items, category: b.category, taxMode: b.taxMode, remember: !!b.remember, by });
      await audit(session, { action: 'expense.categorize', entity: 'expense', summary: `Sorted ${out.count} transaction${out.count === 1 ? '' : 's'} as ${b.category}`, detail: { items: b.items, category: b.category, rules: out.rules } });
    } else if (b.action === 'undo') {
      out = await undoSort(b.undo || {});
      await audit(session, { action: 'expense.categorize.undo', entity: 'expense', summary: `Undid sorting of ${out.count} transaction${out.count === 1 ? '' : 's'}` });
    } else if (b.action === 'split') {
      out = await splitActivity(b.activityId, { parts: b.parts, by });
      await audit(session, { action: 'expense.split', entity: 'expense', summary: `Split a $${out.gross} transfer into ${out.parts} parts`, detail: { parts: b.parts } });
    } else if (b.action === 'name') {
      out = await nameItems({ items: b.items, name: b.name });
    } else if (b.action === 'add_category') {
      out = { category: await addCustomCategory(b.name) };
    } else if (b.action === 'find_names') {
      const named = await nameTransfersFromEmail({ days: LOOK_BACK_DAYS });
      if (!named.ok) return NextResponse.json({ error: named.reason || 'Could not read the emails.' }, { status: 502 });
      const maybe = await possibleRecipients().catch(() => ({}));
      await setSetting(MAYBE_KEY, maybe).catch(() => {});
      out = { named: named.named?.length || 0, maybe };
    } else return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
    return NextResponse.json({ ok: true, ...out });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not save.' }, { status: 400 });
  }
}
