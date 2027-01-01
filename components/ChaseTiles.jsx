'use client';
// Who to ring, as tiles. The tick is a note to yourself for today, kept in this
// browser only: it changes no invoice and no quote.
import { useEffect, useState } from 'react';

const money = (n) => '$' + Number(n).toLocaleString('en-CA', { maximumFractionDigits: 0 });

export default function ChaseTiles({ items, day }) {
  const key = `wb-called-${day}`;
  const [done, setDone] = useState([]);
  useEffect(() => { try { setDone(JSON.parse(localStorage.getItem(key) || '[]')); } catch { /* private mode */ } }, [key]);
  function toggle(id) {
    const next = done.includes(id) ? done.filter((x) => x !== id) : [...done, id];
    setDone(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode */ }
  }
  const left = items.reduce((a, c) => a + (done.includes(c.kind + c.ref) ? 0 : c.amount), 0);
  return (
    <section className="wb-card">
      <h2>Chase these <span>{items.filter((c) => done.includes(c.kind + c.ref)).length} of {items.length} called, {money(left)} still to ring</span></h2>
      {items.length === 0 && <p className="wb-empty">No unpaid invoices or open quotes.</p>}
      <div className="wb-tiles">
        {items.map((c) => {
          const id = c.kind + c.ref;
          const on = done.includes(id);
          return (
            <article className={`wb-tile ${c.kind}${on ? ' on' : ''}`} key={id}>
              <button type="button" className="wb-tick" aria-pressed={on} aria-label={`Mark ${c.name} called`} onClick={() => toggle(id)}>{on ? '✓' : ''}</button>
              <div className="wb-orb" aria-hidden="true">{String(c.name || '?').trim().charAt(0).toUpperCase()}</div>
              <strong>{money(c.amount)}</strong>
              <b>{c.name}</b>
              <small>
                {c.kind === 'owes' ? 'Owes on ' : 'Quoted on '}
                <a href={c.kind === 'owes' ? `/invoice/${c.ref}` : '/admin/quotes'}>{c.ref}</a>
              </small>
              <small>
                {c.age === 0 ? 'Today' : `${c.age} day${c.age === 1 ? '' : 's'} old`}
                {c.expiresIn != null && c.expiresIn <= 3 ? (c.expiresIn === 0 ? ', expires today' : `, expires in ${c.expiresIn}d`) : ''}
              </small>
              {c.phone ? <a className="wb-call" href={`tel:${c.phone}`}>Call</a> : <span className="wb-nophone">No number</span>}
            </article>
          );
        })}
      </div>
    </section>
  );
}
