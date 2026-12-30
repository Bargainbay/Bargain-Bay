// The animated Boxing banners. One design canvas (1200x600 wide, 1080x1350 phone) scaled with container units, so
// it looks the same at every width. Motion is CSS only and runs while the slide is showing (.bx.on).
import localFont from 'next/font/local';
import { BOARDS } from '../lib/boxing-banners';

// Stored in the repo: fetching from Google during a build kept failing deployments.
const archivo = localFont({ src: '../app/fonts/archivo.woff2', weight: '700 900', display: 'swap' });

// Where each product stands: centre x, floor line, box width and height, in canvas pixels.
const SPOTS = {
  wide: {
    2: [[760, 470, 290, 380], [1035, 470, 280, 260]],
    3: [[665, 462, 205, 372], [880, 462, 215, 390], [1095, 462, 190, 372]],
    4: [[618, 462, 165, 300], [776, 462, 150, 250], [934, 462, 160, 300], [1102, 462, 160, 285]]
  },
  phone: {
    2: [[310, 1130, 460, 600], [800, 1130, 430, 420]],
    3: [[195, 1130, 320, 560], [540, 1130, 340, 610], [885, 1130, 320, 560]],
    4: [[290, 790, 400, 270], [790, 790, 400, 260], [290, 1180, 400, 228], [790, 1180, 400, 228]]
  }
};
const BOKEH = [[6, 82, 14], [13, 30, 8], [22, 64, 20], [31, 14, 7], [40, 88, 11], [52, 42, 6], [58, 76, 16], [66, 18, 9], [73, 55, 7], [81, 90, 13], [88, 26, 18], [95, 62, 8]];

function Stage({ board, items, shape }) {
  const W = shape === 'wide' ? 1200 : 1080;
  const H = shape === 'wide' ? 600 : 1350;
  const u = (px) => `${(px / W) * 100}cqw`;
  const spots = SPOTS[shape][Math.min(4, Math.max(2, items.length))];
  const four = shape === 'phone' && items.length === 4;
  return (
    <div className={`bx-stage bx-${shape}`} style={{ aspectRatio: `${W} / ${H}` }}>
      <div className="bx-beams" aria-hidden="true">{[0, 1, 2, 3, 4].map((n) => <i key={n} style={{ '--n': n }} />)}</div>
      <div aria-hidden="true">
        {BOKEH.map(([x, y, r], n) => <i key={n} className="bx-dot" style={{ left: `${x}%`, top: `${y}%`, width: u(r), height: u(r), '--n': n }} />)}
      </div>
      <a className="bx-all" href="/shop" aria-label="Shop all appliances" />
      <div className="bx-head">
        <span className="bx-kicker">{board.kicker}</span>
        {board.lines.map((t, n) => (
          <span key={t} className={'bx-line' + (n ? ' gold' : '')}>
            <b aria-hidden="true">{t}</b><em>{t}</em>
          </span>
        ))}
        <span className="bx-row">
          <span className="bx-chip">{board.chip}</span>
          <span className="bx-btn">Shop now →</span>
        </span>
        <span className="bx-free">Free delivery over $1,500, within 50 km of Pickering</span>
      </div>
      {items.map((it, n) => {
        const [cx, floor, w, h] = spots[n] || spots[spots.length - 1];
        const pw = four ? 330 : w;
        return (
          <a key={it.key} href={it.href} className="bx-item" style={{ '--n': n }} aria-label={it.price ? `${it.name}, ${it.price}` : it.name}>
            <span className="bx-podium" style={{ left: u(cx - pw / 2), top: u(floor - 17), width: u(pw), height: u(46) }} />
            <span className="bx-product" style={{ left: u(cx - w / 2), top: u(floor - h), width: u(w), height: u(h) }}>
              <img src={it.img} alt="" />
            </span>
            <span className="bx-tag" style={{ left: u(cx - (four ? 220 : w / 2 + 6)), top: u(floor + (shape === 'wide' ? 30 : four ? 22 : 40)), width: u(four ? 440 : w + 12) }}>
              {it.price && <strong>{it.from && <small>from </small>}{it.price}</strong>}
              <span>{it.name}</span>
            </span>
          </a>
        );
      })}
    </div>
  );
}

export default function BoxingBanner({ id, items, active }) {
  const board = BOARDS[id];
  return (
    <div className={`bx bx-${board.tone} ${archivo.className}${active ? ' on' : ''}`}>
      <Stage board={board} items={items} shape="wide" />
      <Stage board={board} items={items} shape="phone" />
    </div>
  );
}
