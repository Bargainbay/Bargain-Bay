import { availableSlots } from '../../lib/pickup';
import { getById } from '../../lib/inventory';
import { PICKUP_ADDRESS, BUSINESS_HOURS } from '../../lib/constants';
import VisitForm from '../../components/VisitForm';
import { CallLink, TextLink } from '../../components/ContactButtons';

export const dynamic = 'force-dynamic';

export const metadata = {
  alternates: { canonical: '/visit' },
  title: 'Book a pickup or viewing',
  description: 'Pick a time to see or collect an appliance at the Bargain Bay warehouse in Pickering.'
};

export default async function VisitPage({ searchParams }) {
  const sp = await searchParams;
  const slots = await availableSlots();
  const unit = sp?.sku ? await getById(String(sp.sku), { marketplace: false }).catch(() => null) : null;
  const title = unit ? unit.title || `${unit.make} ${unit.model}` : '';
  return (
    <div className="prose">
      <h1>Book a pickup or viewing</h1>
      <p>
        Pick a time to come to <b>{PICKUP_ADDRESS}</b> ({BUSINESS_HOURS}). We&apos;ll text or call you to
        confirm. Please wait for our reply before you set out.
      </p>
      <p style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <CallLink />
        <TextLink body={title ? `Hi, I'd like to see the ${title} (${unit.id}).` : 'Hi, I would like to book a time to come in.'} />
      </p>
      <VisitForm slots={slots} sku={unit?.id || ''} unitTitle={title} />
    </div>
  );
}
