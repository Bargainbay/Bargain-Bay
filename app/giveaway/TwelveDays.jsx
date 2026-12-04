// The 12 Days of Giveaways (Dec 13-24, 2026). Entry happens on Instagram, so this
// page is the prize list and the rules the posters point to. No form.
import { BUSINESS_LEGAL, BUSINESS_NAME, BUSINESS_ADDRESS, PICKUP_ADDRESS, SALES_EMAIL, INSTAGRAM_URL } from '../../lib/constants';
import GiveawayEnter from '../../components/GiveawayEnter';

const PRIZES = [
  ['Sun Dec 13', 'Keurig K-Mini Mate coffee maker', 90],
  ['Mon Dec 14', 'Instant Pot Duo', 100],
  ['Tue Dec 15', 'Ninja blender', 100],
  ['Wed Dec 16', 'Ninja air fryer', 130],
  ['Thu Dec 17', 'JBL Flip speaker', 130],
  ['Fri Dec 18', 'Nespresso Vertuo Pop+', 130],
  ['Sat Dec 19', 'Ninja Creami', 170],
  ['Sun Dec 20', 'Apple AirPods', 180],
  ['Mon Dec 21', '32-inch smart TV', 180],
  ['Tue Dec 22', 'Cuisinart stand mixer', 200],
  ['Wed Dec 23', 'Shark cordless vacuum', 230],
  ['Thu Dec 24', 'Grand prize: LG Styler steam closet, model S3RFBN (new scratch & dent)', 749]
];

// The reel to share and comment on.
const REEL_URL = 'https://www.instagram.com/bargainbayinc/reel/DgiMRtNmQ5M/';

const link = { textDecoration: 'underline' };
const FACEBOOK_URL = 'https://www.facebook.com/p/Bargain-Bay-61579767775594/';
const YOUTUBE_URL = 'https://www.youtube.com/@BargainBayAppliances';

export default function TwelveDays() {
  return (
    <div className="narrow">
      <section className="clearance-hero">
        <div>
          <span className="clearance-kicker">Giveaway · no purchase necessary</span>
          <h1>The 12 Days of Giveaways</h1>
          <p>
            A new prize every day from December 13 to 24, and an LG Styler on Christmas Eve. Enter once and you are in
            every draw: follow us on <a href={INSTAGRAM_URL} style={link}>Instagram</a>, share our 12 Days reel to your
            Story and tag us, and tag three friends in the reel&apos;s comments. Get bonus entries on{' '}
            <a href={FACEBOOK_URL} style={link}>Facebook</a> and <a href={YOUTUBE_URL} style={link}>YouTube</a>.
          </p>
        </div>
      </section>

      <GiveawayEnter instagram={REEL_URL} facebook={FACEBOOK_URL} youtube={YOUTUBE_URL} />

      <section className="panel" style={{ marginTop: 18 }}>
        <h2 style={{ marginTop: 0 }}>The prizes</h2>
        <ul>
          {PRIZES.map(([day, name, value]) => (
            <li key={day}><b>{day}:</b> {name} (about ${value.toLocaleString('en-CA')})</li>
          ))}
        </ul>
      </section>

      <section className="giveaway-rules panel" id="rules" style={{ marginTop: 28 }}>
        <h2 style={{ marginTop: 0 }}>Official contest rules</h2>
        <p><b>No purchase necessary.</b> Buying something does not improve your chances.</p>

        <h2>1. Who can enter</h2>
        <p>
          Residents of Ontario who are 18 or older. Employees of {BUSINESS_LEGAL} (operating as {BUSINESS_NAME}) and
          their households are not eligible.
        </p>

        <h2>2. Contest period</h2>
        <p>
          Entries open when our 12 Days reel is posted on December 4, 2026 and close at 11:59 pm Eastern Time on
          December 24. There is one draw for each day from December 13 to 24.
        </p>

        <h2>3. How to enter</h2>
        <p>On Instagram, do all three:</p>
        <ul>
          <li>follow <a href={INSTAGRAM_URL} style={link}>@bargainbayinc</a>;</li>
          <li>share our 12 Days of Giveaways reel to your Story and tag @bargainbayinc (if your account is private, send us a screenshot by direct message);</li>
          <li>comment on that reel and tag three different friends. Tag real people you know, not brands, celebrities or fake accounts.</li>
        </ul>
        <p>
          That is one entry, and you only do it once: it is included in that day&apos;s draw and every later draw. One
          prize per person.
        </p>
        <p>
          <b>Bonus entries (optional):</b> follow the <a href={FACEBOOK_URL} style={link}>Bargain Bay Facebook page</a>{' '}
          for one extra entry, and subscribe to <a href={YOUTUBE_URL} style={link}>Bargain Bay Appliances on YouTube</a>{' '}
          for another. Send a screenshot to @bargainbayinc by direct message; each bonus then counts in every remaining daily
          draw. The most anyone can have in one daily draw is three entries. Extra comments, extra
          accounts and automated entries do not count.
        </p>

        <h2>4. Prizes</h2>
        <p>
          One prize per day, as listed above, with its approximate retail value in Canadian dollars. A prize has no cash
          value and may be replaced with one of equal or greater value if it becomes unavailable. Winners collect free
          from {PICKUP_ADDRESS} within 30 days; delivery is at the winner&apos;s cost. The winner is responsible for any
          installation and for any taxes owing on the prize.
        </p>

        <h2>5. The draws</h2>
        <p>
          Each day&apos;s potential winner is selected at random, on the following day, from all eligible entries received
          by 11:59 pm on the draw&apos;s day (the December 24 draw is held on December 26). Odds depend on the number of eligible entries. The winner is
          contacted by direct message from @bargainbayinc and must reply within 48 hours, or the prize is forfeited and
          another entry is drawn. We never ask a winner for payment, passwords or card details.
        </p>

        <h2>6. Skill-testing question</h2>
        <p>
          Before being declared a winner, the person selected must correctly answer, without help, a time-limited
          arithmetic skill-testing question. If the answer is wrong or not given in time, the prize is forfeited and
          another entry is drawn.
        </p>

        <h2>7. Release of liability</h2>
        <p>
          Before receiving a prize, the winner may be asked to sign a declaration confirming they meet these rules. By
          entering and by accepting a prize, you release {BUSINESS_LEGAL}, its owners and staff, Meta Platforms and Google from
          any claim, loss or injury arising from the contest or from the prize or its use, to the extent the law allows.
          Prizes carry only the manufacturer&apos;s or seller&apos;s warranty that comes with them.
        </p>

        <h2>8. Your information, name and photo</h2>
        <p>
          We use your Instagram username and anything you send us only to run this contest and contact the winner. We
          will announce a winner&apos;s first name and city, or post their photo or video, only if they agree in writing
          (a direct message is enough). Saying no does not affect the prize.
        </p>

        <h2>9. General</h2>
        <p>
          By entering you agree to these rules. We may cancel or change the contest if it cannot run as planned because
          of fraud or technical problems. This contest is governed by the laws of Ontario and Canada. It is not
          sponsored, endorsed or administered by, or associated with, Facebook, Instagram, Meta, YouTube or Google.
        </p>

        <h2>Sponsor</h2>
        <p>{BUSINESS_LEGAL}, {BUSINESS_ADDRESS}. Questions: <a href={`mailto:${SALES_EMAIL}`} style={link}>{SALES_EMAIL}</a>.</p>
      </section>
    </div>
  );
}
