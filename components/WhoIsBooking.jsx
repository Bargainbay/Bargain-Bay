'use client';
import { useEffect, useState } from 'react';
import { WHO_COOKIE, WHO_HOURS, cleanPerson } from '../lib/shared-login';

const read = () => {
  const m = document.cookie.match(new RegExp(`(?:^|; )${WHO_COOKIE}=([^;]*)`));
  try { return cleanPerson(m ? decodeURIComponent(m[1]) : ''); } catch { return ''; }
};
const remembered = () => { try { return JSON.parse(localStorage.getItem(WHO_COOKIE) || '[]'); } catch { return []; } };

/** Shown on a shared login only: nothing can be booked until somebody says who they are. */
export default function WhoIsBooking() {
  const [who, setWho] = useState(null);
  const [typed, setTyped] = useState('');
  useEffect(() => {
    const check = () => setWho(read());
    check();
    const t = setInterval(check, 15000);
    return () => clearInterval(t);
  }, []);
  const save = (name) => {
    const n = cleanPerson(name);
    if (!n) return;
    document.cookie = `${WHO_COOKIE}=${encodeURIComponent(n)}; path=/; max-age=${WHO_HOURS * 3600}; samesite=lax`;
    try { localStorage.setItem(WHO_COOKIE, JSON.stringify([n, ...remembered().filter((x) => x !== n)].slice(0, 8))); } catch { /* private mode */ }
    setTyped(''); setWho(n);
  };
  const change = () => { document.cookie = `${WHO_COOKIE}=; path=/; max-age=0`; setWho(''); };
  if (who === null) return null;
  if (who) {
    return (<p className="hint" style={{ margin: '4px 0' }}>Booking as <b>{who}</b> · <button type="button" className="btn-link" onClick={change}>change</button></p>);
  }
  return (
    <div role="dialog" aria-modal="true" aria-label="Who is booking?" style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.6)', display: 'grid', placeItems: 'center', padding: 16 }}>
      <form className="panel" style={{ width: 'min(360px, 100%)' }} onSubmit={(e) => { e.preventDefault(); save(typed); }}>
        <h2 style={{ marginTop: 0 }}>Who is booking?</h2>
        <p className="hint">This login is shared, so jobs are saved under your own name.</p>
        {remembered().map((n) => (
          <button key={n} type="button" className="btn-link" style={{ marginRight: 12 }} onClick={() => save(n)}>{n}</button>
        ))}
        <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Your name" style={{ width: '100%', margin: '8px 0' }} />
        <button type="submit" className="btn" disabled={!cleanPerson(typed)}>Continue</button>
      </form>
    </div>
  );
}
