import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../lib/auth';
import { getAvailable } from '../../../lib/inventory';
import { decorate } from '../../../lib/pricing';
import { priceTag } from '../../../lib/price-tag';
import { specFor, sizeLine } from '../../../lib/model-specs';
import { STAGES } from '../../../lib/stage-prices';
import AdminNav from '../../../components/AdminNav';
import PriceTags from '../../../components/PriceTags';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Price stickers — Bargain Bay', robots: { index: false } };

const noon = (day) => new Date(`${day}T17:00:00Z`);
const day0 = (day) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };

// 4 x 6 price stickers for the floor, filled in from the same prices the site shows. ?skus=A,B ticks those.
// ?stage=pre|boxingDay|boxingWeek prices every sticker as it will be in that holiday stage, lists the units whose
// price changes on the stage's first day (against the day before) and ticks them for reprinting.
export default async function PriceStickersPage({ searchParams }) {
  const sp = await searchParams;
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/price-stickers');
  if (!isStaff(session)) {
    return (<div className="narrow"><div className="panel">
      <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the staff list.</p>
    </div></div>);
  }
  const stage = STAGES.find((s) => s.id === sp?.stage) || null;
  const available = await getAvailable();
  // No session on purpose: a signed-in member must not print their own price onto a public sticker.
  const priced = await decorate(available, undefined, stage ? { at: noon(stage.from) } : {});
  // Width x height x depth on the sticker, only where the model's size is confirmed.
  const units = priced.map((u) => ({ ...u, size: sizeLine(specFor(u)) }));
  let changes = [];
  let tags;
  if (stage) {
    const before = new Map((await decorate(available, undefined, { at: noon(day0(stage.from)) })).map((u) => [u.id, u.price]));
    changes = units.filter((u) => before.has(u.id) && Math.abs(u.price - before.get(u.id)) > 0.005)
      .map((u) => ({ sku: u.id, tag: priceTag(u, stage, before.get(u.id)), was: before.get(u.id), now: u.price }));
    const changed = new Map(changes.map((c) => [c.sku, c]));
    tags = units.map((u) => (changed.has(u.id) ? changed.get(u.id).tag : priceTag(u)));
  } else {
    tags = units.map((u) => priceTag(u));
  }
  tags.sort((a, b) => a.name.localeCompare(b.name) || a.sku.localeCompare(b.sku));
  const preselected = stage ? changes.map((c) => c.sku) : String(sp?.skus || '').split(/[\s,]+/).filter(Boolean);
  const money = (n) => `$${Number(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return (
    <div>
      <AdminNav active="price-stickers" salesOnly={!isAdmin(session)} />
      <div className="panel" style={{ marginBottom: 14 }}>
        <b>Holiday stages:</b>{' '}
        <Link href="/admin/price-stickers">Normal stickers</Link>
        {STAGES.map((s) => <span key={s.id}> · <Link href={`/admin/price-stickers?stage=${s.id}`}>{s.name} ({s.from.slice(5)})</Link></span>)}
        {stage && (
          <div style={{ marginTop: 10, fontSize: 14 }}>
            <b>{stage.name}, from {stage.from}: {changes.length} units change price.</b> They are ticked below. Stickers show the
            {' '}{stage.name} banner, with the old price struck through where it drops.
            {changes.length > 0 && (
              <table className="admin" style={{ marginTop: 8 }}>
                <thead><tr><th>SKU</th><th>Unit</th><th>Model</th><th>Before</th><th>From {stage.from.slice(5)}</th><th></th></tr></thead>
                <tbody>{changes.map((c) => (
                  <tr key={c.sku}><td>{c.sku}</td><td>{c.tag.name}</td><td>{c.tag.model}</td><td>{money(c.was)}</td><td><b>{money(c.now)}</b></td><td>{c.now > c.was ? 'goes back up' : ''}</td></tr>
                ))}</tbody>
              </table>
            )}
            {changes.length === 0 && <p style={{ margin: '6px 0 0' }}>None yet: the stage prices have not been loaded, or nothing drops on that day.</p>}
          </div>
        )}
      </div>
      <PriceTags key={stage?.id || 'normal'} tags={tags} preselected={preselected} />
    </div>
  );
}
