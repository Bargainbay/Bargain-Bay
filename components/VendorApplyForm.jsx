'use client';
import { useState } from 'react';
import { checkBusinessIds } from '../lib/business-ids';
import HoneypotField, { HONEYPOT_FIELD } from './HoneypotField';
import AgreementScroll from './AgreementScroll';
import { gaEnquiry } from '../lib/gtag';

const BLANK = {
  legalName: '', tradeName: '', businessNo: '', hstNo: '', sourceOfGoods: '', contactName: '', contactEmail: '',
  contactPhone: '', address: '', city: '', postal: ''
};
const SOURCES = ['Liquidation / overstock', 'Dealer or retailer overstock', 'Trade-ins and customer returns', 'Refurbishing used units', 'Manufacturer / distributor', 'Other'];

// `policies` = the required seller documents in force: [{ slug, title, version, sections }], passed in by the page.
export default function VendorApplyForm({ policies = [], accountEmail = '' }) {
  const [f, setF] = useState({ ...BLANK, contactEmail: accountEmail });
  const [hp, setHp] = useState('');
  const [read, setRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  // One scroll box: each document's title, then its sections.
  const sections = policies.flatMap((p) => [{ h: p.title, group: true, body: [] }, ...p.sections]);

  async function submit(e) {
    e.preventDefault();
    if (!read) return;
    const ids = checkBusinessIds(f);
    if (!ids.ok) { setErr(ids.problems[0]); return; }
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/marketplace/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...f, [HONEYPOT_FIELD]: hp, acceptedPolicies: policies.map((p) => ({ policy: p.slug, version: p.version })) }) });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'Could not send your application.'); return; }
      setDone(true);
      gaEnquiry('seller_application');
    } catch { setErr('Network error — please try again.'); } finally { setBusy(false); }
  }

  if (done) return <div><h2 style={{ marginTop: 0 }}>Thank you</h2><p>We have your application. We review each one by hand, usually within two business days, and email you when you are approved. Then sign in and open your seller dashboard.</p></div>;

  return (
    <form onSubmit={submit}>
      <h2 style={{ marginTop: 0, fontSize: 18 }}>Apply</h2>
      {err && <div className="error-box">{err}</div>}
      <HoneypotField value={hp} onChange={(e) => setHp(e.target.value)} />
      <div className="field"><label>Legal business name</label><input value={f.legalName} onChange={set('legalName')} required /></div>
      <div className="field"><label>Trading name (if different)</label><input value={f.tradeName} onChange={set('tradeName')} /></div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: '0 16px' }}>
        <div className="field"><label>Business Number (required)</label><input value={f.businessNo} onChange={set('businessNo')} placeholder="123456782" inputMode="numeric" required /></div>
        <div className="field"><label>HST number (required)</label><input value={f.hstNo} onChange={set('hstNo')} placeholder="123456782 RT 0001" required /></div>
        <div className="field"><label>Your name</label><input value={f.contactName} onChange={set('contactName')} required /></div>
        <div className="field"><label>Your account email</label><input type="email" value={accountEmail || f.contactEmail} readOnly style={{ background: '#f4f4f2' }} />
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>You are signed in with this email. Approval opens the seller portal for it.</span></div>
        <div className="field"><label>Phone</label><input value={f.contactPhone} onChange={set('contactPhone')} /></div>
        <div className="field"><label>Where does your stock come from?</label>
          <select value={f.sourceOfGoods} onChange={set('sourceOfGoods')} required><option value="">Choose…</option>{SOURCES.map((s) => <option key={s}>{s}</option>)}</select></div>
        <div className="field"><label>Warehouse / pickup address</label><input value={f.address} onChange={set('address')} /></div>
        <div className="field"><label>City</label><input value={f.city} onChange={set('city')} /></div>
        <div className="field"><label>Postal code</label><input value={f.postal} onChange={set('postal')} /></div>
      </div>
      <p style={{ fontSize: 13, color: 'var(--muted)' }}>We check every Business Number and HST account against the CRA registry, and the name on it must match your legal business name. Only HST-registered businesses can sell here.</p>
      <h3 style={{ margin: '16px 0 6px', fontSize: 16 }}>Seller Agreement</h3>
      <p style={{ fontSize: 13.5, margin: '0 0 8px' }}>Read to the end, then accept. This is everything we ask of sellers: how we work together, what you list, how you ship, and how you are paid.</p>
      <AgreementScroll sections={sections} label="Seller Agreement" read={read} onRead={() => setRead(true)} maxHeight={460} />
      <button className="btn primary" disabled={busy || !read}>{busy ? 'Sending…' : 'Accept and send application'}</button>
    </form>
  );
}
