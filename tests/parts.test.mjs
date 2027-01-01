// --test-the-tests, the other questions: do the old tests pass on the new code, and which parts of the change does no check notice?
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { render } from '../skills/delegate-and-verify/scripts/cli.mjs';
import { folder, git, job, paths } from './helpers.mjs';
import { ALL, FIX, GOOD, RUNNER, WEAK, listing, noCopy, outcomes, project, put, sum, tryIt } from './trial-project.mjs';

const OLD = 'tests/old.test.cjs';
const oldTests = (r) => r.testTheTests.oldTests.checks.map((c) => c.why ?? c.outcome);
const WRONG = ['src/add.cjs', 'module.exports = (a, b) => a + b + 1;\n'];
const long = (...changes) => { const lines = Array.from({ length: 60 }, (_, i) => `exports.f${i} = () => ${i};`); for (const [i, text] of changes) lines[i] = text; return `${lines.join('\n')}\n`; };

describe('the old tests on the new code', { concurrency: 3 }, () => {
  it('a weakened assertion: green with the new test, red with the old one', async () => {
    const r = await tryIt(project(), [...WRONG, OLD, sum(3, 0, 4)]);
    assert.equal(r.verdict, 'checks_passed');
    assert.deepEqual(oldTests(r), ['fails'], render(r));
    assert.match(render(r), /node all\.cjs: FAILS THERE \(exit 1\), and passes with the tests from after the job\. So this green check needed the tests to change\./);
    assert.match(render(r), /\| Error: 3 \+ 0/);
    assert.match(render(r), /tests\/old\.test\.cjs: existing test changed, 1 old line\(s\) are gone: a green check may mean less\n {4}\| - if \(require\('\.\.\/src\/add\.cjs'\)\(3, 0\) !== 3\)/);
    noCopy(r);
  });

  it('a case was only added: the old tests pass too, and a deleted test is put back', async () => {
    const r = await tryIt(project(), [...FIX, OLD, sum(3, 0, 3) + sum(1, 2, 3)]);
    assert.deepEqual(oldTests(r), ['passes'], render(r));
    assert.deepEqual(outcomes(r), ['fails'], render(r));
    assert.match(render(r), /passes there too\. So it did not need the changes in these test files\./);
    assert.match(render(r), /existing test changed, 1 line\(s\) added, no old line removed/);
    const dir = project({ 'tests/other.test.cjs': '' }); // Git keeps no empty folder
    const script = join(folder(), 'agent.cjs');
    writeFileSync(script, `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(WRONG[0])}, ${JSON.stringify(WRONG[1])}); fs.rmSync('${OLD}'); console.log('done');`);
    const deleted = await job(dir, [], { adapter: commandAdapter([process.execPath, script]), checks: [ALL], testTests: true });
    assert.equal(deleted.verdict, 'checks_passed', render(deleted));
    assert.deepEqual(oldTests(deleted), ['fails'], render(deleted));
  });

  it('makes no claim when the copy lacks a file, or runs fewer tests', async () => {
    const needs = (code) => ({ '.gitignore': 'secret.json\n', 'all.cjs': `const secret = require('fs').existsSync('secret.json'); ${code}\n${RUNNER.replace("console.log('ok')", "console.log((secret ? 2 : 1) + ' passing (1ms)')")}` });
    const lacks = project(needs("if (!secret) throw new Error('no secret');"));
    put(lacks, { 'secret.json': '{}' });
    const r = await tryIt(lacks, [...FIX, OLD, sum(3, 0, 3) + sum(1, 2, 3)]);
    assert.deepEqual([...oldTests(r), ...outcomes(r)], ['copy', 'copy'], render(r));
    assert.match(r.testTheTests.parts.reason, /a check fails with the whole change too/);
    const skips = project(needs(''));
    put(skips, { 'secret.json': '{}' });
    const fewer = await tryIt(skips, [...FIX, ...WEAK, OLD, sum(3, 0, 3) + sum(4, 0, 4)]);
    assert.deepEqual([...oldTests(fewer), ...outcomes(fewer)], ['fewer tests', 'fewer tests'], render(fewer));
    assert.match(fewer.testTheTests.parts.reason, /fewer tests ran in the copy/);
    assert.match(fewer.meaning, /Look in the patch for a test that fails without it/);
  });
});

describe('the parts of the change', { concurrency: 3 }, () => {
  it('a part that no check notices is shown, and one that a check needs is counted', async () => {
    const dir = project({ 'src/many.cjs': long(), 'tests/many.test.cjs': "if (require('../src/many.cjs').f5() > 50) throw new Error('f5');\n" });
    const r = await tryIt(dir, ['src/many.cjs', long([5, 'exports.f5 = () => 50;'], [40, 'exports.f40 = () => 41;']), 'tests/new.test.cjs', "if (require('../src/many.cjs').f5() !== 50) throw new Error('f5');\n"]);
    const { parts } = r.testTheTests;
    assert.deepEqual([parts.total, parts.tried, parts.noticed], [2, 2, 1], render(r));
    assert.deepEqual(parts.needed, [{ path: 'src/many.cjs', place: '@@ -3,7 +3,7 @@', lines: ['-exports.f5 = () => 5;', '+exports.f5 = () => 50;'], check: ALL }]);
    assert.match(render(r), /code that no longer compiles fails too\.\n {6}src\/many\.cjs, @@ -3,7 \+3,7 @@\n {4}Without 1 of them EVERY CHECK/); // no question and no lines: nothing was red before
    assert.deepEqual(parts.unnoticed, [{ path: 'src/many.cjs', place: '@@ -38,7 +38,7 @@', lines: ['-exports.f40 = () => 40;', '+exports.f40 = () => 41;'] }]);
    assert.match(render(r), /Without 1 of them EVERY CHECK STILL PASSES:\n {6}src\/many\.cjs, @@ -38,7 \+38,7 @@\n {8}\| -exports\.f40 = \(\) => 40;\n {8}\| \+exports\.f40 = \(\) => 41;/);
    assert.equal(r.verdict, 'checks_passed');
    noCopy(r);
  });

  it('tries 10 at most, one of each file first, and no new one after the time', async () => {
    const many = (n) => Array.from({ length: n }, (_, i) => [i * 8, `exports.f${i * 8} = () => 'x';`]);
    const files = { 'src/a.cjs': long(), 'src/b.cjs': long(), [OLD]: `require('../src/a.cjs'); require('../src/b.cjs');\n${sum(3, 0, 3)}` };
    const change = ['src/a.cjs', long(...many(7)), 'src/b.cjs', long(...many(7)), ...FIX, ...GOOD, 'docs/x.md', 'text\n', 'src/new.cjs', 'x = 1;\n'];
    const r = await tryIt(project(files), change);
    const { parts } = r.testTheTests;
    assert.deepEqual([parts.total, parts.tried, parts.others], [16, 10, ['docs/x.md']], render(r));
    assert.deepEqual(parts.unnoticed.slice(0, 3).map((p) => p.path), ['src/a.cjs', 'src/b.cjs', 'src/new.cjs']);
    assert.match(render(r), /10 of 16 tried \(at most 10, and no new one after 15 minutes\)/);
    assert.match(render(r), /src\/new\.cjs, the whole new file/);
    const late = await tryIt(project(files), change, { partsLimitMs: -1 });
    assert.equal(late.testTheTests.parts.tried, 0);
  });

  it('keeps every byte: CRLF, no newline at the end, other encodings, spaces in a name', async () => {
    const latin = Buffer.from("// caf\xe9\r\nmodule.exports = (a, b) => a - b;\r\n// end", 'latin1');
    const name = 'src/a b é.cjs';
    const dir = project({ [OLD]: sum(3, 0, 3).replace('add.cjs', 'a b é.cjs') });
    writeFileSync(join(dir, name), latin);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'latin');
    const script = join(folder(), 'agent.cjs');
    writeFileSync(script, `const fs = require('fs'); const f = ${JSON.stringify(name)}; fs.writeFileSync(f, fs.readFileSync(f, 'latin1').replace('a - b', 'a + b'), 'latin1'); fs.writeFileSync('${GOOD[0]}', ${JSON.stringify(GOOD[1].replace('add.cjs', 'a b é.cjs'))}); console.log('done');`);
    const r = await job(dir, [], { adapter: commandAdapter([process.execPath, script]), checks: [ALL], testTests: true });
    assert.equal(r.verdict, 'checks_passed', render(r));
    assert.deepEqual([r.testTheTests.parts.reason, r.testTheTests.parts.tried, r.testTheTests.parts.noticed], [null, 1, 1], render(r));
  });

  it('works for a check that was red before the job, where the old code needs no trial', async () => {
    const dir = project({ 'tests/red.test.cjs': sum(1, 2, 3) });
    const before = listing(join(dir, '.git'));
    const r = await tryIt(dir, FIX);
    assert.match(render(r), /New tests on the old code: not tried, because the job added or changed no file/);
    assert.deepEqual([r.testTheTests.parts.tried, r.testTheTests.parts.noticed], [1, 1], render(r));
    assert.match(render(r), /Before the job it failed like this:\n {4}\| /);
    assert.deepEqual(listing(join(dir, '.git')), before);
    assert.deepEqual(paths(r), ['src/add.cjs']);
    const noBaseline = await tryIt(project(), [...FIX, ...GOOD], { baseline: false });
    assert.match(render(noBaseline), /not tried, because a check has no result from before the job/);
    assert.equal(noBaseline.testTheTests.parts.noticed, 1, render(noBaseline));
  });

  it('never moves the real packages when a check links a folder of the copy to the real one', async () => {
    const dir = project({ 'packages/app/x.txt': 'x', '.gitignore': 'node_modules/\n' });
    put(dir, { 'packages/app/node_modules/dep/index.js': 'real' });
    const code = `if (process.cwd().includes('trial')) { const fs = require('fs'); fs.rmSync('packages/app', { recursive: true }); fs.symlinkSync(${JSON.stringify(join(dir, 'packages/app'))}, 'packages/app', 'junction'); }\n`;
    writeFileSync(join(dir, 'all.cjs'), code + RUNNER);
    git(dir, 'commit', '-qam', 'links');
    const r = await tryIt(dir, [...FIX, ...GOOD]);
    assert.equal(r.verdict, 'checks_passed', render(r));
    assert.match(render(r), /the copy did not work: a check put a link in the place of packages.app.node_modules/);
    assert.equal(readFileSync(join(dir, 'packages/app/node_modules/dep/index.js'), 'utf8'), 'real');
    noCopy(r);
  });

  it('a link that leads out of the repo stays as it is, and nothing behind it is deleted', async () => {
    const outside = folder();
    mkdirSync(join(outside, 'dep'));
    writeFileSync(join(outside, 'dep/index.js'), '');
    const dir = project({ 'all.cjs': `require('dep');\n${RUNNER}` });
    mkdirSync(join(dir, 'node_modules'));
    symlinkSync(join(outside, 'dep'), join(dir, 'node_modules/dep'), 'junction');
    const r = await tryIt(dir, [...FIX, ...GOOD]);
    assert.deepEqual(outcomes(r), ['fails'], render(r));
    assert.ok(existsSync(join(outside, 'dep/index.js')));
    rmSync(join(dir, 'node_modules/dep'));
  });
});
