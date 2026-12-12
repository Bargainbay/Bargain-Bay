'use client';
import { useEffect, useState } from 'react';

// The written standards, with the reader's own number, inside the screen they work in.
// role="crew" on the driver app, role="rep" on the sales screens.
export default function FlowOfficeStandards({ role = 'crew', endpoint = '/api/admin/flow' }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'office_standards', role }) })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.standards) setData(d); }).catch(() => {});
  }, [role, endpoint]);
  if (!data) return null;
  return (
    <details className="panel">
      <summary style={{ fontWeight: 700 }}>Our standards</summary>
      <ul>
        {data.standards.map((s) => (
          <li key={s.key}>{s.text}{s.mine && s.mine.value != null ? <b> You, last 7 days: {s.mine.value} {s.unit} {s.mine.ok ? '(met)' : '(missed)'}</b> : null}</li>
        ))}
        <li>A same-day request needs {data.noticeHours} hours notice.</li>
      </ul>
    </details>
  );
}
