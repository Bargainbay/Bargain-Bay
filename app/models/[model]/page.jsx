import { notFound } from 'next/navigation';
import ProductCard from '../../../components/ProductCard';
import StockAlertForm from '../../../components/StockAlertForm';
import { getAvailable, getCatalogueHistory } from '../../../lib/inventory';
import { decorate } from '../../../lib/pricing';
import { getSession } from '../../../lib/auth';
import { brandPath, categoryPath, modelList } from '../../../lib/seo-pages';
import { specFor, dimensions, productName } from '../../../lib/model-specs';
import { ALERT_COLLECTIONS } from '../../../lib/stock-alert-rules';
import { collectionFilter, money, SALES_PHONE, callHref, WARRANTY_SUMMARY } from '../../../lib/constants';

export const dynamic = 'force-dynamic';

async function load(slug) {
  const known = modelList(await getCatalogueHistory()).find((m) => m.slug === slug);
  if (!known) return null;
  const available = await getAvailable();
  const here = modelList(available).find((m) => m.slug === slug)?.units || [];
  const rep = here[0] || known.units[0];
  const spec = specFor(rep);
  const kind = ALERT_COLLECTIONS.find((c) => collectionFilter(c.slug)(rep)) || null;
  return { slug, here, rep, spec, kind, available, name: productName(rep) };
}

export async function generateMetadata({ params }) {
  const m = await load((await params).model);
  if (!m) return { title: 'Not found' };
  const title = `${m.rep.make} ${m.rep.model} ${m.spec?.configuration || m.rep.category}`;
  return {
    title,
    description: `${title}: size, features and what is in stock at Bargain Bay in Pickering, with delivery across the GTA.`,
    alternates: { canonical: `/models/${m.slug}` },
    // A page with no stock and no confirmed facts says nothing, so it stays out of search.
    ...(m.here.length || m.spec ? {} : { robots: { index: false, follow: true } })
  };
}

export default async function ModelPage({ params }) {
  const m = await load((await params).model);
  if (!m) return notFound();
  const units = (await decorate(m.here, await getSession())).sort((a, b) => a.price - b.price);
  const size = dimensions(m.spec);
  const similar = units.length || !m.kind ? [] : (await decorate(m.available.filter(collectionFilter(m.kind.slug)), await getSession()))
    .sort((a, b) => a.price - b.price).slice(0, 8);
  const brand = brandPath(m.rep.make);
  return (
    <div>
      <p className="hint">{brand && <a href={brand}>{m.rep.make}</a>}{m.kind && <> · <a href={categoryPath(m.kind.slug)}>{m.kind.label}</a></>}</p>
      <h1>{m.name}</h1>
      <div className="prose">
        {m.spec?.summary && <p>{m.spec.summary}</p>}
        <p>
          {units.length
            ? `${units.length} in stock, from ${money(units[0].price)}. Each carries a ${WARRANTY_SUMMARY}.`
            : `The ${m.rep.make} ${m.rep.model} is sold out right now.`}
          {' '}Questions? Call or text <a href={callHref()}>{SALES_PHONE}</a>.
        </p>
      </div>
      {units.length > 0 && <div className="grid">{units.map((u) => <ProductCard key={u.id} unit={u} />)}</div>}
      {m.kind && <StockAlertForm collection={m.kind.slug} title={units.length ? 'Want to hear when more arrive?' : 'Get told when one like it arrives'} />}
      <div className="product-desc">
        {m.spec?.features?.length > 0 && (<><h2>Features</h2><ul>{m.spec.features.map((x) => <li key={x}>{x}</li>)}</ul></>)}
        {size.length > 0 && (
          <>
            <h2>Size and dimensions</h2>
            <table className="spec-table"><tbody>{size.map((d) => <tr key={d.label}><th>{d.label}</th><td>{d.inches} in ({d.cm} cm)</td></tr>)}</tbody></table>
          </>
        )}
      </div>
      {similar.length > 0 && (<><h2>Similar, in stock now</h2><div className="grid">{similar.map((u) => <ProductCard key={u.id} unit={u} />)}</div></>)}
    </div>
  );
}
