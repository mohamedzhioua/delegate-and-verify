// Shared by the test files. Every test gets its own copy of a small repo.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
export const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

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
