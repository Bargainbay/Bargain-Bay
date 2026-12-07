'use client';
import { useEffect, useMemo, useState } from 'react';
import { getCart, addToCart, removeFromCart, onCartChange } from '../lib/cart';
import { addToCart as addToCartPixel } from '../lib/fpixel';
import { money, round2, productPath } from '../lib/constants';
import { KINDS, kindOf, brandKey, missingKinds } from '../lib/build-bundle-rules';
import useBuildQuote from './useBuildQuote';
import SaveLadder from './SaveLadder';

const PAGE = 24;

// Start with any kind of appliance, keep adding, watch the price come down. The package IS the
// cart, so what is shown here is what the cart and checkout will price.
export default function PackageBuilder({ units, rules }) {
  const [skus, setSkus] = useState(null);
  const [kind, setKind] = useState(null);
  const [brand, setBrand] = useState('');
  const [shown, setShown] = useState(PAGE);

  useEffect(() => { setSkus(getCart()); return onCartChange(setSkus); }, []);

  const byId = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
  const kinds = useMemo(() => Object.keys(KINDS).filter((k) => units.some((u) => u.kind === k)), [units]);
  const picked = (skus || []).map((s) => byId.get(s)).filter(Boolean);
  const others = (skus || []).length - picked.length;
  const data = useBuildQuote(picked.map((u) => u.id));
  const quote = data?.quote;
  const live = data?.rules || rules;

  const inKind = kind ? units.filter((u) => u.kind === kind && !(skus || []).includes(u.id)) : [];
  const brands = [...new Set(inKind.map((u) => u.make))].sort((a, b) => a.localeCompare(b));
  const mine = new Set(picked.map((u) => brandKey(u.make)));
  const list = inKind
    .filter((u) => !brand || u.make === brand)
    // Brands already in the package come first: they earn the matching-brand extra.
    .sort((a, b) => (mine.has(brandKey(b.make)) - mine.has(brandKey(a.make))) || a.price - b.price);

  const nextKinds = missingKinds(picked.map((u) => ({ category: u.category }))).filter((k) => kinds.includes(k));
  const subtotal = round2(picked.reduce((a, u) => a + u.price, 0));
  const saving = Math.max(quote?.discount || 0, data?.better?.discount || 0);

  function choose(k) { setKind(k); setBrand(''); setShown(PAGE); }
  function add(u) {
    addToCart(u.id);
    addToCartPixel({ id: u.id, name: u.title, value: u.price });
    const next = missingKinds([...picked, u].map((x) => ({ category: x.category })), { category: u.category }).filter((k) => kinds.includes(k))[0];
    if (next) choose(next);
  }

  if (skus === null) return <p>Loading…</p>;

  return (
    <div>
      <SaveLadder rules={live} quote={quote} />
      <div className="builder-layout">
        <div>
          <h2 className="builder-h">{picked.length ? 'Keep adding' : 'Start with any appliance'}</h2>
          <div className="builder-kinds">
            {kinds.map((k) => {
              const have = picked.some((u) => kindOf(u) === k);
              return (
                <button type="button" key={k} className={'btn' + (kind === k ? ' primary' : '')} onClick={() => choose(k)}>
                  {have ? '✓ ' : ''}{KINDS[k].label}{!have && picked.length && nextKinds[0] === k ? ' — next' : ''}
                </button>
              );
            })}
          </div>
          {!kind && <p className="hint">Pick a category above to see what&apos;s in stock.</p>}
          {kind && (
            <>
              {brands.length > 1 && (
                <div className="field" style={{ maxWidth: 260 }}>
                  <label htmlFor="builder-brand">Brand</label>
                  <select id="builder-brand" value={brand} onChange={(e) => { setBrand(e.target.value); setShown(PAGE); }}>
                    <option value="">All brands</option>
                    {brands.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                </div>
              )}
              {!list.length && <p className="hint">Nothing else in this category right now.</p>}
              <div className="grid">
                {list.slice(0, shown).map((u) => (
                  <div className="card" key={u.id}>
                    <a href={productPath(u.id)} className="thumb"><img src={u.image} alt={u.title} loading="lazy" /></a>
                    <div className="card-body">
                      <a href={productPath(u.id)} className="card-title">{u.title}</a>
                      <div className="card-model">{u.condition}{mine.has(brandKey(u.make)) ? ' · matches your brand' : ''}</div>
                      <div className="price-row">
                        <span className="price">{money(u.price)}</span>
                        {u.compareAt > u.price && <span className="compare">{money(u.compareAt)}</span>}
                      </div>
                      <div style={{ marginTop: 'auto', paddingTop: 6 }}>
                        <button type="button" className="btn accent block" onClick={() => add(u)}>Add to package</button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              {list.length > shown && <button type="button" className="btn block" style={{ marginTop: 14 }} onClick={() => setShown(shown + PAGE)}>Show more</button>}
            </>
          )}
        </div>
        <div className="summary-card builder-summary" id="your-package">
          <h3 style={{ marginTop: 0 }}>Your package{picked.length ? ` (${picked.length})` : ''}</h3>
          {!picked.length && <p className="hint">Nothing yet. Add two different appliances to start saving.</p>}
          {picked.map((u) => (
            <div className="summary-row" key={u.id}>
              <span>{u.title}</span>
              <span style={{ whiteSpace: 'nowrap' }}>{money(u.price)} <button type="button" className="btn" style={{ padding: '1px 8px' }} onClick={() => removeFromCart(u.id)} aria-label={`Remove ${u.title}`}>×</button></span>
            </div>
          ))}
          {picked.length > 0 && (
            <>
              <div className="summary-row"><span>Subtotal</span><span>{money(subtotal)}</span></div>
              {saving > 0 && <div className="summary-row" style={{ color: 'var(--ok)' }}><span>{data?.better ? 'Best discount' : `Package saving${quote?.brandPct ? ' (incl. same brand)' : ''}`}</span><span>−{money(saving)}</span></div>}
              <div className="summary-row total"><span>Before tax</span><span>{money(round2(subtotal - saving))}</span></div>
              {data?.memberPricing && <p className="hint">Your reseller pricing is already applied.</p>}
              {!data?.memberPricing && live?.enabled && quote?.next && (
                <p className="hint">Add {quote.next.pieces - quote.pieces} more different appliance{quote.next.pieces - quote.pieces > 1 ? 's' : ''} to reach <b>{quote.next.pct}% off</b>.</p>
              )}
              <a className="btn primary block" href="/cart" style={{ marginTop: 10 }}>Go to cart</a>
              {others > 0 && <p className="hint">Plus {others} other item{others > 1 ? 's' : ''} in your cart.</p>}
              <p className="hint">One discount per order. Clearance and some low-priced items may not add to the saving. Items are held only at checkout.</p>
            </>
          )}
        </div>
      </div>
      {picked.length > 0 && (
        <a href="#your-package" className="builder-bar">{picked.length} item{picked.length > 1 ? 's' : ''} · {money(round2(subtotal - saving))}{saving > 0 ? ` · saving ${money(saving)}` : ''} ↓</a>
      )}
    </div>
  );
}
