import SmsSubscribe from '../../../components/SmsSubscribe';
import { CallLink, TextLink } from '../../../components/ContactButtons';
import GoogleReviews from '../../../components/GoogleReviews';
import { SALES_PHONE, callHref } from '../../../lib/constants';

export const metadata = {
  alternates: { canonical: '/contact' }, title: 'Contact Us' };

export default function ContactPage() {
  return (
    <div className="prose">
      <h1>Contact Bargain Bay</h1>
      <p>
        Bargain Bay is operated by <b>RS Solutions</b>. We&apos;re happy to help with orders, pickup and
        delivery, warranty, and returns.
      </p>
      <p style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <CallLink className="btn primary" />
        <TextLink />
        <a className="btn" href="/visit">Book a pickup or viewing</a>
      </p>
      <ul>
        <li><b>Call or text:</b> <a href={callHref()} style={{ textDecoration: 'underline' }}>{SALES_PHONE}</a></li>
        <li><b>Sales &amp; orders:</b> <a href="mailto:sales@bargainbay.ca" style={{ textDecoration: 'underline' }}>sales@bargainbay.ca</a></li>
        <li><b>Service, returns &amp; warranty:</b> <a href="mailto:Service@rssolutions.ca" style={{ textDecoration: 'underline' }}>Service@rssolutions.ca</a></li>
        <li><b>Warehouse / mailing address:</b> 1135 Squires Beach Rd, Pickering, ON L1W 3T9, Canada</li>
        <li><b>Hours:</b> Open 7 days a week, 10am–8pm</li>
      </ul>
      <p>Call or text for the quickest answer. We typically reply to email within <b>1–2 business days</b>.</p>

      <GoogleReviews />

      <h2>Who to contact for what</h2>
      <ul>
        <li><b>Orders &amp; general questions</b> — sales@bargainbay.ca</li>
        <li><b>Pickup or viewing</b> — <a href="/visit" style={{ textDecoration: 'underline' }}>book a time</a>, or call or text us</li>
        <li><b>Delivery scheduling</b> — call or text us, or reply to your order confirmation with your order number</li>
        <li><b>Returns &amp; warranty claims</b> — Service@rssolutions.ca with your order number, the model, a description of the issue, and photos (see our <a href="/policies/returns" style={{ textDecoration: 'underline' }}>Returns &amp; Refund Policy</a>)</li>
        <li><b>Privacy requests</b> — Service@rssolutions.ca (see our <a href="/policies/privacy" style={{ textDecoration: 'underline' }}>Privacy Policy</a>)</li>
      </ul>

      <blockquote>
        Pickup is <b>by appointment</b> at the Pickering warehouse. <a href="/visit" style={{ textDecoration: 'underline' }}>Book a time</a> and wait for our reply before you visit.
      </blockquote>

      <SmsSubscribe where="contact page" />

      <h2>Track an order</h2>
      <p>
        Use the tracking link in your confirmation email, or <a href="/account" style={{ textDecoration: 'underline' }}>log in to your account</a> to
        see live order status.
      </p>
    </div>
  );
}
