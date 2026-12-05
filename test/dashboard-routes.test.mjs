import { suite, test, equal } from './_harness.mjs';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { DASHBOARD_ROUTES } from '../lib/dashboards.js';

const pages = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? pages(join(dir, e.name)) : e.name === 'page.jsx' ? [join(dir, e.name)] : []);

suite('dashboard layout');
test('every dashboard page is shown full width', () => {
  const boxed = pages('app').filter((f) => readFileSync(f, 'utf8').includes('<DashboardShell'))
    .map((f) => dirname(f).replace(/^app/, ''))
    .filter((p) => !DASHBOARD_ROUTES.some((r) => p === r || p.startsWith(r + '/')));
  equal(boxed.join(', '), '');
});
