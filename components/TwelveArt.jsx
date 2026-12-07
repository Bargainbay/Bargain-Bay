// 12 Days of Giveaways hero art: an extruded gold "12" with two turning gift boxes over a lit ring. Pure CSS 3D
// (app/christmas.css): no images, no video, no WebGL.
const FACES = ['front', 'back', 'right', 'left', 'top', 'bottom'];

function Gift({ name }) {
  return <span className={`gift gift-${name}`}>{FACES.map((f) => <i key={f} className={`face face-${f}`} />)}</span>;
}

export default function TwelveArt() {
  return (
    <div className="hero-twelve" aria-hidden="true">
      <span className="t12-ring" />
      <span className="t12-num">
        {Array.from({ length: 14 }, (_, i) => <b key={i} style={{ '--d': 13 - i }}>12</b>)}
      </span>
      <Gift name="a" />
      <Gift name="b" />
      <span className="orb orb-a" /><span className="orb orb-b" /><span className="orb orb-c" />
    </div>
  );
}
