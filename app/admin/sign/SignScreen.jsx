'use client';
import { useEffect, useRef, useState } from 'react';

// The customer's screen: covers the whole portal (no menus) on a tablet the rep
// hands over. Large print, one tick per statement, a finger signature.
export default function SignScreen({ invoice, statements, fingerprint }) {
  const canvas = useRef(null);
  const drawing = useRef(false);
  const [signed, setSigned] = useState(false);
  const [ticks, setTicks] = useState({});
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);

  function prepare() {
    const c = canvas.current;
    if (!c) return;
    const r = c.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = r.width * dpr; c.height = r.height * dpr;
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    g.fillStyle = '#fff'; g.fillRect(0, 0, r.width, r.height);
    g.strokeStyle = '#111'; g.lineWidth = 2.5; g.lineCap = 'round'; g.lineJoin = 'round';
    setSigned(false);
  }
  useEffect(() => { prepare(); }, []);

  const at = (e) => { const r = canvas.current.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const down = (e) => {
    e.preventDefault(); canvas.current.setPointerCapture?.(e.pointerId);
    drawing.current = true;
    const g = canvas.current.getContext('2d'); g.beginPath(); g.moveTo(...at(e));
  };
  const move = (e) => {
    if (!drawing.current) return;
    const g = canvas.current.getContext('2d'); g.lineTo(...at(e)); g.stroke();
    setSigned(true);
  };
  const up = () => { drawing.current = false; };

  const left = statements.filter((s) => !ticks[s.key]).length;
  const ready = !left && name.trim().length > 1 && signed;

  async function submit() {
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/admin/signoff', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          number: invoice.number, name, fingerprint,
          ticks: Object.keys(ticks).filter((k) => ticks[k]),
          signature: canvas.current.toDataURL('image/png')
        })
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not save. Try again.');
      setDone(true);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  }

  return (
    <div className="signoff">
      <div className="signoff-inner">
        <div className="signoff-head">
          <b>Bargain Bay</b><span>{invoice.number}</span>
        </div>
        {done ? (
          <div className="signoff-done">
            <h1>Thank you, {name.trim()}.</h1>
            <p>Please hand the tablet back.</p>
            <a className="btn" href="/admin/sign">Staff: next customer</a>
          </div>
        ) : (
          <>
            <h1>Please read before you pay</h1>
            <table className="signoff-items">
              <tbody>
                {invoice.items.map((it, i) => <tr key={i}><td>{it.description}</td><td>{it.amount}</td></tr>)}
                <tr><td>Subtotal</td><td>{invoice.subtotal}</td></tr>
                {invoice.hst && <tr><td>HST (13%)</td><td>{invoice.hst}</td></tr>}
                <tr className="total"><td>Total</td><td>{invoice.total}</td></tr>
              </tbody>
            </table>
            <p className="signoff-ask">Tap each box to say you understand.</p>
            {statements.map((s) => (
              <label key={s.key} className={'signoff-tick' + (s.ok ? '' : ' no') + (ticks[s.key] ? ' on' : '')}>
                <input type="checkbox" checked={!!ticks[s.key]} onChange={(e) => setTicks({ ...ticks, [s.key]: e.target.checked })} />
                <span>{s.text}</span>
              </label>
            ))}
            <label className="signoff-label" htmlFor="so-name">Your full name</label>
            <input id="so-name" type="text" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
            <div className="signoff-label">Sign with your finger
              <button type="button" className="btn" onClick={prepare}>Clear</button>
            </div>
            <canvas ref={canvas} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
            {err && <div className="error-box">{err}</div>}
            <button type="button" className="btn accent block signoff-go" disabled={!ready || busy} onClick={submit}>
              {busy ? 'Saving…' : 'I agree'}
            </button>
            {!ready && <p className="signoff-hint">{left ? `${left} box${left > 1 ? 'es' : ''} left to tick` : !name.trim() ? 'Type your name' : 'Sign in the box'}</p>}
          </>
        )}
      </div>
    </div>
  );
}
