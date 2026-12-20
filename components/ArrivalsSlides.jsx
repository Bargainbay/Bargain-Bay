'use client';
// The New Arrivals slideshow: three banners that take turns. Autoplay pauses on hover, focus and touch, and is off
// entirely for people who ask for reduced motion.
import { useEffect, useRef, useState } from 'react';
import TwelveArt from './TwelveArt';
import GiveawayReel from './GiveawayReel';

const MS = 5000;
const REEL_MS = 17000; // the giveaway slide stays for one full run of its reel

// "1-year warranty" must not break at its hyphen on a narrow phone.
const keepTogether = (text) => text.split(/(1-year warranty)/).map((part, k) => (
  k % 2 ? <span key={k} style={{ whiteSpace: 'nowrap' }}>{part}</span> : part));

export default function ArrivalsSlides({ slides, href, label }) {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [still, setStill] = useState(false);
  const [sound, setSound] = useState(false); // nobody is moved off a slide they are listening to
  const touch = useRef(null);
  const n = slides.length;

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) setStill(true);
  }, []);
  useEffect(() => {
    if (paused || sound || still || n < 2) return undefined;
    const t = setTimeout(() => setI((x) => (x + 1) % n), slides[i].reel ? REEL_MS : MS);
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
    <div className="arr" role="region" aria-roledescription="carousel" aria-label="Homepage banners"
      onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
      onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}
      onKeyDown={(e) => { if (e.key === 'ArrowRight') go(i + 1); if (e.key === 'ArrowLeft') go(i - 1); }}>
      <div className="arr-track" style={{ transform: `translateX(-${i * 100}%)` }}>
        {slides.map((s, k) => (
          <div key={s.theme} className={`arr-slide arr-${s.theme}`} aria-hidden={k !== i} role="group" aria-roledescription="slide" aria-label={`${k + 1} of ${n}`}>
            <div className="arr-copy">
              <span className="arr-kicker">{s.kicker}</span>
              <h2 className="arr-title">{s.line1}<br /><em>{s.line2}</em></h2>
              <p className="arr-sub">{keepTogether(s.sub)}</p>
              <p className="arr-perk">{s.perk}</p>
              <a href={s.href || href} className="arr-btn" tabIndex={k === i ? 0 : -1}>{s.label || label}</a>
            </div>
            {s.reel ? (
              <div className="arr-stage">
                <TwelveArt />
                <GiveawayReel active={k === i} onSound={setSound} />
              </div>
            ) : (
              <a className="arr-shelf" href={s.href || href} tabIndex={-1} aria-hidden="true">
                {s.images.map((src) => <img key={src} src={src} alt="" loading={k === 0 ? 'eager' : 'lazy'} />)}
              </a>
            )}
          </div>
        ))}
      </div>
      {n > 1 && (
        <div className={`arr-nav arr-nav-${slides[i].theme}`}>
          <button type="button" aria-label="Previous banner" onClick={() => go(i - 1)}>‹</button>
          {slides.map((s, k) => (
            <button key={s.theme} type="button" className={'arr-dot' + (k === i ? ' on' : '')} aria-label={`Banner ${k + 1}`} aria-current={k === i} onClick={() => go(k)} />
          ))}
          <button type="button" aria-label="Next banner" onClick={() => go(i + 1)}>›</button>
        </div>
      )}
    </div>
  );
}
