import { lotStock } from '../../lib/lots';
import { LOT_TERMS, LOT_MIN, TRUCKLOAD_MIN, LOT_RATE, TRUCKLOAD_RATE } from '../../lib/lot-rules';
import LotBuilder from '../../components/LotBuilder';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Appliance truckloads and wholesale lots',
  description: `Tested working appliances in lots of ${LOT_MIN} or more, and truckloads, from our Pickering floor.`
};

const pct = (r) => `${Math.round(r * 100)}%`;

export default async function LotsPage() {
  let units = [];
  try { units = await lotStock(); } catch (e) { console.error('lot stock failed', e?.message || e); }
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
