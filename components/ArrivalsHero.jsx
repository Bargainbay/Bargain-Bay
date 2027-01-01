// The New Arrivals homepage hero. Server component: the words and pictures come from lib/arrivals.js.
import localFont from 'next/font/local';
import ArrivalsSlides from './ArrivalsSlides';

// Stored in the repo: fetching from Google during a build kept failing deployments.
const heavy = localFont({ src: '../app/fonts/jost.woff2', weight: '600 900', variable: '--arr-sans', display: 'swap' });
const serif = localFont({
  src: [
    { path: '../app/fonts/playfair-700.woff2', weight: '700', style: 'normal' },
    { path: '../app/fonts/playfair-700-italic.woff2', weight: '700', style: 'italic' },
  ],
  variable: '--arr-serif',
  adjustFontFallback: 'Times New Roman',
  display: 'swap',
});

export default function ArrivalsHero({ slides, cta }) {
  return (
    <section className={`arr-hero ${heavy.variable} ${serif.variable}`} aria-label="New arrivals">
      <h2 className="arr-sr">New scratch and dent appliances, just arrived</h2>
      <ArrivalsSlides slides={slides} href={cta.href} label={cta.label} />
    </section>
  );
}
