import { redirect } from 'next/navigation';
import { isAdmin } from '../../../lib/auth';
import { dispatchAccess } from '../../../lib/dispatch-access';
import { hasDb } from '../../../lib/db';
import AdminNav from '../../../components/AdminNav';
import { listDeliveryCalls, deliveryNumber, officeNumber, ringCentralNumber, syncRingCentralRecordings } from '../../../lib/delivery-calls';
import { ringCentralKeys, ringCentralStatus } from '../../../lib/ringcentral';
import { formatPhone, torontoDate, torontoTime } from '../../../lib/constants';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Delivery calls — Bargain Bay' };

export default async function DeliveryCallsPage({ searchParams }) {
  const { session, full, coordinator } = await dispatchAccess();
  if (!session) redirect('/login?next=/admin/delivery-calls');
  if (!full) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0 }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Call recordings are for the owner and the dispatch coordinator.</p></div></div>);
  }
  if (!hasDb()) return <div className="panel">Database not configured.</div>;
  const sp = await searchParams;
  const jobId = Number(sp?.job) || null;
  await syncRingCentralRecordings().catch((e) => console.error('ringcentral recordings', e.message));
  const [calls, number, office, rcNumber] = await Promise.all([listDeliveryCalls({ jobId }), deliveryNumber(), officeNumber(), ringCentralNumber()]);
  const rcOn = !!rcNumber && ringCentralKeys();
  const rcStatus = await ringCentralStatus();
  const admin = isAdmin(session);
  const show = (p) => formatPhone(String(p || '').replace(/^\+1/, ''));
  return (
    <div>
      <AdminNav active="reports" dispatchOnly={coordinator} />
      <div className="panel">
        <h1 style={{ marginTop: 0 }}>Delivery calls</h1>
        <p className="hint">
          {rcOn && <>Driver calls go out from <b>{show(rcNumber)}</b> through RingCentral. </>}
          {rcNumber && !rcOn && <>The RingCentral number is saved but its access key is not added yet, so calls still use Twilio. </>}
          {number
            ? <>On. {rcOn ? 'Call-backs answer on' : 'Clients see'} <b>{show(number)}</b>. Drivers tap Call on the stop, answer their phone and press 1. {!rcOn && 'Both sides are told the call is recorded. '} Call-backs the driver misses go to <b>{show(office)}</b>.</>
            : <>Off. Drivers are still dialling from their own phones, so nothing is recorded. Enter the delivery number below to switch it on.</>}
        </p>
        {rcStatus && (
          <p className="hint" style={rcStatus === 'connected' ? { color: 'green' } : { color: 'crimson' }}>
            RingCentral: {rcStatus}
          </p>
        )}
        {sp?.saved && <p style={{ color: 'green' }}>Saved.</p>}
        {sp?.error && <p style={{ color: 'crimson' }}>{String(sp.error)}</p>}
        {admin && (
          <form method="post" action="/api/admin/delivery-calls" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '12px 0' }}>
            <input name="number" defaultValue={number ? show(number) : ''} placeholder="Delivery number (Twilio)" />
            <input name="office" defaultValue={show(office)} placeholder="Office number for missed call-backs" />
            <input name="rcNumber" defaultValue={rcNumber ? show(rcNumber) : ''} placeholder="RingCentral number (shows caller name)" />
            <button className="btn">Save</button>
          </form>
        )}
        {jobId && <p><a href="/admin/delivery-calls">Show every call</a></p>}
        <div className="table-wrap">
          <table className="admin">
            <thead><tr><th>When</th><th>Direction</th><th>Driver</th><th>Client</th><th>Stop</th><th>Recording</th></tr></thead>
            <tbody>
              {calls.length === 0 && <tr><td colSpan={6} style={{ color: 'var(--muted)' }}>No calls yet.</td></tr>}
              {calls.map((c) => (
                <tr key={c.id}>
                  <td>{torontoDate(c.created_at)} {torontoTime(c.created_at)}</td>
                  <td>{c.direction === 'in' ? 'Client called' : 'Driver called'}</td>
                  <td>{c.driver_name || '—'}</td>
                  <td>{c.customer_name || '—'}<br />{show(c.customer_phone)}</td>
                  <td>{c.job_id ? <a href={`/admin/delivery-calls?job=${c.job_id}`}>{c.job_number || c.job_id}</a> : '—'}</td>
                  <td>{c.recording_sid
                    ? <audio controls preload="none" src={`/api/admin/delivery-calls/recording?id=${c.id}`} />
                    : <span style={{ color: 'var(--muted)' }}>No recording</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
