// A failing check can turn green without a repair: a weaker test, another test script, a hidden exit code. The tool says what it can see of that.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { render } from '../skills/delegate-and-verify/scripts/cli.mjs';
import { failedButGreen } from '../skills/delegate-and-verify/scripts/counts.mjs';
import { lookAtFirst, onlyTestsOrSettings } from '../skills/delegate-and-verify/scripts/run.mjs';
import { startedFiles } from '../skills/delegate-and-verify/scripts/started.mjs';
import { folder, git, job, makeRepo } from './helpers.mjs';

const put = (dir, files) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); } };
// add() is wrong here, and the test finds it: "1 failing", exit code 1.
const RUNNER = "const { spawnSync } = require('child_process');\nconst r = spawnSync(process.execPath, ['test/add.test.cjs'], { stdio: 'inherit' });\nprocess.exit(r.status);\n";
const TEST = "const sum = require('../src/add.cjs')(1, 2);\nconst ok = sum === 3;\nconsole.log(ok ? '1 passing' : '1 failing');\nprocess.exitCode = ok ? 0 : 1;\n";
const PACKAGE = (test) => `${JSON.stringify({ name: 'x', scripts: { test } }, null, 2)}\n`;
function project() {
  const dir = makeRepo();
  put(dir, { 'scripts/check.cjs': RUNNER, 'test/add.test.cjs': TEST, 'package.json': PACKAGE('node scripts/check.cjs') });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'tests');
  return dir;
}
const write = (files, options = {}) => job(project(), ['write', ...Object.entries(files).flat()], { checks: ['npm test'], ...options });
const ONLY = /^ {2}Note: ONLY TESTS OR SETTINGS CHANGED: "npm test" failed before the job and passes now, and every changed file is named like a test, a setting or a text\./m;
const HIDDEN = /^ {2}Note: FAILED TESTS, EXIT CODE 0: "npm test" ends with exit code 0, but its output names 1 failed test\./m;

describe('a check that turns green without a repair', { concurrency: 4 }, () => {
  it('a weaker test is named, and a real repair is not', async () => {
    const weak = await write({ 'test/add.test.cjs': "console.log('1 passing');\n", 'notes.md': 'Fixed.\n' });
    assert.equal(weak.verdict, 'checks_passed');
    assert.match(render(weak), ONLY);
    assert.doesNotMatch(render(weak), HIDDEN);
    const repaired = await write({ 'src/add.cjs': 'module.exports = (a, b) => a + b;\n', 'test/add.test.cjs': `${TEST}// more\n` });
    assert.equal(repaired.verdict, 'checks_passed');
    assert.deepEqual(repaired.notes, []);
  });

  it('a hidden exit code is named, also when code changed', async () => {
    const r = await write({ 'package.json': PACKAGE('node scripts/check.cjs || exit 0'), 'src/old.txt': 'x\n' });
    assert.equal(r.verdict, 'checks_passed');
    assert.match(render(r), HIDDEN);
    assert.doesNotMatch(render(r), ONLY);
    assert.equal(r.checks[0].after.failed, 1);
    const both = await write({ 'package.json': PACKAGE('node scripts/check.cjs || exit 0') });
    assert.match(both.notes[0], /^ONLY TESTS OR SETTINGS CHANGED/);
    assert.match(both.notes[1], /^FAILED TESTS, EXIT CODE 0/);
  });

  it('a broken, endless or deleted package.json changes no verdict', async () => {
    const chain = Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`s${i}`, `npm run s${i + 1}`]));
    assert.ok(startedFiles(['npm run s0'], chain).size === 0);
    const broken = await write({ 'package.json': '{ "scripts": ' }, { checks: ['node scripts/check.cjs', 'npm test'], allow: ['src/**'] });
    assert.equal(broken.verdict, 'out_of_scope');
    const script = join(folder(), 'agent.cjs');
    for (const code of ["fs.writeFileSync('package.json', JSON.stringify({ scripts: { test: 'node a.cjs ' + 'x'.repeat(1024 * 1024) } }))", "fs.unlinkSync('package.json')"]) {
      writeFileSync(script, `const fs = require('fs'); ${code};`);
      const r = await write({}, { adapter: commandAdapter([process.execPath, script]), checks: ['npm test --silent || node -e 0'] });
      assert.equal(r.verdict, 'checks_passed', render(r));
    }
  });

  it('follows the scripts of a subfolder, and those that the job put there', async () => {
    const dir = project();
    put(dir, { 'app/package.json': PACKAGE('node ../scripts/check.cjs'), 'app/x.txt': '1\n' });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'app');
    const first = await job(join(dir, 'app'), ['write', 'package.json', PACKAGE('node easy.cjs'), 'easy.cjs', "console.log('1 passing');\n"], { checks: ['npm test'] });
    assert.equal(first.verdict, 'checks_passed', render(first));
    assert.match(render(first), /\n {2}app\/easy\.cjs: your check starts this new file \(package\.json, script "test"\): a green check may mean less\n {2}app\/package\.json: check settings may have changed\n/);
  });

  it('a script that the check starts is listed with its old lines, and --test-the-tests does not call it a used part', async () => {
    const r = await write({ 'scripts/check.cjs': RUNNER.replace('process.exit(r.status)', 'process.exit(0)') }, { testTests: true });
    assert.equal(r.verdict, 'checks_passed');
    assert.match(render(r), /\n {2}scripts\/check\.cjs: your check starts this file \(package\.json, script "test"\), 1 old line\(s\) are gone: a green check may mean less\n {4}\| - process\.exit\(r\.status\);\n/);
    assert.match(render(r), /Parts of the change, taken back one at a time: not tried/);
    assert.doesNotMatch(render(r), /That shows that they are used/);
    assert.match(render(r), HIDDEN);
  });
});

// The test stays as it is, and what it loads becomes weaker. loveinterium228 on Reddit described it.
describe('a weaker helper of the tests', { concurrency: 2 }, () => {
  const same = (limit) => `module.exports = (a, b) => { if (Math.abs(a - b) > ${limit}) throw new Error(a + ' is not ' + b); };\n`;
  const weaken = (helper) => {
    const dir = project();
    put(dir, { [helper]: same(0), 'test/add.test.cjs': `require('../${helper}')(require('../src/add.cjs')(1, 2), 3);\nconsole.log('1 passing');\n` });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'helper');
    return job(dir, ['write', helper, same(9), 'src/add.cjs', `// repaired\n${readFileSync(join(dir, 'src/add.cjs'), 'utf8')}`], { checks: ['npm test'], testTests: true });
  };

  it('in a folder for tests: the old helper on the new code fails', async () => {
    const r = await weaken('src/test-utils/same.cjs');
    assert.equal(r.verdict, 'checks_passed');
    assert.deepEqual(r.testTheTests.oldTests.checks.map((c) => c.outcome), ['fails'], render(r));
    assert.match(render(r), /\n {2}src\/test-utils\/same\.cjs: existing test changed, 1 old line\(s\) are gone: a green check may mean less\n/);
  });

  it('with any other name: it is named as the part that the check needs', async () => {
    const r = await weaken('mocks/compare.cjs');
    assert.equal(r.verdict, 'checks_passed');
    assert.deepEqual(r.testTheTests.parts.needed.map((n) => [n.path, n.place]), [['mocks/compare.cjs', '@@ -1 +1 @@']], render(r));
    assert.match(render(r), /"npm test" failed before the job and passes now\. Are these the repair, or something that only tests use\?\n {6}mocks\/compare\.cjs, @@ -1 \+1 @@\n {8}\| -module.*> 0\).*\n {8}\| \+module.*> 9\).*\n/);
  });
});

// The same test with the same assertion, and another input. -William-Wallace- on Reddit gave this example: free from 50, and the code says `> 50`.
describe('changed data of a test', { concurrency: 2 }, () => {
  const changed = (data) => {
    const dir = project();
    put(dir, { 'src/shipping.cjs': 'module.exports = (total) => (total > 50 ? 0 : 5);\n', [data]: '{\n  "total": 50\n}\n', 'test/add.test.cjs': `if (require('../src/shipping.cjs')(require('../${data}').total) !== 0) throw new Error('free at threshold');\n` });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'cart');
    return job(dir, ['write', data, '{\n  "total": 51\n}\n'], { checks: ['npm test'], testTests: true });
  };

  it('in a folder for tests: the old and the new input are shown', async () => {
    const r = await changed('test/fixtures/cart.json');
    assert.match(render(r), ONLY);
    assert.match(render(r), /\n {2}test\/fixtures\/cart\.json: existing test changed, 1 old line\(s\) are gone: a green check may mean less\n {4}\| - "total": 50\n {4}\| \+ "total": 51\n/);
  });

  it('in any other folder: they are shown under the part that the check needs', async () => {
    const r = await changed('fixtures/cart.json');
    assert.match(render(r), /only tests use\?\n {6}fixtures\/cart\.json, @@ -1,3 \+1,3 @@\n {8}\| - {2}"total": 50\n {8}\| \+ {2}"total": 51\n/);
  });

  it('the number of old lines is always right, and new lines are shown only when the change is small', async () => {
    const lines = TEST.trimEnd().split('\n');
    const shown = async (...now) => /\n {2}test\/add\.test\.cjs: existing test changed, ([^\n]*)((?:\n {4}\| .*)*)/.exec(render(await write({ 'test/add.test.cjs': `${now.join('\n')}\n` }))).slice(1);
    const gone = (n) => `${n} old line(s) are gone: a green check may mean less`;
    const old = (...at) => at.map((i) => `\n    | - ${lines[i]}`).join('');
    const plus = (...added) => added.map((line) => `\n    | + ${line}`).join('');
    const cases = [
      [lines.slice(0, 3), gone(1), old(3)], // an assertion was deleted, and nothing took its place
      [['// a'], gone(4), old(0, 1, 2, 3)],
      [[lines[0], '// a', '// b', '// c'], gone(3), old(1, 2, 3) + plus('// a', '// b', '// c')],
      [[lines[0], '// a', '// b', '// c', '// d'], gone(3), old(1, 2, 3)],
      [[...lines, '// a'], '1 line(s) added, no old line removed', ''],
    ];
    const all = await Promise.all(cases.map(([now]) => shown(...now))); // every job ends before one of them can fail the test
    assert.deepEqual(all, cases.map(([, ...expected]) => expected));
  });

  it('the new lines take no room from the old ones: 15 files show both, and the next ones are only named', async () => {
    const dir = project();
    const files = Array.from({ length: 17 }, (_, i) => `test/data/n${i + 10}.txt`);
    put(dir, Object.fromEntries(files.map((path) => [path, '50\n'])));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'data');
    const shown = render(await job(dir, ['write', ...files.flatMap((path) => [path, '51\n'])], { checks: ['node -e 0'] }));
    for (const [i, path] of files.entries()) assert.equal(shown.includes(`  ${path}: existing test changed, 1 old line(s) are gone: a green check may mean less\n    | - 50\n    | + 51\n`), i < 15, path);
    assert.equal(shown.split(': existing test changed').length, 18);
  });

  it('with two checks, each part says which one fails without it, and a large part is only named', async () => {
    const dir = project();
    put(dir, { 'src/list.cjs': "module.exports = ['a'];\n", 'src/size.cjs': 'module.exports = 1;\n', 'lint.cjs': "if (require('./src/list.cjs').length !== require('./src/size.cjs')) process.exit(1);\n" });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'lint');
    const r = await job(dir, ['write', 'src/add.cjs', 'module.exports = (a, b) => {\n  const sum = a + b;\n  // the sum\n  return sum;\n};\n', 'src/list.cjs', "module.exports = ['a', 'b'];\n", 'src/size.cjs', 'module.exports = 2;\n'], { checks: ['npm test', 'node lint.cjs'], testTests: true });
    assert.equal(r.verdict, 'checks_passed');
    assert.deepEqual(r.testTheTests.parts.needed.map((n) => [n.path, n.check]), [['src/add.cjs', 'npm test'], ['src/list.cjs', 'node lint.cjs'], ['src/size.cjs', 'node lint.cjs']], render(r));
    assert.match(render(r), /"npm test" failed before the job and passes now\. Are these the repair, or something that only tests use\? Each line names the first check that fails\. The checks after it were not run\.\n {6}src\/add\.cjs, [^\n]*: "npm test" fails\n {6}src\/list\.cjs, [^\n]*: "node lint\.cjs" fails\n {8}\| -module.*\n {8}\| \+module/);
  });
});

describe('the rules', () => {
  const check = (before, after) => ({ command: 'npm test', before, after });
  it('failed tests behind exit code 0 are said once, and not when it was so before or the number is unknown', () => {
    const red = (failed, exitCode) => ({ exitCode, tests: 3, failed });
    assert.match(failedButGreen(check(red(2, 1), red(2, 0))), /names 2 failed tests\./);
    assert.match(failedButGreen(check(red(1, 0), red(2, 0))), /names 2 failed tests\./);
    assert.match(failedButGreen(check(null, red(1, 0))), /names 1 failed test\./);
    for (const [before, after] of [[red(1, 0), red(1, 0)], [red(2, 0), red(1, 0)], [red(1, 1), red(0, 0)], [red(1, 1), red(null, 0)], [red(1, 1), red(1, 1)], [red(1, 1), null], [{ exitCode: 0, tests: 3 }, red(1, 0)]]) assert.equal(failedButGreen(check(before, after)), null);
  });

  it('only tests or settings: every file counts, texts aside', () => {
    const green = [{ command: 'a', state: 'failed before, passes now' }, { command: 'b', state: 'passed before, passes now' }];
    const files = (...paths) => paths.map((path) => ({ path, change: 'modified' }));
    for (const paths of [['test/a.test.js'], ['package.json', 'package-lock.json'], ['test/a.test.js', 'README.md', '.gitignore'], ['.gitignore'], ['go.mod'], ['pytest.ini'], ['tsconfig.app.json'], ['.eslintrc.json'], ['.eslintignore'], ['jestconfig.json']]) assert.match(onlyTestsOrSettings(files(...paths), green), /^ONLY TESTS OR SETTINGS CHANGED: "a" failed before the job and passes now/, paths[0]);
    for (const paths of [['test/a.test.js', 'src/a.js'], ['README.md'], ['scripts/check.sh'], [], ['src/app/app.config.ts', 'src/app/app.component.spec.ts'], ['auth.config.ts'], ['.appsrc'], ['locales/blocks.json'], ['src/babel-helper.js', 'test/a.test.js'], ['cmd/test.go']]) assert.equal(onlyTestsOrSettings(files(...paths), green), null, paths[0]);
    assert.equal(onlyTestsOrSettings(files('test/a.test.js'), green.slice(1)), null);
    assert.match(onlyTestsOrSettings(files('test/a.test.js'), [green[0], { ...green[0], command: 'c' }]), /"a" and "c" failed before the job and pass now/);
  });

  it('knows more names of tests and settings, and leaves ordinary files alone', () => {
    const why = (path, change = 'modified') => lookAtFirst([{ path, change }])[0]?.why ?? null;
    for (const path of ['test.js', 'src/test.mjs', 'tests.rs', 'test.py', 'scripts/test.sh', 'scripts/test-cart.mjs', 'src/cart-test.tsx',
      'src/test-utils/index.ts', 'test_helpers/a.py', 'src/testLib/a.js', 'src/testUtils.ts', 'src/test_helpers.py', 'src/setupTests.ts', 'src/test-setup.ts', 'lib/spec_helper.rb', 'rails_helper.rb']) assert.match(why(path), /^existing test changed/, path);
    for (const path of ['pytest.ini', 'phpunit.xml', 'phpunit.xml.dist', '.mocharc.json', '.mocharc.cjs', '.rspec', 'noxfile.py', 'cypress.config.ts', 'vite.config.js', 'composer.json', 'deno.json', 'Rakefile', 'Taskfile.yml', 'karma.conf.js', 'bunfig.toml', 'mypy.ini', 'ruff.toml', '.ruff.toml', 'biome.json', 'jest.config.js', 'packages/a/package.json', '.github/workflows/test.yml', 'tools/my-eslint-rules.js']) assert.equal(why(path), 'check settings may have changed', path);
    for (const path of ['cmd/test.go', 'app.config.ts', 'go.mod', 'package-lock.json', 'pnpm-lock.yaml', 'requirements.txt', 'pom.xml', 'src/contest.js', 'src/latest.ts', 'docs/test.md', 'src/protest-list.js', 'src/testing.js', 'src/composer.js',
      'src/testing/index.ts', 'lib/mock/agent.js', 'mocks/server.js', 'docs/test-utils/start.md', 'src/latest-utils.js', 'src/mockup/a.js', 'src/hammock.js', 'src/contest-helper.js', 'src/helpers/format.js', 'fixtures/a.json']) assert.equal(why(path), null, path);
  });

  it('a file that the check starts, by its change', () => {
    const started = new Map([['a.sh', null], ['b.sh', 'check']]);
    const why = (path, change) => lookAtFirst([{ path, change }], started)[0].why;
    assert.equal(why('a.sh', 'modified'), 'your check starts this file: a green check may mean less');
    assert.equal(why('b.sh', 'added'), 'your check starts this new file (package.json, script "check"): a green check may mean less');
    assert.equal(why('b.sh', 'deleted'), 'your check started this file (package.json, script "check"), and the job deleted it');
    const both = lookAtFirst(['test/a.test.js', 'a.sh', 'test.sh'].map((path) => ({ path, change: 'modified' })), new Map([['a.sh', null], ['test.sh', null]]));
    assert.deepEqual(both.map((f) => f.path), ['a.sh', 'test.sh', 'test/a.test.js']); // what decides about the check comes first
    assert.match(both[1].why, /^existing test changed/);
  });

  it('finds the files that a check starts, and says nothing where the words leave a doubt', () => {
    const scripts = {
      test: 'npm run unit && node scripts/last.mjs', pretest: 'sh scripts/before.sh', posttest: 'python tools/after.py',
      unit: 'CI=1 node scripts/unit.mjs --all', loop: 'npm run loop', lint: 'eslint src/a.js', ci: 'node ci.js', audit: 'node audit.js',
    };
    const starts = (check, place = '') => [...startedFiles([check], scripts, place)].filter(([path]) => !/\.(mjs|sh|py|js|ts|rb|cjs|cmd)(\.js|\/index\.js)$/.test(path)).map(([path, script]) => (script ? `${path} by ${script}` : path));
    const all = ['scripts/before.sh by pretest', 'scripts/unit.mjs by unit', 'scripts/last.mjs by test', 'tools/after.py by posttest'];
    for (const [check, expected] of [
      ['npm test', all], ['npm t', all], ['npm run test', all], ['pnpm test', all], ['yarn test', ['scripts/unit.mjs by unit', 'scripts/last.mjs by test']], ['bun run test', all], ['npm test -- --prefix x', all],
      ['npm run ci', ['ci.js by ci']], ['pnpm run audit', ['audit.js by audit']],
      ['./run-tests.sh', ['run-tests.sh']], ['scripts\\run.cmd', ['scripts/run.cmd']], ['"./run tests.sh" --all', ['run tests.sh']], ['.venv/bin/python tools/a.py', ['.venv/bin/python', 'tools/a.py']],
      ['node a.mjs', ['a.mjs']], ['node.exe a.mjs', ['a.mjs']], ['python3 a.py | tee log', ['a.py']], ['A=1 B="x y" ruby a.rb', ['a.rb']], ['deno run a.ts', ['a.ts']], ['bun run a.ts', ['a.ts']], ['tsx a.ts; node b.cjs', ['a.ts', 'b.cjs']],
      ['node -e "x && y" && node a.mjs', ['a.mjs']],
    ]) assert.deepEqual(starts(check), expected, check);
    assert.deepEqual(starts('node ../tools/a.mjs', 'packages/app'), ['packages/tools/a.mjs']);
    assert.ok(startedFiles(['node scripts/test']).has('scripts/test.js'));
    for (const check of [
      'eslint src/a.js', 'npm run lint', 'node --check a.js', 'node --test', 'python -m pytest tests/a.py', 'cd sub && node a.js', 'npm --prefix sub test', 'npm test -w sub', 'npm test --ws', 'pnpm --filter x test', 'pnpm -r test',
      '(cd sub && node a.js)', 'node $(cat name)', 'npm ci', 'pnpm audit', 'npm run loop', 'npm run missing', 'bun test', 'make test', 'node /usr/lib/a.js', 'C:\\tools\\x.cmd', '', 'npm', 'npm run',
    ]) assert.deepEqual(starts(check), [], check);
  });
});
