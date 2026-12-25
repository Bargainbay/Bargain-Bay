'use client';
// The holiday season slideshow: designed banners, plus the 12 Days of Giveaways hero exactly as it stood on its own.
// Autoplay pauses on hover, focus, touch and while the reel's sound is on, and is off for reduced motion.
import { useEffect, useRef, useState } from 'react';
import TwelveArt from './TwelveArt';
import GiveawayReel from './GiveawayReel';
import ColumnFreezerHero from './ColumnFreezerHero';
import BoxingBanner from './BoxingBanner';

const MS = 8000;
const REEL_MS = 17000; // the giveaway slide stays for one full run of its reel

export default function HolidaySlides({ slides, endsLabel }) {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [still, setStill] = useState(false);
  const [sound, setSound] = useState(false);
  const touch = useRef(null);
  const n = slides.length;

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) setStill(true);
  }, []);
  useEffect(() => {
    if (paused || sound || still || n < 2) return undefined;
    const t = setTimeout(() => setI((x) => (x + 1) % n), slides[i].id === 'twelve' ? REEL_MS : MS);
    return () => clearTimeout(t);
  }, [i, paused, sound, still, n, slides]);

  const go = (k) => setI(((k % n) + n) % n);
  const onTouchStart = (e) => { setPaused(true); touch.current = e.touches[0].clientX; };
  const onTouchEnd = (e) => {
    const dx = e.changedTouches[0].clientX - (touch.current ?? 0);
    if (Math.abs(dx) > 40) go(i + (dx < 0 ? 1 : -1));
    touch.current = null; setPaused(false);
  };

  return (
    <section className="hol" aria-label="Holiday season sale" aria-roledescription="carousel"
      onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
      onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}
      onKeyDown={(e) => { if (e.key === 'ArrowRight') go(i + 1); if (e.key === 'ArrowLeft') go(i - 1); }}>
      <h1 className="hol-sr">Holiday season sale: Pre-Boxing Week, Boxing Day and Boxing Week</h1>
      <div className="hol-view">
        <div className="hol-track" style={{ transform: `translateX(-${i * 100}%)` }}>
          {slides.map((s, k) => (
            <div key={s.id} className="hol-slide" inert={k !== i} role="group" aria-roledescription="slide" aria-label={`${k + 1} of ${n}`}>
              {s.id === 'columns' ? (
                <ColumnFreezerHero slide={s} />
              ) : s.id === 'twelve' ? (
                <div className="hero hero-promo hero-scene-xmas">
                  <div className="hero-inner">
                    <span className="hero-kicker">{s.title}</span>
                    <h2>{s.hero.headline}</h2>
                    <p>{s.hero.sub}</p>
                    <div className="btn-row">
                      <a href={s.hero.cta.href} className="btn accent">{s.hero.cta.label}</a>
                      <a href={s.hero.secondary.href} className="btn">{s.hero.secondary.label}</a>
                    </div>
                    <span className="hero-ends">Ends {endsLabel}</span>
                  </div>
                  <div className="hero-stage"><TwelveArt /><GiveawayReel active={k === i} onSound={setSound} /></div>
                </div>
              ) : s.board ? (
                <BoxingBanner id={s.board} items={s.items} active={k === i} />
              ) : (
                <a href={s.href} className="hol-banner">
                  <picture>
                    <source media="(max-width: 700px)" srcSet={`/banners/${s.id}-phone.jpg?v=3`} />
                    <img src={`/banners/${s.id}-wide.jpg?v=3`} alt={s.alt} loading={k === 0 ? 'eager' : 'lazy'} />
                  </picture>
                </a>
              )}
            </div>
          ))}
        </div>
      </div>
      {n > 1 && (
        <div className="hol-nav">
          <button type="button" aria-label="Previous banner" onClick={() => go(i - 1)}>‹</button>
          {slides.map((s, k) => (
            <button key={s.id} type="button" className={'hol-dot' + (k === i ? ' on' : '')} aria-label={`Banner ${k + 1}`} aria-current={k === i} onClick={() => go(k)} />
          ))}
          <button type="button" aria-label="Next banner" onClick={() => go(i + 1)}>›</button>
        </div>
      )}
    </section>
  );
}
