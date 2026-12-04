'use client';
// The buttons ad traffic is sent here to press. Entry happens on Instagram, so a
// press is the only thing the ad platforms can be told about.
import { gaEnquiry } from '../lib/gtag';

function report(meta) {
  try { if (window.fbq) window.fbq('trackCustom', meta); } catch { /* never block the link */ }
}

export default function GiveawayEnter({ instagram, facebook, youtube }) {
  return (
    <div className="giveaway-enter">
      <a className="btn accent block" href={instagram} onClick={() => { gaEnquiry('giveaway_instagram_click'); report('GiveawayInstagramClick'); }}>
        Enter on Instagram
      </a>
      <div className="giveaway-enter-bonus">
        <a className="btn" href={facebook} onClick={() => { gaEnquiry('giveaway_bonus_click'); report('GiveawayBonusClick'); }}>+1 entry: Facebook</a>
        <a className="btn" href={youtube} onClick={() => { gaEnquiry('giveaway_bonus_click'); report('GiveawayBonusClick'); }}>+1 entry: YouTube</a>
      </div>
    </div>
  );
}
