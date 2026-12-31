'use client';
import { useState } from 'react';
import HoneypotField from './HoneypotField';
import { resumeProblem, RESUME_TYPES } from '../lib/careers';

export default function CareersApply({ job }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState('idle');
  const [error, setError] = useState('');
  const [trap, setTrap] = useState('');
  const id = job.replace(/\W+/g, '-').toLowerCase();

  async function submit(e) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const file = data.get('resume');
    const problem = resumeProblem(file?.name, file?.size);
    if (problem) { setError(problem); return; }
    data.set('job', job);
    setError(''); setState('sending');
    try {
      const res = await fetch('/api/careers-apply', { method: 'POST', body: data });
      const out = await res.json().catch(() => null);
      if (res.ok && out?.ok) { setState('sent'); return; }
      setError(out?.error || 'We could not send your application. Please try again.');
    } catch {
      setError('We could not reach the server. Check your connection and try again.');
    }
    setState('idle');
  }

  if (state === 'sent') return <div className="notice-box" role="status">Thank you. Your application for {job} has been sent.</div>;
  if (!open) return <p><button type="button" className="btn primary" onClick={() => setOpen(true)}>Apply for this job</button></p>;

  return (
    <form onSubmit={submit} style={{ marginTop: 16 }}>
      <div className="form-2col">
        <div className="field"><label htmlFor={`${id}-name`}>Your name</label>
          <input id={`${id}-name`} name="name" required maxLength={100} autoComplete="name" /></div>
        <div className="field"><label htmlFor={`${id}-phone`}>Phone</label>
          <input id={`${id}-phone`} name="phone" type="tel" required maxLength={40} autoComplete="tel" /></div>
      </div>
      <div className="field"><label htmlFor={`${id}-email`}>Email</label>
        <input id={`${id}-email`} name="email" type="email" required maxLength={160} autoComplete="email" /></div>
      <div className="field"><label htmlFor={`${id}-resume`}>Resume</label>
        <input id={`${id}-resume`} name="resume" type="file" required accept={RESUME_TYPES} />
        <div className="hint">PDF or Word, up to 4 MB.</div></div>
      <div className="field"><label htmlFor={`${id}-message`}>Anything else? (optional)</label>
        <textarea id={`${id}-message`} name="message" rows={3} maxLength={2000} /></div>
      <HoneypotField value={trap} onChange={(e) => setTrap(e.target.value)} />
      {error && <div className="error-box" role="alert">{error}</div>}
      <button type="submit" className="btn primary" disabled={state === 'sending'}>
        {state === 'sending' ? 'Sending…' : 'Send application'}
      </button>
    </form>
  );
}
