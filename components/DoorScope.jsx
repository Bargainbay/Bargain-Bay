// The same box on the driver's phone, the board, the run sheet and the packing
// slip. Inline styles so it looks the same on screen and on paper.
export default function DoorScope({ scope }) {
  if (!scope) return null;
  const signed = scope.signedName && !scope.stale;
  return (
    <div style={{ border: '2px solid #111', borderRadius: 6, padding: '6px 9px', margin: '6px 0', background: '#fff', color: '#111', fontSize: 13, lineHeight: 1.45 }}>
      {scope.included.length > 0 && <div style={{ fontWeight: 800 }}>✅ PAID, DO IT: {scope.included.join(', ')}</div>}
      {scope.excluded.length > 0 && <div style={{ fontWeight: 800, color: '#b3261e' }}>⛔ NOT PAID, DON&apos;T DO IT: {scope.excluded.join(', ')}</div>}
      <div style={{ fontSize: 12 }}>
        {signed ? <>✍️ Customer signed this: {scope.signedName}, {scope.signedOn}. No need to call.</>
          : scope.stale ? <>Invoice {scope.invoiceNumber} changed after signing. It shows the current invoice.</>
            : <>Not signed. Go by invoice {scope.invoiceNumber}.</>}
      </div>
    </div>
  );
}
