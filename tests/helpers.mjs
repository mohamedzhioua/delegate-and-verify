// Shared by the test files. Every test gets its own copy of a small repo.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { runJob } from '../skills/delegate-and-verify/scripts/run.mjs';
import { UsageError } from '../skills/delegate-and-verify/scripts/snapshot.mjs';

export const FAKE = fileURLToPath(new URL('./fake-agent.mjs', import.meta.url));
export const CLI = fileURLToPath(new URL('../skills/delegate-and-verify/scripts/cli.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'dav-test-'));
after(async () => {
  // Windows can hold a folder for a moment after the last program in it has ended.
  for (let tries = 0; ; tries++) {
    try { return rmSync(root, { recursive: true, force: true }); } catch (error) { if (tries === 50) throw error; }
    await new Promise((done) => setTimeout(done, 200));
  }
});

let counter = 0;
export const folder = () => { const dir = join(root, `t${++counter}`); mkdirSync(dir); return dir; };
// Without maintenance: Git would tidy up in the background while a test copies the repo.
export const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', '-c', 'maintenance.auto=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

const template = folder();
git(template, 'init', '-q', '-b', 'main');
git(template, 'config', 'core.autocrlf', 'false');
mkdirSync(join(template, 'src'));
writeFileSync(join(template, 'src/add.cjs'), 'module.exports = (a, b) => a - b;\n');
writeFileSync(join(template, 'src/old.txt'), 'old\n');
writeFileSync(join(template, 'notes.md'), 'notes\n');
writeFileSync(join(template, '.gitignore'), 'marker\n');
writeFileSync(join(template, 'check.cjs'), "require('fs').appendFileSync('marker','x'); if (require('./src/add.cjs')(1, 2) !== 3) process.exit(1); console.log('sum ok');\n");
const uncommitted = folder();
cpSync(template, uncommitted, { recursive: true });
git(template, 'add', '-A');
git(template, 'commit', '-qm', 'base');

export function makeRepo({ commit = true } = {}) {
  const dir = folder();
  cpSync(commit ? template : uncommitted, dir, { recursive: true });
  return dir;
}

export const agent = (...args) => commandAdapter([process.execPath, FAKE, ...args]);
export const CHECK = 'node check.cjs';
export const job = (cwd, fake, options = {}) => runJob({ adapter: agent(...fake), brief: 'do it', cwd, out: join(folder(), 'run'), ...options });
export const paths = (r) => r.files.map((f) => f.path).sort();
export const patch = (r) => readFileSync(r.paths.patch, 'utf8');
export const refused = (promise, pattern) => assert.rejects(promise, (e) => e instanceof UsageError && pattern.test(e.message));

// Puts a program with this name on PATH. It writes down how it was started, adds new.txt (or runs the code in `edits`,
// or changes nothing when that is false), prints the given lines, and ends with the given exit code.
export function fake(name, lines, { edits = true, exit = 0 } = {}) {
  const dir = folder();
  const script = join(dir, 'fake.js');
  writeFileSync(script, `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
if (args.at(-1) === '--version') { console.log('1.2.3'); process.exit(0); }
const file = args.find((a) => a.endsWith('brief.md'));
fs.writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args, stdin: fs.readFileSync(0, 'utf8'), brief: file ? fs.readFileSync(file, 'utf8') : null }));
${edits === true ? "fs.writeFileSync('new.txt', 'x');" : edits || ''}
console.log(${JSON.stringify(lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'))});
process.exitCode = ${exit};
`);
  if (process.platform === 'win32') writeFileSync(join(dir, `${name}.cmd`), '@ECHO off\r\n"%_prog%"  "%dp0%\\fake.js" %*\r\n');
  else { writeFileSync(join(dir, name), readFileSync(script)); chmodSync(join(dir, name), 0o755); }
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH');
  return { dir, env: { ...process.env, [key]: dir + delimiter + process.env[key] }, seen: () => JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')) };
}

// Always with a fake on PATH: a test must never start a real agent.
export async function run(dir, args, { env }, input = '') {
  const child = spawn(process.execPath, [CLI, 'run', '--out', join(folder(), 'run'), ...args], { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => { /* a refused command ends before it reads */ });
  child.stdin.end(input);
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.stderr.on('data', (c) => { stderr += c; });
  const [status] = await once(child, 'close');
  const runDir = /^Saved in (.*)$/m.exec(stdout)?.[1];
  return { status, stdout, stderr, runDir, result: runDir && JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8')) };
}
