// The "stop this alert" link. A GET only shows the button: mail scanners open every link.
import { redirect } from 'next/navigation';
import { cancelStockAlert } from '../../../lib/stock-alerts';
import { verifyLinkToken } from '../../../lib/links';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Stop an arrival alert', robots: { index: false, follow: false } };

export default async function CancelAlert({ searchParams }) {
  const sp = await searchParams;
  const id = String(sp?.i || '');
  const token = String(sp?.t || '');
  const valid = verifyLinkToken('alert', id, token);

  async function stop() {
    'use server';
    await cancelStockAlert(id, token);
    redirect('/alerts/cancel?done=1');
  }

  return (
    <div className="narrow"><div className="panel">
      {sp?.done ? (
        <><h1 style={{ marginTop: 0 }}>Alert stopped</h1><p>You won&apos;t get any more messages about it. <a href="/shop">Back to the shop</a></p></>
      ) : valid ? (
        <><h1 style={{ marginTop: 0 }}>Stop this arrival alert?</h1><form action={stop}><button className="btn accent">Stop the alert</button></form></>
      ) : (
        <><h1 style={{ marginTop: 0 }}>That link isn&apos;t valid</h1><p>Email <a href="mailto:sales@bargainbay.ca">sales@bargainbay.ca</a> and we&apos;ll stop it for you.</p></>
      )}
    </div></div>
  );
}
