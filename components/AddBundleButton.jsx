'use client';
import { useEffect, useState } from 'react';
import { addToCart, inCart, onCartChange } from '../lib/cart';

// Adds every unit of a package to the cart at once. The package price is not
// stored here: checkout works it out from the cart, so it applies whether the
// shopper arrives by this button or adds the same units one at a time.
export default function AddBundleButton({ skus }) {
  const [all, setAll] = useState(false);
  useEffect(() => {
    const check = () => setAll(skus.every(inCart));
    check();
    return onCartChange(check);
  }, [skus]);
  const buy = () => { skus.forEach(addToCart); window.location.href = '/checkout'; };
  return (
    <>
      <button className="btn accent block" onClick={buy}>Buy this package</button>
      {all
        ? <a href="/cart" className="btn block" style={{ marginTop: 6 }}>✓ In your cart — view</a>
        : <button className="btn block" style={{ marginTop: 6 }} onClick={() => { skus.forEach(addToCart); setAll(true); }}>Add to cart</button>}
    </>
  );
}
