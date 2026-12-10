'use client';
import { useEffect, useState } from 'react';
import { addToCart, inCart, onCartChange } from '../lib/cart';

export default function AddPedestalButton({ sku }) {
  const [added, setAdded] = useState(false);
  useEffect(() => {
    const check = () => setAdded(inCart(sku));
    check();
    return onCartChange(check);
  }, [sku]);
  return added
    ? <a href="/cart" className="btn">✓ In your cart — view</a>
    : <button className="btn accent" onClick={() => { addToCart(sku); setAdded(true); }}>Add pedestal</button>;
}
