'use client';
// The shop's filter column. Every group lists only what is in stock under the other filters, with
// the number of units each choice would show (lib/shop-facets).
import { useState } from 'react';
import { PRICE_BANDS, facet, sizeChoices, filterUnits } from '../lib/shop-facets';
import { CAPACITY_BANDS } from '../lib/shop-attributes';

// 'Scratch & Dent' and 'Used' are retired but stay listed while live products still carry them.
const CONDITION_ORDER = [
  'New in Box', 'New Open Box', 'New Scratch & Dent', 'Like New', 'Refurbished',
  'Scratch & Dent', 'Used', 'Tested & Working'
];
const inOrder = (list, order) => [...list].sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value));
const SHORT = 8;

function Group({ title, open = true, children }) {
  return (
    <details className="fgroup" open={open}>
      <summary>{title}</summary>
      <div className="fgroup-body">{children}</div>
    </details>
  );
}

function Checks({ options, picked, onToggle, label = (v) => v }) {
  const [all, setAll] = useState(false);
  const shown = all ? options : options.filter((o, i) => i < SHORT || picked.includes(o.value));
  return (
    <>
      {shown.map((o) => (
        <label key={o.value} className="fcheck">
          <input type="checkbox" checked={picked.includes(o.value)} onChange={() => onToggle(o.value)} />
          <span>{label(o.value)}</span>
          <span className="fcount">{o.count}</span>
        </label>
      ))}
      {options.length > SHORT && <button type="button" className="fmore" onClick={() => setAll((a) => !a)}>{all ? 'Show fewer' : `Show all ${options.length}`}</button>}
    </>
  );
}

export default function ShopFilters({ units, f, toggle, setCat }) {
  const cats = facet(units, f, 'cat');
  const sizes = sizeChoices(units, f);
  // Type, depth, fuel… only mean something once a kind of appliance is chosen.
  const narrowed = !!(f.cat || sizes.length);
  const of = (key) => facet(units, f, key);
  const checks = (title, key, options, extra = {}) => (options.length > 0 && (
    <Group title={title} {...extra}>
      <Checks options={options} picked={f[key]} onToggle={(v) => toggle(key, v)} label={extra.label} />
    </Group>
  ));
  const inScope = filterUnits(units, f, ['depth']);
  const noDepth = f.depth.length ? inScope.filter((u) => u.category === 'Refrigerator' && !u.depth).length : 0;

  return (
    <>
      {(cats.length > 1 || f.cat) && (
        <Group title="Appliance">
          {cats.map((o) => (
            <label key={o.value} className="fcheck">
              <input type="checkbox" checked={f.cat === o.value} onChange={() => setCat(f.cat === o.value ? '' : o.value)} />
              <span>{o.value}</span>
              <span className="fcount">{o.count}</span>
            </label>
          ))}
        </Group>
      )}
      {sizes.length > 0 ? (
        <Group title="Width">
          <div className="fsizes">
            {sizes.map((o) => {
              const on = f.size.includes(o.value);
              return (
                <button key={o.value} type="button" className={'fsize' + (on ? ' on' : '')} aria-pressed={on} disabled={!o.count && !on}
                  onClick={() => toggle('size', o.value)}>
                  {o.value}&quot;<small>{o.count}</small>
                </button>
              );
            })}
          </div>
          <p className="fnote">Pick one or more. Exact measurements are on each product page.</p>
        </Group>
      ) : <p className="fnote">Choose a kind of appliance to filter by width and style.</p>}
      {narrowed && checks('Type', 'type', of('type'))}
      {narrowed && (
        <>
          {checks('Depth', 'depth', of('depth'))}
          {noDepth > 0 && <p className="fnote">{noDepth} fridge{noDepth === 1 ? '' : 's'} with no listed depth type not shown.</p>}
          {checks('Fuel', 'fuel', of('fuel'))}
          {checks('Capacity', 'cap', inOrder(of('cap'), CAPACITY_BANDS))}
          {checks('Features', 'feature', of('feature'))}
        </>
      )}
      {checks('Price', 'band', of('band'), { label: (v) => PRICE_BANDS.find((b) => b.id === v)?.label || v })}
      {checks('Brand', 'make', of('make'))}
      {checks('Condition', 'cond', inOrder(of('cond'), CONDITION_ORDER))}
      {checks('Colour', 'finish', of('finish'))}
    </>
  );
}
