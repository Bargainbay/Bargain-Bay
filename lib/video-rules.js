// What a unit video may be. NO IMPORTS: the upload screen runs this in the
// browser and the server runs the same rules.
export const MAX_VIDEO_BYTES = 250 * 1024 * 1024;
export const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];
const EXT = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };

export const videoKey = (sku) => String(sku || '').trim().replace(/[^\w.-]/g, '_');
export const videoPrefix = (sku) => `videos/${videoKey(sku)}/`;

// Some phones hand over a file with no type; the extension is the fallback.
export function videoType(file) {
  const t = String(file?.type || '').toLowerCase();
  if (VIDEO_TYPES.includes(t)) return t;
  if (t) return null;
  const ext = String(file?.name || '').toLowerCase().split('.').pop();
  return Object.keys(EXT).find((k) => EXT[k] === ext) || null;
}
export const videoExt = (type) => EXT[type] || 'mp4';

export function videoProblem(file) {
  if (!file || !file.size) return 'That video is empty.';
  if (!videoType(file)) return 'That is not a video we can play. Use the phone camera (MP4 or MOV).';
  if (file.size > MAX_VIDEO_BYTES) {
    return `That video is ${Math.round(file.size / 1048576)} MB. The limit is ${MAX_VIDEO_BYTES / 1048576} MB: record a shorter one, or set the camera to 1080p.`;
  }
  return null;
}

// HEVC ("High Efficiency" on an iPhone) plays on the phone that shot it and shows
// a black box to many shoppers on Windows and Android, so it is refused before it
// is uploaded. The codec is named inside the file's `moov` box. Anything that
// cannot be read is let through: this is a safety net, not a validator.
export const HEVC_HELP = 'This video is in the iPhone "High Efficiency" format, which many shoppers cannot play. On the iPhone: Settings > Camera > Formats > Most Compatible, then record it again.';

const text = (bytes, at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
export function mentionsHevc(bytes) {
  for (let i = 0; i + 4 <= bytes.length; i++) {
    if (bytes[i] !== 0x68 && bytes[i] !== 0x64) continue; // 'h' or 'd'
    const t = text(bytes, i);
    if (t === 'hvc1' || t === 'hev1' || t === 'dvh1' || t === 'dvhe') return true;
  }
  return false;
}

export async function isHevc(file) {
  try {
    let at = 0;
    for (let n = 0; n < 64 && at + 8 <= file.size; n++) {
      const head = new Uint8Array(await file.slice(at, at + 16).arrayBuffer());
      const view = new DataView(head.buffer);
      let size = view.getUint32(0);
      const kind = text(head, 4);
      if (size === 1 && head.length >= 16) size = view.getUint32(8) * 4294967296 + view.getUint32(12);
      else if (size === 0) size = file.size - at;
      if (kind === 'moov') {
        return mentionsHevc(new Uint8Array(await file.slice(at, at + Math.min(size, 8 * 1048576)).arrayBuffer()));
      }
      if (size < 8) break;
      at += size;
    }
  } catch { /* unreadable: let it through */ }
  return false;
}

// What to ask the file store for. A player asks for "from here to the end"; it is
// answered a few MB at a time so one request can never outlive the function.
export const CHUNK_BYTES = 4 * 1024 * 1024;
export function boundedRange(header) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) return `bytes=-${Math.min(Number(m[2]), CHUNK_BYTES)}`;
  const start = Number(m[1]);
  const last = start + CHUNK_BYTES - 1;
  const end = m[2] ? Math.min(Number(m[2]), last) : last;
  if (end < start) return null;
  return `bytes=${start}-${end}`;
}
