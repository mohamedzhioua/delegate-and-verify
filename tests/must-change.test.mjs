// Work that is only partly done, and tests that are lost while everything is green.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { render } from '../skills/delegate-and-verify/scripts/cli.mjs';
import { CHECK, fake, folder, git, job, makeRepo, refused, run } from './helpers.mjs';

const claude = (edits) => fake('claude', [{ type: 'result', result: 'All ten files are updated.', session_id: 'abc-1' }], { edits });
const commit = (dir) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'more'); };
const pages = Array.from({ length: 10 }, (_, i) => `pages/p${i}.html`);
const site = () => { const dir = makeRepo(); mkdirSync(join(dir, 'pages')); for (const page of pages) writeFileSync(join(dir, page), 'old\n'); commit(dir); return dir; };
const update = (...names) => ['write', ...names.flatMap((name) => [name, 'new\n'])];
const wanted = { allow: ['pages'], mustChange: ['pages/*.html'], checks: ['node -e 0'] };

describe('--must-change', { concurrency: 4 }, () => {
  it('7 of 10 files and green checks: incomplete, with the names of the other 3', async () => {
    const r = await job(site(), update(...pages.slice(0, 7)), wanted);
    assert.equal(r.verdict, 'incomplete');
    assert.equal(r.checks[0].state, 'passed before, passes now');
    assert.deepEqual(r.mustChange, { patterns: ['pages/*.html'], files: 10, untouched: pages.slice(7), empty: [] });
    assert.match(render(r), /^Verdict: incomplete\n {2}- 3 of 10 file\(s\) that had to change are as they were \(--must-change\): pages\/p7\.html, pages\/p8\.html, pages\/p9\.html\n/);
    assert.match(render(r), /Last lines from the agent/);
    const all = await job(site(), update(...pages), wanted);
    assert.equal(all.verdict, 'checks_passed', render(all));
    assert.match(all.meaning, /that each --must-change file changed \(not that it changed enough\)/);
  });

  it('a file to create, a deleted file, and a pattern that fits nothing', async () => {
    const dir = site();
    const r = await job(dir, update('pages/new.html'), { mustChange: ['pages/new.html'], checks: ['node -e 0'] });
    assert.equal(r.verdict, 'checks_passed', render(r));
    const none = await job(dir, update('pages/p1.html'), { mustChange: ['page/**'], checks: ['node -e 0'] });
    assert.equal(none.verdict, 'incomplete');
    assert.match(render(none), /--must-change "page\/\*\*" fits no file that Git compares\./);
    const deleted = await job(makeRepo(), ['names'], { mustChange: ['src/old.txt', 'notes.md'], checks: ['node -e 0'] });
    assert.equal(deleted.verdict, 'checks_passed', render(deleted));
  });

  it('takes [ and ] as they are, in folders such as app/[lang]', async () => {
    const files = ['app/[lang]/page.tsx', 'app/[lang]/shop/cart/page.tsx'];
    const app = () => { const dir = makeRepo(); mkdirSync(join(dir, 'app/[lang]/shop/cart'), { recursive: true }); for (const file of [...files, 'app/l']) writeFileSync(join(dir, file), 'old\n'); commit(dir); return dir; };
    for (const pattern of ['app/[lang]/**', 'app/[lang]', 'app/[lang]/']) {
      const some = await job(app(), update(files[0]), { allow: [pattern], mustChange: [pattern], checks: ['node -e 0'] });
      assert.deepEqual([some.verdict, some.mustChange.untouched, some.outOfScope], ['incomplete', [files[1]], []], pattern);
    }
    const all = await job(app(), update(...files), { allow: ['app/[lang]/**'], mustChange: files, checks: ['node -e 0'] });
    assert.equal(all.verdict, 'checks_passed', render(all));
    const outside = await job(app(), update('app/l'), { allow: ['app/[lang]'], checks: ['node -e 0'] });
    assert.deepEqual(outside.outOfScope, ['app/l']);
  });

  it('stands between no_change and checks_failed, and next to out_of_scope', async () => {
    assert.equal((await job(site(), ['nothing'], wanted)).verdict, 'no_change');
    const red = await job(site(), update('pages/p1.html'), { ...wanted, checks: ['node -e process.exit(1)'] });
    assert.deepEqual(red.problems.map((p) => p.code), ['incomplete', 'checks_failed']);
    assert.equal(red.verdict, 'incomplete');
    const outside = await job(site(), update('pages/p1.html', 'src/x.txt'), wanted);
    assert.deepEqual([outside.verdict, outside.problems.map((p) => p.code), outside.checks[0].after], ['out_of_scope', ['out_of_scope', 'incomplete'], null]);
  });

  it('is refused when the agent may not change the file, or for a question', async () => {
    await refused(job(site(), ['nothing'], { ...wanted, mustChange: ['src'] }), /--must-change fits 2 file\(s\) outside --allow: src\/add\.cjs, src\/old\.txt/);
    // Git itself forgets files here when one pattern is taken from another.
    await refused(job(site(), ['nothing'], { allow: ['src'], mustChange: ['pages/**'] }), /--must-change fits 10 file\(s\) outside --allow/);
    await refused(job(site(), ['nothing'], { allow: ['src/**'], mustChange: ['pages/*.html'] }), /--must-change fits 10 file\(s\) outside --allow/);
    await refused(job(site(), ['nothing'], { mustChange: ['marker'] }), /Git ignores marker, and --must-change can only see files that Git compares/);
    await refused(job(site(), ['nothing'], { readOnly: true, mustChange: ['src'] }), /--must-change does not apply/);
    await refused(job(site(), ['nothing'], { mustChange: ['../x'] }), /--must-change "\.\.\/x" must be a path inside the repo/);
  });

  it('the agent is told, and a correction that does the rest completes the task', async () => {
    const dir = site();
    const write = (names) => names.map((name) => `fs.writeFileSync('${name}', 'new');`).join('');
    const p = claude(write(pages.slice(0, 7)));
    const one = await run(dir, ['--to', 'claude', '--allow', 'pages', '--must-change', 'pages/*.html', '--check', 'node -e 0', 'Update all pages.'], p);
    assert.equal(one.status, 1, one.stdout + one.stderr);
    assert.equal(one.result.verdict, 'incomplete');
    assert.match(p.seen().stdin, /These files must all be changed when you finish: pages\/\*\.html/);
    const two = await run(dir, ['--continue', one.runDir, 'And the other three.'], claude(write(pages.slice(7))));
    assert.equal(two.result.verdict, 'checks_passed', two.stdout);
    assert.match(two.stderr, /Taken over from .*--allow pages --must-change pages\/\*\.html --check node -e 0/);
  });
});

// A test runner that reads its tests from a file and writes a JUnit XML report.
const RUNNER = `const fs = require('fs');
const tests = fs.readFileSync('tests/list.txt', 'utf8').trim().split(' ');
const one = (t) => { const [name, result] = t.split('='); return '<testcase classname="cart" name="' + name + '">' + ({ skip: '<skipped/>', fail: '<failure message="expected 849"/>', error: '<error message="no such module"/>' }[result] ?? '') + '</testcase>'; };
if (!fs.existsSync('no-report')) { fs.mkdirSync('reports', { recursive: true }); fs.writeFileSync('reports/junit.xml', '<testsuites><testsuite name="all">' + tests.map(one).join('') + '</testsuite></testsuites>'); }
console.log(tests.filter((t) => !t.includes('=')).length + ' passing');
process.exitCode = process.env.STRICT && tests.some((t) => /=(fail|error)/.test(t)) ? 1 : 0;
`;
const suite = (list) => { const dir = makeRepo(); mkdirSync(join(dir, 'tests')); writeFileSync(join(dir, 'tests/list.txt'), list); writeFileSync(join(dir, 'run.cjs'), RUNNER); writeFileSync(join(dir, '.gitignore'), 'marker\nreports/\n'); commit(dir); return dir; };
const reported = { checks: ['node run.cjs'], testReports: ['reports/junit.xml'] };

describe('--test-report', { concurrency: 4 }, () => {
  it('names the skipped test while the number of passed tests stays the same', async () => {
    const r = await job(suite('a b discount'), ['write', 'tests/list.txt', 'a b discount=skip nothing'], reported);
    assert.equal(r.verdict, 'checks_passed');
    assert.deepEqual([r.testReport.passedBefore, r.testReport.passedNow, r.testReport.skipped, r.testReport.gone, r.testReport.added], [3, 3, ['cart > discount'], [], ['cart > nothing']]);
    assert.match(render(r), /^Verdict: checks_passed\n {2}Note: TESTS LOST: by the report, 1 test\(s\) that passed before the job do not run now \(1 skipped, 0 gone\)/);
    assert.match(render(r), /3 passed before the job, 3 now\n {2}Passed before, SKIPPED now:\n {4}cart > discount\n {2}New:\n {4}cart > nothing\n/);
    const gone = await job(suite('a b discount'), ['write', 'tests/list.txt', 'a b nothing'], { ...reported, testReports: ['reports'] });
    assert.deepEqual(gone.testReport.gone, ['cart > discount'], render(gone));
  });

  it('says that nothing was compared when a report is missing or old, and names a red test behind exit code 0', async () => {
    const dir = suite('a b');
    const r = await job(dir, ['write', 'no-report', 'x'], reported); // the report from before the job is still there
    assert.match(render(r), /Tests by name: NOT COMPARED, no report was written after the job \(--test-report reports\/junit\.xml\)/);
    rmSync(join(dir, 'no-report'));
    const red = await job(dir, ['write', 'tests/list.txt', 'a b=fail'], reported);
    assert.equal(red.verdict, 'checks_passed');
    assert.match(render(red), /By the report 1 test\(s\) FAILED, but every check ends with exit code 0\./);
    await refused(job(dir, ['nothing'], { ...reported, baseline: false }), /--test-report compares/);
    writeFileSync(join(dir, 'run.cjs'), RUNNER.replace("' passing')", "' passing\\n' + tests.filter((t) => t.includes('=fail')).length + ' failing')"));
    writeFileSync(join(dir, 'tests/list.txt'), 'a b');
    const both = await job(dir, ['write', 'tests/list.txt', 'a b=fail'], reported);
    assert.equal(both.checks[0].after.failed, 1);
    assert.doesNotMatch(render(both), /FAILED TESTS, EXIT CODE 0/); // the report has said it, with the name
    assert.match(render(both), /By the report 1 test\(s\) FAILED/);
  });

  it('a test class that was deleted leaves its old report file behind, and that is said loudly', async () => {
    const dir = makeRepo();
    for (const name of ['cart', 'user']) { mkdirSync(join(dir, 'tests'), { recursive: true }); writeFileSync(join(dir, `tests/${name}.txt`), ''); }
    writeFileSync(join(dir, '.gitignore'), 'reports/\n');
    writeFileSync(join(dir, 'run.cjs'), "const fs = require('fs'); fs.mkdirSync('reports', { recursive: true }); const all = fs.readdirSync('tests'); for (const f of all) fs.writeFileSync('reports/' + f + '.xml', `<testsuite name=\"${f}\"><testcase name=\"adds\" classname=\"${f}\" time=\"${process.hrtime.bigint()}\"/></testsuite>`); console.log(`# pass ${all.length}`);\n");
    commit(dir);
    const script = join(folder(), 'agent.cjs');
    writeFileSync(script, "require('fs').rmSync('tests/cart.txt'); require('fs').writeFileSync('src/a.txt', '1');");
    const r = await job(dir, [], { adapter: commandAdapter([process.execPath, script]), checks: ['node run.cjs'], testReports: ['reports'] });
    assert.deepEqual([r.verdict, r.testReport.gone, r.testReport.notSeen], ['checks_passed', [], ['cart.txt > adds']], render(r));
    assert.match(render(r), /Note: TESTS NOT SEEN: 1 test\(s\) that passed before the job are in no report now.*\n {2}Note: FEWER TESTS: /);
    assert.match(render(r), /Passed before, NOT SEEN now \(their report file was not written again\):\n {4}cart\.txt > adds\n/);
  });

  it('a correction compares with the tests from before the first job', async () => {
    const dir = suite('a b discount');
    const list = (text) => claude(`fs.writeFileSync('tests/list.txt', '${text}');`);
    const one = await run(dir, ['--to', 'claude', '--check', 'node run.cjs', '--test-report', 'reports/junit.xml', 'Fix it.'], list('a b discount=skip'));
    assert.deepEqual(one.result.testReport.skipped, ['cart > discount'], one.stdout + one.stderr);
    const two = await run(dir, ['--continue', one.runDir, 'Another thing.'], claude("fs.writeFileSync('src/x.txt', 'x');"));
    assert.deepEqual(two.result.testReport.skipped, ['cart > discount'], two.stdout);
    assert.match(two.stderr, /--test-report reports\/junit\.xml/);
    const three = await run(dir, ['--continue', two.runDir, 'Put the test back.'], list('a b discount c'));
    assert.deepEqual([three.result.testReport.skipped, three.result.testReport.added], [[], ['cart > c']], three.stdout);
    const four = await run(dir, ['--continue', three.runDir, '--check', 'node run.cjs x', 'And now?'], claude("fs.writeFileSync('src/y.txt', 'x');"));
    assert.match(four.stdout, /Tests by name: NOT COMPARED, the job before this one had other checks/);
  });

  it('with --test-the-tests, each new test says how it ends on the old code: a failure, an error, or passed', async () => {
    const strict = RUNNER.replace('const one =', "const old = fs.readFileSync('src/old.txt', 'utf8').startsWith('old');\nif (old) for (const [i, t] of tests.entries()) tests[i] = t.replace(/^(new1)$/, '$1=fail').replace(/^(new2)$/, '$1=error');\nconst one =").replace('process.env.STRICT && ', '');
    const dir = suite('a b');
    writeFileSync(join(dir, 'run.cjs'), strict);
    commit(dir);
    const r = await job(dir, ['write', 'tests/list.txt', 'a b new1 new2 new3', 'src/old.txt', 'fixed\n'], { ...reported, testTests: true });
    assert.equal(r.verdict, 'checks_passed', render(r));
    assert.match(render(r), /The new tests there, by the report:\n {6}cart > new1: failure: expected 849\n {6}cart > new2: error: no such module\n {6}cart > new3: PASSED there too\n/);
  });
});
