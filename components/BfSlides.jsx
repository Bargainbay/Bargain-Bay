'use client';
// The Black Friday slideshow: one banner per model on sale; one that sold out keeps its slide with a SOLD OUT stamp.
// A strip of thumbnails under it shows the whole sale. Autoplay pauses on hover/focus/touch and is off entirely for
// people who ask for reduced motion.
import { useEffect, useRef, useState } from 'react';
import { money, productPath } from '../lib/constants';

const MS = 5000;

export default function BfSlides({ slides, start = 0, ctaHref = '/deals' }) {
  const [i, setI] = useState(start);
  const [paused, setPaused] = useState(false);
  const [still, setStill] = useState(false);
  const touch = useRef(null);
  const strip = useRef(null);
  const n = slides.length;
  const gone = slides.filter((s) => s.sold).length;

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (mq?.matches) setStill(true);
  }, []);
  useEffect(() => {
    if (paused || still || n < 2) return undefined;
    const t = setTimeout(() => setI((x) => (x + 1) % n), MS);
    return () => clearTimeout(t);
  }, [i, paused, still, n]);
  // Keep the current thumbnail in view by scrolling the strip only (scrollIntoView would move the page too).
  useEffect(() => {
    const el = strip.current;
    const t = el?.children[i];
    if (!t) return;
    el.scrollTo({ left: t.offsetLeft - (el.clientWidth - t.offsetWidth) / 2, behavior: 'smooth' });
  }, [i]);

  const go = (k) => setI(((k % n) + n) % n);
  const onTouchStart = (e) => { setPaused(true); touch.current = e.touches[0].clientX; };
  const onTouchEnd = (e) => {
    const dx = e.changedTouches[0].clientX - (touch.current ?? 0);
    if (Math.abs(dx) > 40) go(i + (dx < 0 ? 1 : -1));
    touch.current = null; setPaused(false);
  };
  // Only the neighbours load eagerly; the rest wait until they are close.
  const near = (k) => Math.min(Math.abs(k - i), n - Math.abs(k - i)) <= 1;

  return (
    <div className="bfs-wrap"
      onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
      onKeyDown={(e) => { if (e.key === 'ArrowRight') go(i + 1); if (e.key === 'ArrowLeft') go(i - 1); }}>
      <div className="bfs" role="region" aria-roledescription="carousel" aria-label="Cyber Monday deals"
        onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <div className="bfs-track" style={{ transform: `translateX(-${i * 100}%)` }}>
          {slides.map((s, k) => (
            <div key={s.id} className={'bfs-slide' + (s.sold ? ' is-sold' : '')} aria-hidden={k !== i} role="group" aria-roledescription="slide" aria-label={`${k + 1} of ${n}`}>
              <a className="bfs-photo" href={s.sold ? ctaHref : productPath(s.id)} tabIndex={k === i ? 0 : -1}>
                {s.pct > 0 && <span className="bfh-ribbon">{s.pct}% off</span>}
                <img src={s.image} alt={s.title} loading={near(k) ? 'eager' : 'lazy'} />
                {s.sold && <span className="bfs-stamp" aria-label="Sold out">Sold out</span>}
              </a>
              <div className="bfs-copy">
                <span className="bfs-lot">Deal {s.n} of {n}</span>
                <span className="bfs-make">{s.make}{s.condition ? ` · ${s.condition}` : ''}</span>
                <h2 className="bfs-title">{s.name}</h2>
                {s.sold ? (
                  <>
                    <p className="bfs-soldline">Sold out.</p>
                    <p className="bfs-sub">It was {money(s.price)} (retail {money(s.was)}). Somebody got it. The next deal is one slide over.</p>
                    <a href={ctaHref} className="bfh-btn bfh-btn-ghost" tabIndex={k === i ? 0 : -1}>See what is still here</a>
                  </>
                ) : (
                  <>
                    {s.pct > 0 && <span className="bfs-off">{s.pct}% off retail</span>}
                    <span className="bfs-price">
                      {s.left > 1 && <em>from</em>}
                      <strong>{money(s.price)}</strong>
                      {s.was > s.price && <s>{money(s.was)}</s>}
                    </span>
                    {s.was > s.price && <span className="bfs-save">You save {money(s.was - s.price)}</span>}
                    {s.left > 1 && <span className="bfs-left">{s.left} available</span>}
                    <a href={productPath(s.id)} className="bfh-btn bfh-btn-gold" tabIndex={k === i ? 0 : -1}>Grab this one</a>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
        {n > 1 && (
          <>
            <button type="button" className="bfs-arrow bfs-prev" aria-label="Previous deal" onClick={() => go(i - 1)}>‹</button>
            <button type="button" className="bfs-arrow bfs-next" aria-label="Next deal" onClick={() => go(i + 1)}>›</button>
          </>
        )}
      </div>
      {n > 1 && (
        <>
          <div className="bfs-strip" ref={strip}>
            {slides.map((s, k) => (
              <button key={s.id} type="button" className={'bfs-thumb' + (k === i ? ' on' : '') + (s.sold ? ' sold' : '')}
                aria-label={`${s.make} ${s.name}${s.sold ? ', sold out' : `, ${money(s.price)}`}`} aria-current={k === i} onClick={() => go(k)}>
                <span className="bfs-thumb-img"><img src={s.image} alt="" loading="lazy" />{s.sold && <i>Sold</i>}</span>
                <b>{money(s.price)}</b>
              </button>
            ))}
          </div>
          <div className="bfs-foot">
            <span className="bfs-tally">{n - gone} deals on now{gone > 0 && <> · <b>{gone} sold out</b></>}</span>
            <a href={ctaHref} className="bfs-all">See them all →</a>
          </div>
        </>
      )}
    </div>
  );
}
