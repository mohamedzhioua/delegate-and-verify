// --tests-on-old-code: do the new tests fail without the change? It may be wrong in neither direction, and it may not touch the repo.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { render } from '../skills/delegate-and-verify/scripts/cli.mjs';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { folder, git, job, makeRepo, paths, refused } from './helpers.mjs';

const put = (dir, files) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); } };
const sum = (a, b, result) => `if (require('../src/add.cjs')(${a}, ${b}) !== ${result}) throw new Error('${a} + ${b}');\n`;
const FIX = ['src/add.cjs', 'module.exports = (a, b) => a + b;\n'];
const GOOD = ['tests/new.test.cjs', sum(1, 2, 3)];
const WEAK = ['tests/new.test.cjs', sum(5, 0, 5)]; // true for a - b too
const ALL = 'node all.cjs';
const RUNNER = "const fs = require('fs'); for (const f of fs.readdirSync('tests').filter((f) => f.endsWith('.test.cjs'))) require('./tests/' + f); console.log('ok');\n";

// The old test does not see the bug in add(), so every check passes before the job.
function project(more = {}) {
  const dir = makeRepo();
  put(dir, { 'all.cjs': RUNNER, 'tests/old.test.cjs': sum(3, 0, 3), '.gitignore': 'marker\nnode_modules/\nsecret.json\n', ...more });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'tests');
  return dir;
}
const tryIt = (dir, files, options = {}) => job(dir, ['write', ...files], { checks: [ALL], oldCode: true, ...options });
const outcomes = (r) => r.oldCode.checks.map((c) => c.why ?? c.outcome);
const listing = (dir) => readdirSync(dir, { recursive: true }).map(String).sort();
const noCopy = (r) => assert.deepEqual(readdirSync(r.runDir).filter((name) => /^old-code|^index-/.test(name)), []);

describe('the new tests on the old code', { concurrency: 3 }, () => {
  it('a good test fails there, and the output says what that does not show', async () => {
    const dir = project();
    const r = await tryIt(dir, [...FIX, ...GOOD]);
    assert.equal(r.verdict, 'checks_passed');
    assert.deepEqual(outcomes(r), ['fails_without_change'], render(r));
    assert.deepEqual(r.oldCode.testFiles, ['tests/new.test.cjs']);
    assert.match(render(r), /node all\.cjs: fails there \(exit 1\), and passes in a copy with the change\. So most likely the new tests need the change\. This does not show/);
    assert.match(r.meaning, /with the new tests, a check fails on the old code, so most likely they need the change\./);
    assert.match(readFileSync(r.oldCode.checks[0].oldCode.log, 'utf8'), /1 \+ 2/);
    noCopy(r);
  });

  it('a weak test passes there too: a warning, but the same verdict', async () => {
    const r = await tryIt(project(), [...FIX, ...WEAK]);
    assert.equal(r.verdict, 'checks_passed');
    assert.deepEqual(outcomes(r), ['passes_without_change'], render(r));
    assert.match(render(r), /PASSES THERE TOO, and fails when the changed files are taken away/);
    assert.match(r.meaning, /Nothing here shows that this change works\./);
    noCopy(r);
  });

  it('gives no wrong alarm when the check runs the real project and not the copy', async () => {
    const dir = project();
    const real = join(folder(), 'real.cjs');
    writeFileSync(real, `process.chdir(${JSON.stringify(dir)}); require(${JSON.stringify(join(dir, 'all.cjs'))});\n`);
    const r = await tryIt(dir, [...FIX, ...GOOD], { checks: [`node "${real}"`, 'node -e 0'] });
    assert.equal(r.verdict, 'checks_passed', render(r));
    assert.deepEqual(outcomes(r), ['not from the copy', 'not from the copy'], render(r));
    assert.match(render(r), /could not be tried\. It passes there, and still passes when the changed files are taken away/);
    assert.match(r.meaning, /Look in the patch for a test that fails without it/);
  });

  it('does not take a copy that lacks something for a good test', async () => {
    const dir = project({ 'tests/old.test.cjs': "require('../secret.json');\n" });
    put(dir, { 'secret.json': '{}' });
    const r = await tryIt(dir, [...FIX, ...WEAK]);
    assert.equal(r.verdict, 'checks_passed');
    assert.deepEqual(outcomes(r), ['copy'], render(r));
    assert.match(render(r), /It also fails in a copy of the files from after the job \(exit 1\)\. So the reason may be the copy/);
  });

  it('copies installed packages, and a link to a package of the repo leads into the copy', async () => {
    for (const [test, outcome] of [[sum(1, 2, 3), 'fails_without_change'], [sum(5, 0, 5), 'passes_without_change']]) {
      const text = test.replace('../src/add.cjs', 'lib');
      const dir = project({
        'packages/lib/index.js': 'module.exports = (a, b) => a - b;\n',
        'all.cjs': `require('fs').writeFileSync('node_modules/cache', 'x'); require('dep');\n${RUNNER}`,
      });
      put(dir, { 'node_modules/dep/index.js': '' });
      symlinkSync(join(dir, 'packages/lib'), join(dir, 'node_modules/lib'), 'junction');
      const r = await tryIt(dir, ['packages/lib/index.js', FIX[1], 'tests/new.test.cjs', text]);
      assert.equal(r.verdict, 'checks_passed', render(r));
      assert.deepEqual(r.oldCode.copied, ['node_modules']);
      assert.deepEqual(outcomes(r), [outcome], render(r));
      assert.deepEqual(readdirSync(join(dir, 'node_modules/lib')), ['index.js']); // the copy is deleted, not what the link leads to
      noCopy(r);
    }
  });

  it('leads an editable install of Python into the copy', async () => {
    // Like Python, this check finds the project through a path that is written in the installed packages.
    const dir = project({ '.gitignore': '.venv/\n', 'all.cjs': `process.chdir(require('fs').readFileSync('.venv/lib/__editable__.x.pth', 'utf8')); ${RUNNER.replace("'./tests/'", "process.cwd() + '/tests/'")}` });
    put(dir, { '.venv/lib/__editable__.x.pth': dir });
    for (const [test, outcome] of [[GOOD, 'fails_without_change'], [WEAK, 'passes_without_change']]) {
      const r = await tryIt(dir, [...FIX, ...test]);
      assert.deepEqual(outcomes(r), [outcome], render(r));
      assert.equal(readFileSync(join(dir, '.venv/lib/__editable__.x.pth'), 'utf8'), dir);
      git(dir, 'checkout', '-q', '--', 'src');
      rmSync(join(dir, 'tests/new.test.cjs'));
    }
  });

  it('does not touch the repo, and deletes no file behind a link that a check makes', async () => {
    const outside = folder();
    put(outside, { 'keep.txt': 'keep' });
    const dir = project();
    // In the copy, the check replaces the source folder by a link to the real one when it ends.
    const links = `const real = ${JSON.stringify(join(dir, 'src'))}; process.on('exit', () => { fs.symlinkSync(${JSON.stringify(outside)}, 'linked', 'junction'); fs.rmSync('src', { recursive: true }); fs.symlinkSync(real, 'src', 'junction'); });`;
    writeFileSync(join(dir, 'all.cjs'), RUNNER.replace(';', `; if (process.cwd().includes('old-code')) { ${links} }`));
    git(dir, 'commit', '-qam', 'links');
    const before = { git: listing(join(dir, '.git')), head: git(dir, 'rev-parse', 'HEAD') };
    for (const test of [GOOD, WEAK]) {
      const r = await tryIt(dir, [...FIX, ...test]);
      assert.equal(r.verdict, 'checks_passed', render(r));
      assert.deepEqual(outcomes(r), [test === GOOD ? 'fails_without_change' : 'passes_without_change'], render(r));
      assert.deepEqual(readdirSync(outside), ['keep.txt']);
      assert.equal(readFileSync(join(dir, FIX[0]), 'utf8'), FIX[1]);
      assert.deepEqual(paths(r), ['src/add.cjs', 'tests/new.test.cjs']);
      noCopy(r);
      git(dir, 'checkout', '-q', '--', 'src');
      rmSync(join(dir, 'tests/new.test.cjs'));
    }
    assert.deepEqual({ git: listing(join(dir, '.git')), head: git(dir, 'rev-parse', 'HEAD') }, before);
  });

  it('starts no filter program of Git', async () => {
    const dir = project({ '.gitattributes': '*.bin filter=evil\n', 'a.bin': 'x\n' });
    const sign = join(folder(), 'started');
    git(dir, 'config', 'filter.evil.smudge', `node -e "require('fs').writeFileSync(process.argv[1],'x')" "${sign.replaceAll('\\', '/')}"`);
    git(dir, 'config', 'filter.evil.clean', 'cat');
    git(dir, 'config', 'filter.evil.required', 'true');
    const r = await tryIt(dir, [...FIX, ...GOOD]);
    assert.deepEqual(outcomes(r), ['fails_without_change'], render(r));
    assert.equal(existsSync(sign), false);
  });

  it('makes no claim when the job also changed the settings of the tests, or changed no older file', async () => {
    const settings = await tryIt(project({ 'package.json': '{}' }), [...FIX, ...WEAK, 'package.json', '{"name":"x"}']);
    assert.deepEqual(outcomes(settings), ['new settings'], render(settings));
    const added = await tryIt(project(), ['src/more.cjs', '// new\n', ...WEAK]);
    assert.deepEqual(outcomes(added), ['nothing to take away'], render(added));
  });

  it('runs all checks in their order in each copy: a test may need what the check before it has built', async () => {
    const build = "node -e \"require('fs').cpSync('src','dist',{recursive:true})\"";
    for (const [test, outcome] of [[GOOD, 'fails_without_change'], [WEAK, 'passes_without_change']]) {
      const dir = project({ '.gitignore': 'dist/\n', 'tests/old.test.cjs': sum(3, 0, 3).replace('src', 'dist') });
      const r = await tryIt(dir, [...FIX, test[0], test[1].replace('src', 'dist')], { checks: [build, ALL] });
      assert.equal(r.verdict, 'checks_passed', render(r));
      assert.equal(outcomes(r)[1], outcome, render(r));
    }
  });

  it('works in a folder of the repo, with strange names, and when a file became a folder', async () => {
    const top = project();
    put(top, { 'été 日本/all.cjs': RUNNER, 'été 日本/src/add.cjs': 'module.exports = (a, b) => a - b;\n', 'été 日本/tests/old.test.cjs': sum(3, 0, 3), thing: 'a file' });
    git(top, 'add', '-A');
    git(top, 'commit', '-qm', 'more');
    const code = `const fs = require('fs'); fs.rmSync('../thing'); fs.mkdirSync('../thing'); fs.writeFileSync('../thing/x.txt', 'x'); fs.writeFileSync(${JSON.stringify(FIX[0])}, ${JSON.stringify(FIX[1])}); fs.writeFileSync(${JSON.stringify(GOOD[0])}, ${JSON.stringify(GOOD[1])}); console.log('done');`;
    const script = join(folder(), 'agent.cjs');
    writeFileSync(script, code);
    const r = await job(join(top, 'été 日本'), [], { adapter: commandAdapter([process.execPath, script]), checks: [ALL], oldCode: true });
    assert.equal(r.verdict, 'checks_passed', render(r));
    assert.deepEqual(outcomes(r), ['fails_without_change'], render(r));
  });

  it('says why it was not tried', async () => {
    const reason = async (files, options) => { const r = await tryIt(project(), files, options); assert.equal(r.verdict, 'checks_passed', render(r)); assert.equal(r.oldCode.tried, false); noCopy(r); return render(r); };
    assert.match(await reason(FIX), /The new tests were not tried on the old code: the job added or changed no file that is named like a test\./);
    assert.match(await reason(WEAK), /every file that the job changed is named like a test/);
    assert.match(await reason([...FIX, ...GOOD], { checks: ['node check.cjs'] }), /a check failed before the job and passes now, and that already shows more/);
    const dir = project();
    put(dir, { 'node_modules/dep/index.js': '' });
    const slow = await tryIt(dir, [...FIX, ...GOOD], { copyLimitMs: -1 });
    assert.match(render(slow), /the copy could not be made: copying node_modules took more than/);
    noCopy(slow);
  });

  it('stops on Ctrl+C and after --check-timeout, and deletes the copy', async () => {
    const inCopy = (code) => project({ 'all.cjs': `if (process.cwd().includes('old-code')) { ${code} } else {\n${RUNNER}}\n` });
    const wait = 'setInterval(() => {}, 1000);';
    const slow = await tryIt(inCopy(wait), [...FIX, ...GOOD], { checkTimeoutMs: 4000 });
    assert.equal(slow.verdict, 'checks_passed', render(slow));
    assert.deepEqual(outcomes(slow), ['time']);
    noCopy(slow);
    const abort = new AbortController();
    const sign = join(folder(), 'sign');
    const running = tryIt(inCopy(`require('fs').writeFileSync(${JSON.stringify(sign)}, 'x'); ${wait}`), [...FIX, ...GOOD], { signal: abort.signal });
    while (!existsSync(sign)) await new Promise((done) => setTimeout(done, 50));
    abort.abort();
    const r = await running;
    assert.equal(r.verdict, 'checks_passed');
    assert.deepEqual(outcomes(r), ['interrupted']);
    noCopy(r);
  });

  it('is refused where it could not say anything, and is off unless it is asked for', async () => {
    const dir = project();
    await refused(tryIt(dir, FIX, { checks: [] }), /--tests-on-old-code needs at least one --check/);
    await refused(tryIt(dir, FIX, { baseline: false }), /--tests-on-old-code/);
    await refused(tryIt(dir, FIX, { checks: [], readOnly: true }), /--tests-on-old-code/);
    const r = await tryIt(dir, [...FIX, ...GOOD], { oldCode: false });
    assert.equal(r.oldCode, null);
    assert.doesNotMatch(render(r), /old code/);
  });
});
