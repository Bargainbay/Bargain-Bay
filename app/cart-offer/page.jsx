import { cartOfferState } from '../../lib/cart-offer';
import { getMany } from '../../lib/inventory';
import { decorate } from '../../lib/pricing';
import { getSession } from '../../lib/auth';
import { CART_OFFER_PCT, CART_OFFER_MINUTES } from '../../lib/cart-offer-rules';
import { money } from '../../lib/constants';
import CartOfferClaim from './CartOfferClaim';

export const dynamic = 'force-dynamic';
export const metadata = { title: `Extra ${CART_OFFER_PCT}% off your cart`, robots: { index: false, follow: false } };

export default async function CartOfferPage({ searchParams }) {
  const { o, t } = await searchParams;
  // Looking never starts the clock: only the button does (mail scanners open links).
  const offer = await cartOfferState({ id: o, t }).catch(() => null);
  const units = offer ? await decorate(await getMany(offer.skus).catch(() => []), await getSession()) : [];
  const live = offer && (offer.state === 'open' || offer.state === 'running') && units.length;
  return (
    <div style={{ maxWidth: 520, margin: '0 auto', textAlign: 'center', padding: '24px 0 48px' }}>
      <h1 style={{ color: '#b3261e', marginBottom: 4 }}>{live ? `Extra ${CART_OFFER_PCT}% off your cart` : 'This offer has ended'}</h1>
      {live ? (
        <>
          <p>Check out within {CART_OFFER_MINUTES} minutes of pressing the button.</p>
          {units.map((u) => (
            <div className="panel" key={u.id}>
              <b>{u.title || `${u.make} ${u.model}`}</b>
              <div>{money(u.price)} · extra {CART_OFFER_PCT}% off at checkout</div>
            </div>
          ))}
          <CartOfferClaim id={o} t={t} />
        </>
      ) : (
        <>
          <p>It may have been used, timed out, or the item sold.</p>
          <a className="btn accent" href="/shop">Browse inventory</a>
        </>
      )}
    </div>
  );
}
