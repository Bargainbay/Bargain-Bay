'use client';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { CLARITY_ID, TIKTOK_PIXEL_ID, ensureClarity, ensureTikTok, visitorToolsAllowed } from '../lib/visitor-tools';

export default function VisitorTools() {
  const pathname = usePathname();
  const stopped = useRef(false);

  useEffect(() => {
    try {
      if (!CLARITY_ID && !TIKTOK_PIXEL_ID) return;
      const ok = visitorToolsAllowed();
      // Checkout shows what the buyer typed back to them: record the clicks, not the words.
      document.body.toggleAttribute('data-clarity-mask', pathname.startsWith('/checkout') || pathname.startsWith('/cart'));
      if (!ok) {
        if (window.clarity) { window.clarity('stop'); stopped.current = true; }
        return;
      }
      if (stopped.current) { window.clarity('start'); stopped.current = false; }
      ensureClarity();
      ensureTikTok();
      if (window.ttq) window.ttq.page();
    } catch { /* tracking must never break the shop */ }
  }, [pathname]);

  return null;
}
