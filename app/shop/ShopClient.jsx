'use client';
import { useMemo, useState } from 'react';
import ProductCard from '../../components/ProductCard';
import { COLLECTIONS, collectionFilter } from '../../lib/constants';
import { PRICE_BANDS, filterUnits, facet } from '../../lib/shop-facets';
import { groupByModel, vestaLast } from '../../lib/group-units';

// 'Scratch & Dent' and 'Used' are retired but stay listed while live products
// still carry them — dropping an option hides real stock from the filter.
const CONDITION_OPTIONS = [
  'New in Box', 'New Open Box', 'New Scratch & Dent', 'Like New', 'Refurbished',
  'Scratch & Dent', 'Used', 'Tested & Working'
];

export default function ShopClient({ units, initialCollection, initialQuery }) {
  const [q, setQ] = useState(initialQuery || '');
  const [collection, setCollection] = useState(initialCollection || '');
  const [cat, setCat] = useState('');
  const [style, setStyle] = useState('');
  const [cond, setCond] = useState('');
  const [band, setBand] = useState('');
  const [make, setMake] = useState('');
  const [sort, setSort] = useState('newest');

  const f = { q, collection, cat, style, cond, band, make };
  // Every dropdown offers only what is there under the other filters, with the
  // number of units picking it would show (lib/shop-facets).
  const catOptions = facet(units, f, 'cat', 'category', ['cat', 'style']);
  const styleOptions = facet(units, f, 'style', 'style');
  const condCounts = new Map(facet(units, f, 'cond', 'condition').map((o) => [o.value, o.count]));
  const makeOptions = facet(units, f, 'make', 'make');
  const collections = COLLECTIONS.filter((c) => c.slug === collection || units.some(collectionFilter(c.slug)));

  // Filter individual units, then collapse identical make+model into one card
  // (SecondShop-style). Each group keeps its cheapest unit as the representative;
  // a group of one renders exactly like a plain unit. Filters apply per-unit
  // before grouping, so a condition/price filter can shrink or split a model.
  const groups = useMemo(() => {
    const l = filterUnits(units, { q, collection, cat, style, cond, band, make });
    // One card per make+model (lib/group-units — shared with the home page and clearance).
    let g = groupByModel(l);
    if (sort === 'lo') g.sort((a, b) => a.minPrice - b.minPrice);
    else if (sort === 'hi') g.sort((a, b) => b.maxPrice - a.maxPrice);
    else g.reverse(); // newest = most recently added models first
    return vestaLast(g); // Vesta's range always below our own stock
  }, [units, q, collection, cat, style, cond, band, make, sort]);

  const totalUnits = groups.reduce((n, g) => n + g.count, 0);

  const anyFilter = !!(q || collection || cat || style || cond || band || make);
  const clearAll = () => { setQ(''); setCollection(''); setCat(''); setStyle(''); setCond(''); setBand(''); setMake(''); };

  const colLabel = COLLECTIONS.find((c) => c.slug === collection)?.label;

  return (
    <div>
      <h1>{colLabel || 'Shop all inventory'}</h1>

      <div className="filters">
        <input
          type="search"
          placeholder="Search make, model, size, feature…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search inventory"
        />
        <select value={collection} onChange={(e) => { setCollection(e.target.value); setCat(''); setStyle(''); }} aria-label="Collection">
          <option value="">All collections</option>
          {collections.map((c) => <option key={c.slug} value={c.slug}>{c.label}</option>)}
        </select>
        <select value={cat} onChange={(e) => { setCat(e.target.value); setStyle(''); }} aria-label="Category">
          <option value="">All categories</option>
          {catOptions.map((o) => <option key={o.value} value={o.value}>{o.value} ({o.count})</option>)}
        </select>
        {(styleOptions.length > 1 || style) && (
          <select value={style} onChange={(e) => setStyle(e.target.value)} aria-label="Type">
            <option value="">All types</option>
            {styleOptions.map((o) => <option key={o.value} value={o.value}>{o.value} ({o.count})</option>)}
          </select>
        )}
        <select value={cond} onChange={(e) => setCond(e.target.value)} aria-label="Condition">
          <option value="">Any condition</option>
          {CONDITION_OPTIONS.filter((c) => c === cond || condCounts.get(c)).map((c) => <option key={c} value={c}>{c} ({condCounts.get(c) || 0})</option>)}
        </select>
        <select value={band} onChange={(e) => setBand(e.target.value)} aria-label="Price">
          {PRICE_BANDS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
        </select>
        <select value={make} onChange={(e) => setMake(e.target.value)} aria-label="Brand">
          <option value="">All brands</option>
          {makeOptions.map((o) => <option key={o.value} value={o.value}>{o.value} ({o.count})</option>)}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
          <option value="newest">Sort: newest</option>
          <option value="lo">Price: low to high</option>
          <option value="hi">Price: high to low</option>
        </select>
      </div>

      <div className="result-count">
        {anyFilter && <button className="btn" style={{ marginRight: 10, padding: '2px 10px', fontSize: 13 }} onClick={clearAll}>Clear filters</button>}
        {totalUnits} unit{totalUnits === 1 ? '' : 's'} available
        {groups.length !== totalUnits && ` · ${groups.length} model${groups.length === 1 ? '' : 's'}`}
      </div>

      {groups.length === 0 ? (
        <div className="panel" style={{ textAlign: 'center', padding: 40 }}>
          No units match those filters. <button className="btn" style={{ marginLeft: 8 }} onClick={() => { setQ(''); setCollection(''); setCat(''); setStyle(''); setCond(''); setBand(''); setMake(''); }}>Clear filters</button>
        </div>
      ) : (
        <div className="grid">
          {groups.map((g) => <ProductCard key={g.rep.id} unit={g.rep} count={g.count} />)}
        </div>
      )}
    </div>
  );
}
