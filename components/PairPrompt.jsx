'use client';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { getCart, onCartChange } from '../lib/cart';
import { money } from '../lib/constants';
import useBuildQuote from './useBuildQuote';
import SaveLadder from './SaveLadder';
import PairSuggestions from './PairSuggestions';

const ADDED_EVENT = 'bb_added';

// Opens after "Add to cart": what goes with the thing just added, and what the set would save.
// It stays quiet when there is nothing to suggest.
export default function PairPrompt() {
  const [anchor, setAnchor] = useState(null);
  const [skus, setSkus] = useState([]);
  const path = usePathname();

  useEffect(() => {
    const open = (e) => { setSkus(getCart()); setAnchor(e.detail); };
    window.addEventListener(ADDED_EVENT, open);
    const off = onCartChange(setSkus);
    return () => { window.removeEventListener(ADDED_EVENT, open); off(); };
  }, []);
  useEffect(() => { setAnchor(null); }, [path]);
  useEffect(() => {
    if (!anchor) return undefined;
    const esc = (e) => { if (e.key === 'Escape') setAnchor(null); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [anchor]);

  const data = useBuildQuote(anchor ? skus : [], anchor);
  if (!anchor || !data?.suggestions?.length || data.anchor?.id !== anchor) return null;
  const { quote, rules } = data;
  return (
    <div className="pair-backdrop" onClick={() => setAnchor(null)}>
      <aside className="pair-drawer" role="dialog" aria-label="Goes well with your pick" onClick={(e) => e.stopPropagation()}>
        <div className="pair-head">
          <div>
            <div className="pair-added">✓ Added to your cart</div>
            <h3>{rules.enabled && !data.memberPricing ? `Complete your ${data.room} and save` : `Complete your ${data.room}`}</h3>
          </div>
          <button type="button" className="btn" onClick={() => setAnchor(null)} aria-label="Close">×</button>
        </div>
        {!data.memberPricing && <SaveLadder rules={rules} quote={quote} />}
        {quote.discount > 0 && <div className="notice-box">You&apos;re saving <b>{money(quote.discount)}</b> on this package.</div>}
        <PairSuggestions suggestions={data.suggestions} limit={4} perKind={2} onAdd={(u) => setAnchor(u.id)} />
        <div className="pair-foot">
          <a className="btn primary" href="/cart">View cart</a>
          <a className="btn" href="/bundle">Build your package</a>
          <button type="button" className="btn" onClick={() => setAnchor(null)}>Keep shopping</button>
        </div>
      </aside>
    </div>
  );
}
