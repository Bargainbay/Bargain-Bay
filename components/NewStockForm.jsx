'use client';
import { useState } from 'react';
import { INTAKE_CATEGORIES } from '../lib/constants';

const blank = { make: '', model: '', category: 'Washer', qty: '1', cost: '', price: '', memberPrice: '', vendor: '', invoice: '' };
const inp = { padding: '8px 10px', border: '1px solid #ddd', borderRadius: 8, fontSize: 14 };

// Brand-new items at our own selling price. No retail needed (lib/intake.addNewStock).
export default function NewStockForm() {
  const [form, setForm] = useState(blank);
  const [more, setMore] = useState(false);
  const [dup, setDup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const set = (k) => (e) => {
    setForm({ ...form, [k]: e.target.value });
    if (k === 'model') { setDup(false); setMore(false); }
  };

  async function add(e) {
    e.preventDefault();
    setBusy(true); setMsg('');
    try {
      const res = await fetch('/api/admin/intake', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...form, mode: 'new_stock', confirmMore: more })
      });
      const d = await res.json();
      if (!res.ok) { setDup(!!d.duplicate); setMsg(d.error || 'Could not add.'); return; }
      setForm(blank); setDup(false); setMore(false);
      setMsg(`Added ${d.created.length}. Putting them on the site…`);
      const sync = await fetch('/api/admin/sync-inventory', { method: 'POST' });
      const warn = d.memberFailed ? ' The member price did NOT save: set it on Member pricing.' : '';
      setMsg((sync.ok
        ? `Added ${d.created.length} and synced. SKUs: ${d.created.join(', ')}`
        : `Added ${d.created.length} to the tracker, but the sync failed. Press Sync below; do not add them again.`) + warn);
    } catch {
      setMsg('No answer from the server. Check the tracker before adding again.');
    } finally { setBusy(false); }
  }

  const field = (k, placeholder, width, extra) => (
    <input placeholder={placeholder} value={form[k]} onChange={set(k)} style={{ ...inp, width }} {...extra} />
  );
  return (
    <form className="panel" onSubmit={add}>
      <h2 style={{ marginTop: 0 }}>New items at our price</h2>
      <p style={{ fontSize: 13 }}>Brand new, in the box. No retail price needed.</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {field('make', 'Brand', 150, { required: true })}
        {field('model', 'Model', 160, { required: true })}
        <select value={form.category} onChange={set('category')} style={inp}>
          {INTAKE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
        </select>
        {field('qty', 'How many', 100, { type: 'number', min: 1, max: 50, required: true })}
        {field('cost', 'Our cost each $', 140, { type: 'number', min: 0, step: '0.01', required: true })}
        {field('price', 'Selling price $', 140, { type: 'number', min: 1, step: '0.01', required: true })}
        {field('memberPrice', 'Member price $ (optional)', 190, { type: 'number', min: 1, step: '0.01' })}
        {field('vendor', 'Supplier (optional)', 170)}
        {field('invoice', 'Invoice no. (optional)', 170)}
        <button className="btn" type="submit" disabled={busy}>{busy ? 'Adding…' : 'Add to website'}</button>
      </div>
      {dup && (
        <label style={{ display: 'block', marginTop: 8, fontSize: 13 }}>
          <input type="checkbox" checked={more} onChange={(e) => setMore(e.target.checked)} /> These are more, not already added
        </label>
      )}
      {msg && <p style={{ fontSize: 13 }}>{msg}</p>}
      <p style={{ fontSize: 12, marginBottom: 0 }}>Then add the model&apos;s picture under <a href="/admin/photos">Photos</a>.</p>
    </form>
  );
}
