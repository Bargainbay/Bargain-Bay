'use client';
// Shown under a refusal for going over the 10% limit: one tap asks the owner.
// Renders nothing for any other error.
import { useEffect, useRef, useState } from 'react';

export default function AskOwner({ error, what, edit }) {
  const [note, setNote] = useState('');
  const [state, setState] = useState('');
  const [problem, setProblem] = useState('');
  const box = useRef(null);
  const over = String(error || '').startsWith('Discount over 10%');

  useEffect(() => {
    setState(''); setProblem('');
    // The refusal can land far from the button that caused it; bring this into view.
    if (over) box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [error, over]);

  if (!over) return null;

  async function ask() {
    setState('sending'); setProblem('');
    try {
      const res = await fetch('/api/admin/price-ask', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: error, what, note, edit: edit ? edit() : undefined })
      });
      const d = await res.json();
      if (!res.ok) { setProblem(d.error || 'Could not send it.'); setState(''); return; }
      setState('sent');
    } catch { setProblem('Network error — try again.'); setState(''); }
  }

  return (
    <div ref={box} className="notice-box" style={{ marginTop: 8, display: 'block' }}>
      {state === 'sent' ? <span>✓ Sent to the owner. Nothing has changed yet; wait for their answer.</span> : (
        <>
          <b>This is over your 10% limit. Ask the owner.</b>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why this price? (optional)" style={{ width: '100%', margin: '6px 0' }} />
          <button type="button" className="btn accent" disabled={state === 'sending'} onClick={ask}>{state === 'sending' ? 'Sending…' : 'Ask the owner'}</button>
          {problem && <span style={{ color: 'var(--danger)', marginLeft: 8 }}>{problem}</span>}
        </>
      )}
    </div>
  );
}
