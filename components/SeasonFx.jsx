'use client';
// Pointer-driven depth for the holiday look: product cards tilt toward the mouse with a moving sheen, and the home hero
// turns as a 3D stage. It only writes CSS variables (app/christmas.css does the drawing). Mouse only; off for people who
// ask for reduced motion. Touch screens get the CSS idle motion instead.
import { useEffect } from 'react';

const TARGETS = '.card, .arr, .hero-scene-xmas';

export default function SeasonFx() {
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return undefined;
    let on = null; let frame = 0;
    const reset = () => { if (on) ['--px', '--py'].forEach((v) => on.style.removeProperty(v)); on = null; };
    const move = (e) => {
      if (e.pointerType !== 'mouse') return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const el = e.target.closest?.(TARGETS) || null;
        if (el !== on) reset();
        if (!el) return;
        on = el;
        const r = el.getBoundingClientRect();
        // -0.5 .. 0.5 from the middle of the element.
        el.style.setProperty('--px', ((e.clientX - r.left) / r.width - 0.5).toFixed(3));
        el.style.setProperty('--py', ((e.clientY - r.top) / r.height - 0.5).toFixed(3));
      });
    };
    document.addEventListener('pointermove', move, { passive: true });
    document.documentElement.addEventListener('pointerleave', reset);
    return () => {
      cancelAnimationFrame(frame); reset();
      document.removeEventListener('pointermove', move);
      document.documentElement.removeEventListener('pointerleave', reset);
    };
  }, []);
  return null;
}
