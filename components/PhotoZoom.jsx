'use client';
import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import DownloadPhoto from './DownloadPhoto';

// Full-screen photo. Tap or click to zoom in on that spot, drag or scroll to
// look around, tap again to zoom out.
export default function PhotoZoom({ url, alt, name, onClose, onStep }) {
  const [big, setBig] = useState(false);
  const stage = useRef(null);
  const at = useRef({ x: 0.5, y: 0.5 });
  const drag = useRef(null);
  const close = useRef(onClose);
  const step = useRef(onStep);
  close.current = onClose;
  step.current = onStep;

  useEffect(() => { setBig(false); }, [url]);
  useEffect(() => {
    const key = (e) => {
      if (e.key === 'Escape') close.current();
      if (e.key === 'ArrowRight') step.current?.(1);
      if (e.key === 'ArrowLeft') step.current?.(-1);
    };
    window.addEventListener('keydown', key);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', key); document.body.style.overflow = prev; };
  }, []);
  // Keep the tapped spot in the middle once the picture has grown.
  useEffect(() => {
    const el = stage.current;
    if (!el || !big) return;
    el.scrollLeft = at.current.x * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = at.current.y * el.scrollHeight - el.clientHeight / 2;
  }, [big]);

  const toggle = (e) => {
    if (drag.current?.moved) return;
    const r = e.currentTarget.getBoundingClientRect();
    // Where on the picture itself, allowing for the empty bands `contain` leaves.
    const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
    const k = w && h ? Math.min(r.width / w, r.height / h) : 1;
    const frac = (p, box, size) => (size ? Math.min(1, Math.max(0, (p - (box - size * k) / 2) / (size * k))) : 0.5);
    at.current = { x: frac(e.clientX - r.left, r.width, w), y: frac(e.clientY - r.top, r.height, h) };
    setBig((b) => !b);
  };
  // A mouse drags the zoomed picture; a finger already scrolls it.
  const down = (e) => {
    const el = stage.current;
    drag.current = e.pointerType === 'mouse' && big ? { x: e.clientX, y: e.clientY, l: el.scrollLeft, t: el.scrollTop, on: true } : null;
  };
  const move = (e) => {
    const d = drag.current;
    if (!d?.on) return;
    if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 5) d.moved = true;
    stage.current.scrollLeft = d.l - (e.clientX - d.x);
    stage.current.scrollTop = d.t - (e.clientY - d.y);
  };
  const up = () => { if (drag.current) drag.current.on = false; };

  return createPortal(
    <div className="zoom" role="dialog" aria-modal="true" aria-label={`Photo of ${alt}`}>
      <div className="zoom-bar">
        <DownloadPhoto url={url} name={name}>⤓ Download</DownloadPhoto>
        <button type="button" className="btn" onClick={onClose}>Close ✕</button>
      </div>
      <div ref={stage} className={'zoom-stage' + (big ? ' big' : '')}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt={alt} draggable={false} onClick={toggle} />
      </div>
      {onStep && !big && (
        <>
          <button type="button" className="gal-arrow gal-prev" onClick={() => onStep(-1)} aria-label="Previous photo">‹</button>
          <button type="button" className="gal-arrow gal-next" onClick={() => onStep(1)} aria-label="Next photo">›</button>
        </>
      )}
    </div>,
    document.body
  );
}
