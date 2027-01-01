// The ONE list of every page in the owner/sales portal. The grouped nav and the
// ⌘K page search are both built from it, so a page can't be in one and not the other.
//
// Adding a page: add it here (group + label + `also` words people would type).
// A page left out of this file is reachable only by URL.
//
// Access flags:  sales: true  -> sales logins may see it (otherwise owner only).
//                admin: true  -> inside a sales-visible page, only for the owner
//                                (used for dispatch's money tabs).
// Dispatch coordinators and accountants keep their own short navs in AdminNav.
// `key` matches AdminNav's `active` prop so the right group lights up.

export const GROUPS = [
  { key: 'dashboards', label: 'Dashboards', href: '/admin/dashboard' },
  // Standalone tabs (no dropdown, straight to the page): Dashboards and Manager.
  { key: 'manager', label: 'Manager', href: '/admin/manager' },
  { key: 'home', label: 'Home' },
  { key: 'sell', label: 'Sell' },
  { key: 'deliver', label: 'Deliver' },
  { key: 'stock', label: 'Stock' },
  { key: 'marketing', label: 'Marketing' },
  { key: 'customers', label: 'Customers' },
  { key: 'people', label: 'People' },
  { key: 'admin', label: 'Reports & admin' }
];

export const PAGES = [
  // ---- Manager (its own tab)
  { key: 'manager', group: 'manager', label: 'Manager', href: '/admin/manager', also: 'general manager ai assistant voice habits command ask' },

  // ---- Home
  { key: 'dashboard', group: 'dashboards', label: 'Dashboards', href: '/admin/dashboard', sales: true, also: 'sales revenue kpi my day quota commission' },
  { key: 'command', group: 'home', label: 'Command board', href: '/admin/command', also: 'today sales target unpaid quotes chase money work board' },
  { key: 'daily-pnl', group: 'home', label: 'Daily P&L', href: '/admin/daily-pnl', also: 'profit loss today did we make money' },
  { key: 'team', group: 'home', label: 'Team chat', href: '/team', sales: true, also: 'board posts messages announcements crew' },
  { key: 'copilot', group: 'home', label: 'Sarah (phone agent)', href: '/admin/agent', also: 'sarah ai phone agent copilot' },
  { key: 'village', group: 'home', label: 'Agent village', href: '/admin/agent-floor', also: 'agents jobs assistants floor game' },

  // ---- Sell
  { key: 'crm', group: 'sell', label: 'CRM', href: '/admin/crm', sales: true, also: 'leads contacts pipeline import whatsapp facebook marketplace calls who is waiting customers' },
  { key: 'quotes', group: 'sell', label: 'Quotes', href: '/admin/quotes', sales: true, also: 'quote estimate won lost expired' },
  { key: 'invoices', group: 'sell', label: 'Invoices', href: '/admin/invoices', sales: true, also: 'invoice bill refund mark paid void inv' },
  { key: 'orders', group: 'sell', label: 'Orders', href: '/admin/orders', sales: true, also: 'order board bb ready out for delivery cancel pickup' },
  { key: 'payments-in', group: 'sell', label: 'Payments in', href: '/admin/payments-in', sales: true, also: 'etransfer e-transfer deposit bank match confirm payment' },
  { key: 'card-payments', group: 'sell', label: 'Card payments', href: '/admin/card-payments', sales: true, also: 'clover card declined failed online payment did not go through' },
  { key: 'offers', group: 'sell', label: 'Offers', href: '/admin/offers', sales: true, also: 'price offered accept counter decline' },
  { key: 'carts', group: 'sell', label: 'Abandoned carts', href: '/admin/abandoned-carts', sales: true, also: 'left behind cart phone clear' },
  { key: 'rep-view', group: 'sell', label: 'Rep screens', href: '/sales', also: 'view as rep to do list dashboard john live' },
  { key: 'my-leads', group: 'sell', label: 'My leads', href: '/sales/leads', sales: true, also: 'call list daily leads' },
  { key: 'partner-leads', group: 'sell', label: 'Partner leads', href: '/admin/partner-leads', sales: true, also: 'warm leads claim lead generators' },
  { key: 'lead-log', group: 'sell', label: 'Lead log', href: '/admin/lead-log', sales: true, also: 'inbound leads bought lost no stock facebook phone' },
  { key: 'bookings', group: 'sell', label: 'Bookings', href: '/admin/bookings', sales: true, also: 'appointments booking calendar' },
  { key: 'flow-leads', group: 'sell', label: 'Call now', href: '/admin/flow-leads', sales: true, also: 'callback queue next lead to call speed' },
  { key: 'flow-sales', group: 'sell', label: 'Follow-ups', href: '/admin/flow-sales', sales: true, also: 'lost sales expiring quotes follow up' },
  { key: 'store-credit', group: 'sell', label: 'Store credit', href: '/admin/store-credit', also: 'credit code gift balance' },

  // ---- Deliver
  { key: 'dispatch', group: 'deliver', label: 'Dispatch board', href: '/admin/dispatch', sales: true, also: 'deliveries drivers run sheet stops assign schedule day board' },
  { key: 'flow-delivery', group: 'deliver', label: 'Delivery updates', href: '/admin/flow-delivery', sales: true, also: 'confirm window late unconfirmed client not home crew score' },
  { key: 'flow-office', group: 'deliver', label: 'Cases & switches', href: '/admin/flow-office', sales: true, also: 'customer service cases complaints not ready switches automatic texts off' },
  { key: 'delivery-calls', group: 'deliver', label: 'Delivery calls', href: '/admin/delivery-calls', also: 'call customers before delivery confirm window phone calls' },
  { key: 'dispatch-tickets', group: 'deliver', label: 'Service calls', href: '/admin/dispatch?view=tickets', sales: true, also: 'warranty repair tickets revisit service visit' },
  { key: 'dispatch-import', group: 'deliver', label: 'Import stops', href: '/admin/dispatch?view=import', sales: true, also: 'upload sheet pdf bol freightcom cda client sheet paste' },
  { key: 'dispatch-live', group: 'deliver', label: 'Live driver map', href: '/admin/dispatch?view=live', sales: true, also: 'where is truck van tracker gps location' },
  { key: 'dispatch-stale', group: 'deliver', label: 'Loose ends', href: '/admin/dispatch?view=stale', sales: true, also: 'unclosed stops old stops stale overdue' },
  { key: 'dispatch-times', group: 'deliver', label: 'Stop times & shifts', href: '/admin/dispatch?view=times', admin: true, also: 'time in out on site shifts odometer km fuel' },
  { key: 'dispatch-billing', group: 'deliver', label: 'Client billing', href: '/admin/dispatch?view=billing', admin: true, also: 'bill client weekly invoice transource cda' },
  { key: 'dispatch-pay', group: 'deliver', label: 'Driver pay', href: '/admin/dispatch?view=pay', admin: true, also: 'driver pay per stop owed' },
  { key: 'dispatch-profit', group: 'deliver', label: 'Delivery profit', href: '/admin/dispatch?view=profit', admin: true, also: 'delivery margin gas fuel cost revenue' },
  { key: 'dispatch-setup', group: 'deliver', label: 'Drivers, clients & vans', href: '/admin/dispatch?view=setup', sales: true, also: 'people access add driver client van tracker portal password coordinator' },
  { key: 'fulfilment', group: 'deliver', label: 'Fulfilment dashboard', href: '/admin/fulfilment', also: 'on time rate deliveries pickups' },

  // ---- Stock
  { key: 'intake', group: 'stock', label: 'Intake', href: '/admin/intake', sales: true, also: 'vendor drop off consignment book in purchase invoice upload sync inventory' },
  { key: 'photos', group: 'stock', label: 'Photos', href: '/admin/photos', sales: true, also: 'stock photo to photograph unit photos picture' },
  { key: 'warehouse', group: 'stock', label: 'Warehouse', href: '/admin/warehouse', sales: true, also: 'location spot rack lane labels stickers scan by vendor' },
  { key: 'gaps', group: 'stock', label: 'Stock gaps', href: '/admin/inventory-gaps', sales: true, also: 'needs invoice rs ops tracker mismatch unlinked sale' },
  { key: 'unit-costs', group: 'stock', label: 'Unit costs', href: '/sales/catalog', sales: true, also: 'catalogue cost price what each unit cost' },
  { key: 'price-stickers', group: 'stock', label: 'Price stickers', href: '/admin/price-stickers', sales: true, also: 'print zebra 4x6 labels' },
  { key: 'fb-listings', group: 'stock', label: 'Facebook listings', href: '/admin/fb-listings', sales: true, also: 'marketplace post caption title photos zip' },
  { key: 'parts', group: 'stock', label: 'Parts', href: '/admin/parts', also: 'shelf igniter reorder requests' },
  { key: 'part-costs', group: 'stock', label: 'Part costs', href: '/admin/part-costs', also: 'parts bought for a unit repair cost' },

  // ---- Marketing
  { key: 'marketing', group: 'marketing', label: 'Marketing dashboard', href: '/admin/marketing', also: 'leads ads roas campaigns' },
  { key: 'campaigns', group: 'marketing', label: 'Campaigns', href: '/admin/campaigns', also: 'email sms blast send audience unsubscribe' },
  { key: 'coupons', group: 'marketing', label: 'Coupons', href: '/admin/coupons', also: 'promo code discount affiliate code' },
  { key: 'bundles', group: 'marketing', label: 'Packages', href: '/admin/bundles', also: 'bundle washer dryer pair kitchen set deal' },
  { key: 'giveaway', group: 'marketing', label: 'Giveaway', href: '/admin/giveaway', also: 'contest entries draw winner' },
  { key: 'affiliates', group: 'marketing', label: 'Affiliates', href: '/admin/affiliates', also: 'referral commission payout code' },
  { key: 'partners', group: 'marketing', label: 'Partners', href: '/admin/partner-portfolio', also: 'partner organisations lead generators owed' },
  { key: 'referral-partners', group: 'marketing', label: 'Referral partners', href: '/admin/referral-partners', also: 'referrals partners' },

  // ---- Customers
  { key: 'customers', group: 'customers', label: 'Customers', href: '/admin/customers', also: 'crm list duplicates merge segments retention' },
  { key: 'resellers', group: 'customers', label: 'Resellers', href: '/admin/resellers', also: 'members wholesale applications approve' },
  { key: 'pricing', group: 'customers', label: 'Pricing', href: '/admin/pricing', also: 'member pricing reseller prices wholesale rates public price' },
  { key: 'sales-services', group: 'customers', label: 'Service prices', href: '/admin/sales-services', also: 'install haul away delivery fees service price list' },
  { key: 'marketplace', group: 'customers', label: 'Marketplace sellers', href: '/admin/marketplace', sales: true, also: 'vendors listings review strikes payouts bank claims applications' },

  // ---- People
  { key: 'payroll', group: 'people', label: 'Payroll', href: '/admin/payroll', also: 'pay wages hours shifts clock team clock fix shift paid rates' },
  { key: 'sales-commission', group: 'people', label: 'Rep commission', href: '/admin/sales-commission', also: 'commission sales reps quota' },

  // ---- Reports & admin
  { key: 'reports', group: 'admin', label: 'All reports', href: '/admin/reports', also: 'hub' },
  { key: 'monthly-pnl', group: 'admin', label: 'Monthly P&L', href: '/admin/monthly-pnl', also: 'profit loss month' },
  { key: 'cash-split', group: 'admin', label: 'Where the money goes', href: '/admin/cash-split', also: 'dividends cash split profit' },
  { key: 'pnl', group: 'admin', label: 'Profit & loss', href: '/admin/reports/pnl', also: 'p&l income statement' },
  { key: 'ledger', group: 'admin', label: 'General ledger', href: '/admin/reports/ledger', also: 'trial balance balance sheet owed suppliers consignment' },
  { key: 'books', group: 'admin', label: 'The books', href: '/admin/reports/books', also: 'accountant records csv hst' },
  { key: 'financial', group: 'admin', label: 'Bookkeeping & expenses', href: '/admin/bookkeeping', also: 'expenses hst review bank plaid quickbooks cash sort money' },
  { key: 'bank-reconcile', group: 'admin', label: 'Bank reconciliation', href: '/admin/bank-reconcile', also: 'is the bank reconciled' },
  { key: 'apply-payments', group: 'admin', label: 'Apply supplier payments', href: '/admin/apply-payments', also: 'supplier paid owed' },
  { key: 'suppliers', group: 'admin', label: 'Supplier spend', href: '/admin/reports/suppliers', also: 'vendors purchases spend payables' },
  { key: 'costs', group: 'admin', label: 'Cost list', href: '/admin/costs', also: 'rent utilities bills overhead' },
  { key: 'cost-fix', group: 'admin', label: 'Fix missing costs', href: '/admin/cost-fix', also: 'zero cost sold units' },
  { key: 'audit', group: 'admin', label: 'Change log', href: '/admin/audit', also: 'audit who changed' },
  { key: 'operations', group: 'admin', label: 'Operations', href: '/admin/operations', also: 'staff access roles suppliers purchase orders on order settings clearance' },
  { key: 'security', group: 'admin', label: 'Security', href: '/admin/security', also: 'password two factor' }
];

// Which group lights up for a given `active` value (an AdminNav `active` prop).
export function groupOf(active) {
  const p = PAGES.find((x) => x.key === active);
  return p ? p.group : null;
}

// Pages a login may see. `salesOnly` = a sales login (not owner).
export function pagesFor({ salesOnly = false } = {}) {
  return salesOnly ? PAGES.filter((p) => p.sales) : PAGES;
}

// Score a page against what was typed. Every typed word must be found somewhere
// in the label or the `also` words, matched at the start of a word, so "gas" does
// not find "message". Label hits rank above `also` hits.
export function searchPages(pages, q) {
  const words = String(q || '').toLowerCase().split(/[^a-z0-9&]+/).filter(Boolean);
  if (!words.length) return [];
  const out = [];
  for (const p of pages) {
    const label = p.label.toLowerCase();
    const also = (p.also || '').toLowerCase();
    let score = 0;
    let all = true;
    for (const w of words) {
      const re = new RegExp('(^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      if (label.startsWith(w)) score += 6;
      else if (re.test(label)) score += 4;
      else if (re.test(also)) score += 2;
      else { all = false; break; }
    }
    if (all) out.push({ p, score });
  }
  return out.sort((a, b) => b.score - a.score || a.p.label.localeCompare(b.p.label)).map((x) => x.p);
}
