import { redirect } from 'next/navigation';
import { getSession, isAdmin, canKeepBooks } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { money } from '../../../lib/constants';
import { listExpenses, listRecurringExpenses, listUnreviewedExpenses, listExpenseRules, suggestExpenseRules, getLedgerStart, unpaidPurchaseInvoices, EXPENSE_CATEGORIES } from '../../../lib/finance';
import { consignmentOwed } from '../../../lib/consignment';
import PayablesList from '../../../components/PayablesList';
import ConsignmentOwed from '../../../components/ConsignmentOwed';
import { qboStatus } from '../../../lib/qbo';
import { plaidStatus } from '../../../lib/plaid';
import DashboardShell from '../../../components/DashboardShell';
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

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Bookkeeping — Bargain Bay' };

// The working tools: everything here changes a record. The Financial page only reads them.
export default async function BookkeepingPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/bookkeeping');
  const admin = isAdmin(session);
  // A granted accountant works here too. Linking a bank stays admin-only below: it is an access grant.
  if (!(await canKeepBooks(session))) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0 }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) doesn&apos;t have access to the books.</p></div></div>);
  }
  if (!hasDb()) return (<DashboardShell active="financial"><div className="panel">Database not configured.</div></DashboardShell>);

  const [expenses, recurring, unreviewed, rules, ledgerStart, suggestions, owing, consOwed] = await Promise.all([
    listExpenses(1000).catch(() => []), listRecurringExpenses().catch(() => []),
    listUnreviewedExpenses().catch(() => []), listExpenseRules().catch(() => []),
    getLedgerStart().catch(() => ''), suggestExpenseRules().catch(() => []),
    unpaidPurchaseInvoices().catch(() => []), consignmentOwed().catch(() => [])
  ]);
  let bankroll = null;
  try { bankroll = await loadBankroll(); } catch (e) { console.error('bankroll load failed', e.message); }
  let qbo = { configured: false, connected: false };
  try { qbo = await qboStatus(); } catch { /* panel shows setup state */ }
  let plaid = { configured: false, connected: false, institutions: [] };
  try { plaid = await plaidStatus(); } catch { /* panel shows setup state */ }
  const total = (list, key) => money(list.reduce((a, r) => a + Number(r[key] || 0), 0));

  return (
    <DashboardShell active="financial">
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, margin: '0 0 14px' }}>
        <h1 style={{ margin: 0 }}>Bookkeeping</h1>
        <a href="/admin/financial" className="hint" style={{ margin: 0 }}>← Money</a>
      </div>
      <FinFoldBar />
      {bankroll
        ? <Bankroll initial={bankroll} canLink={admin} />
        : <div className="panel"><b>Bankroll</b> could not load. If this is the first time, press <b>Run schema migration</b> on the admin page, then reload.</div>}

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

      <OpsSection scope="fin" id="opex" title="Add or edit expenses" defaultOpen>
      <div className="panel" style={{ marginTop: 18 }}>
        <p className="hint" style={{ marginTop: 0 }}>Bank and card spends arrive on their own. Type in cash and anything the feeds cannot see.</p>
        <ExpenseEditor initial={expenses} recurringInitial={recurring} categories={EXPENSE_CATEGORIES} />
      </div>
      </OpsSection>
    </DashboardShell>
  );
}
