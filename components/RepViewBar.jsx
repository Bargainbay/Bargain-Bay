'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// ADMIN ONLY (the page decides). Choose whose screen to look at; while looking, the page re-reads itself every 30s.
export default function RepViewBar({ reps, current = '' }) {
  const router = useRouter();
  useEffect(() => {
    if (!current) return undefined;
    const t = setInterval(() => router.refresh(), 30000);
    return () => clearInterval(t);
  }, [current, router]);
  return (
    <div className="panel" style={current ? { borderLeft: '4px solid #a15c00' } : undefined}>
      <label style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 14, fontWeight: 700 }}>
        {current ? `You are looking at ${current}’s screen, live.` : 'See a rep’s screen:'}
        <select value={current} onChange={(e) => router.push(e.target.value ? `/sales?as=${encodeURIComponent(e.target.value)}` : '/sales')}>
          <option value="">{current ? 'Back to my screen' : 'Pick a rep…'}</option>
          {reps.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </label>
    </div>
  );
}
