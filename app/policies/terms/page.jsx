export const metadata = {
  alternates: { canonical: '/policies/terms' }, title: 'Terms of Service' };

export default function TermsPage() {
  return (
    <div className="prose">
      <h1>Terms of Service</h1>
      <p>
        These Terms govern your use of the Bargain Bay website and your purchases from us. Bargain Bay is
        operated by <b>RS Solutions</b> (&quot;we,&quot; &quot;us,&quot; &quot;our&quot;). By using the site or
        placing an order, you agree to these Terms. If you don&apos;t agree, please don&apos;t use the site.
      </p>

      <h2>1. Eligibility</h2>
      <p>You must be the age of majority in your province and able to enter a binding contract to purchase from us.</p>

      <h2>2. Our products</h2>
      <p>
        We sell overstock, open-box, refurbished, and scratch-and-dent appliances. Each unit is bench-tested and
        its condition is described on the product page. Most items are <b>one-of-a-kind (single quantity)</b>,
        and cosmetic imperfections may exist — this is normal for liquidation goods. Product photos may be
        representative; please rely on each listing&apos;s condition notes.
      </p>

      <h2>3. Pricing, availability &amp; errors</h2>
      <p>
        Prices are in Canadian dollars and exclude taxes and delivery unless stated otherwise. Because units are
        unique and inventory moves quickly, an item may sell out between your visit and checkout. We may correct
        pricing or description errors and cancel and refund affected orders.
      </p>

      <h2>4. Orders &amp; acceptance</h2>
      <p>
        Your order is an offer to purchase. We may accept or decline any order, limit quantities, or cancel and
        refund an order (for example, if an item is unavailable, mispriced, or we suspect fraud). An order
        confirmation email acknowledges receipt but does not constitute acceptance until the item is ready for
        pickup or shipment.
      </p>

      <h2>5. Payment &amp; taxes</h2>
      <p>
        Payment is processed securely by <b>Stripe</b>. Applicable <b>HST (13% in Ontario)</b> is calculated and
        added at checkout.
      </p>

      <h2>6. Pickup, delivery &amp; freight</h2>
      <p>
        Free pickup is available at our Pickering warehouse <b>by appointment</b>. Local delivery and freight are
        offered at the rates shown at checkout. <b>Title and risk of loss pass to you upon pickup, or upon
        delivery to your address.</b> Please ensure clear access and that the appliance fits your space and
        doorways; missed or failed deliveries may incur a re-delivery fee.
      </p>

      <h2>7. Condition, warranty &amp; returns</h2>
      <p>
        Items are sold in the condition described, and include a <b>one-year functional warranty</b> (3 months for refurbished units). Returns are
        handled per our <a href="/policies/returns" style={{ textDecoration: 'underline' }}>Returns &amp; Refund Policy</a>.
        Items sold for more than 30% off retail are <b>final sale</b> (no refunds or exchanges), and every refund
        is subject to a 20% restocking fee.
        Except as set out in those documents and as required by law, items are sold &quot;as-is&quot; with respect
        to cosmetic condition.
      </p>

      <h2>8. Acceptable use &amp; intellectual property</h2>
      <p>
        Don&apos;t misuse the site — no scraping, interference, or unlawful or infringing activity. Site content,
        logos, and images are owned by us or our suppliers and may not be copied or reused without permission.
      </p>

      <h2>9. Limitation of liability</h2>
      <p>
        To the maximum extent permitted by law, our total liability for any claim relating to a product or the
        site is limited to the amount you paid for the item in question, and we are not liable for indirect,
        incidental, or consequential damages. Nothing in these Terms limits any liability that cannot be excluded
        by law, including your rights under the <b>Ontario Consumer Protection Act</b>.
      </p>

      <h2>10. Indemnity</h2>
      <p>
        You agree to indemnify and hold us harmless from claims arising out of your misuse of the site or your
        breach of these Terms.
      </p>

      <h2>11. Governing law</h2>
      <p>
        These Terms are governed by the laws of the Province of Ontario and the federal laws of Canada applicable
        there, and disputes are subject to the courts of Ontario.
      </p>

      <h2>12. Changes to these Terms</h2>
      <p>
        We may update these Terms from time to time. Your continued use of the site after changes are posted
        means you accept the updated Terms.
      </p>

      <h2>13. Contact us</h2>
      <p>
        <a href="mailto:Service@rssolutions.ca" style={{ textDecoration: 'underline' }}>Service@rssolutions.ca</a><br />
        Bargain Bay / RS Solutions, 1135 Squires Beach Rd, Pickering, ON L1W 3T9.
      </p>
    </div>
  );
}
