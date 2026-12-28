'use client';
import { usePathname } from 'next/navigation';
import Header from './Header';
import Footer from './Footer';
import ChatWidget from './ChatWidget';
import TeamAssistant from './TeamAssistant';
import CartCapture from './CartCapture';
import RefCapture from './RefCapture';
import CartOfferBar from './CartOfferBar';
import PairPrompt from './PairPrompt';
import StackTables from './StackTables';
import { DASHBOARD_ROUTES } from '../lib/dashboards';

// Decides the page chrome from the route:
//  - analytics dashboards → full-bleed (the page paints its own dark .dboard)
//  - other admin / driver  → no storefront header/footer/chat (clean portal)
//  - everything else       → the normal storefront chrome
//
// The crew's assistant rides on every portal page. It asks the server who is
// signed in and renders nothing for anyone who isn't a driver or staff, so no
// role check is needed here. Not on pages that exist to be printed.
const PAPER = /\/(print|labels|price-stickers|pod|packing-slip)(\/|$)/;

export default function SiteChrome({ children, promo = null, categories = null, season = null }) {
  const path = usePathname() || '';
  // A client's delivery page is RS Solutions' own, for people outside the company:
  // no storefront header, no crew assistant, no chat.
  if (path.startsWith('/client/')) return <main className="wrap">{children}</main>;
  // The customer is holding this screen: no crew assistant on it.
  if (path.startsWith('/admin/sign/')) return <main className="wrap">{children}</main>;
  const crew = path.startsWith('/driver') ? <TeamAssistant placement="driver" />
    : PAPER.test(path) ? null : <TeamAssistant />;
  const isDash = DASHBOARD_ROUTES.some((r) => path === r || path.startsWith(r + '/'));
  if (isDash) return <>{children}{crew}<StackTables /></>;
  // The workshop page is RS Solutions' own landing page: it draws its own header
  // and footer, and the storefront's cart, chat and cart-capture have no business on it.
  if (path === '/workshop') return <>{children}</>;
  const isPortal = path.startsWith('/admin') || path.startsWith('/driver') || path.startsWith('/clock') || path.startsWith('/sales') || path.startsWith('/team');
  if (isPortal) return <><main className="wrap">{children}</main>{crew}<StackTables /></>;
  return (
    <>
      {/* No Christmas dress on invoices: some are RS Solutions' own. */}
      <Header promo={promo} categories={categories} season={path.startsWith('/invoice') ? null : season} />
      <main className="wrap">{children}</main>
      <Footer />
      <ChatWidget />
      <CartCapture />
      <RefCapture />
      <CartOfferBar />
      <PairPrompt />
    </>
  );
}
