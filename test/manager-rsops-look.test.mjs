import { suite, test, equal, assert } from './_harness.mjs';
import { runToolP, TOOLS_P } from '../lib/manager-tools-p.js';

suite('manager looks into RS Ops');

test('it sends the key and the question, and says so when RS Ops refuses', async () => {
  const was = process.env.RSOPS_INTAKE_KEY;
  process.env.RSOPS_INTAKE_KEY = 'k';
  let asked;
  const ok = await runToolP('rsops_look', { q: 'SS-1' }, { fetch: async (url, o) => { asked = [url, o.headers['x-rsops-key']]; return { ok: true, json: async () => ({ matched: 1 }) }; } });
  const no = await runToolP('rsops_look', {}, { fetch: async () => ({ ok: false, status: 401 }) });
  process.env.RSOPS_INTAKE_KEY = was ?? '';
  if (was === undefined) delete process.env.RSOPS_INTAKE_KEY;
  equal(ok.matched, 1);
  assert(asked[0].endsWith('/api/intake/ask?q=SS-1') && asked[1] === 'k', asked.join(' '));
  assert(/401/.test(no.error), no.error);
  equal(TOOLS_P.length, 1);
});
