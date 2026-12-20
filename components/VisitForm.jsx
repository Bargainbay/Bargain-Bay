'use client';
import { useMemo, useState } from 'react';
import HoneypotField, { HONEYPOT_FIELD } from './HoneypotField';
import { gaEnquiry, gaUserData } from '../lib/gtag';

export default function VisitForm({ slots, sku = '', unitTitle = '' }) {
  // slot values are local "YYYY-MM-DDTHH:MM"; the labels read "Tue, Dec 1 · 10:00 a.m."
  const days = useMemo(() => {
    const m = new Map();
    for (const s of slots) {
      const day = s.value.slice(0, 10);
      if (!m.has(day)) m.set(day, { day, label: s.label.split(' · ')[0], times: [] });
      m.get(day).times.push({ value: s.value, label: s.label.split(' · ')[1] });
    }
    return [...m.values()];
  }, [slots]);
  const [day, setDay] = useState(days[0]?.day || '');
  const [form, setForm] = useState({ name: '', phone: '', email: '', slot: '', note: '', [HONEYPOT_FIELD]: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const times = days.find((d) => d.day === day)?.times || [];

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/visit-request', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...form, sku })
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'We could not send that. Please call or text us.');
      gaUserData(form);
      gaEnquiry('visit_request');
      setDone(d.when || '');
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  }

  if (done !== null) {
    return (
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Request sent</h2>
        <p style={{ marginBottom: 0 }}>{done ? <>You asked for <b>{done}</b>. </> : null}We&apos;ll text or call you to confirm before you come.</p>
      </div>
    );
  }

  return (
    <form className="panel visit-form" onSubmit={submit}>
      {unitTitle && <p style={{ marginTop: 0 }}>Unit: <b>{unitTitle}</b></p>}
      <label htmlFor="v-day">Day</label>
      <select id="v-day" value={day} onChange={(e) => { setDay(e.target.value); setForm((f) => ({ ...f, slot: '' })); }}>
        {days.map((d) => <option key={d.day} value={d.day}>{d.label}</option>)}
      </select>
      <label htmlFor="v-time">Time</label>
      <select id="v-time" required value={form.slot} onChange={set('slot')}>
        <option value="">Choose a time</option>
        {times.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
      </select>
      <label htmlFor="v-name">Your name</label>
      <input id="v-name" required autoComplete="name" value={form.name} onChange={set('name')} />
      <label htmlFor="v-phone">Mobile number</label>
      <input id="v-phone" type="tel" required autoComplete="tel" value={form.phone} onChange={set('phone')} />
      <label htmlFor="v-email">Email (optional)</label>
      <input id="v-email" type="email" autoComplete="email" value={form.email} onChange={set('email')} />
      <label htmlFor="v-note">Anything we should know? (optional)</label>
      <textarea id="v-note" rows={3} value={form.note} onChange={set('note')} />
      <HoneypotField value={form[HONEYPOT_FIELD]} onChange={set(HONEYPOT_FIELD)} />
      {error && <p role="alert" style={{ color: '#b3261e' }}>{error}</p>}
      <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Request this time'}</button>
    </form>
  );
}
