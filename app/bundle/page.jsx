import { getAvailable } from '../../lib/inventory';
import { decorate } from '../../lib/pricing';
import { getSession } from '../../lib/auth';
import BundleBuilder from '../../components/BundleBuilder';
import PackageBuilder from '../../components/PackageBuilder';
import { getBuildRules } from '../../lib/build-bundle';
import { kindOf } from '../../lib/build-bundle-rules';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Build your own appliance package — save more with every piece',
  description: 'Start with any appliance and keep adding: your package price drops as the set grows, with extra savings for matching brands.',
  alternates: { canonical: '/bundle' }
};

export default async function BundlePage() {
  const session = await getSession();
  let units = [];
  try {
    units = (await decorate(await getAvailable(), session)).map((u) => ({
      id: u.id,
      title: u.title || `${u.make} ${u.model}`,
      make: u.make,
      model: u.model,
      category: u.category,
      condition: u.condition,
      price: Number(u.price) || 0,
      kind: u.comingSoon ? null : kindOf(u),
      compareAt: Number(u.compareAt) || 0,
      isMemberPrice: !!u.isMemberPrice,
      image: u.image,
      search: `${u.make || ''} ${u.model || ''} ${u.title || ''} ${u.category || ''} ${u.id || ''}`.toLowerCase()
    }));
  } catch { units = []; }
  const user = session ? { name: session.name || '', email: session.email || '' } : null;
  const rules = await getBuildRules();
  const offer = rules.enabled && !units.some((u) => u.isMemberPrice);

  return (
    <div>
      <h1 style={{ color: 'var(--charcoal)' }}>Build your own package</h1>
      <p style={{ color: 'var(--muted)', maxWidth: 640 }}>
        Start with any appliance and keep adding.{offer ? ' The more different pieces in your set, the bigger the discount, and matching brands save extra.' : ''}{' '}
        Ready-made sets are on <a href="/bundles" style={{ textDecoration: 'underline' }}>Packages</a>.
      </p>
      <PackageBuilder units={units.filter((u) => u.kind)} rules={{ enabled: rules.enabled, tiers: rules.tiers, brandPct: rules.brandPct }} />
      <details style={{ marginTop: 32 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Need something we don&apos;t show, or a bigger order? Ask for a custom quote</summary>
        <div style={{ marginTop: 14 }}><BundleBuilder units={units} user={user} /></div>
      </details>
    </div>
  );
}
