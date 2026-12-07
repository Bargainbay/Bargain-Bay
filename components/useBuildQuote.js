'use client';
import { useEffect, useState } from 'react';

// The server's figure for this set (and what goes with `anchor`). Null while unknown.
export default function useBuildQuote(skus, anchor = null) {
  const [data, setData] = useState(null);
  const key = (skus || []).join(',');
  useEffect(() => {
    if (!key && !anchor) { setData(null); return undefined; }
    let live = true;
    fetch('/api/build-quote', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skus: key ? key.split(',') : [], anchor })
    })
      .then((r) => r.json())
      .then((d) => { if (live) setData(d?.ok ? d : null); })
      .catch(() => { if (live) setData(null); });
    return () => { live = false; };
  }, [key, anchor]);
  return data;
}
