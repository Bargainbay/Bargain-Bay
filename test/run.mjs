// Discover and run every test/*.test.mjs. `npm test`.
//
// Each file runs in its own process, several at a time: one process for all of them took an hour, held
// gigabytes of memory, and let one file's leftovers (env vars, a cached database) reach the next.
import { readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { availableParallelism, tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runAll } from './_harness.mjs';

const self = fileURLToPath(import.meta.url);
const here = dirname(self);
const COUNT = /^(\d+) passed, (\d+) failed$/m;
const FILE_TIMEOUT_MS = 15 * 60 * 1000;

if (process.env.BB_TEST_FILE) {
  // Child: one file.
  await import(pathToFileURL(join(here, process.env.BB_TEST_FILE)).href);
  const failed = await runAll();
  // Flush before leaving: an open database would otherwise keep the process alive.
  process.stdout.write('', () => process.exit(failed ? 1 : 0));
} else {
  // `npm test -- pickup` runs only the files whose name contains the word.
  const only = process.argv[2];
  // BB_TEST_SHARD=2/4 runs every fourth file starting at the second: how CI splits the suite.
  const [shard, shards] = (process.env.BB_TEST_SHARD || '1/1').split('/').map(Number);
  if (!(shard >= 1 && shard <= shards)) {
    console.error(`Bad BB_TEST_SHARD "${process.env.BB_TEST_SHARD}", expected e.g. 1/4.`);
    process.exit(1);
  }
  const files = readdirSync(here).filter((f) => f.endsWith('.test.mjs') && (!only || f.includes(only))).sort()
    .filter((_, i) => i % shards === shard - 1);
  if (!files.length) {
    console.error('No test files found.');
    process.exit(1);
  }

  const dir = mkdtempSync(join(tmpdir(), 'bb-test-'));
  const snapshotFile = join(dir, 'migrated.tar');
  const { buildSnapshot } = await import('./db.mjs');
  writeFileSync(snapshotFile, Buffer.from(await (await buildSnapshot()).arrayBuffer()));

  const jobs = Number(process.env.BB_TEST_JOBS) || Math.min(availableParallelism(), 6);
  let passed = 0, failed = 0;
  const broken = [];

  const runFile = (file) => new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [...process.execArgv, self], {
      env: { ...process.env, BB_TEST_FILE: file, BB_TEST_DB_SNAPSHOT: snapshotFile },
      stdio: ['ignore', 'pipe', 'pipe'], timeout: FILE_TIMEOUT_MS
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code, signal) => {
      const m = out.match(COUNT);
      if (m) { passed += Number(m[1]); failed += Number(m[2]); }
      // No count, or a bad exit with nothing failed, means the file itself died.
      if (!m || (code !== 0 && m[2] === '0')) broken.push(`${file} (${signal || `exit ${code}`})`);
      process.stdout.write(`\n== ${file} (${((Date.now() - started) / 1000).toFixed(1)}s)\n${out.replace(COUNT, '').trimEnd()}\n`);
      resolve();
    });
  });

  const queue = [...files];
  await Promise.all(Array.from({ length: jobs }, async () => { while (queue.length) await runFile(queue.shift()); }));
  rmSync(dir, { recursive: true, force: true });

  console.log(`\n${passed} passed, ${failed} failed (${files.length} files, ${jobs} at a time)`);
  if (broken.length) console.log(`Files that did not finish cleanly:\n  ${broken.join('\n  ')}`);
  process.exitCode = failed || broken.length ? 1 : 0;
}
