import AdminNavShell from './AdminNavShell';
import ClockPill from './ClockPill';
import HubLink from './HubLink';
import NavSignOut from './NavSignOut';
import PendingBadge from './PendingBadge';
import ApprovalsLink from './ApprovalsLink';
import NavMenu from './NavMenu';
import { GROUPS, pagesFor } from '../lib/nav-registry';

// Owner-portal top nav. `active` = 'dashboard' | 'operations' | …
// `salesOnly` renders the sales-associate nav: selling surfaces only.
// `dispatchOnly` renders the dispatch coordinator's nav: the board and nothing
// else. Every other tab would be a link to a page that refuses them, which reads
// as a broken app rather than as a boundary.
export default function AdminNav({ active, salesOnly = false, booksOnly = false, dispatchOnly = false }) {
  const all = [
    { key: 'team', label: 'Team', href: '/team', sales: true },
    { key: 'dashboard', label: 'Dashboards', href: '/admin/dashboard', sales: true },
    { key: 'copilot', label: 'Sarah', href: '/admin/agent' },
    { key: 'manager', label: 'Manager', href: '/admin/manager' },
    { key: 'bookings', label: 'Bookings', href: '/admin/bookings', sales: true },
    // Everyone who reaches out, from every source, in one place.
    { key: 'crm', label: 'CRM', href: '/admin/crm', sales: true },
    { key: 'quotes', label: 'Quotes', href: '/admin/quotes', sales: true },
    { key: 'invoices', label: 'Invoices', href: '/admin/invoices', sales: true },
    // The orders board used to be a fold on the admin-only Operations page, so
    // the people who take the orders couldn't mark one ready or put it on a
    // driver's day. It is its own tab now, for both roles.
    { key: 'orders', label: 'Orders', href: '/admin/orders', sales: true },
    { key: 'payments-in', label: 'Payments in', href: '/admin/payments-in', sales: true },
    { key: 'card-payments', label: 'Card payments', href: '/admin/card-payments', sales: true },
    // Intake was a fold on the admin-only Operations page, so a rep who took in
    // a vendor's drop-off could not book it in or put it on the site. On this
    // tab sales get the vendor drop-off form and the sync button; the
    // "tested working?" queue stays admin (see app/admin/intake/page.jsx).
    { key: 'intake', label: 'Intake', href: '/admin/intake', sales: true },
    // The pictures the site shows: a stock photo per model, our own per unit.
    { key: 'photos', label: 'Photos', href: '/admin/photos', sales: true },
    // What each unit on sale cost us, beside its price. Every sales login (owner, 2026-11-30).
    { key: 'unit-costs', label: 'Unit costs', href: '/sales/catalog', sales: true },
    // Ready-to-post Facebook Marketplace listings (title, caption, photos) for every unit on sale.
    { key: 'fb-listings', label: 'Facebook', href: '/admin/fb-listings', sales: true },
    // 4 x 6 price stickers for the units on the floor, printed on the Zebra.
    { key: 'price-stickers', label: 'Price stickers', href: '/admin/price-stickers', sales: true },
    // The daily call list. Opens for a rep, an admin, or a sales associate who is on the list.
    // Admin: open any rep's Sales Hub screen and to-do list, live.
    { key: 'rep-view', label: 'Rep screens', href: '/sales' },
    { key: 'my-leads', label: 'My leads', href: '/sales/leads', sales: true },
    // Warm leads sent by partners' lead generators: claim one, work it. Sales and reps (it is the customer's sale).
    { key: 'partner-leads', label: 'Partner leads', href: '/admin/partner-leads', sales: true },
    // Every inbound lead written down the day it arrives (phone, Facebook, partners, lead teams), and what became of each:
    // bought, lost, lost for no stock. Staff: it is the customer's sale.
    { key: 'lead-log', label: 'Lead log', href: '/admin/lead-log', sales: true },
    // Where every unit is standing, and the stickers that say so. Staff: finding
    // the fridge for the customer at the counter is a selling job.
    { key: 'warehouse', label: 'Warehouse', href: '/admin/warehouse', sales: true },
    // Where RS Ops, the tracker and the sales invoices disagree about stock.
    // Staff: pointing a sale at the unit that went out is invoice work.
    { key: 'gaps', label: 'Stock gaps', href: '/admin/inventory-gaps', sales: true },
    // The parts shelf — the OFFICE's view (prices, requests, history). Admin: the
    // floor works in RS Ops' own Parts tab against the same records.
    { key: 'parts', label: 'Parts', href: '/admin/parts' },
    // Vendors who sell on our site: applications, listing review, strikes, bank details and
    // payouts. Staff onboard and review; the money tabs inside are admin-only.
    { key: 'marketplace', label: 'Marketplace', href: '/admin/marketplace', sales: true },
    { key: 'campaigns', label: 'Campaigns', href: '/admin/campaigns' },
    { key: 'coupons', label: 'Coupons', href: '/admin/coupons' },
    // Package deals: a washer + dryer pair or a whole kitchen sold together at one price.
    { key: 'bundles', label: 'Packages', href: '/admin/bundles' },
    { key: 'sales-services', label: 'Service prices', href: '/admin/sales-services' },
    { key: 'instagram', label: 'Instagram', href: '/admin/instagram', sales: true },
    { key: 'receptionist', label: 'Receptionist', href: '/admin/receptionist' },
    { key: 'flow-leads', label: 'Call now', href: '/admin/flow-leads', sales: true },
    { key: 'flow-delivery', label: 'Delivery updates', href: '/admin/flow-delivery', sales: true },
    { key: 'flow-sales', label: 'Follow-ups', href: '/admin/flow-sales', sales: true },
    { key: 'flow-office', label: 'Cases & switches', href: '/admin/flow-office', sales: true },
    { key: 'sales-commission', label: 'Rep commission', href: '/admin/sales-commission' },
    // What resellers pay: the four member rates, previewed against live stock, plus one-off prices.
    { key: 'pricing', label: 'Pricing', href: '/admin/pricing' },
    // Who has applied to buy wholesale, who is approved, and what each has bought. Admin: approving
    // one changes what the storefront charges them.
    { key: 'resellers', label: 'Resellers', href: '/admin/resellers' },
    // Prices offered on a unit. Sales and admins accept, counter or decline; sales see no cost.
    { key: 'offers', label: 'Offers', href: '/admin/offers', sales: true },
    // Carts left behind by people we can identify, to phone and clear. Also on the Sales dashboard.
    { key: 'carts', label: 'Abandoned carts', href: '/admin/abandoned-carts', sales: true },
    // The people who promote our stock for a percentage: applications, their codes, what they are owed.
    { key: 'affiliates', label: 'Affiliates', href: '/admin/affiliates' },
    // Every partner organisation, its lead generators, what we owe it. Admin.
    { key: 'partners', label: 'Partners', href: '/admin/partner-portfolio' },
    { key: 'giveaway', label: 'Giveaway', href: '/admin/giveaway' },
    // ONE tab for pay: hours, what each person earned, what is owed and paid, the people and their rates, and where
    // a forgotten clock-out is fixed. Everyone who isn't driving clocks in on /clock. (/admin/team-clock redirects here.)
    { key: 'payroll', label: 'Payroll', href: '/admin/payroll' },
    { key: 'dispatch', label: 'Dispatch', href: '/admin/dispatch', sales: true },
    // ONE tab over every report. The P&L, the general ledger and the financial
    // dashboard were in the accountant's nav below and in nobody else's, so the
    // owner could open the reports describing his own business only by typing
    // the URL. A hub rather than four more tabs: this nav is already long, and
    // a report is something you go looking for rather than work in all day.
    // Looked at every evening, so it gets its own tab rather than hiding in the hub.
    // The cost list that feeds it is one click from that page.
    // The day's money: sales against target, and who to ring for it.
    { key: 'command', label: 'Command board', href: '/admin/command' },
    { key: 'daily-pnl', label: 'Daily P&L', href: '/admin/daily-pnl' },
    { key: 'monthly-pnl', label: 'Monthly P&L', href: '/admin/monthly-pnl' },
    { key: 'cash-split', label: 'Where the money goes', href: '/admin/cash-split' },
    { key: 'reports', label: 'Reports', href: '/admin/reports' },
    // The agent village is its own section: a game-style view of every job and
    // assistant, not a report. Admin only.
    { key: 'village', label: 'Village', href: '/admin/agent-floor' },
    { key: 'operations', label: 'Operations', href: '/admin/operations' }
  ];
  // An accountant gets the books and nothing else — no operations, no dispatch,
  // no selling surfaces. Checked before salesOnly: the two are never both true,
  // but if they ever were, the narrower one should win.
  const items = dispatchOnly
    ? [{ key: 'dispatch', label: 'Dispatch', href: '/admin/dispatch' },
       { key: 'flow-delivery', label: 'Delivery updates', href: '/admin/flow-delivery' },
       { key: 'flow-office', label: 'Cases & switches', href: '/admin/flow-office' },
       { key: 'bookings', label: 'Bookings', href: '/admin/bookings' }]
    : booksOnly
    ? [{ key: 'books', label: 'The books', href: '/admin/reports/books' },
       { key: 'pnl', label: 'Profit & loss', href: '/admin/reports/pnl' },
       { key: 'team', label: 'Team', href: '/team' },
       { key: 'ledger', label: 'Trial balance', href: '/admin/reports/ledger' },
       { key: 'financial', label: 'Expenses', href: '/admin/bookkeeping' }]
    : (salesOnly ? all.filter((i) => i.sales) : all);
  // Owner and sales logins get the grouped nav + page search (lib/nav-registry.js).
  // Coordinators and accountants keep their short flat lists above.
  if (!dispatchOnly && !booksOnly) {
    return (
      <AdminNavShell current={(pagesFor({ salesOnly }).find((p) => p.key === active) || {}).label} collapse>
        <span className="admin-nav-title">{salesOnly ? 'Sales Portal' : 'Owner Portal'}</span>
        <div className="admin-nav-links">
          {salesOnly && <HubLink active={active} />}
          <NavMenu groups={GROUPS} pages={pagesFor({ salesOnly })} active={active} showRecordSearch />
          {!salesOnly && <ApprovalsLink />}
          <a href="/" className="admin-nav-link">View store →</a>
          {/* The clock, for anyone on the team list; hides itself for everyone else. */}
          <ClockPill />
        </div>
      </AdminNavShell>
    );
  }
  return (
    <AdminNavShell current={items.find((i) => i.key === active)?.label} collapse={items.length > 4}>
      <span className="admin-nav-title">{dispatchOnly ? 'Dispatch Portal' : booksOnly ? 'Books' : salesOnly ? 'Sales Portal' : 'Owner Portal'}</span>
      <div className="admin-nav-links">
        {salesOnly && !dispatchOnly && !booksOnly && <HubLink active={active} />}
        {items.map((i) => (
          <a key={i.key} href={i.href} className={'admin-nav-link' + (i.key === active ? ' active' : '')}>
            {i.label}
            {i.key === 'resellers' && <PendingBadge />}
            {i.key === 'offers' && <PendingBadge url="/api/admin/offers?count=1" />}
            {i.key === 'team' && <PendingBadge url="/api/team?summary=1" field="total" />}
          </a>
        ))}
        {/* A coordinator has no storefront to view, and "View store" on an
            rssolutions.ca host is a link into the other company. */}
        {!dispatchOnly && <a href="/" className="admin-nav-link">View store →</a>}
        {dispatchOnly && <NavSignOut />}
        {/* One box over customers, orders, invoices, and quotes (GET → /admin/search).
            Not for an accountant, and not for a coordinator: it reaches surfaces
            their role doesn't cover. */}
        {!booksOnly && !dispatchOnly && <form action="/admin/search" className="admin-nav-search" style={{ marginLeft: 'auto' }}>
          <input name="q" placeholder="Search customer / BB- / INV- / Q-…" aria-label="Search everything"
            style={{ width: 220, padding: '5px 10px', fontSize: 13 }} />
        </form>}
        {/* The clock, for anyone on the team list; hides itself for everyone else. */}
        {!booksOnly && <ClockPill alone={dispatchOnly} />}
      </div>
    </AdminNavShell>
  );
}
