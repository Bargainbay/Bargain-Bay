'use client';
import { useState, useEffect, useRef } from 'react';
import DownloadPhoto from './DownloadPhoto';
import PhotoZoom from './PhotoZoom';

// The product photo viewer: one big image, a thumbnail strip, arrows, swipe.
//
// ORDER IS THE POINT. `images[0]` is always the manufacturer's stock photo and
// the real photographs of the machine come after it — the owner's rule, the same
// one `imageFor` follows for cards and the Meta feed. A wall of studio shots is
// what makes a listing page look like a shop; the photographs of the actual
// scratch are what close the sale, and they are one tap away instead of one
// scroll down.
//
// Each slide says which kind it is. On a one-of-a-kind used appliance "this is
// the actual unit" is the most valuable sentence on the page, and a buyer cannot
// tell a stock render from a warehouse photo of a clean machine without being
// told.
//
// Plain <img>, not next/image, deliberately. Stock photos come from a dozen
// manufacturer and retailer CDNs and data/images.json is meant to be editable
// without a deploy — next/image would need every one of those hosts named in
// next.config, and an unlisted host throws at runtime and takes the product page
// down. A gallery also needs the full-size file anyway the moment somebody opens
// a photo, so one download serves both the thumbnail and the large view.
export default function ProductGallery({ images: all = [], alt = '', badge = null }) {
  const [i, setI] = useState(0);
  // Most stock pictures are on other companies' servers and can disappear. A
  // picture that fails to load leaves the gallery instead of showing a broken box.
  const [dead, setDead] = useState(() => new Set());
  const drop = (url) => setDead((d) => (d.has(url) ? d : new Set(d).add(url)));
  const alive = all.filter((x) => !dead.has(x.url));
  const images = alive.length ? alive : all.slice(0, 1);
  // A load that failed before React attached never fires onError.
  const check = (url) => (el) => { if (el && el.complete && !el.naturalWidth && el.loading !== 'lazy') drop(url); };
  const strip = useRef(null);
  const key = all.map((x) => x.url).join('|');
  // Switching units in the picker swaps the whole set — start again at the
  // stock photo rather than leaving the index pointing at another unit's scratch.
  useEffect(() => { setI(0); }, [key]);

  const touch = useRef(null);
  const [zoomed, setZoomed] = useState(false);
  const [broken, setBroken] = useState(false);
  // On a phone the thumbnails are one sliding row: keep the current one in view.
  // scrollTo on the strip itself, never scrollIntoView, which also moves the page.
  useEffect(() => {
    const el = strip.current;
    const t = el?.children[i];
    if (el && t) el.scrollTo({ left: t.offsetLeft - el.offsetLeft - (el.clientWidth - t.clientWidth) / 2, behavior: 'smooth' });
  }, [i]);
  if (!images.length) return null;
  const n = images.length;
  const safe = Math.min(i, n - 1);
  const cur = images[safe];
  const go = (d) => setI((safe + d + n) % n);
  const isReal = (x) => x.kind !== 'stock' && x.kind !== 'vesta' && x.kind !== 'video';
  const firstReal = images.findIndex(isReal);
  const realCount = images.filter(isReal).length;
  const videoAt = images.findIndex((x) => x.kind === 'video');
  const isVideo = cur.kind === 'video';

  return (
    <div>
      <div
        className="product-img"
        onTouchStart={(e) => { touch.current = isVideo ? null : e.changedTouches[0].clientX; }} // a drag on a video is the scrub bar
        onTouchEnd={(e) => {
          if (touch.current == null) return;
          const dx = e.changedTouches[0].clientX - touch.current;
          touch.current = null;
          if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
        }}
      >
        {!isVideo && badge}
        {isVideo ? (
          <video key={cur.url} className="gal-video" src={`${cur.url}#t=0.1`} controls playsInline preload="metadata"
            aria-label={`Video of this exact unit: ${alt}`} onError={() => setBroken(true)} />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={cur.url} ref={check(cur.url)} onError={() => drop(cur.url)} src={cur.url} alt={cur.kind === 'stock' ? alt : `${alt} — ${cur.label}`}
            className="gal-zoomable" onClick={() => setZoomed(true)} />
        )}
        {n > 1 && (
          <>
            <button type="button" className="gal-arrow gal-prev" onClick={() => go(-1)} aria-label="Previous photo">‹</button>
            <button type="button" className="gal-arrow gal-next" onClick={() => go(1)} aria-label="Next photo">›</button>
            {!isVideo && <span className="gal-count">{safe + 1} / {n}</span>} {/* it would sit on the video controls */}
          </>
        )}
      </div>

      {/* The caption is load-bearing, not decoration — see the note above. */}
      <div className="gal-caption">
        {isVideo
          ? (broken
            ? <>This video would not play here. <a href={cur.url} download>Download it</a> to watch.</>
            : 'Video of this exact unit. Press play to look over every side.')
          : cur.kind === 'vesta'
          ? 'Photo from Vesta Kitchen.'
          : cur.kind === 'stock'
          ? 'Stock photo — the same model, not this unit.'
          : cur.kind === 'rsops'
            ? `Photo of this exact unit — ${cur.label}, taken during inspection.`
            : cur.kind === 'vendor'
              ? `Photo of this exact unit, provided by ${cur.by || 'the seller'}.`
              : 'Photo of this exact unit, taken at our warehouse.'}
      </div>

      {videoAt >= 0 && !isVideo && (
        <button type="button" className="gal-watch" onClick={() => setI(videoAt)}>▶ Watch the video of this exact unit</button>
      )}

      {/* With a dozen manufacturer pictures first, the real ones need their own way in. */}
      {firstReal > 1 && safe < firstReal && (
        <button type="button" className="gal-jump" onClick={() => setI(firstReal)}>
          See this exact unit ({realCount} photo{realCount === 1 ? '' : 's'}) →
        </button>
      )}

      {n > 1 && (
        <div className="gal-thumbs" ref={strip} role="tablist" aria-label="Photos">
          {images.map((im, idx) => (
            <button
              key={im.url}
              type="button"
              role="tab"
              aria-selected={idx === safe}
              aria-label={im.kind === 'video' ? 'Video of this unit' : im.kind === 'stock' ? `Stock photo ${idx + 1}` : `Photo of this unit: ${im.label}`}
              className={'gal-thumb' + (im.kind === 'video' ? ' gal-thumb-video' : '') + (idx === safe ? ' active' : '')}
              onClick={() => setI(idx)}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={im.thumb || im.url} alt="" loading="lazy" onError={() => drop(im.url)} />
            </button>
          ))}
        </div>
      )}
      {zoomed && !isVideo && (
        <PhotoZoom url={cur.url} alt={alt} name={`${alt || 'photo'}-${safe + 1}`}
          onClose={() => setZoomed(false)}
          onStep={n > 1 ? (d) => {
            // The video has its own player; step over it.
            let next = (safe + d + n) % n;
            if (images[next].kind === 'video') next = (next + d + n) % n;
            setI(next);
          } : null} />
      )}
      {!isVideo && (
        <div style={{ display: 'flex', gap: 8, margin: '4px 0 8px' }}>
          <button type="button" className="btn" style={{ padding: '3px 12px', fontSize: 13 }} onClick={() => setZoomed(true)}>🔍 Zoom</button>
          <DownloadPhoto url={cur.url} name={`${alt || 'photo'}-${safe + 1}`} style={{ padding: '3px 12px', fontSize: 13 }}>⤓ Download this photo</DownloadPhoto>
        </div>
      )}
    </div>
  );
}
