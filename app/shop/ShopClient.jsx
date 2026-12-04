'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import ProductCard from '../../components/ProductCard';
import { COLLECTIONS, collectionFilter } from '../../lib/constants';
import { PRICE_BANDS, filterUnits, facet } from '../../lib/shop-facets';
import { groupByModel, shelfOf, SHELVES } from '../../lib/group-units';
import { pageList } from '../../lib/paging';
import { WIDTH_OPTIONS, fitsWidth } from '../../lib/widths';
import StockAlertForm from '../../components/StockAlertForm';

// 'Scratch & Dent' and 'Used' are retired but stay listed while live products
// still carry them — dropping an option hides real stock from the filter.
const CONDITION_OPTIONS = [
  'New in Box', 'New Open Box', 'New Scratch & Dent', 'Like New', 'Refurbished',
  'Scratch & Dent', 'Used', 'Tested & Working'
];

const SHELF_LABEL = { now: 'In stock now', soon: 'Coming soon', vesta: 'Vesta (new)' };
const PAGE_SIZE = 24;

export default function ShopClient({ units, initialCollection, initialQuery, initialShelf = '', initialPage = 1, initialWidth = '', intro = '' }) {
  const [q, setQ] = useState(initialQuery || '');
  const [collection, setCollection] = useState(initialCollection || '');
  const [cat, setCat] = useState('');
  const [style, setStyle] = useState('');
  const [cond, setCond] = useState('');
  const [band, setBand] = useState('');
  const [make, setMake] = useState('');
  const [width, setWidth] = useState(WIDTH_OPTIONS.includes(Number(initialWidth)) ? String(initialWidth) : '');
  const [sort, setSort] = useState('newest');
  const [picked, setPicked] = useState(SHELVES.includes(initialShelf) ? initialShelf : '');
  const [page, setPage] = useState(initialPage);
  const [showFilters, setShowFilters] = useState(false);
  const top = useRef(null);

  const f = { q, collection, cat, style, cond, band, make, width };
  const collections = COLLECTIONS.filter((c) => c.slug === collection || units.some(collectionFilter(c.slug)));

  // Filter individual units, split them into shelves, then collapse identical make+model into one
  // card. Each group keeps its cheapest unit as the representative; a group of one renders exactly
  // like a plain unit. Filters apply per-unit before grouping, so a condition/price filter can
  // shrink or split a model.
  const shelves = useMemo(() => {
    const l = filterUnits(units, { q, collection, cat, style, cond, band, make, width });
    const out = {};
    for (const shelf of SHELVES) {
      // One card per make+model (lib/group-units — shared with the home page and clearance).
      const g = groupByModel(l.filter((u) => shelfOf(u) === shelf));
      if (sort === 'lo') g.sort((a, b) => a.minPrice - b.minPrice);
      else if (sort === 'hi') g.sort((a, b) => b.maxPrice - a.maxPrice);
      else g.reverse(); // newest = most recently added models first
      out[shelf] = g;
    }
    return out;
  }, [units, q, collection, cat, style, cond, band, make, width, sort]);

  const unitCount = (x) => shelves[x].reduce((n, g) => n + g.count, 0);
  // The tab the shopper chose; until they choose, the first one with something in it.
  const shelf = picked || SHELVES.find((x) => shelves[x].length) || 'now';
  const groups = shelves[shelf];
  const pages = Math.max(1, Math.ceil(groups.length / PAGE_SIZE));
  const current = Math.min(Math.max(1, page), pages);
  const shown = groups.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const totalUnits = unitCount(shelf);

  // Every dropdown offers only what is on this tab under the other filters, with the number of
  // units picking it would show (lib/shop-facets).
  const onShelf = units.filter((u) => shelfOf(u) === shelf);
  const catOptions = facet(onShelf, f, 'cat', 'category', ['cat', 'style']);
  const styleOptions = facet(onShelf, f, 'style', 'style');
  const condCounts = new Map(facet(onShelf, f, 'cond', 'condition').map((o) => [o.value, o.count]));
  const makeOptions = facet(onShelf, f, 'make', 'make');

  // How many units each width would show, and how many are left out because no width is listed.
  const beforeWidth = filterUnits(onShelf, f, ['width']);
  const widthCounts = WIDTH_OPTIONS.map((w) => ({ w, count: beforeWidth.filter((u) => fitsWidth(u.widthIn, w)).length }));
  const noWidth = width ? beforeWidth.filter((u) => !u.widthIn).length : 0;

  // The tab and page live in the address too, so Back from a product returns to the same place.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (picked) url.searchParams.set('tab', picked); else url.searchParams.delete('tab');
    if (current > 1) url.searchParams.set('page', String(current)); else url.searchParams.delete('page');
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
  }, [picked, current]);

  function goTo(n) {
    setPage(n);
    top.current?.scrollIntoView({ block: 'start' });
  }

  const anyFilter = !!(q || collection || cat || style || cond || band || make || width);
  const clearAll = () => { setQ(''); setCollection(''); setCat(''); setStyle(''); setCond(''); setBand(''); setMake(''); setWidth(''); setPage(1); };

  const filterCount = [collection, cat, style, cond, band, make, width].filter(Boolean).length;

  const colLabel = COLLECTIONS.find((c) => c.slug === collection)?.label;

  return (
    <div>
      <h1 className="shop-title">{colLabel || 'Shop all inventory'}</h1>
      {intro && collection === initialCollection && <p className="hint">{intro}</p>}

      {/* Changing any filter starts again from the first page. */}
      <div className={'filters shop-filters' + (showFilters ? ' open' : '')} onChange={() => setPage(1)}>
        <input
          type="search"
          placeholder="Search make, model, size, feature…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search inventory"
        />
        {/* Phones only: seven dropdowns filled the whole first screen. */}
        <button type="button" className="btn filters-toggle" aria-expanded={showFilters} onClick={() => setShowFilters((o) => !o)}>
          {showFilters ? 'Hide filters' : `Filters & sort${filterCount ? ` (${filterCount})` : ''}`}
        </button>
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
        <select value={width} onChange={(e) => setWidth(e.target.value)} aria-label="Width">
          <option value="">Any width</option>
          {widthCounts.filter((o) => o.count || String(o.w) === width).map((o) => <option key={o.w} value={o.w}>Fits up to {o.w}&quot; wide ({o.count})</option>)}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
          <option value="newest">Sort: newest</option>
          <option value="lo">Price: low to high</option>
          <option value="hi">Price: high to low</option>
        </select>
      </div>

      <div className="shop-tabs" role="tablist" aria-label="Availability" ref={top}>
        {SHELVES.filter((x) => x === 'now' || units.some((u) => shelfOf(u) === x)).map((x) => (
          <button key={x} type="button" role="tab" aria-selected={x === shelf} className={'shop-tab' + (x === shelf ? ' active' : '')}
            onClick={() => { setPicked(x); setPage(1); }}>
            {SHELF_LABEL[x]} <span className="shop-tab-count">{unitCount(x)}</span>
          </button>
        ))}
      </div>

      <div className="result-count">
        {anyFilter && <button className="btn" style={{ marginRight: 10, padding: '2px 10px', fontSize: 13 }} onClick={clearAll}>Clear filters</button>}
        {totalUnits} unit{totalUnits === 1 ? '' : 's'}{shelf === 'soon' ? ' on the way' : ' available'}
        {groups.length !== totalUnits && ` · ${groups.length} model${groups.length === 1 ? '' : 's'}`}
        {pages > 1 && ` · page ${current} of ${pages}`}
      </div>
      {noWidth > 0 && <p className="hint">{noWidth} unit{noWidth === 1 ? ' has' : 's have'} no listed width and {noWidth === 1 ? 'is' : 'are'} not shown. Text us the space you have and we&apos;ll check.</p>}
      {shelf === 'soon' && <p className="hint">Not here yet. You can pre-order; we contact you once it arrives and passes testing.</p>}

      {groups.length === 0 ? (
        <div className="panel" style={{ textAlign: 'center', padding: 40 }}>
          {SHELVES.some((x) => shelves[x].length)
            ? 'Nothing on this tab matches. Try another tab above.'
            : 'No units match those filters.'}
          {anyFilter && <button className="btn" style={{ marginLeft: 8 }} onClick={clearAll}>Clear filters</button>}
        </div>
      ) : (
        <div className="grid">
          {shown.map((g) => <ProductCard key={g.rep.id} unit={g.rep} count={g.count} />)}
        </div>
      )}

      {pages > 1 && (
        <nav className="pager" aria-label="Pages">
          <button type="button" className="btn" disabled={current === 1} onClick={() => goTo(current - 1)}>← Previous</button>
          {pageList(current, pages).map((n, i) => (n === null
            ? <span key={`gap-${i}`} className="pager-gap">…</span>
            : <button key={n} type="button" className={'btn' + (n === current ? ' primary' : '')} aria-current={n === current ? 'page' : undefined} onClick={() => goTo(n)}>{n}</button>))}
          <button type="button" className="btn" disabled={current === pages} onClick={() => goTo(current + 1)}>Next →</button>
        </nav>
      )}
      <StockAlertForm collection={collection} maxWidth={width} />
    </div>
  );
}
