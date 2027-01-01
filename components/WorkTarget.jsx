'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function WorkTarget({ target }) {
  const router = useRouter();
  const [value, setValue] = useState(target ? String(target) : '');
  const [msg, setMsg] = useState('');
  async function save(e) {
    e.preventDefault();
    setMsg('Saving…');
    const res = await fetch('/api/admin/command', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ month: value.replace(/[$,\s]/g, '') })
    }).catch(() => null);
    if (!res?.ok) return setMsg((await res?.json().catch(() => null))?.error || 'Could not save.');
    setMsg('Saved.');
    router.refresh();
  }
  return (
    <form className="wb-target" onSubmit={save}>
      <label htmlFor="wb-month">Monthly sales target, before tax</label>
      <input id="wb-month" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} />
      <button type="submit">Save target</button>
      <span role="status">{msg}</span>
    </form>
  );
}
