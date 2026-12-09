import { DASHBOARD_TABS } from '../lib/dashboards';
import NavMenu from './NavMenu';
import ClockPill from './ClockPill';
import { GROUPS, pagesFor } from '../lib/nav-registry';

// The dashboards are tabs of ONE page in the portal nav; map the tab to its registry key.
const NAV_KEY = { sales: 'dashboard', fulfilment: 'fulfilment', customers: 'customers', financial: 'financial', marketing: 'marketing' };

// Dark full-bleed wrapper + 5-tab sub-nav for the analytics dashboards.
// `active` = one of the tab keys. `children` is the dashboard body.
export default function DashboardShell({ active, children, salesOnly = false }) {
  // Sales associates get the Sales tab only — the other dashboards are
  // cost/margin/payroll territory.
  const tabs = salesOnly ? DASHBOARD_TABS.filter((t) => t.key === 'sales') : DASHBOARD_TABS;
  return (
    <div className="dboard">
      <div className="dboard-bar">
        <div className="dboard-brand">
          <b>Bargain Bay</b><span>{salesOnly ? 'Sales' : 'Owner'} analytics</span>
        </div>
      </div>
      {/* The same grouped menu and page search as the rest of the portal. */}
      <div className="dboard-menu">
        <NavMenu groups={GROUPS} pages={pagesFor({ salesOnly })} active={NAV_KEY[active] || active} showRecordSearch />
        <a href="/" className="admin-nav-link">View store →</a>
        <ClockPill />
      </div>

      <nav className="dnav" aria-label="Dashboards">
        {tabs.map((t) => (
          <a
            key={t.key}
            href={t.built ? t.href : `${t.href}`}
            className={'dtab' + (t.key === active ? ' active' : '') + (t.built ? '' : ' soon')}
            aria-current={t.key === active ? 'page' : undefined}
          >
            <span className="dot" />
            {t.label}
            {t.built ? null : <span className="soon-tag">soon</span>}
          </a>
        ))}
      </nav>

      {children}
    </div>
  );
}

// Reusable "coming next" body for un-built dashboards.
export function ComingSoon({ title, blurb, points = [] }) {
  return (
    <div className="dboard-soon">
      <div className="panel">
        <h2>{title}</h2>
        <p className="hint" style={{ marginTop: 0 }}>{blurb}</p>
        {points.length > 0 && (
          <ul style={{ textAlign: 'left', margin: '14px auto 0', maxWidth: 380, color: 'var(--muted)', fontSize: 13.5, lineHeight: 1.7 }}>
            {points.map((p, i) => <li key={i}>{p}</li>)}
          </ul>
        )}
        <p className="hint" style={{ marginTop: 16 }}>Shipping in an upcoming update.</p>
      </div>
    </div>
  );
}
