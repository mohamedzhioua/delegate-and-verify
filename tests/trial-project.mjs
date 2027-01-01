// A small project for the tests of --test-the-tests: add() has a bug that its old test does not see.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { git, job, makeRepo } from './helpers.mjs';

export const put = (dir, files) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); } };
export const sum = (a, b, result) => `if (require('../src/add.cjs')(${a}, ${b}) !== ${result}) throw new Error('${a} + ${b}');\n`;
export const FIX = ['src/add.cjs', 'module.exports = (a, b) => a + b;\n'];
export const GOOD = ['tests/new.test.cjs', sum(1, 2, 3)];
export const WEAK = ['tests/new.test.cjs', sum(5, 0, 5)]; // true for a - b too
export const ALL = 'node all.cjs';
export const RUNNER = "const fs = require('fs'); for (const f of fs.readdirSync('tests').filter((f) => f.endsWith('.test.cjs'))) require('./tests/' + f); console.log('ok');\n";

// The old test does not see the bug in add(), so every check passes before the job.
export function project(more = {}) {
  const dir = makeRepo();
  put(dir, { 'all.cjs': RUNNER, 'tests/old.test.cjs': sum(3, 0, 3), '.gitignore': 'marker\nnode_modules/\nsecret.json\n', ...more });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'tests');
  return dir;
}
export const tryIt = (dir, files, options = {}) => job(dir, ['write', ...files], { checks: [ALL], testTests: true, ...options });
export const outcomes = (r) => r.testTheTests.oldCode.checks.map((c) => c.why ?? c.outcome);
export const listing = (dir) => readdirSync(dir, { recursive: true }).map(String).sort();
export const noCopy = (r) => assert.deepEqual(readdirSync(r.runDir).filter((name) => /^trial|^index-/.test(name)), []);
