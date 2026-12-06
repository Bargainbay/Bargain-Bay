import { redirect } from 'next/navigation';
import { getSession, canKeepBooks } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { sortCategories } from '../../../lib/sort-queue';
import DashboardShell from '../../../components/DashboardShell';
import CategorizeWorkspace from '../../../components/CategorizeWorkspace';
import SortInbox from '../../../components/SortInbox';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sort money — Bargain Bay' };

// ?view=all is the searchable table of every line (history, bulk changes). The default is the to-do list.
export default async function CategorizePage({ searchParams }) {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/categorize');
  if (!(await canKeepBooks(session))) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0 }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) doesn&apos;t have access to the books.</p></div></div>);
  }
  if (!hasDb()) return (<DashboardShell active="financial"><div className="panel">Database not configured.</div></DashboardShell>);
  const sp = (await searchParams) || {};
  const all = sp.view === 'all';
  return (
    <DashboardShell active="financial">
      {/* The to-do list is a list beside the open card; the all-transactions table takes the full width. */}
      <div style={all ? undefined : { maxWidth: 1900, margin: '0 auto' }}>
      <div style={{ display: 'flex', gap: 14, alignItems: 'baseline', flexWrap: 'wrap', margin: '0 0 14px' }}>
        <h1 style={{ margin: 0, marginRight: 8 }}>Sort money</h1>
        <a href="/admin/categorize" className={`dash-filter${all ? '' : ' active'}`}>To sort</a>
        <a href="/admin/categorize?view=all" className={`dash-filter${all ? ' active' : ''}`}>All transactions</a>
        <a href="/admin/financial" className="hint" style={{ marginLeft: 'auto' }}>← Financial health</a>
      </div>
      {all ? <CategorizeWorkspace categories={await sortCategories()} /> : <SortInbox initialPeriod={String(sp.period || 'all')} />}
      </div>
    </DashboardShell>
  );
}
