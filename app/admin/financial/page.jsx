import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getSession, isAdmin, canKeepBooks } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { money } from '../../../lib/constants';
import { financialDashboard, DASH_PERIODS } from '../../../lib/analytics';
import { listExpenses, listRecurringExpenses, listUnreviewedExpenses, listExpenseRules, suggestExpenseRules, getLedgerStart, unpaidPurchaseInvoices, EXPENSE_CATEGORIES } from '../../../lib/finance';
import { consignmentOwed } from '../../../lib/consignment';
import PayablesList from '../../../components/PayablesList';
import ConsignmentOwed from '../../../components/ConsignmentOwed';
import { qboStatus } from '../../../lib/qbo';
import { plaidStatus } from '../../../lib/plaid';
import DashboardShell from '../../../components/DashboardShell';
import DashboardFilters from '../../../components/DashboardFilters';
import ExpenseEditor from '../../../components/ExpenseEditor';
import QboPanel from '../../../components/QboPanel';
import PlaidPanel from '../../../components/PlaidPanel';
import Bankroll from '../../../components/Bankroll';
import { loadBankroll } from '../../../lib/bankroll-load';
import TaxReview from '../../../components/TaxReview';
import OpsSection from '../../../components/OpsSection';
import FinFoldBar from '../../../components/FinFoldBar';
import ExpenseRules from '../../../components/ExpenseRules';
import RuleSuggestions from '../../../components/RuleSuggestions';
import FinancialKpis from '../../../components/FinancialKpis';
import FinInsights from '../../../components/FinInsights';
import { rollUp } from '../../../lib/category-picks';
import { HBars, TrendChart } from '../../../components/charts';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Financial — Bargain Bay' };
const periodLabel = (key) => (DASH_PERIODS.find((p) => p.key === key) || {}).label || '';
const methodLabel = (m) => ({ etransfer: 'E-transfer', cash: 'Cash', in_person: 'In person', card: 'Card', unspecified: 'Unspecified' }[m] || m);

export default async function FinancialDashboardPage({ searchParams }) {
  const sParams = await searchParams;
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/financial');
  const admin = isAdmin(session);
  // A granted accountant works here too — categorising expenses and answering
  // HST is the job they were brought in to do. The feed connect/disconnect
  // controls stay admin-only below: linking a bank is an access grant.
  if (!(await canKeepBooks(session))) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0 }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) doesn&apos;t have access to the books.</p></div></div>);
  }
  if (!hasDb()) return (<DashboardShell active="financial"><div className="panel">Database not configured.</div></DashboardShell>);

  const period = DASH_PERIODS.some((p) => p.key === sParams?.period) ? sParams.period : 'month';
  let d = null, expenses = [], recurring = [], unreviewed = [], rules = [], ledgerStart = '', suggestions = [], error = '';
  try {
    [d, expenses, recurring, unreviewed, rules, ledgerStart, suggestions] = await Promise.all([
      financialDashboard(period), listExpenses(1000), listRecurringExpenses(),
      listUnreviewedExpenses().catch(() => []),
      listExpenseRules().catch(() => []),
      getLedgerStart().catch(() => ''),
      suggestExpenseRules().catch(() => [])
    ]);
  } catch (e) { console.error('financial load failed', e.message); error = 'Could not load financial data.'; }
  // The bankroll leads the page. If it cannot load (say the migration has not been run), the rest still renders.
  let bankroll = null;
  try { bankroll = await loadBankroll(); } catch (e) { console.error('bankroll load failed', e.message); }
  let qbo = { configured: false, connected: false };
  try { qbo = await qboStatus(); } catch { /* panel shows setup state */ }
  let plaid = { configured: false, connected: false, institutions: [] };
  try { plaid = await plaidStatus(); } catch { /* panel shows setup state */ }
  if (error || !d) return (<DashboardShell active="financial"><div className="error-box">{error || 'No data.'}</div></DashboardShell>);

  const k = d.kpis;
  const ag = d.aging;
  // What we still owe for stock: supplier invoices, and consigned units that have sold. The same lists, and the
  // same "Mark paid" buttons, as the ledger page.
  const [owing, consOwed] = await Promise.all([
    unpaidPurchaseInvoices().catch(() => []),
    consignmentOwed().catch(() => [])
  ]);
  const total = (list, key) => money(list.reduce((a, r) => a + Number(r[key] || 0), 0));
  return (
    <DashboardShell active="financial">
      <FinFoldBar />
      {bankroll
        ? <Bankroll initial={bankroll} canLink={admin} />
        : <div className="panel"><b>Bankroll</b> could not load. If this is the first time, press <b>Run schema migration</b> on the admin page, then reload.</div>}

      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, margin: '18px 0 14px' }}>
        <h1 style={{ margin: 0 }}>Financial health</h1>
        <span className="hint" style={{ margin: 0 }}>P&amp;L for <strong>{periodLabel(period)}</strong></span>
      </div>
      <DashboardFilters periods={DASH_PERIODS} active={period} />

      <FinancialKpis d={d} periodLabel={periodLabel(period)} />

      <OpsSection scope="fin" id="owe-suppliers" title={`Open supplier invoices · ${total(owing, 'total')}`} count={owing.length || null} defaultOpen>
        <div className="panel" style={{ marginTop: 18, maxHeight: 520, overflow: 'auto' }}>
          <p className="hint" style={{ marginTop: 0 }}>Set the day the money left, then press <b>Mark paid</b>. This connects a payment already made to what we owe, and is the only place it is counted; it sends no money. There is no undo button, so check the row first.</p>
          <PayablesList initial={owing} canEdit={admin} />
        </div>
      </OpsSection>

      <OpsSection scope="fin" id="owe-consignment" title={`Consignment units to pay · ${total(consOwed, 'cost')}`} count={consOwed.length || null} defaultOpen>
        <div className="panel" style={{ marginTop: 18, maxHeight: 520, overflow: 'auto' }}>
          <p className="hint" style={{ marginTop: 0 }}>Units a vendor left with us that have sold. Set the day, and the amount if you paid something other than the figure shown, then press <b>Mark paid</b>. <b>Not consigned</b> removes a unit that was ours all along.</p>
          <ConsignmentOwed initial={consOwed} canEdit={admin} />
        </div>
      </OpsSection>

      <Suspense key={period} fallback={<div className="panel" style={{ marginTop: 18 }}>Loading the owner view…</div>}>
        <FinInsights period={period} periodLabel={periodLabel(period)} bankroll={bankroll} admin={admin} />
      </Suspense>

      <OpsSection scope="fin" id="trend" title="Gross profit trend" defaultOpen>
      <div className="panel" style={{ marginTop: 18 }}>
        <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Gross profit trend</h2>
        <TrendChart series={d.series} label="profit" accent="var(--c1)" />
      </div>
      </OpsSection>

      <OpsSection scope="fin" id="ar" title="Accounts receivable and collections" defaultOpen>
      <div className="dash-2col">
        <div className="panel">
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Accounts receivable <span style={{ fontSize: 13, color: 'var(--muted)', fontWeight: 400 }}>(open invoices, now)</span></h2>
          <HBars money rows={[
            { label: 'Current', value: ag.current, color: 'var(--c1)' },
            { label: '1–30 days overdue', value: ag.d30, color: 'var(--c4)' },
            { label: '31–60 days overdue', value: ag.d60, color: 'var(--c5)' },
            { label: '60+ days overdue', value: ag.d90, color: 'var(--danger)' }
          ]} />
          <p className="hint" style={{ marginTop: 10 }}>Total owed: <strong>{money(ag.total)}</strong>. Chase under <a href="/admin/invoices" style={{ textDecoration: 'underline' }}>Invoices</a>.</p>
        </div>
        <div className="panel">
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Collections by method · {periodLabel(period)}</h2>
          {d.collections.length === 0
            ? <p className="hint" style={{ marginTop: 0 }}>No money collected in this period.</p>
            : <HBars money rows={d.collections.map((c, i) => ({ label: methodLabel(c.method), value: c.amount, color: ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c6)'][i % 4] }))} />}
          <p className="hint" style={{ marginTop: 10 }}>Total collected: <strong>{money(k.collected)}</strong></p>
        </div>
      </div>
      </OpsSection>

      <div className="panel" style={{ marginTop: 18, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: 0, color: 'var(--charcoal)' }}>Profit &amp; loss statement</h2>
          <p className="hint" style={{ margin: '2px 0 0' }}>
            Revenue, cost of goods, every expense category, net profit — printable. <b>The books</b> is the full
            records pack, and where you grant an accountant access.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <a className="btn accent" href="/admin/reports/pnl">Open the statement →</a>
          <a className="btn" href="/admin/reports/books">The books →</a>
        </div>
      </div>

      {/* Rules sit above the feeds they govern: what arrives tomorrow depends on
          what's set here today. */}
      {/* Above the rules list: this is where a first bank import gets dealt
          with, and it's the answer to "why am I still doing this by hand". */}
      {suggestions.length > 0 && (
        <OpsSection scope="fin" id="patterns" title="Patterns worth a rule" count={suggestions.length} defaultOpen>
        <div className="panel" style={{ marginTop: 18 }}>
          <RuleSuggestions initial={suggestions} categories={EXPENSE_CATEGORIES} />
        </div>
        </OpsSection>
      )}

      <OpsSection scope="fin" id="rules" title="Sorting rules" count={rules.length || null} defaultOpen>
      <div className="panel" style={{ marginTop: 18 }}>
        <ExpenseRules initial={rules} categories={EXPENSE_CATEGORIES} ledgerStart={ledgerStart} />
      </div>
      </OpsSection>

      {admin && (
        <OpsSection scope="fin" id="plaid" title={plaid.connected ? 'Bank feed — connected' : 'Bank feed — transactions straight from the account'} defaultOpen>
        <div className="panel" style={{ marginTop: 18 }}>
          <PlaidPanel status={plaid} />
        </div>
        </OpsSection>
      )}

      {plaid.connected && (
        <div className="panel" style={{ marginTop: 18, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 320px' }}>
            <h2 style={{ margin: 0, color: 'var(--charcoal)' }}>Sort money</h2>
            <p className="hint" style={{ margin: '4px 0 0' }}>One list of everything still waiting to be sorted. Tap what it was.</p>
          </div>
          <a className="btn accent" href="/admin/categorize">Sort money →</a>
        </div>
      )}

      {/* The review queue sits directly under the feed that fills it: an
          imported row claims no input tax credit until somebody says what tax
          was inside it, and this is where thousands of them get answered. */}
      {unreviewed.length > 0 && (
        <OpsSection scope="fin" id="tax" title="HST to confirm" count={unreviewed.length} defaultOpen>
        <div className="panel" style={{ marginTop: 18 }}>
          <TaxReview initial={unreviewed} />
        </div>
        </OpsSection>
      )}

      {admin && (
        <OpsSection scope="fin" id="qbo" title={qbo.connected ? 'QuickBooks — connected' : 'QuickBooks — automatic expense tracking'} defaultOpen>
        <div className="panel" style={{ marginTop: 18 }}>
          <QboPanel status={qbo} />
        </div>
        </OpsSection>
      )}

      <OpsSection scope="fin" id="opex" title={`Operating expenses · ${periodLabel(period)}`} defaultOpen>
      <div className="panel" style={{ marginTop: 18 }}>
        {d.expensesByCategory.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <HBars money rows={rollUp(d.expensesByCategory).map((e, i) => ({ label: e.main, value: e.amount, color: ['var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)'][i % 5] }))} />
            <details style={{ marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13 }}>Subcategories</summary>
              {rollUp(d.expensesByCategory).map((m) => (
                <p key={m.main} className="hint" style={{ margin: '6px 0 0' }}><b>{m.main} {money(m.amount)}:</b> {m.subs.map((x) => `${x.sub} ${money(x.amount)}`).join(' · ')}</p>
              ))}
            </details>
          </div>
        )}
        <p className="hint" style={{ marginTop: 0 }}>Log expenses to turn gross profit into <strong>true net profit</strong>. With the bank feed or QuickBooks connected above, card and account spends arrive on their own — this manual entry is for cash and anything neither can see.</p>
        <div style={{ marginTop: 10 }}>
          <ExpenseEditor initial={expenses} recurringInitial={recurring} categories={EXPENSE_CATEGORIES} />
        </div>
      </div>
      </OpsSection>
    </DashboardShell>
  );
}
