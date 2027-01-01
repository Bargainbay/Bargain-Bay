// Every report this system produces, in one list.
//
// WHY THIS FILE EXISTS: the reports were all built and most of them were
// unreachable. `/admin/reports/pnl`, `/admin/reports/ledger` and
// `/admin/financial` were in the ACCOUNTANT's nav and in nobody else's, so the
// owner — whose business they describe — could only open them by typing the
// URL. Four fully-built analytics dashboards were flagged `built: false` and
// rendered greyed out with a "SOON" tag beside them.
//
// A report nobody can find is a report nobody reads, and "type this URL" is not
// something to hand a client. So the list lives here, one entry per report, and
// the hub at /admin/reports renders it.
//
// Each entry says WHAT QUESTION IT ANSWERS rather than what it is called. "P&L"
// is a name; "did we make money, and on what" is why somebody clicks.
export const REPORT_GROUPS = [
  {
    key: 'calls',
    title: 'Phone calls',
    blurb: 'What was said between the delivery crew and clients.',
    reports: [
      { key: 'delivery-calls', label: 'Delivery calls', href: '/admin/delivery-calls',
        asks: 'What was actually said between the driver and the client?',
        note: 'Every call placed through the delivery number, with the recording.' }
    ]
  },
  {
    key: 'money',
    title: 'The money',
    blurb: 'What the business earned, owes and is owed.',
    reports: [
      { key: 'daily-pnl', label: 'Daily profit & loss', href: '/admin/daily-pnl',
        asks: 'Did we make or lose money today, as a whole operation?',
        note: 'Product profit and delivery income against delivery costs, staff wages and overhead, one line per day.' },
      { key: 'monthly-pnl', label: 'Monthly P&L by week', href: '/admin/monthly-pnl',
        asks: 'How is this month going week by week, and does it cover the dividends?',
        note: 'Profit 1, 2 and 3 a week to a column, from sales and bills actually paid, with the month target and a late-bill switch.' },
      { key: 'cash-split', label: 'Where the money goes', href: '/admin/cash-split',
        asks: 'How much of what we took in has to go back into product, how much is labour, and how much is really profit?',
        note: 'A running total that splits sales into product to put back, labour set aside for the day worked, running costs and profit, against the bankroll.' },
      { key: 'cost-fix', label: 'Fix missing costs', href: '/admin/cost-fix',
        asks: 'Which sold units are missing their cost, and can we put it back?',
        note: 'Sold units with a $0 or blank cost that hide their real cost from every profit figure. Two previews: reset $0 costs, and fill blanks from the tracker.' },
      { key: 'categorize', label: 'Sort money', href: '/admin/categorize',
        asks: 'Which bank transactions still need a category, and who were they for?',
        note: 'One list of everything waiting, biggest first: tap what it was. Undo, split, and a searchable table of every line.' },
      { key: 'receptionist', label: 'Phone receptionist', href: '/admin/receptionist',
        asks: 'Who is calling, what are we missing, and who answers the phone?',
        note: 'Calls, leads, visits and unanswered questions from the AI receptionist, plus the switch for who picks up.' },
      { key: 'costs', label: 'Cost list', href: '/admin/costs',
        asks: 'What do our regular bills come to per day?',
        note: 'Rent, utilities, insurance, software, loans and fees, each spread over the days it covers.' },
      { key: 'pnl', label: 'Profit & loss', href: '/admin/reports/pnl',
        asks: 'Did we make money this period, and where did it go?',
        note: 'Revenue → cost of goods → gross profit → expenses by category, against the period before.' },
      { key: 'ledger', label: 'General ledger', href: '/admin/reports/ledger',
        asks: 'What does the business own and owe?',
        note: 'Double-entry journal, trial balance and balance sheet — derived from the documents, never typed.' },
      { key: 'partner-portfolio', label: 'Partner portfolio', href: '/admin/partner-portfolio',
        asks: 'How is each partner doing, what do we owe them, and does anything need a look?',
        note: 'Every partner organisation on one page: leads sent and sold, their lead generators one by one, orders, commission earned, paid and owed, duplicates refused, flags, and who changed what.' },
      { key: 'referral-partners', label: 'Referral partners', href: '/admin/referral-partners',
        asks: 'Who sends us clients, and what commission do we owe them?',
        note: 'A partner (e.g. Jayson) is paid a percentage of the profit on every order his clients place. Add partners and put client accounts under them; each partner sees only their own page.' },
      { key: 'store-credit', label: 'Store credit', href: '/admin/store-credit',
        asks: 'How much store credit have we issued, and how much is still out there?',
        note: 'Every code, who it was issued to, what is left on it, and its history. Owed to customers on the balance sheet.' },
      { key: 'card-payments', label: 'Card payments', href: '/admin/card-payments',
        asks: 'Did a customer’s card go through, and if not, what happened?',
        note: 'Every online card attempt: paid, declined, held for a check, or never finished.' },
      { key: 'apply-payments', label: 'Apply supplier payments', href: '/admin/apply-payments',
        asks: 'Which invoice or consigned unit did each supplier payment pay for?',
        note: 'Every bank payment to a supplier: tick what it covered. Fully covered items are marked paid on the day the money left.' },
      { key: 'bank-reconcile', label: 'Is the bank reconciled?', href: '/admin/bank-reconcile',
        asks: 'Is every bank line matched to something, and do we owe suppliers what the books say?',
        note: 'Month by month: deposits matched or not, sent money sorted or not, then each supplier invoiced against paid and what consignment vendors are still owed. Reconciled means the red numbers are zero.' },
      { key: 'hst-backout', label: 'Back out HST (June–Aug sales)', href: '/admin/hst-backout',
        asks: 'Which old sales were saved with no HST, and what would stating it do?',
        note: 'One-time clean-up: shows every invoice from June to August recorded with 0 HST, and carves the 13% out of what the customer paid. Totals never change.' },
      { key: 'books', label: 'The books', href: '/admin/reports/books',
        asks: 'Everything an accountant asks for, downloadable.',
        note: 'Sales, payments, refunds, expenses and stock purchases for a period, each as CSV.' },
      { key: 'bookkeeping', label: 'Bookkeeping', href: '/admin/bookkeeping',
        asks: 'What needs recording: supplier payments, sorting rules, HST, the bank link, cash expenses?',
        note: 'The working tools that used to sit under the Financial page.' },
      { key: 'financial', label: 'Financial dashboard', href: '/admin/financial',
        asks: 'Margin, cash health and what is still unsorted.',
        note: 'The live bankroll first, then receipts, expenses, the HST review queue, and the bank and QuickBooks feeds.' }
    ]
  },
  {
    key: 'marketplace',
    title: 'Marketplace',
    blurb: 'Outside vendors selling on our site.',
    reports: [
      { key: 'marketplace', label: 'Vendors & listings', href: '/admin/marketplace',
        asks: 'Who is selling with us, who needs attention, and what is waiting on me?',
        note: 'Applications, listings to review, strikes due for review, bank accounts to verify and payouts to approve.' }
    ]
  },
  {
    key: 'buying',
    title: 'Buying & suppliers',
    blurb: 'What we ordered, what it cost and who we bought it from.',
    reports: [
      { key: 'spend', label: 'Supplier spend', href: '/admin/reports/suppliers',
        asks: 'What have we spent with each supplier, month by month?',
        note: 'Pre-tax, from purchase invoices, with what is owed and when it falls due.' },
      { key: 'onorder', label: 'On order', href: '/admin/operations#on-order',
        asks: 'What have we ordered that has not arrived?',
        note: 'Outstanding purchase orders, what is late, and the three-way match against invoices.' },
      { key: 'part-costs', label: 'Parts costs', href: '/admin/part-costs',
        asks: 'What did we spend on parts for this unit?',
        note: 'Record a part that was bought for a specific unit. It flows into the unit\'s Total Cost on the tracker and every profit figure.' },
      { key: 'reorder', label: 'Parts to reorder', href: '/admin/parts',
        asks: 'What is about to run out?',
        note: 'Parts at or below their level, counted on what is available rather than what is on the shelf.' }
    ]
  },
  {
    key: 'selling',
    title: 'Selling',
    blurb: 'Revenue, customers and where the leads come from.',
    reports: [
      { key: 'sales', label: 'Sales dashboard', href: '/admin/dashboard',
        asks: 'What is selling, for how much, and who closed it?',
        note: 'Revenue, deals, top sellers, per-rep and per-lead-source.' },
      { key: 'customers', label: 'Customers', href: '/admin/customers',
        asks: 'Who buys from us, and do they come back?',
        note: 'Retention, segments, geography and the full customer list.' },
      { key: 'marketing', label: 'Marketing', href: '/admin/marketing',
        asks: 'Are the ads paying for themselves?',
        note: 'Campaigns, ad spend and return on ad spend by channel.' },
      { key: 'lead-log', label: 'Lead log', href: '/admin/lead-log',
        asks: 'How many leads came in, from where, how many bought, and how many did we lose because we had no stock?',
        note: 'Every inbound lead written down the day it arrives, with what they asked for. Bought is worked out from the orders; "no stock" is counted on its own.' }
    ]
  },
  {
    key: 'operations',
    title: 'Operations',
    blurb: 'Getting it out of the door, and what that costs.',
    reports: [
      { key: 'fulfilment', label: 'Fulfilment', href: '/admin/fulfilment',
        asks: 'Are deliveries going out on time?',
        note: 'Deliveries, pickups and the on-time rate.' },
      { key: 'dispatch', label: 'Dispatch profit', href: '/admin/dispatch',
        asks: 'Does the delivery side make money?',
        note: 'Revenue against driver pay and fuel, per day, week and month — on the Profit tab.' },
      { key: 'payroll', label: 'Payroll', href: '/admin/payroll',
        asks: 'What are we paying people?',
        note: 'Piece rate for shop work and per-delivery for drivers.' },
      { key: 'gaps', label: 'Stock gaps', href: '/admin/inventory-gaps',
        asks: 'Where do RS Ops, the tracker and the invoices disagree?',
        note: 'Units with no invoice, sales with no unit, and fills waiting for approval.' },
      { key: 'manager', label: 'Voice Manager', href: '/admin/manager',
        asks: 'What is wrong with the business right now, and can the manager ring me about it?',
        note: 'One scan of the site, the stock, the scheduled jobs and dispatch. The manager phones you when something is worth a call, and fixes the safe things you tell it to.' },
      { key: 'manager-brief', label: 'Manager morning brief', href: '/admin/manager/brief',
        asks: 'What did the manager do, what needs me, who should we ring next, and where are sales leaking?',
        note: 'One read-only page: what it did in the last day, the ranked list of leads and abandoned carts to call, what buyers wanted that we did not have, weak listings, and units to reprice. Changes nothing.' },
      { key: 'audit', label: 'Change log', href: '/admin/audit',
        asks: 'Who changed that price, refunded that invoice, edited that order?',
        note: 'Every price markdown, invoice edit, payment, void and refund, order edit and coupon change, with who and when.' }
    ]
  }
];

export const ALL_REPORTS = REPORT_GROUPS.flatMap((g) => g.reports);
