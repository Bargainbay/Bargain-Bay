// Christmas hero art: a drawn tree with presents. Plain SVG, no photograph, nothing to load.
const BAUBLES = [[120, 78, '#f2b84b'], [98, 118, '#d6322b'], [146, 124, '#f4f1ea'], [80, 164, '#f4f1ea'],
  [122, 158, '#f2b84b'], [164, 170, '#d6322b'], [64, 212, '#d6322b'], [106, 206, '#f4f1ea'], [148, 218, '#f2b84b'], [182, 214, '#f4f1ea']];

export default function TreeArt() {
  return (
    <svg className="tree-art" viewBox="0 0 240 290" role="img" aria-label="A Christmas tree with presents">
      <rect x="108" y="232" width="24" height="30" fill="#6b4326" />
      <path d="M120 34 L172 108 H146 L196 172 H166 L214 238 H26 L74 172 H44 L94 108 H68 Z" fill="#1f7a4d" />
      <path d="M120 34 L172 108 H146 L196 172 H166 L214 238 H120 Z" fill="#186640" />
      <g fill="none" stroke="#f2d98a" strokeWidth="3" strokeLinecap="round">
        <path d="M92 108 C112 124 140 118 154 100" />
        <path d="M70 172 C102 192 148 180 176 152" />
        <path d="M44 230 C94 250 158 236 198 214" />
      </g>
      {BAUBLES.map(([x, y, c], i) => (
        <circle key={i} className="tree-bauble" cx={x} cy={y} r="7" fill={c} style={{ animationDelay: `${(i % 4) * 0.5}s` }} />
      ))}
      <path d="M120 6 L127 24 L146 25 L131 37 L136 55 L120 45 L104 55 L109 37 L94 25 L113 24 Z" fill="#f2b84b" />
      <g>
        <rect x="30" y="244" width="56" height="40" rx="3" fill="#c0262c" />
        <rect x="54" y="244" width="9" height="40" fill="#f2b84b" />
        <rect x="150" y="234" width="62" height="50" rx="3" fill="#f4f1ea" />
        <rect x="176" y="234" width="10" height="50" fill="#c0262c" />
        <rect x="92" y="258" width="48" height="26" rx="3" fill="#f2b84b" />
        <rect x="111" y="258" width="9" height="26" fill="#14432f" />
      </g>
    </svg>
  );
}
