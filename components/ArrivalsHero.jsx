// The New Arrivals homepage hero. Server component: the words and pictures come from lib/arrivals.js.
import { Jost, Playfair_Display } from 'next/font/google';
import ArrivalsSlides from './ArrivalsSlides';

const heavy = Jost({ subsets: ['latin'], weight: ['600', '800', '900'], variable: '--arr-sans', display: 'swap' });
const serif = Playfair_Display({ subsets: ['latin'], weight: ['700'], style: ['normal', 'italic'], variable: '--arr-serif', display: 'swap' });

export default function ArrivalsHero({ slides, cta }) {
  return (
    <section className={`arr-hero ${heavy.variable} ${serif.variable}`} aria-label="New arrivals">
      <h1 className="arr-sr">New scratch and dent appliances, just arrived</h1>
      <ArrivalsSlides slides={slides} href={cta.href} label={cta.label} />
    </section>
  );
}
