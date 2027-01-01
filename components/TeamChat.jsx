'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CHANNELS, PHOTO_ONLY, channelLabel } from '../lib/team-board-rules';
import { compress } from './photo-pick';

// The team board: pick a channel, then Chat (the running conversation) or Posts
// (a live to-do list: finished items drop off). Polls while the page is on screen;
// there is no background push, same OS limit as everything else on a phone.
const POLL_MS = 5000;
const when = (t) => new Date(t).toLocaleString('en-CA', {
  timeZone: 'America/Toronto', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
});

async function api(url, opts) {
  const r = await fetch(url, { cache: 'no-store', ...opts });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong.');
  return d;
}
const post = (body) => api('/api/team', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});
function postPhoto(fields, blob) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append('photo', blob, 'photo.jpg');
  return api('/api/team', { method: 'POST', body: form });
}

// A number in a post can be tapped to call or text it.
const PHONE = /(\(?\b\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b)/;
const withPhones = (text) => String(text || '').split(PHONE).map((part, i) => {
  if (i % 2 === 0) return part;
  const n = part.replace(/\D/g, '');
  return (
    <span key={i} style={{ whiteSpace: 'nowrap' }}>
      <a href={`tel:+1${n}`}>{part}</a> <a href={`sms:+1${n}`} style={{ fontSize: 12 }}>Text</a>
    </span>
  );
});

export default function TeamChat({ initialChannel = 'general' }) {
  const [info, setInfo] = useState(null);
  const [channel, setChannel] = useState(initialChannel);
  const [mode, setMode] = useState('chat');
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [jump, setJump] = useState(null); // the search result that was tapped

  const loadSummary = useCallback(() => api('/api/team?summary=1').then(setInfo).catch(() => {}), []);
  useEffect(() => {
    loadSummary();
    const t = setInterval(loadSummary, 15000);
    return () => clearInterval(t);
  }, [loadSummary]);

  const rights = info?.rights || {};
  const mine = CHANNELS.filter((c) => rights[c.id]);
  useEffect(() => {
    if (info && !rights[channel] && mine[0]) setChannel(mine[0].id);
  }, [info]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!info) return <p className="hint">Loading the team board…</p>;
  if (!mine.length) return <p className="hint">You are not on any team channel yet.</p>;
  const cur = info.channels[channel] || { chat: 0, post: 0, unackedPosts: 0 };
  const badge = (n) => (n > 0 ? <span className="nav-badge" style={{ marginLeft: 6 }}>{n > 99 ? '99+' : n}</span> : null);

  const searching = query.trim().length >= 2;
  const open = (m) => { setQuery(''); setError(''); setChannel(m.channel); setMode(m.kind); setJump({ id: m.id, channel: m.channel, kind: m.kind }); };
  const target = jump && jump.channel === channel && jump.kind === mode ? jump.id : 0;

  return (
    <div className="team-board">
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={100}
        placeholder="Search all chats and posts" aria-label="Search all chats and posts"
        style={{ width: '100%', boxSizing: 'border-box', padding: 8, fontSize: 16, marginBottom: 10 }} />
      {searching ? <Results query={query.trim()} me={info.me} onOpen={open} /> : (<>
      <div className="dash-filters" role="tablist" aria-label="Channels">
        {mine.map((c) => {
          const n = info.channels[c.id] || {};
          return (
            <button key={c.id} role="tab" aria-selected={channel === c.id}
              className={`dash-filter${channel === c.id ? ' active' : ''}`} onClick={() => { setChannel(c.id); setJump(null); setError(''); }}>
              {c.label}{badge((n.chat || 0) + (n.post || 0))}
            </button>
          );
        })}
      </div>
      <p className="hint" style={{ margin: '0 0 8px' }}>{CHANNELS.find((c) => c.id === channel)?.blurb}</p>
      <div className="dash-filters" role="tablist" aria-label="Chat or posts">
        <button className={`dash-filter${mode === 'chat' ? ' active' : ''}`} onClick={() => { setMode('chat'); setJump(null); }}>Chat{badge(cur.chat)}</button>
        <button className={`dash-filter${mode === 'post' ? ' active' : ''}`} onClick={() => { setMode('post'); setJump(null); }}>Posts{badge(cur.post)}</button>
      </div>
      {error && <p style={{ color: '#a33' }}>{error}</p>}
      {mode === 'chat'
        ? <Chat key={`${channel}:${target}`} target={target} onLatest={() => setJump(null)} channel={channel} me={info.me} rights={rights[channel]} onChange={loadSummary} setError={setError} />
        : <Posts key={`${channel}:${target}`} target={target} channel={channel} me={info.me} rights={rights[channel]} onChange={loadSummary} setError={setError} />}
      </>)}
    </div>
  );
}

function Results({ query, me, onOpen }) {
  const [state, setState] = useState({ list: null, error: '' });
  useEffect(() => {
    let live = true;
    // Wait for a pause in typing; an older answer never replaces a newer one.
    const t = setTimeout(() => {
      api(`/api/team?search=${encodeURIComponent(query)}`)
        .then((d) => { if (live) setState({ list: d.messages, error: '' }); })
        .catch((e) => { if (live) setState({ list: [], error: e.message }); });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [query]);

  if (state.error) return <p style={{ color: '#a33' }}>{state.error}</p>;
  if (!state.list) return <p className="hint">Searching…</p>;
  if (!state.list.length) return <p className="hint">Nothing found for “{query}”.</p>;
  return (
    <div>
      <p className="hint" style={{ margin: '0 0 8px' }}>{state.list.length >= 50 ? 'Newest 50 matches. Add a word to narrow it.' : `${state.list.length} found`}</p>
      {state.list.map((m) => (
        <button key={m.id} type="button" className="panel" onClick={() => onOpen(m)}
          style={{ display: 'block', width: '100%', textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'var(--charcoal)' }}>
          <div className="hint" style={{ fontSize: 12 }}>
            {channelLabel(m.channel)} · {m.kind === 'post' ? 'Post' : 'Chat'} · {m.authorKey === me.key ? 'You' : m.authorName} · {when(m.createdAt)}
          </div>
          {m.title && <b>{m.title}</b>}
          <div style={{ fontSize: 14, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{m.body}</div>
        </button>
      ))}
    </div>
  );
}

function Chat({ channel, me, rights, onChange, setError, target, onLatest }) {
  const [msgs, setMsgs] = useState([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [older, setOlder] = useState(true);
  const [photo, setPhoto] = useState(null); // { blob, url } waiting to be sent
  const [viewing, setViewing] = useState(null); // photo opened full screen
  const endRef = useRef(null);
  const lastId = useRef(0);
  const stick = useRef(!target);
  const targetRef = useRef(null);
  const found = useRef(false);

  const markRead = useCallback((id) => {
    if (id) post({ action: 'read', channel, kind: 'chat', upTo: id }).then(onChange).catch(() => {});
  }, [channel, onChange]);

  useEffect(() => {
    let live = true;
    const first = async () => {
      try {
        // Opened from a search: the page that ends at that message. The poll then fills in what came after.
        const d = await api(`/api/team?channel=${channel}&kind=chat${target ? `&before=${target + 1}` : ''}`);
        if (!live) return;
        setMsgs(d.messages); setOlder(d.messages.length >= 50);
        lastId.current = d.messages.at(-1)?.id || 0; markRead(lastId.current);
      } catch (e) { setError(e.message); }
    };
    first();
    const t = setInterval(async () => {
      if (document.hidden) return;
      try {
        const d = await api(`/api/team?channel=${channel}&kind=chat&after=${lastId.current}`);
        if (!live || !d.messages.length) return;
        lastId.current = d.messages.at(-1).id;
        setMsgs((m) => [...m, ...d.messages.filter((x) => !m.some((y) => y.id === x.id))]);
        markRead(lastId.current);
      } catch { /* next tick */ }
    }, POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, [channel, markRead, setError, target]);

  useEffect(() => {
    if (stick.current) endRef.current?.scrollIntoView({ block: 'end' });
    else if (!found.current && targetRef.current) { found.current = true; targetRef.current.scrollIntoView({ block: 'center' }); }
  }, [msgs]);

  async function loadOlder() {
    try {
      const d = await api(`/api/team?channel=${channel}&kind=chat&before=${msgs[0]?.id || 0}`);
      stick.current = false;
      setMsgs((m) => [...d.messages, ...m]); setOlder(d.messages.length >= 50);
    } catch (e) { setError(e.message); }
  }
  // The preview URL is released when the photo is sent, swapped or dropped.
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);

  async function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = ''; // so the same picture can be picked again
    if (!file) return;
    setError('');
    try {
      const blob = await compress(file, { max: 1600 });
      setPhoto({ blob, url: URL.createObjectURL(blob) });
    } catch { setError("That photo couldn't be read. Try another one."); }
  }
  async function send(e) {
    e.preventDefault();
    if ((!text.trim() && !photo) || busy) return;
    setBusy(true); setError('');
    try {
      const fields = { action: 'send', channel, kind: 'chat', body: text };
      // A failed send keeps the photo and the words on screen to try again.
      const d = photo ? await postPhoto(fields, photo.blob) : await post(fields);
      stick.current = true;
      lastId.current = Math.max(lastId.current, d.message.id);
      setMsgs((m) => (m.some((x) => x.id === d.message.id) ? m : [...m, d.message]));
      setText(''); setPhoto(null);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  async function remove(id) {
    if (!confirm('Remove this message?')) return;
    try { await post({ action: 'delete', id }); setMsgs((m) => m.filter((x) => x.id !== id)); } catch (e) { setError(e.message); }
  }

  return (
    <div className="panel" style={{ padding: 0 }}>
      {target > 0 && <button className="btn-link" onClick={onLatest} style={{ display: 'block', margin: '8px auto 0' }}>Jump to latest messages</button>}
      <div style={{ height: '52vh', minHeight: 280, overflowY: 'auto', padding: 12 }}
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {older && msgs.length > 0 && <button className="btn-link" onClick={loadOlder} style={{ display: 'block', margin: '0 auto 8px' }}>Older messages</button>}
        {!msgs.length && <p className="hint">Nothing here yet. Say hello.</p>}
        {msgs.map((m, i) => {
          const mineMsg = m.authorKey === me.key;
          const sameAuthor = msgs[i - 1]?.authorKey === m.authorKey;
          return (
            <div key={m.id} ref={m.id === target ? targetRef : null} style={{ display: 'flex', flexDirection: 'column', alignItems: mineMsg ? 'flex-end' : 'flex-start', marginTop: sameAuthor ? 2 : 10 }}>
              {!sameAuthor && <div className="hint" style={{ fontSize: 11, margin: '0 4px 2px' }}>{mineMsg ? 'You' : m.authorName} · {when(m.createdAt)}</div>}
              <div style={{
                maxWidth: '85%', padding: '7px 11px', borderRadius: 12, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 14,
                background: mineMsg ? 'var(--charcoal)' : 'var(--card)', color: mineMsg ? '#fff' : 'var(--charcoal)',
                border: mineMsg ? 'none' : '1px solid var(--line-soft)',
                boxShadow: m.id === target ? '0 0 0 3px #e9b949' : undefined
              }}>
                {m.photo && (
                  <button type="button" onClick={() => setViewing(m.id)} aria-label="Open photo"
                    style={{ display: 'block', padding: 0, border: 0, background: 'none', cursor: 'zoom-in', maxWidth: '100%' }}>
                    <img src={`/api/team?photo=${m.id}`} alt={`Photo from ${m.authorName}`} width={m.photo.width} height={m.photo.height}
                      onLoad={() => { if (stick.current) endRef.current?.scrollIntoView({ block: 'end' }); }}
                      style={{ display: 'block', width: 'auto', height: 'auto', maxWidth: '100%', maxHeight: 260, borderRadius: 8 }} />
                  </button>
                )}
                {!(m.photo && m.body === PHOTO_ONLY) && m.body}
              </div>
              {(mineMsg || rights?.moderate) && <button className="btn-link" style={{ fontSize: 11 }} onClick={() => remove(m.id)}>remove</button>}
            </div>
          );
        })}
        <div ref={endRef} />
      </div>
      {photo && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 10px 0', borderTop: '1px solid var(--line-soft)' }}>
          <img src={photo.url} alt="Photo to send" style={{ height: 72, maxWidth: 140, objectFit: 'cover', borderRadius: 8 }} />
          <button type="button" className="btn-link" onClick={() => setPhoto(null)} disabled={busy}>Remove photo</button>
        </div>
      )}
      <form onSubmit={send} style={{ display: 'flex', gap: 8, padding: 10, borderTop: photo ? 'none' : '1px solid var(--line-soft)', alignItems: 'center' }}>
        {/* Two inputs: `capture` makes a phone input camera-only, so the library needs its own. */}
        <label title="Take a photo" aria-label="Take a photo" style={{ cursor: 'pointer', fontSize: 22, lineHeight: 1, padding: '6px 2px' }}>
          📷<input type="file" accept="image/*" capture="environment" onChange={pick} disabled={busy} style={{ display: 'none' }} />
        </label>
        <label title="Choose a picture" aria-label="Choose a picture" style={{ cursor: 'pointer', fontSize: 22, lineHeight: 1, padding: '6px 2px' }}>
          🖼️<input type="file" accept="image/*" onChange={pick} disabled={busy} style={{ display: 'none' }} />
        </label>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={4000}
          placeholder={photo ? 'Add a caption' : 'Message'}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) send(e); }}
          style={{ flex: 1, minWidth: 0, resize: 'none', padding: 8, fontSize: 16 }} />
        <button className="btn" disabled={busy || (!text.trim() && !photo)}>{busy ? 'Sending…' : 'Send'}</button>
      </form>
      {viewing && (
        <div role="dialog" aria-label="Photo" onClick={() => setViewing(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.9)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12, cursor: 'zoom-out' }}>
          <img src={`/api/team?photo=${viewing}`} alt="" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
          <button type="button" className="btn" style={{ position: 'absolute', top: 'calc(12px + env(safe-area-inset-top))', right: 12 }}>Close</button>
        </div>
      )}
    </div>
  );
}

function Posts({ channel, me, rights, onChange, setError, target }) {
  const [posts, setPosts] = useState(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api(`/api/team?channel=${channel}&kind=post&limit=100`);
      setPosts(d.messages);
      const top = Math.max(0, ...d.messages.map((p) => p.id));
      if (top) post({ action: 'read', channel, kind: 'post', upTo: top }).then(onChange).catch(() => {});
    } catch (e) { setError(e.message); setPosts([]); }
  }, [channel, onChange, setError]);
  useEffect(() => { load(); }, [load]);
  const showTarget = useCallback((el) => el?.scrollIntoView({ block: 'center' }), []);

  async function act(body2) { try { await post(body2); await load(); onChange(); } catch (e) { setError(e.message); } }
  async function submit(e) {
    e.preventDefault(); setError('');
    try { await post({ action: 'send', channel, kind: 'post', title, body }); setTitle(''); setBody(''); setOpen(false); await load(); }
    catch (err) { setError(err.message); }
  }
  const canDone = channel !== 'general' || rights?.moderate;
  // The list is live: what somebody else finishes, or a call that is logged, drops off without a refresh.
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) load(); }, 30000); return () => clearInterval(t); }, [load]);

  return (
    <div>
      {rights?.post && (open ? (
        <form onSubmit={submit} className="panel">
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Title" style={{ width: '100%', padding: 8, fontSize: 16, marginBottom: 8 }} />
          <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} maxLength={4000} placeholder="The details people need to know"
            style={{ width: '100%', padding: 8, fontSize: 16 }} />
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button className="btn" disabled={!title.trim() || !body.trim()}>Post</button>
            <button type="button" className="btn-link" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      ) : <button className="btn" onClick={() => setOpen(true)} style={{ marginBottom: 10 }}>+ New post</button>)}
      {!rights?.post && <p className="hint">Notices here are posted by the office. Use Chat to talk.</p>}
      {posts === null && <p className="hint">Loading…</p>}
      {posts?.length === 0 && <p className="hint">Nothing to do. All clear.</p>}
      {posts?.map((p) => (
        <div key={p.id} ref={p.id === target ? showTarget : null} className="panel" style={{ borderLeft: p.pinned ? '4px solid var(--red, #c0392b)' : undefined, boxShadow: p.id === target ? '0 0 0 3px #e9b949' : undefined }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <h3 style={{ margin: 0, color: 'var(--charcoal)' }}>{p.pinned ? '📌 ' : ''}{p.title}</h3>
          </div>
          <div className="hint" style={{ fontSize: 12, margin: '2px 0 8px' }}>{p.authorName} · {when(p.createdAt)}</div>
          {p.items ? p.items.map((it) => (
            <div key={it.line} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--line, #eee)', fontSize: 14 }}>
              <span style={{ flex: 1, overflowWrap: 'anywhere' }}>
                {withPhones(it.text)}
                {it.note && <span className="hint" style={{ display: 'block', fontSize: 13, marginTop: 2 }}>{it.note}</span>}
              </span>
              {canDone && <button className="btn" style={{ padding: '5px 12px' }} onClick={() => act({ action: 'done', id: p.id, line: it.line })}>Done</button>}
            </div>
          )) : <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 14 }}>{withPhones(p.body)}</div>}
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
            {!p.items && canDone && <button className="btn" onClick={() => act({ action: 'done', id: p.id })}>Done</button>}
            {rights?.moderate && <button className="btn-link" onClick={() => act({ action: 'pin', id: p.id, pinned: !p.pinned })}>{p.pinned ? 'Unpin' : 'Pin'}</button>}
          </div>
        </div>
      ))}
    </div>
  );
}
