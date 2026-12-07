'use client';
import { addToCart } from '../lib/cart';
import { addToCart as addToCartPixel } from '../lib/fpixel';
import { money } from '../lib/constants';

// "Goes well with this": a row per missing kind of appliance, each with what adding it saves.
export default function PairSuggestions({ suggestions = [], limit = 5, perKind = 3, onAdd }) {
  return suggestions.slice(0, limit).map((s) => (
    <div key={s.kind} className="pair-group">
      <h4>Add a {s.label.toLowerCase()}</h4>
      {s.units.slice(0, perKind).map((u) => (
        <div key={u.id} className="pair-row">
          <a href={u.href} className="pair-img"><img src={u.image} alt="" /></a>
          <div className="pair-info">
            <a href={u.href}>{u.title}</a>
            <span>{u.condition}{u.sameBrand ? ' · same brand' : ''}</span>
            <span><b>{money(u.price)}</b>{u.extraSaving > 0 && <em> save {money(u.extraSaving)} more</em>}</span>
          </div>
          <button type="button" className="btn accent" onClick={() => {
            addToCart(u.id);
            addToCartPixel({ id: u.id, name: u.title, value: u.price });
            onAdd?.(u);
          }}>Add</button>
        </div>
      ))}
    </div>
  ));
}
