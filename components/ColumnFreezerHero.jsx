// The column freezer banner: the offer price large, retail crossed out and the saving on each brand.
export default function ColumnFreezerHero({ slide, level: H = 'h2' }) {
  return (
    <div className="colf">
      <div className="colf-copy">
        <span className="colf-kicker">Column freezer sale</span>
        <H>Frigidaire &amp; Electrolux column freezers <em>{slide.price}</em></H>
        <p>Save up to {slide.bestSave} off retail. Tested &amp; working, with warranty. Pickup in Pickering or delivery.</p>
      </div>
      <div className="colf-offers">
        {slide.offers.map((o) => (
          <a key={o.brand} href={o.href} className="colf-card">
            <span className="colf-badge">{o.off}% off</span>
            <img src={o.image} alt={`${o.brand} column freezer`} />
            <b>{o.brand}</b>
            <span className="colf-prices"><s>{o.was}</s> <strong>{o.price}</strong></span>
            <span className="colf-save">You save {o.save}</span>
            <span className="colf-cta">Shop {o.brand} →</span>
          </a>
        ))}
      </div>
    </div>
  );
}
