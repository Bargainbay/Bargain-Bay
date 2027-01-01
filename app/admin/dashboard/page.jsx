import { redirect } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { money } from '../../../lib/constants';
import { revenueDashboard, leadReport, repScorecard, repProfit, profitStepsFor, DASH_PERIODS } from '../../../lib/analytics';
import { getSetting } from '../../../lib/settings';
import { salesTarget } from '../../../lib/monthly-pnl-math';
import { torontoToday } from '../../../lib/constants';
import DashboardShell from '../../../components/DashboardShell';
import AdminNav from '../../../components/AdminNav';
import DashboardFilters from '../../../components/DashboardFilters';
import MyDay from '../../../components/MyDay';
import FlowOfficeStandards from '../../../components/FlowOfficeStandards';
import AbandonedCarts from '../../../components/AbandonedCarts';
import ApprovalRequests from '../../../components/ApprovalRequests';
import GoalEditor from '../../../components/GoalEditor';
import RepScorecard from '../../../components/RepScorecard';
import MyQuota from '../../../components/MyQuota';
import MyProfit from '../../../components/MyProfit';
import TeamProfit from '../../../components/TeamProfit';
import FlatCommission from '../../../components/FlatCommission';
import { flatCommission } from '../../../lib/flat-commission';
import { listReps } from '../../../lib/reps';
import MonthSales from '../../../components/MonthSales';
import DayMoney from '../../../components/DayMoney';
import { withNet } from '../../../lib/day-money';
import ProfitSteps from '../../../components/ProfitSteps';
import LeadSources from '../../../components/LeadSources';
import { Kpi, Donut, Funnel, TrendChart } from '../../../components/charts';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sales — Bargain Bay' };

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const periodLabel = (key) => (DASH_PERIODS.find((p) => p.key === key) || {}).label || '';

function statusClass(s) {
  if (s === 'cancelled') return 'sold';
  if (s === 'pending_payment') return 'warn';
  return 'ok';
}

export default async function SalesDashboardPage({ searchParams }) {
  const sParams = await searchParams;
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/dashboard');
  if (!isStaff(session)) {
    return (
      <div className="narrow"><div className="panel">
        <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
        <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the staff list.</p>
      </div></div>
    );
  }
  // Sales associates see selling performance only — no cost-derived figures.
  const salesOnly = !isAdmin(session);
  if (!hasDb()) {
    return (<DashboardShell active="sales" salesOnly={salesOnly}><div className="panel">Database not configured — set POSTGRES_URL.</div></DashboardShell>);
  }

  const period = DASH_PERIODS.some((p) => p.key === sParams?.period) ? sParams.period : 'month';
  // Two jobs, two tabs: what to do today, and how selling is going. A rep lands on their day.
  const view = ['today', 'performance'].includes(sParams?.view) ? sParams.view
    : sParams?.period ? 'performance' : salesOnly ? 'today' : 'performance';

  let data = null, goal = 0, leads = null, team = null, profit = null, flat = null, repNames = [], steps = null, error = '';
  const who = { name: session.name, email: session.email };
  const now = view === 'today';
  try {
    // Each tab only pays for what it shows. Where the sales came from is not owner-only: it is the selling side's
    // own work.
    [data, goal, leads, team, profit, flat, repNames, steps] = await Promise.all([
      revenueDashboard(period), getSetting('revenue_goal_monthly', 0),
      now ? null : leadReport(period).catch(() => null),
      repScorecard(period, who).catch((e) => { console.error('repScorecard failed', e.message); return null; }),
      // The rep's own gross profit and commission. The whole-team table rides along for an admin only.
      now ? repProfit(who, { all: !salesOnly }).then(withNet).catch((e) => { console.error('repProfit failed', e.message); return null; }) : null,
      now ? flatCommission(who, { all: !salesOnly }).catch((e) => { console.error('flatCommission failed', e.message); return null; }) : null,
      now && !salesOnly ? listReps().catch(() => []) : [],
      !now && !salesOnly ? profitStepsFor(period).catch((e) => { console.error('profitStepsFor failed', e.message); return null; }) : null
    ]);
  } catch (e) {
    console.error('sales dashboard load failed', e.message);
    error = 'Could not load dashboard data — if you just deployed, run the schema migration under Operations.';
  }
  if (error || !data) {
    return (<DashboardShell active="sales" salesOnly={salesOnly}><div className="error-box">{error || 'No data.'}</div></DashboardShell>);
  }

  const k = data.kpis;
  const pipe = data.pipeline;
  const deals = data.deals;
  const vs = data.hasPrev ? ` vs ${data.prevLabel}` : '';
  const goalN = Number(goal) || 0;
  const today = torontoToday();
  const pace = period === 'month' ? salesTarget(today.slice(0, 7), today, goalN) : null;
  const goalPct = pace ? Math.min((k.revenue / pace.target) * 100, 100) : 0;
  const trend = data.series.map((s) => ({ label: s.label, value: s.revenue, hint: `${s.orders} order${s.orders === 1 ? '' : 's'}` }));

  return (
    <DashboardShell active="sales" salesOnly={salesOnly}>
      {/* A sales login lands here, so the whole sales menu has to be on this page. */}
      {salesOnly && <AdminNav active="dashboard" salesOnly />}
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, margin: '0 0 14px' }}>
        <h1 style={{ margin: 0 }}>{now ? 'Sales · today' : `Sales performance · ${periodLabel(period)}`}</h1>
        {!now && vs && <span className="hint" style={{ margin: 0 }}>compared{vs}</span>}
      </div>
      <nav className="dash-filters" aria-label="Sales view">
        <a className={'dash-filter' + (now ? ' active' : '')} aria-current={now ? 'page' : undefined} href="/admin/dashboard?view=today">Today: what to do</a>
        <a className={'dash-filter' + (now ? '' : ' active')} aria-current={now ? undefined : 'page'} href="/admin/dashboard?view=performance">Performance: how it is going</a>
      </nav>

      {/* The board is admin-only, so the way in is too. */}
      {!salesOnly && (
        <a href="/admin/command" className="panel" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', margin: '0 0 18px', background: '#15100d', border: '1px solid #ff7a1a', color: '#fff', textDecoration: 'none' }}>
          <span>
            <b style={{ display: 'block', fontSize: 18 }}>Command board</b>
            <span style={{ fontSize: 13.5, opacity: 0.8 }}>Today&apos;s sales against target, who to chase, follow-ups and goals</span>
          </span>
          <b style={{ color: '#ff9a4d', whiteSpace: 'nowrap' }}>Open →</b>
        </a>
      )}

      {now ? (<>
      {/* Owed to somebody today comes first. */}
      <ApprovalRequests />
      <MyDay />
      <FlowOfficeStandards role="rep" />
      <AbandonedCarts />

      {salesOnly && flat?.me && <FlatCommission initial={flat} />}
      {team?.me && <MyQuota data={team} />}
      {(profit?.company || profit?.me) && <MyProfit initial={profit} />}
      {!salesOnly && <DayMoney />}
      <MonthSales />
      {!salesOnly && flat && <FlatCommission initial={flat} admin repNames={repNames} />}
      {!salesOnly && <TeamProfit data={profit} />}

      <div className="panel" style={{ marginTop: 18 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <h2 style={{ marginTop: 0, marginBottom: 0, color: 'var(--charcoal)' }}>Still to collect</h2>
          <span className="hint" style={{ margin: 0 }}>Everything outstanding right now — not affected by the date filter</span>
        </div>
        <p className="hint" style={{ marginTop: 6 }}>
          An invoice counts as revenue the day it&apos;s written, so the balance below is money
          <b> already in the Revenue figure</b> that hasn&apos;t landed yet — not extra sales on top of it.
          Quotes haven&apos;t been sold and aren&apos;t counted anywhere else.
        </p>
        <div className="dash-kpis" style={{ marginTop: 12 }}>
          <Kpi label="Owed on invoices" value={money(pipe.invoices.total)}
            sub={`${pipe.invoices.count} unpaid${pipe.invoices.overdueCount ? ` · ${pipe.invoices.overdueCount} overdue (${money(pipe.invoices.overdueTotal)})` : ''}`} />
          <Kpi label="Open quotes" value={money(pipe.quotes.total)} sub={`${pipe.quotes.count} awaiting reply — not yet sold`} />
          <Kpi label="Total potential" value={money(pipe.invoices.total + pipe.quotes.total)} sub="owed + quoted" />
        </div>
        {pipe.invoices.overdueCount > 0 && (
          <p className="hint" style={{ marginTop: 10 }}>
            {pipe.invoices.overdueCount} invoice{pipe.invoices.overdueCount === 1 ? ' is' : 's are'} past due —
            chase under <a href="/admin/invoices" style={{ textDecoration: 'underline' }}>Invoices</a>.
          </p>
        )}
      </div>

      </>) : (<>
      <DashboardFilters periods={DASH_PERIODS} active={period} />

      {period === 'month' && (
        <div className="panel" style={{ marginTop: 18 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <h2 style={{ marginTop: 0, marginBottom: 0, color: 'var(--charcoal)' }}>This month against target</h2>
            {!salesOnly && <GoalEditor current={goalN} />}
          </div>
          {pace ? (
            <div style={{ marginTop: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 13.5, marginBottom: 6 }}>
                <span style={{ color: 'var(--charcoal)' }}>{money(k.revenue)} of {money(pace.target)} · <b style={{ color: k.revenue >= pace.byNow ? 'var(--ok)' : 'var(--danger)' }}>{money(Math.abs(k.revenue - pace.byNow))} {k.revenue >= pace.byNow ? 'ahead of' : 'behind'} pace</b></span>
                <span style={{ color: 'var(--muted)' }}>day {pace.day} of {pace.days} · {money(Math.max(pace.target - k.revenue, 0) / Math.max(pace.days - pace.day + 1, 1))} a day from here</span>
              </div>
              <div className="goalbar"><span style={{ width: `${goalPct}%` }} /></div>
            </div>
          ) : (
            <p className="hint" style={{ marginTop: 10 }}>No sales target is set for this month.</p>
          )}
        </div>
      )}

      <div className="dash-kpis">
        <Kpi label={`Sales before tax · ${periodLabel(period)}`} value={money(k.revenue)} delta={k.revenueDelta}
          sub={k.owing > 0
            ? `${money(k.collected)} collected · ${money(k.owing)} still owing (before tax)`
            : 'all collected'} />
        <Kpi label={`Sales with tax · ${periodLabel(period)}`} value={money(k.revenue + k.hstCollected)}
          sub={`includes ${money(k.hstCollected)} HST`} />
        {!salesOnly && (
          <Kpi label="Appliance profit" value={money(k.profit)} delta={k.profitDelta}
            sub={k.unitsWithCost
              ? `${k.marginPct.toFixed(1)}% margin before wages and bills · ${Math.round(k.costCoverage)}% of sales have a cost`
              : 'no cost data yet'} />
        )}
        {salesOnly && (<>
          <Kpi label="Orders" value={k.orders} delta={k.ordersDelta} />
          <Kpi label="Units sold" value={k.units} />
          <Kpi label="Avg order" value={money(k.avgOrder)} delta={k.avgDelta} />
        </>)}
        {!salesOnly && steps && (<>
          <Kpi label="Profit 2 · after delivery and wages" value={money(steps.profit2)}
            sub={`${money(steps.delivery)} delivery · ${money(steps.labour)} wages and contractors`} />
          <Kpi label="Profit 3 · after all expenses" value={money(steps.profit3)}
            sub={`${money(steps.other)} rent, ads and other bills`} />
          <Kpi label={steps.dividend.gap >= 0 ? 'Dividends · covered, spare' : 'Dividends · short by'} value={money(Math.abs(steps.dividend.gap))}
            sub={`Profit 3 needed ${money(steps.dividend.needed)} to draw ${money(steps.dividend.draw)} over ${steps.dividend.days} day${steps.dividend.days === 1 ? '' : 's'} · supports ${money(steps.dividend.supports)}`} />
        </>)}
      </div>

      {!salesOnly && <ProfitSteps steps={steps} period={periodLabel(period)} />}

      <div className="panel" style={{ marginTop: 18 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <h2 style={{ marginTop: 0, marginBottom: 0, color: 'var(--charcoal)' }}>Revenue trend</h2>
          <span className="hint" style={{ margin: 0 }}>{money(k.revenue)} across {data.series.length} {data.unit}{data.series.length === 1 ? '' : 's'}</span>
        </div>
        <div style={{ marginTop: 10 }}><TrendChart series={trend} label="revenue" /></div>
      </div>

      {/* Team: quotas, the scorecard, and who sends the leads */}
      {team ? <RepScorecard data={team} period={periodLabel(period)} admin={!salesOnly} /> : (
        <div className="panel" style={{ marginTop: 18 }}><p className="hint" style={{ margin: 0 }}>The sales team scorecard couldn&apos;t load — try again in a moment.</p></div>
      )}

      <LeadSources data={leads} period={periodLabel(period)} />

      <div className="dash-2col">
        <div className="panel">
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Top sellers · {periodLabel(period)}</h2>
          <div className="table-wrap"><table className="admin">
            <thead><tr><th>Item</th><th style={{ textAlign: 'right' }}>Sold</th><th style={{ textAlign: 'right' }}>Revenue</th></tr></thead>
            <tbody>
              {data.topModels.length === 0 && <tr><td colSpan={3} style={{ color: 'var(--muted)' }}>No sales in this period.</td></tr>}
              {data.topModels.map((m, i) => (
                <tr key={i}><td>{m.title}</td><td style={{ textAlign: 'right' }}>{m.qty}</td><td style={{ textAlign: 'right', fontWeight: 700 }}>{money(m.revenue)}</td></tr>
              ))}
            </tbody>
          </table></div>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Sales by category · {periodLabel(period)}</h2>
          <div className="table-wrap"><table className="admin">
            <thead><tr><th>Category</th><th style={{ textAlign: 'right' }}>Units</th><th style={{ textAlign: 'right' }}>Revenue</th>{!salesOnly && <th style={{ textAlign: 'right' }}>Profit</th>}</tr></thead>
            <tbody>
              {data.byCategory.length === 0 && <tr><td colSpan={salesOnly ? 3 : 4} style={{ color: 'var(--muted)' }}>No sales in this period.</td></tr>}
              {data.byCategory.map((c) => (
                <tr key={c.category}>
                  <td>{c.category}</td><td style={{ textAlign: 'right' }}>{c.units}</td>
                  <td style={{ textAlign: 'right' }}>{money(c.revenue)}</td>
                  {!salesOnly && <td style={{ textAlign: 'right', fontWeight: 700 }}>{money(c.profit)}</td>}
                </tr>
              ))}
            </tbody>
          </table></div>
        </div>
      </div>

      <div className="dash-2col">
        <div className="panel">
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Top customers · {periodLabel(period)}</h2>
          <div className="table-wrap"><table className="admin">
            <thead><tr><th>Customer</th><th>Orders</th><th style={{ textAlign: 'right' }}>Spent</th></tr></thead>
            <tbody>
              {data.topCustomers.length === 0 && <tr><td colSpan={3} style={{ color: 'var(--muted)' }}>No sales in this period.</td></tr>}
              {data.topCustomers.map((c) => (
                <tr key={c.email}>
                  <td>{c.name}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{c.email}</div></td>
                  <td>{c.orders}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>{money(c.spent)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Recent orders</h2>
          <div className="table-wrap"><table className="admin">
            <thead><tr><th>Order</th><th>Customer</th><th>Status</th><th style={{ textAlign: 'right' }}>Total</th></tr></thead>
            <tbody>
              {data.recentOrders.length === 0 && <tr><td colSpan={4} style={{ color: 'var(--muted)' }}>No orders yet.</td></tr>}
              {data.recentOrders.map((o) => (
                <tr key={o.orderNumber}>
                  <td style={{ fontWeight: 700 }}>{o.orderNumber}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{fmtDate(o.createdAt)}</div></td>
                  <td>{o.name}</td>
                  <td><span className={'pill ' + statusClass(o.status)}>{o.status.replace(/_/g, ' ')}</span></td>
                  <td style={{ textAlign: 'right' }}>{money(o.total)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </div>
      </div>

      {data.funnel.quotes > 0 && (<>
      <div className="dash-2col">
        <div className="panel">
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Deals won / lost · {periodLabel(period)}</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
            <Donut
              label="Deals won and lost"
              segments={[
                { label: 'Won', value: deals.won, color: 'var(--c1)' },
                { label: 'Lost', value: deals.lost, color: 'var(--c5)' },
                { label: 'Open', value: deals.open, color: 'var(--c3)' }
              ]}
              centerTop={deals.won + deals.lost > 0 ? `${deals.winRate.toFixed(0)}%` : '—'}
              centerSub={deals.won + deals.lost > 0 ? 'win rate' : 'no quotes'}
            />
            <div style={{ flex: '1 1 160px' }}>
              <div className="legend" style={{ flexDirection: 'column', gap: 8 }}>
                <span className="legend-item"><span className="legend-swatch" style={{ background: 'var(--c1)' }} /> Won — {deals.won} ({money(deals.wonValue)})</span>
                <span className="legend-item"><span className="legend-swatch" style={{ background: 'var(--c5)' }} /> Lost — {deals.lost}</span>
                <span className="legend-item"><span className="legend-swatch" style={{ background: 'var(--c3)' }} /> Open — {deals.open}</span>
              </div>
              <p className="hint" style={{ marginTop: 12 }}>From quotes created this period. Won = accepted/converted; lost = voided/expired.</p>
            </div>
          </div>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Sales funnel · {periodLabel(period)}</h2>
          <Funnel stages={[
            { label: 'Quotes created', value: data.funnel.quotes, color: 'var(--c3)' },
            { label: 'Quotes converted', value: data.funnel.converted, color: 'var(--c2)' },
            { label: 'Invoices paid', value: data.funnel.invoicesPaid, sub: money(data.funnel.paidValue), color: 'var(--c1)' },
            { label: 'Orders delivered', value: data.funnel.delivered, color: 'var(--c6)' }
          ]} />
        </div>
      </div>
      </>)}

      {/* Marketplace money, kept apart from the revenue above on purpose: a seller's sale is the seller's.
          What is ours is the commission and fees; the sellers' sales are shown only so nobody mistakes them
          for revenue. Owner-only, and only once there is something to show. */}
      {!salesOnly && data.marketplace && (data.marketplace.gmv > 0 || data.marketplace.revenue > 0) && (
        <div className="panel" style={{ marginTop: 18 }}>
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Marketplace · {periodLabel(period)}</h2>
          <div className="dash-kpis">
            <Kpi label="Commission + fees earned" value={money(data.marketplace.revenue)} sub={`${money(data.marketplace.commission)} commission · ${money(data.marketplace.fees)} delivery service & insurance`} />
            <Kpi label="Sellers' sales (not our revenue)" value={money(data.marketplace.gmv)} sub={`${data.marketplace.orders} settled order${data.marketplace.orders === 1 ? '' : 's'}`} />
          </div>
          <p className="hint" style={{ marginBottom: 0 }}>Counted when an order is delivered and settled. Our revenue above excludes sellers' items and the HST on them.</p>
        </div>
      )}

      </>)}
    </DashboardShell>
  );
}
