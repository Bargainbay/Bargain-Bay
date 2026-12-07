'use client';
// The 12 Days giveaway reel inside the home hero. Browsers only allow a video to start on its own when it is silent, so
// it plays muted and the button turns the sound on and off. It stops (and goes quiet) when its slide is not showing or
// it is scrolled off screen, and waits for a tap if the visitor asks for reduced motion.
import { useEffect, useRef, useState } from 'react';

export default function GiveawayReel({ active = true, onSound }) {
  const video = useRef(null);
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [seen, setSeen] = useState(true);
  const [held, setHeld] = useState(false);

  const quiet = () => { if (video.current) video.current.muted = true; setMuted(true); onSound?.(false); };

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) setHeld(true);
    if (!window.IntersectionObserver || !video.current) return undefined;
    const io = new IntersectionObserver(([e]) => setSeen(e.intersectionRatio > 0.25), { threshold: [0, 0.25, 0.5] });
    io.observe(video.current);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (active && seen && !held) { v.muted = muted; v.play().catch(() => {}); return; }
    v.pause();
    if (!muted) quiet();
    if (!active) v.currentTime = 0;
  }, [active, seen, held]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleSound = () => {
    const v = video.current;
    if (!v) return;
    const next = !muted;
    v.muted = next;
    if (!next) { if (held) setHeld(false); v.currentTime = 0; v.play().catch(() => {}); }
    setMuted(next);
    onSound?.(!next);
  };

  return (
    <div className="reel">
      <video ref={video} src="/giveaway/reel-12days.mp4" poster="/giveaway/reel-12days.jpg" muted loop playsInline preload="metadata"
        aria-label="12 Days of Giveaways reel" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onClick={() => { const v = video.current; if (v.paused) { setHeld(false); v.play().catch(() => {}); } else { setHeld(true); } }} />
      {!playing && <span className="reel-play" aria-hidden="true">▶</span>}
      <button type="button" className="reel-sound" onClick={toggleSound} tabIndex={active ? 0 : -1} aria-pressed={!muted}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" />
          {muted
            ? <path d="M16 9l6 6M22 9l-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            : <path d="M16 8.5a5 5 0 010 7M18.5 6a8.5 8.5 0 010 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />}
        </svg>
        {muted ? 'Tap for sound' : 'Mute'}
      </button>
    </div>
  );
}
