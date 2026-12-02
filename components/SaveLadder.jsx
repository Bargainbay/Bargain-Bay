'use client';
// The ladder a shopper is climbing: each step lights up as pieces are added.
export default function SaveLadder({ rules, quote }) {
  if (!rules?.enabled) return null;
  return (
    <div className="save-ladder">
      {rules.tiers.map((t, i) => {
        const last = i === rules.tiers.length - 1;
        const here = quote && quote.pct > 0 && quote.pieces >= t.pieces && (last || quote.pieces < rules.tiers[i + 1].pieces);
        return (
          <span key={t.pieces} className={'save-step' + (quote?.pieces >= t.pieces ? ' on' : '') + (here ? ' here' : '')}>
            <b>{t.pct}%</b>{t.pieces}{last ? '+' : ''} pieces
          </span>
        );
      })}
      {rules.brandPct > 0 && <span className={'save-step' + (quote?.brandPct ? ' on' : '')}><b>+{rules.brandPct}%</b>same brand</span>}
    </div>
  );
}
