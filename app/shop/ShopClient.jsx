'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import ProductCard from '../../components/ProductCard';
import ShopFilters from '../../components/ShopFilters';
import { COLLECTIONS, collectionFilter } from '../../lib/constants';
import { PRICE_BANDS, MULTI, PER_APPLIANCE, emptyFilters, filterUnits, filterParams, parseFilters } from '../../lib/shop-facets';
import { groupByModel, shelfOf, SHELVES } from '../../lib/group-units';
import { pageList } from '../../lib/paging';
import StockAlertForm from '../../components/StockAlertForm';

const SHELF_LABEL = { now: 'In stock now', soon: 'Coming soon', vesta: 'Vesta (new)' };
const PAGE_SIZE = 24;

export default function ShopClient({ units, initialParams = {}, initialCollection = '', intro = '' }) {
  const base = { collection: initialCollection };
  const [f, setF] = useState(() => parseFilters(initialParams, base));
  const [sort, setSort] = useState(['lo', 'hi'].includes(initialParams.sort) ? initialParams.sort : 'newest');
  const [picked, setPicked] = useState(SHELVES.includes(initialParams.tab) ? initialParams.tab : '');
  const [page, setPage] = useState(Math.max(1, parseInt(initialParams.page, 10) || 1));
  const [showFilters, setShowFilters] = useState(false);
  const top = useRef(null);

  const collections = COLLECTIONS.filter((c) => c.slug === f.collection || units.some(collectionFilter(c.slug)));

  // Changing any filter starts again from the first page.
  const change = (next) => { setF(next); setPage(1); };
  const toggle = (key, value) => change({ ...f, [key]: f[key].includes(value) ? f[key].filter((v) => v !== value) : [...f[key], value] });
  const noAppliancePicks = Object.fromEntries(PER_APPLIANCE.map((k) => [k, []]));
  const setCollection = (slug) => change({ ...f, ...noAppliancePicks, collection: slug, cat: '' });
  const setCat = (cat) => change({ ...f, ...noAppliancePicks, cat });
  const clearAll = () => change(emptyFilters());

  // Filter individual units, split them into shelves, then collapse identical make+model into one
  // card. Each group keeps its cheapest unit as the representative; a group of one renders exactly
  // like a plain unit. Filters apply per-unit before grouping, so a condition/price filter can
  // shrink or split a model.
  const shelves = useMemo(() => {
    const l = filterUnits(units, f);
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
  }, [units, f, sort]);

  const unitCount = (x) => shelves[x].reduce((n, g) => n + g.count, 0);
  // The tab the shopper chose; until they choose, the first one with something in it.
  const shelf = picked || SHELVES.find((x) => shelves[x].length) || 'now';
  const groups = shelves[shelf];
  const pages = Math.max(1, Math.ceil(groups.length / PAGE_SIZE));
  const current = Math.min(Math.max(1, page), pages);
  const shown = groups.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const totalUnits = unitCount(shelf);
  const onShelf = units.filter((u) => shelfOf(u) === shelf);

  // Units left out of a width pick because nobody has stated their width.
  const noWidth = f.size.length ? filterUnits(onShelf, f, ['size']).filter((u) => !u.widthIn).length : 0;

  // Filters, tab and page live in the address, so Back from a product returns to the same place
  // and a filtered list can be sent to somebody.
  useEffect(() => {
    const url = new URL(window.location.href);
    for (const k of ['q', 'collection', 'cat', 'width', 'sort', 'tab', 'page', ...Object.keys(MULTI)]) url.searchParams.delete(k);
    const params = filterParams(f, { collection: initialCollection });
    if (sort !== 'newest') params.sort = sort;
    if (picked) params.tab = picked;
    if (current > 1) params.page = String(current);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
  }, [f, sort, picked, current, initialCollection]);

  function goTo(n) {
    setPage(n);
    top.current?.scrollIntoView({ block: 'start' });
  }

  // What is ticked, as chips that can each be taken off.
  const chips = [
    ...(f.cat ? [{ id: 'cat', label: f.cat, off: () => setCat('') }] : []),
    ...Object.keys(MULTI).flatMap((key) => f[key].map((v) => ({
      id: `${key}:${v}`,
      label: key === 'size' ? `${v}" wide` : key === 'band' ? PRICE_BANDS.find((b) => b.id === v)?.label || v : v,
      off: () => toggle(key, v)
    })))
  ];
  const anyFilter = !!(f.q || f.collection || chips.length);
  const colLabel = COLLECTIONS.find((c) => c.slug === f.collection)?.label;

  return (
    <div>
      <h1 className="shop-title">{colLabel || 'Shop all inventory'}</h1>
      {intro && f.collection === initialCollection && <p className="hint">{intro}</p>}

      <div className="filters">
        <input type="search" placeholder="Search make, model, size, feature…" value={f.q}
          onChange={(e) => change({ ...f, q: e.target.value })} aria-label="Search inventory" />
        <select value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }} aria-label="Sort">
          <option value="newest">Sort: newest</option>
          <option value="lo">Price: low to high</option>
          <option value="hi">Price: high to low</option>
        </select>
      </div>

      <div className="shop-kinds" aria-label="Collections">
        <button type="button" className={'fchip' + (!f.collection ? ' on' : '')} aria-pressed={!f.collection} onClick={() => setCollection('')}>All</button>
        {collections.map((c) => (
          <button key={c.slug} type="button" className={'fchip' + (f.collection === c.slug ? ' on' : '')} aria-pressed={f.collection === c.slug}
            onClick={() => setCollection(c.slug)}>{c.label}</button>
        ))}
      </div>

      <div className="shop-tabs" role="tablist" aria-label="Availability" ref={top}>
        {SHELVES.filter((x) => x === 'now' || units.some((u) => shelfOf(u) === x)).map((x) => (
          <button key={x} type="button" role="tab" aria-selected={x === shelf} className={'shop-tab' + (x === shelf ? ' active' : '')}
            onClick={() => { setPicked(x); setPage(1); }}>
            {SHELF_LABEL[x]} <span className="shop-tab-count">{unitCount(x)}</span>
          </button>
        ))}
      </div>

      <div className="shop-layout">
        <aside className={'shop-side' + (showFilters ? ' open' : '')}>
          <button type="button" className="btn side-toggle" aria-expanded={showFilters} onClick={() => setShowFilters((o) => !o)}>
            {showFilters ? 'Hide filters' : `Filters${chips.length ? ` (${chips.length})` : ''}`}
          </button>
          <div className="side-body">
            <ShopFilters units={onShelf} f={f} toggle={toggle} setCat={setCat} />
            <button type="button" className="btn accent side-done" onClick={() => { setShowFilters(false); top.current?.scrollIntoView({ block: 'start' }); }}>
              Show {totalUnits} unit{totalUnits === 1 ? '' : 's'}
            </button>
          </div>
        </aside>

        <div className="shop-results">
          {chips.length > 0 && (
            <div className="shop-picked">
              {chips.map((c) => <button key={c.id} type="button" className="fchip on" onClick={c.off} aria-label={`Remove ${c.label}`}>{c.label} ✕</button>)}
            </div>
          )}
          <div className="result-count">
            {anyFilter && <button type="button" className="btn" style={{ marginRight: 10, padding: '2px 10px', fontSize: 13 }} onClick={clearAll}>Clear filters</button>}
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
              {anyFilter && <button type="button" className="btn" style={{ marginLeft: 8 }} onClick={clearAll}>Clear filters</button>}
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
        </div>
      </div>
      <StockAlertForm key={`${f.collection}|${f.size.join()}`} collection={f.collection} sizes={f.size} />
    </div>
  );
}
