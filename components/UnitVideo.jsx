'use client';
import { useState } from 'react';
import { upload } from '@vercel/blob/client';
import { videoProblem, videoType, videoExt, videoPrefix, isHevc, HEVC_HELP, MAX_VIDEO_BYTES } from '../lib/video-rules';

// Record or choose the walk-around video for one unit and send it. Two buttons,
// because `capture` makes an input camera-only on an iPhone.
export default function VideoCapture({ sku, label = 'video', onSaved }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [err, setErr] = useState('');

  async function pick(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setErr(''); setFile(null);
    const problem = videoProblem(f);
    if (problem) return setErr(problem);
    if (await isHevc(f)) return setErr(HEVC_HELP);
    setFile(f);
    send(f);
  }

  async function send(f) {
    setBusy(true); setErr(''); setPct(0);
    try {
      const type = videoType(f);
      const blob = await upload(`${videoPrefix(sku)}${Date.now()}.${videoExt(type)}`, f, {
        access: 'private', contentType: type, multipart: true,
        handleUploadUrl: '/api/admin/unit-videos', clientPayload: sku,
        onUploadProgress: (p) => setPct(Math.round(p.percentage)),
      });
      const r = await fetch('/api/admin/unit-videos', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', sku, pathname: blob.pathname }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not save that video.');
      setFile(null);
      onSaved?.(d.video);
    } catch (e) {
      // The file stays chosen: a failed upload must not mean filming it again.
      setErr(`${e?.message || 'The upload did not finish.'} The video is still here: tap Try again.`);
    } finally { setBusy(false); }
  }

  return (
    <div className="pq-capture">
      <div className="pq-btns">
        <label className={'pq-btn pq-btn-main' + (busy ? ' pq-disabled' : '')}>
          🎥 Record {label}
          <input className="pq-file" type="file" accept="video/*" capture="environment" disabled={busy} onChange={pick} />
        </label>
        <label className={'pq-btn' + (busy ? ' pq-disabled' : '')}>
          🖼 Choose from phone
          <input className="pq-file" type="file" accept="video/mp4,video/quicktime,video/webm" disabled={busy} onChange={pick} />
        </label>
      </div>
      <p className="pq-hint">
        One take, 30 to 90 seconds: front, both sides, back, top, open every door and drawer, and go close on every dent or scratch.
        Up to {MAX_VIDEO_BYTES / 1048576} MB.
      </p>
      {busy && (
        <div role="status">
          <div className="pq-bar"><i style={{ width: pct + '%' }} /></div>
          <p className="pq-hint">Uploading… {pct}%. Keep this screen open.</p>
        </div>
      )}
      {err && <div className="error-box">{err}</div>}
      {err && file && !busy && <button type="button" className="pq-btn pq-btn-save" onClick={() => send(file)}>Try again</button>}
    </div>
  );
}
