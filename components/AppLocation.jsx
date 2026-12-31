'use client';
import { useCallback, useEffect, useState } from 'react';
import { nativeApp, native } from '../lib/native-app';

// What the phone app is doing with the driver's location, said on their own
// screen, with the explanation BEFORE the phone's permission prompt. In a
// browser this renders nothing.
export default function AppLocation() {
  const company = 'RS Solutions';
  const [s, setS] = useState(null);

  useEffect(() => {
    if (!nativeApp()?.trackingStatus) return undefined;
    let live = true;
    const read = () => native('trackingStatus').then((r) => { if (live) setS(r); });
    read();
    const t = setInterval(read, 4000);
    return () => { live = false; clearInterval(t); };
  }, []);

  // Clocking on leaves the screen scrolled past this notice; bring it into view
  // so nobody drives all day thinking location is on.
  const show = useCallback((el) => el?.scrollIntoView({ block: 'center', behavior: 'smooth' }), []);

  if (!s) return null;

  const turnOn = () => native('startTracking', { ask: true }).then(setS);
  const settings = () => native('openSettings');

  if (!s.wanted) {
    return <div className="drv-geo is-off">📍 Your location is only shared while you are clocked on.</div>;
  }
  if (s.permission === 'prompt') {
    return (
      <div className="drv-geo is-denied" ref={show}>
        📍 While you are clocked on, this phone sends where it is to {company}, including with the screen
        off or while you use maps, so the office can see where the truck is. It stops when you end your
        shift.
        <button type="button" className="drv-btn small" onClick={turnOn}>Turn on location</button>
      </div>
    );
  }
  if (s.permission === 'denied' || s.servicesOff) {
    return (
      <div className="drv-geo is-denied">
        📍 Location is off, so the office cannot see where you are.
        <button type="button" className="drv-btn small" onClick={settings}>Open settings</button>
      </div>
    );
  }
  if (!s.running) {
    return (
      <div className="drv-geo is-denied">
        📍 Location has stopped.
        <button type="button" className="drv-btn small" onClick={turnOn}>Start it again</button>
      </div>
    );
  }
  const behind = s.pending > 0 && !!s.lastSentAt && Date.now() - s.lastSentAt > 5 * 60000;
  return (
    <div className="drv-geo is-on">
      📍 {company} can see where you are until you end your shift, even with the screen off.
      {s.approximate && ' Only your rough area is being shared: turn on precise location in settings.'}
      {behind && ` ${s.pending} positions are waiting for signal.`}
    </div>
  );
}
