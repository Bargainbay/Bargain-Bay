'use client';
import Script from 'next/script';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { FB_PIXEL_ID, pageview } from '../lib/fpixel';

// Base Meta Pixel + a PageView on every client-side route change (Next.js
// doesn't full-reload between pages, so the inline snippet only counts page 1).
export default function MetaPixel() {
  const pathname = usePathname();
  const first = useRef(true);
  // Never on the driver screens: they are a work app, not the shop, and the app
  // stores are told there is no ad tracking in it.
  const off = pathname === '/driver' || pathname?.startsWith('/driver/');

  useEffect(() => {
    if (!FB_PIXEL_ID || off) return;
    if (first.current) { first.current = false; return; } // inline snippet fired page 1
    pageview();
  }, [pathname, off]);

  if (!FB_PIXEL_ID || off) return null;

  return (
    <Script id="meta-pixel" strategy="afterInteractive"
      dangerouslySetInnerHTML={{ __html: `
        !function(f,b,e,v,n,t,s)
        {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
        n.callMethod.apply(n,arguments):n.queue.push(arguments)};
        if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
        n.queue=[];t=b.createElement(e);t.async=!0;
        t.src=v;s=b.getElementsByTagName(e)[0];
        s.parentNode.insertBefore(t,s)}(window, document,'script',
        'https://connect.facebook.net/en_US/fbevents.js');
        fbq('init', '${FB_PIXEL_ID}');
        fbq('track', 'PageView');
      ` }} />
  );
}
