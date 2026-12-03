'use client';
import Script from 'next/script';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ADS_ID, GA_ID, gaAllowed, gaEvent } from '../lib/gtag';

// The Google tag and one page_view per public page. The stream's own
// "page changes based on browser history" setting is OFF, so this is the only
// source of page views and a private address is never reported.
export default function GoogleTag() {
  const pathname = usePathname();
  const [load, setLoad] = useState(false);

  useEffect(() => {
    if (!GA_ID) return;
    const ok = gaAllowed();
    // Also silences the tag's automatic events once somebody leaves the shop.
    window[`ga-disable-${GA_ID}`] = !ok;
    window[`ga-disable-${ADS_ID}`] = !ok;
    if (!ok) return;
    setLoad(true);
    gaEvent('page_view');
  }, [pathname]);

  if (!load) return null;
  return <Script id="google-tag" src={`https://www.googletagmanager.com/gtag/js?id=${GA_ID}`} strategy="afterInteractive" />;
}
