import { DELIVERY_SCOPE as D } from '../lib/delivery-scope';

export default function DeliveryScope({ className = 'notice-box' }) {
  return (
    <div className={className} style={{ fontSize: 13, lineHeight: 1.55, margin: '10px 0 0', textAlign: 'left' }}>
      <b>{D.title}</b>
      <div>{D.included}</div>
      <div style={{ marginTop: 6, fontWeight: 600 }}>{D.extrasIntro}</div>
      <ul style={{ margin: '4px 0', paddingLeft: 18 }}>{D.extras.map((x) => <li key={x}>{x}</li>)}</ul>
      <div>{D.book}</div>
    </div>
  );
}
