'use client';
import { useCallback, useEffect, useState } from 'react';

const MODE_TEXT = {
  off: 'Off: messages are kept, nothing is written.',
  draft: 'You approve: a reply is written and waits here for Send.',
  auto: 'Automatic: simple questions are answered on their own. Winners, complaints, offers and orders still wait for a person.'
};

function Thread({ t, act, busy }) {
  const [text, setText] = useState(t.draft || '');
  useEffect(() => { setText(t.draft || ''); }, [t.draft_id, t.draft]);
  return (
    <div className="panel" style={{ marginBottom: 14 }}>
      <b>{t.username ? `@${t.username}` : t.name || 'Instagram customer'}</b>
      {t.needs_person && <div style={{ color: '#b00020', fontWeight: 600, fontSize: 14 }}>Needs a person: {t.needs_person}</div>}
      <div style={{ margin: '8px 0', fontSize: 14 }}>
        {t.messages.map((m, i) => (
          <div key={i} style={{ textAlign: m.source === 'customer' ? 'left' : 'right', margin: '4px 0', whiteSpace: 'pre-wrap' }}>
            <span style={{ color: '#666' }}>{m.source === 'customer' ? 'Them' : 'Us'}: </span>{m.body || '(photo or attachment)'}
          </div>
        ))}
      </div>
      {t.canReply ? (
        <>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} style={{ width: '100%' }} placeholder="Write a reply" />
          <button className="btn" disabled={busy || !text.trim()} onClick={() => act({ action: 'send', igsid: t.igsid, draftId: t.draft_id, text })}>Send</button>{' '}
        </>
      ) : <p style={{ fontSize: 13 }}>Over 24 hours old: Instagram only lets you answer this from the Instagram app.</p>}
      <button className="btn secondary" disabled={busy} onClick={() => act({ action: 'dismiss', igsid: t.igsid })}>Clear</button>
    </div>
  );
}

export default function InstagramInbox() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const r = await fetch('/api/admin/instagram').then((x) => x.json()).catch(() => null);
    if (r && !r.error) setData(r); else setError(r?.error || 'Could not load.');
  }, []);
  useEffect(() => { load(); const id = setInterval(load, 15000); return () => clearInterval(id); }, [load]);

  async function act(body) {
    setBusy(true); setError('');
    const r = await fetch('/api/admin/instagram', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then((x) => x.json()).catch(() => ({ error: 'No connection.' }));
    if (r.error) setError(r.error);
    await load();
    setBusy(false);
  }

  return (
    <div className="wrap">
      <h1>Instagram replies</h1>
      {error && <p style={{ color: '#b00020' }}>{error}</p>}
      {!data ? <p>Loading…</p> : (
        <>
          {!data.connected && <p className="panel">Instagram is not connected yet, so no messages arrive here.{data.error ? ` Meta says: ${data.error}` : ''}</p>}
          <p style={{ fontSize: 14 }}>
            {data.admin ? (
              <select value={data.mode} disabled={busy} onChange={(e) => act({ action: 'mode', mode: e.target.value })}>
                <option value="draft">You approve</option><option value="auto">Automatic</option><option value="off">Off</option>
              </select>
            ) : null}{' '}{MODE_TEXT[data.mode]}
          </p>
          {data.threads.length === 0 && <p>Nothing waiting.</p>}
          {data.threads.map((t) => <Thread key={t.igsid} t={t} act={act} busy={busy} />)}
        </>
      )}
    </div>
  );
}
