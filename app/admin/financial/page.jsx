import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getSession, isAdmin, canKeepBooks } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { money, torontoToday } from '../../../lib/constants';
import { financialDashboard, hstRemittance, DASH_PERIODS } from '../../../lib/analytics';
import { unpaidPurchaseInvoices } from '../../../lib/finance';
import { consignmentOwed } from '../../../lib/consignment';
import { loadBankroll } from '../../../lib/bankroll-load';
import { getSetting } from '../../../lib/settings';
import DashboardShell from '../../../components/DashboardShell';
import DashboardFilters from '../../../components/DashboardFilters';
import MoneyHeadline from '../../../components/MoneyHeadline';
import FinancialKpis from '../../../components/FinancialKpis';
import FinInsights from '../../../components/FinInsights';
import FinFoldBar from '../../../components/FinFoldBar';
import OpsSection from '../../../components/OpsSection';
import TaxOwed from '../../../components/TaxOwed';
import { HBars } from '../../../components/charts';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Money — Bargain Bay' };
const periodLabel = (key) => (DASH_PERIODS.find((p) => p.key === key) || {}).label || '';
const methodLabel = (m) => ({ etransfer: 'E-transfer', cash: 'Cash', in_person: 'In person', card: 'Card', unspecified: 'Unspecified' }[m] || m);

export default async function FinancialDashboardPage({ searchParams }) {
  const sParams = await searchParams;
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/financial');
  const admin = isAdmin(session);
  if (!(await canKeepBooks(session))) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0 }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) doesn&apos;t have access to the books.</p></div></div>);
  }
  if (!hasDb()) return (<DashboardShell active="financial"><div className="panel">Database not configured.</div></DashboardShell>);

  const period = DASH_PERIODS.some((p) => p.key === sParams?.period) ? sParams.period : 'month';
  let d = null, error = '';
  try { d = await financialDashboard(period); } catch (e) { console.error('financial load failed', e.message); error = 'Could not load financial data.'; }
  if (error || !d) return (<DashboardShell active="financial"><div className="error-box">{error || 'No data.'}</div></DashboardShell>);

  // Each of these can fail on its own; its card then says "not known" instead of showing a zero.
  const [bankroll, owing, consOwed, goal, tax] = await Promise.all([
    loadBankroll().catch((e) => { console.error('bankroll load failed', e.message); return null; }),
    unpaidPurchaseInvoices().catch(() => null),
    consignmentOwed().catch(() => null),
    getSetting('revenue_goal_monthly', 0).catch(() => 0),
    hstRemittance(period).catch(() => null)
  ]);
  const k = d.kpis;
  const ag = d.aging;

  return (
    <DashboardShell active="financial">
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, margin: '0 0 14px' }}>
        <h1 style={{ margin: 0 }}>Money · {periodLabel(period)}</h1>
        <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <a className="btn" href="/admin/bookkeeping">Bookkeeping</a>
          <a className="btn" href="/admin/monthly-pnl">Monthly P&amp;L</a>
          <a className="btn" href="/admin/reports/books">Records pack</a>
        </span>
      </div>
      <DashboardFilters periods={DASH_PERIODS} active={period} />

      <MoneyHeadline d={d} period={period} periodLabel={periodLabel(period)} bankroll={bankroll} owing={owing} consOwed={consOwed} goal={goal} today={torontoToday()} />

      <h2 style={{ margin: '26px 0 8px' }}>How the profit adds up</h2>
      <FinancialKpis d={d} periodLabel={periodLabel(period)} />

      <FinFoldBar />
      <Suspense key={period} fallback={<div className="panel" style={{ marginTop: 18 }}>Loading the detail…</div>}>
        <FinInsights period={period} periodLabel={periodLabel(period)} bankroll={bankroll} admin={admin} />
      </Suspense>

      <OpsSection scope="fin" id="ar" title={`Owed to us and collected · ${money(ag.total)} owing`}>
      <div className="dash-2col">
        <div className="panel">
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Open invoices</h2>
          <HBars money rows={[
            { label: 'Current', value: ag.current, color: 'var(--c1)' },
            { label: '1–30 days overdue', value: ag.d30, color: 'var(--c4)' },
            { label: '31–60 days overdue', value: ag.d60, color: 'var(--c5)' },
            { label: '60+ days overdue', value: ag.d90, color: 'var(--danger)' }
          ]} />
          <p className="hint" style={{ marginTop: 10 }}>Chase under <a href="/admin/invoices" style={{ textDecoration: 'underline' }}>Invoices</a>.</p>
        </div>
        <div className="panel">
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Collected by method · {periodLabel(period)}</h2>
          {d.collections.length === 0
            ? <p className="hint" style={{ marginTop: 0 }}>No money collected in this period.</p>
            : <HBars money rows={d.collections.map((c, i) => ({ label: methodLabel(c.method), value: c.amount, color: ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c6)'][i % 4] }))} />}
          <p className="hint" style={{ marginTop: 10 }}>Total collected: <strong>{money(k.collected)}</strong></p>
        </div>
      </div>
      </OpsSection>

      <OpsSection scope="fin" id="hst" title="HST to send">
        <TaxOwed data={tax} />
      </OpsSection>
    </DashboardShell>
  );
}
