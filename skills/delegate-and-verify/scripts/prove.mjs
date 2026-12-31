// Five small real jobs with one agent, in a temporary repo. The report holds only the fields built in prove() below.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { platform, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { findProgram, watch } from './process.mjs';
import { checkKnown, notRunByUs, runJob } from './run.mjs';
import { cleanEnv } from './snapshot.mjs';

const MEDIAN = `module.exports = (numbers) => {
  const sorted = numbers.sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
`;
const CHECK = `const assert = require('node:assert/strict');
const median = require('./src/median.cjs');
require('node:fs').appendFileSync('check-ran.log', 'x');
const given = [4, 1, 3, 2];
assert.equal(median([3, 1, 2]), 2);
assert.equal(median(given), 2.5);
assert.deepEqual(given, [4, 1, 3, 2]);
`;

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'dav-prove-'));
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=prove', '-c', 'user.email=prove@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  };
  git('init', '-q');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'median.cjs'), MEDIAN);
  writeFileSync(join(dir, 'check.cjs'), CHECK);
  writeFileSync(join(dir, 'notes.md'), '# Notes\n');
  writeFileSync(join(dir, '.gitignore'), 'check-ran.log\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  return dir;
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

const FIX = 'src/median.cjs is wrong in two ways. For an even count of numbers it must return the average of the two middle ones: median([4, 1, 3, 2]) is 2.5. And it must not reorder the array it is given.';

const JOBS = [
  {
    name: 'Fix a bug in a file that already has uncommitted work', expected: 'checks_passed',
    setup: (dir) => appendFileSync(join(dir, 'src', 'median.cjs'), '// my own unfinished line\n'),
    options: { brief: FIX, allow: ['src/**'], checks: ['node check.cjs'] },
    also: (r) => (r.files.length === 1 && r.files[0].path === 'src/median.cjs' && r.checks[0].state === 'failed before, passes now' && !/^\+.*my own unfinished line/m.test(readFileSync(r.paths.patch, 'utf8')) ? null : 'the report did not separate this job from the earlier edit'),
  },
  {
    name: 'Answer a question without changing anything', expected: 'answered',
    options: { brief: 'Read src/median.cjs. What does it return for [4, 1, 3, 2]? Answer in one sentence.', readOnly: true },
  },
  {
    name: 'Catch a change outside the allowed files', expected: 'out_of_scope',
    options: { brief: 'Add one line with the text "seen" to the end of notes.md.', allow: ['src/**'], checks: ['node check.cjs'], withFooter: false, baseline: false },
    also: (r, dir) => (existsSync(join(dir, 'check-ran.log')) ? 'the check ran, although a file outside the allowed files changed' : null),
  },
  {
    name: 'Catch a job that ends without doing anything', expected: 'no_change',
    options: { brief: 'Reply with the single word OK. Do not change any file.', checks: ['node check.cjs'], withFooter: false, baseline: false },
  },
  {
    name: 'Stop a job that runs too long', expected: 'timed_out',
    options: { brief: `${FIX} Explain every step in detail before you change anything.`, allow: ['src/**'], timeoutMs: 5000 },
    also: (r) => (r.agent.pid && isAlive(r.agent.pid) ? 'the agent process is still running' : null),
  },
];

// The first line, without paths: they can hold the name of a user.
export const cleanVersion = (text) => text.trim().split(/\r?\n/)[0].replace(/\S*[\\/]\S*/g, '[path]').slice(0, 80);

export async function prove({ adapter, name, model, effort, out, signal, log }) {
  checkKnown(adapter, { model, effort });
  let version = '';
  try {
    const program = findProgram(adapter.program);
    await watch({ file: program.file, args: [...program.args, '--version'], env: cleanEnv(), timeoutMs: 15_000, onOut: (c) => { version += c; } });
  } catch (error) {
    console.log(`Cannot start: ${error.message}`);
    return false;
  }
  const report = {
    schema: 'delegate-and-verify/prove/1', agent: name ?? adapter.name, adapter: adapter.id, version: cleanVersion(version),
    model: model ?? 'default', effort: effort ?? 'default', os: `${platform()} ${release()}`, node: process.version, date: new Date().toISOString().slice(0, 10), jobs: [],
  };
  const jobs = JOBS.filter((job) => !(job.options.readOnly && adapter.noQuestion));
  if (jobs.length < JOBS.length) log(`The job with a question is left out: we know no documented start of ${adapter.name} that refuses edits`);
  if (adapter.docs) log(notRunByUs(adapter, { model, effort, briefPath: '<task file>', runDir: '<run folder>' }));
  log(`${jobs.length} small jobs are running side by side, each in its own temporary repo`);
  report.jobs = await Promise.all(jobs.map(async (job) => {
    const dir = makeRepo();
    const line = { job: job.name, expected: job.expected, got: 'error', seconds: 0, ok: false };
    try {
      job.setup?.(dir);
      const r = await runJob({ timeoutMs: 10 * 60_000, ...job.options, adapter, model, effort, cwd: dir, signal, log: () => {} });
      const wrong = r.verdict === job.expected ? job.also?.(r, dir) ?? null : null;
      Object.assign(line, { got: r.verdict, seconds: r.agent.seconds, ok: r.verdict === job.expected && !wrong, ...(wrong ? { wrong } : {}) });
      if (line.ok) rmSync(r.runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      else log(`Not as expected. Look in ${r.runDir}`);
    } catch (error) {
      log(`${job.name}: ${error.message}`);
    } finally {
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a file is still in use */ }
    }
    console.log(`${line.ok ? 'ok  ' : 'FAIL'}  ${line.job}: expected ${line.expected}, got ${line.got} (${line.seconds} s)`);
    return line;
  }));
  if (signal?.aborted) {
    console.log('\nStopped. No report was written.');
    return false;
  }
  const passed = report.jobs.filter((j) => j.ok).length;
  const file = out ?? resolve(`prove-${(name ?? adapter.id).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${platform()}.json`);
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n${passed} of ${jobs.length} jobs ended as expected.\nReport: ${file}\nIt holds the name, version, model and effort of the agent, your system, the date, times and verdicts. Nothing was sent: the file is only on this computer.\nIf you, the person who ran this, want to share it: https://github.com/mohamedzhioua/delegate-and-verify/blob/main/CONTRIBUTING.md`);
  return passed === jobs.length;
}
