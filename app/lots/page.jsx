import { lotStock, canBuyLots } from '../../lib/lots';
import { getSession } from '../../lib/auth';
import { LOT_TERMS, LOT_MIN, TRUCKLOAD_MIN, LOT_RATE, TRUCKLOAD_RATE } from '../../lib/lot-rules';
import LotBuilder from '../../components/LotBuilder';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Appliance truckloads and wholesale lots',
  robots: { index: false, follow: false }
};

const pct = (r) => `${Math.round(r * 100)}%`;

export default async function LotsPage() {
  const session = await getSession();
  if (!(await canBuyLots(session))) {
    return (
      <div className="panel" style={{ maxWidth: 560, margin: '0 auto' }}>
        <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Truckloads &amp; wholesale lots</h1>
        <p>Lots are for approved resellers only.</p>
        {!session && <a className="btn primary" href="/login?next=/lots">Sign in</a>}{' '}
        <a className="btn accent" href="/resellers#apply">Apply as a reseller</a>
      </div>
    );
  }
  let units = [];
  try { units = await lotStock(session); } catch (e) { console.error('lot stock failed', e?.message || e); }
  return (
    <div>
      <h1 style={{ color: 'var(--charcoal)' }}>Truckloads &amp; wholesale lots</h1>
      <p style={{ color: 'var(--muted)', maxWidth: 680 }}>
        Tested working appliances straight from our Pickering floor. <b>{LOT_MIN} to {TRUCKLOAD_MIN - 1} units: {pct(LOT_RATE)} of retail.</b>{' '}
        <b>Truckload, {TRUCKLOAD_MIN} units or more: {pct(TRUCKLOAD_RATE)} of retail.</b> A unit already on sale for less keeps its lower price.
      </p>
      <ul style={{ color: 'var(--muted)', fontSize: 14, paddingLeft: 18 }}>{LOT_TERMS.map((t) => <li key={t}>{t}</li>)}</ul>
      <LotBuilder units={units} />
    </div>
  );
}
