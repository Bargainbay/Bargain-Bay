'use client';
// Every bill behind the Monthly P&L, each with the month it counts in.
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { money } from '../lib/constants';
import { shiftMonth } from '../lib/monthly-pnl-math';

const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-CA', { timeZone: 'UTC', month: 'short', year: 'numeric' });

export default function MonthlyPnlLines({ lines }) {
  const router = useRouter();
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');

  async function move(line, forMonth) {
    setBusy(line.id); setError('');
    try {
      const res = await fetch('/api/admin/monthly-pnl', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: line.id, forMonth })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'Could not save.');
      router.refresh();
    } catch (e) { setError(e.message); } finally { setBusy(null); }
  }

  if (!lines.length) return <p className="hint">Nothing paid yet.</p>;
  return (
    <>
      {error && <p style={{ color: 'var(--danger)' }}>{error}</p>}
      <div className="table-wrap"><table className="admin">
        <thead><tr><th>Paid</th><th>Category</th><th>To</th><th style={{ textAlign: 'right' }}>Amount</th><th>Counts in</th></tr></thead>
        <tbody>
          {lines.map((l) => {
            const paid = l.day.slice(0, 7);
            const choices = [...new Set([shiftMonth(paid, -3), shiftMonth(paid, -2), shiftMonth(paid, -1), paid, shiftMonth(paid, 1), l.belongs])].sort();
            return (
              <tr key={l.id}>
                <td>{l.day}</td><td>{l.category}</td><td>{l.vendor.slice(0, 60)}</td>
                <td style={{ textAlign: 'right' }}>{money(l.paid)}</td>
                <td>
                  <select aria-label="Month this bill counts in" value={l.belongs} disabled={busy === l.id} onChange={(e) => move(l, e.target.value)}>
                    {choices.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
    </>
  );
}
