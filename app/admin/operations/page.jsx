import { redirect } from 'next/navigation';
import { getSession, isAdmin } from '../../../lib/auth';
import { hasDb, query } from '../../../lib/db';
import { orderBoard } from '../../../lib/order-board';
import { listClearanceAdmin } from '../../../lib/clearance';
import { listMembers } from '../../../lib/members';
import { listSold } from '../../../lib/catalog-sync';
import { listSalvage } from '../../../lib/salvage';
import AdminNav from '../../../components/AdminNav';
import OpsSection from '../../../components/OpsSection';
import OpsFoldBar from '../../../components/OpsFoldBar';
import MarketingPosters from '../../../components/MarketingPosters';
import { posterCount } from '../../../lib/marketing-assets';
import AdminOrders from '../AdminOrders';
import AdminTools from '../AdminTools';
import StaffAccess from '../../../components/StaffAccess';
import PurchaseOrders from '../../../components/PurchaseOrders';
import Suppliers from '../../../components/Suppliers';
import AdminClearance from '../AdminClearance';
import AdminMembers from '../AdminMembers';
import AdminReconcile from '../AdminReconcile';
import AdminDrivers from '../AdminDrivers';
import AdminSalvage from '../AdminSalvage';
import AdminIntake from '../AdminIntake';
import VendorIntake from '../../../components/VendorIntake';
import PurchaseIntake from '../../../components/PurchaseIntake';
import ComingSoonPanel from '../../../components/ComingSoonPanel';
import IntakeQueue from '../../../components/IntakeQueue';
import { listPendingIntake } from '../../../lib/intake-queue';
import WhoIsBooking from '../../../components/WhoIsBooking';
import { isSharedLogin } from '../../../lib/shared-login';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Operations — Bargain Bay' };

export default async function OperationsPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/operations');
  if (!isAdmin(session)) {
    return (
      <div className="narrow">
        <div className="panel">
          <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
          <p style={{ fontSize: 14 }}>
            Your account ({session.email}) is not on the admin list. Add it to the
            <code> ADMIN_EMAILS</code> environment variable and redeploy.
          </p>
        </div>
      </div>
    );
  }
  if (!hasDb()) {
    return <div><AdminNav active="operations" /><div className="panel">Database not configured — set POSTGRES_URL.</div></div>;
  }
  let reservations = [];
  let clearance = [];
  let members = [];
  let sold = [];
  let salvage = null;
  let needsMigration = false;
  // Orders, drivers, reps and the proof-of-delivery photos, exactly as the
  // Orders tab loads them — one loader, so the two boards can't drift apart.
  const { orders, total, byStatus, pageSize, drivers, reps, degraded } = await orderBoard();
  if (degraded) needsMigration = true;
  try {
    const { rows } = await query(
      `SELECT r.sku, r.expires_at, r.order_id, o.order_number, o.status AS order_status, o.email
         FROM reservations r LEFT JOIN orders o ON o.id = r.order_id
        ORDER BY r.expires_at DESC`
    );
    reservations = rows.map((r) => ({ ...r, expires_at: r.expires_at.toISOString() }));
  } catch (e) {
    console.error('admin load failed (run migration?)', e.message);
    needsMigration = true;
  }
  try {
    clearance = await listClearanceAdmin();
  } catch (e) {
    console.error('clearance load failed (run migration?)', e.message);
    needsMigration = true;
  }
  try {
    members = await listMembers();
  } catch (e) {
    console.error('members load failed (run migration?)', e.message);
    needsMigration = true;
  }
  try {
    sold = await listSold({ pendingOnly: true });
  } catch (e) {
    console.error('sold reconcile load failed (run migration?)', e.message);
    needsMigration = true;
  }
  try {
    salvage = await listSalvage();
  } catch (e) {
    console.error('salvage load failed (run migration?)', e.message);
    needsMigration = true;
  }
  let pendingIntake = [];
  try { pendingIntake = await listPendingIntake(); } catch (e) { console.error('intake queue load failed', e.message); }

  return (
    <div>
      <AdminNav active="operations" />
      {isSharedLogin(session.email) && <WhoIsBooking />}
      {needsMigration && (
        <div className="error-box">
          Could not read all tables — if you just deployed a new feature, run the schema migration below.
        </div>
      )}
      {/* Ten tools stacked end to end, and on most days you want one of them.
          Each fold remembers itself, and all of them start shut — a page that
          opens as ten bars is the point. */}
      <OpsFoldBar />
      <OpsSection id="orders" title="Orders" count={total}>
        <AdminOrders initialOrders={orders} total={total} byStatus={byStatus} pageSize={pageSize} drivers={drivers} reps={reps} />
      </OpsSection>

      <OpsSection id="intake-queue" title="Items waiting to be added" count={pendingIntake.length}>
        <IntakeQueue initialPending={pendingIntake} />
      </OpsSection>

      <OpsSection id="purchase-intake" title="Add stock from a purchase invoice">
        <PurchaseIntake />
      </OpsSection>

      {/* Both halves of intake, so the owner's fold still holds everything.
          The vendor drop-off form is also its own staff tab at /admin/intake —
          one component, so the two can't drift. */}
      {/* Before intake, because an order is what intake is receiving AGAINST —
          and because "what have we ordered that has not arrived" is the
          question this screen could not answer at all. */}
      <OpsSection id="on-order" title="On order">
        <PurchaseOrders />
      </OpsSection>

      {/* Straight after the orders, because it answers the other half of the
          same question: the order says what is coming, this says who it is
          coming from, what we owe them and when it falls due. */}
      <OpsSection id="suppliers" title="Suppliers">
        <Suppliers />
      </OpsSection>

      <OpsSection id="coming-soon" title="Coming soon stock">
        <ComingSoonPanel />
      </OpsSection>

      <OpsSection id="intake" title="Inventory intake">
        <VendorIntake />
        <AdminIntake />
      </OpsSection>

      <OpsSection id="reconcile" title="Tracker reconciliation" count={sold.length}>
        <AdminReconcile initialItems={sold} />
      </OpsSection>

      <OpsSection id="salvage" title="Salvage / parts units" count={salvage?.stats?.availableCount}>
        <AdminSalvage initial={salvage} />
      </OpsSection>

      <OpsSection id="drivers" title="Delivery drivers" count={drivers.length}>
        <AdminDrivers initialDrivers={drivers} />
      </OpsSection>

      <OpsSection id="members" title="Reseller applications"
        count={members.filter((m) => m.member_status === 'pending').length}>
        <AdminMembers initialMembers={members} />
      </OpsSection>

      <OpsSection id="clearance" title="Clearance" count={clearance.filter((c) => c.active).length}>
        <AdminClearance initialItems={clearance} />
      </OpsSection>

      <OpsSection id="posters" title="Marketing posters" count={posterCount()}>
        <MarketingPosters />
      </OpsSection>

      <OpsSection id="tools" title="Reservations &amp; tools" count={reservations.length}>
        <AdminTools initialReservations={reservations} />
      </OpsSection>

      {/* Beside the other tools rather than on a screen of its own — same
          one-page reasoning as dispatch's People & access tab. */}
      <OpsSection id="access" title="Staff access">
        <StaffAccess />
      </OpsSection>
    </div>
  );
}
