// The homepage slideshow hero (new arrivals, holiday season). Server component: the words and pictures come from lib/arrivals.js.
import { Jost, Playfair_Display } from 'next/font/google';
import ArrivalsSlides from './ArrivalsSlides';

const heavy = Jost({ subsets: ['latin'], weight: ['600', '800', '900'], variable: '--arr-sans', display: 'swap' });
const serif = Playfair_Display({ subsets: ['latin'], weight: ['700'], style: ['normal', 'italic'], variable: '--arr-serif', display: 'swap' });

export default function ArrivalsHero({ slides, cta, title = 'New scratch and dent appliances, just arrived' }) {
  return (
    <section className={`arr-hero ${heavy.variable} ${serif.variable}`} aria-label={title}>
      <h1 className="arr-sr">{title}</h1>
      <ArrivalsSlides slides={slides} href={cta.href} label={cta.label} />
    </section>
  );
}
