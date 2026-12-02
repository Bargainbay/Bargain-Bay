'use client';
// The invoice screens' preview of free delivery. Shows what the server will do; the server decides again on save.
import { useEffect, useState } from 'react';
import { applyFreeDelivery, isPlainDeliveryLine, FREE_DELIVERY_AUTO_FROM } from '../lib/free-delivery';

const todayToronto = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });

export default function useFreeDelivery({ lines, taxInclusive, deliveryMethod, address, city, postal, date, previous = null }) {
  const [quote, setQuote] = useState(null);
  const wanted = deliveryMethod === 'delivery' && !!address?.trim() && !!city?.trim();
  useEffect(() => {
    setQuote(null);
    if (!wanted) return undefined;
    let live = true;
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/delivery-quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address, city, postal }) });
        const d = await res.json();
        if (live && d.ok) setQuote(d);
      } catch { /* no preview; the server still applies the rule */ }
    }, 900);
    return () => { live = false; clearTimeout(t); };
  }, [wanted, address, city, postal]);

  const day = date || todayToronto();
  const charged = previous?.some((l) => isPlainDeliveryLine(l) && Number(l.amount) > 0);
  if (!wanted || !quote || day < FREE_DELIVERY_AUTO_FROM || charged) return { lines, note: '' };
  const r = applyFreeDelivery(lines, { quote, taxInclusive, now: new Date(`${day}T17:00:00Z`) });
  if (!r.applied) return { lines, note: '' };
  return { lines: r.items, note: `Free delivery applies (order over $${r.over.toLocaleString('en-CA')}) — delivery shows as $94.99 and $94.99 comes off the appliance, so the total does not change.` };
}
