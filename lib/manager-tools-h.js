// The automatic jobs by voice: what is on, what each would send, and the switch.
import { JOBS, JOB_KEYS } from './manager-auto-rules';
import { autoState, runAutoJob, setAutoJob } from './manager-auto';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const jobProp = { type: 'string', enum: JOB_KEYS, description: JOB_KEYS.map((k) => `${k} = ${JOBS[k].label}`).join('; ') };
const T = (name, description, input_schema = S()) => ({ name, description, input_schema });

export const TOOLS_H = [
  T('auto_jobs', 'Your automatic jobs (delivery window texts, late texts, payment reminders, lead replies, alerts, evening and morning checks, markdown proposal, phone line check) and whether each is on. Read only.'),
  T('preview_auto_job', 'Exactly what one automatic job would send right now: to whom and the words. Sends and changes nothing.', S({ job: jobProp }, ['job'])),
  T('set_auto_job', 'Switch one automatic job on or off. Proposed first, runs only after his yes.', S({ job: jobProp, state: { type: 'string', enum: ['on', 'off'] } }, ['job', 'state']))
];

export const NAMES_H = new Set(TOOLS_H.map((t) => t.name));

export async function readBackH(name, input = {}) {
  if (name !== 'set_auto_job') return name;
  const job = JOBS[input.job];
  if (!job) return 'switch an automatic job I do not recognise';
  const label = job.label.toLowerCase();
  if (input.state !== 'on') return `switch off ${label}`;
  if (job.audience !== 'customer') return `switch on ${label}`;
  const p = await runAutoJob(input.job, { dry: true }).catch(() => null);
  const count = p && !p.error ? `${p.total} would be due right now` : 'I could not check how many are due';
  return `switch on ${label}, which messages customers by itself; ${count}`;
}

export async function runToolH(name, input = {}, ctx = {}, said) {
  if (name === 'auto_jobs') {
    const state = await autoState();
    return { jobs: Object.values(state).map((j) => ({ job: j.key, what: j.label, on: j.on, messages: j.audience })) };
  }
  if (!JOBS[input.job]) return { error: 'Which job? Ask auto_jobs for the list.' };
  const label = JOBS[input.job].label;
  if (name === 'preview_auto_job') {
    try {
      const p = await runAutoJob(input.job, { dry: true });
      if (p.skipped) return { error: `I cannot check that: ${p.skipped}.` };
      return { job: input.job, on: p.on, wouldSend: p.total, showing: p.wouldSend.slice(0, 8) };
    } catch (e) { return { error: e.message || 'I could not work that out.' }; }
  }
  if (name === 'set_auto_job') {
    if (!['on', 'off'].includes(input.state)) return { error: 'On or off?' };
    const line = `${label} is ${input.state}`;
    if (ctx.dry) return { ok: true, said: `would switch it: ${line}` };
    const r = await setAutoJob(input.job, input.state === 'on');
    if (r.error) return r;
    await said(ctx.callId, ctx.dept, 'set_auto_job', line, { job: input.job, on: r.on });
    return { ok: true, said: line };
  }
  return { error: 'Unknown tool.' };
}
