// Job openings and the checks on an application. No imports: the form uses it too.
export const JOB_TITLES = ['Business Development Manager', 'Sales Associate, Showroom Floor'];
export const MAX_RESUME_BYTES = 4 * 1024 * 1024; // a serverless request takes about 4.5MB
export const RESUME_TYPES = '.pdf,.doc,.docx';

// Name and first bytes must agree, so a renamed file of another kind is refused.
export function resumeProblem(name, size, bytes) {
  const ext = String(name || '').toLowerCase().match(/\.(pdf|docx|doc)$/)?.[1];
  if (!ext) return 'Please attach your resume as a PDF or Word file.';
  if (!size) return 'That file is empty. Please choose your resume again.';
  if (size > MAX_RESUME_BYTES) return 'Your resume is larger than 4 MB. Please attach a smaller file.';
  if (bytes) {
    const head = Array.from(bytes.slice(0, 4), (b) => b.toString(16).padStart(2, '0')).join('');
    const ok = { pdf: '25504446', docx: '504b0304', doc: 'd0cf11e0' }[ext];
    if (head !== ok) return 'That file does not look like a PDF or Word document.';
  }
  return null;
}
