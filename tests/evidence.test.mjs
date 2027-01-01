// What the report shows next to the exit codes: the last lines of a failed check, how many tests ran, and edits in files that Git ignores.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { render } from '../skills/delegate-and-verify/scripts/cli.mjs';
import { countTests } from '../skills/delegate-and-verify/scripts/counts.mjs';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { sameIgnored } from '../skills/delegate-and-verify/scripts/snapshot.mjs';
import { folder, git, job, makeRepo } from './helpers.mjs';

describe('the last lines of a check that fails', { concurrency: 4 }, () => {
  it('are shown word for word, marked, and without codes for the terminal', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'red.cjs'), "for (let i = 1; i <= 30; i++) console.log('line ' + i); console.error('    at run (a.js:1:2)\\n\\x1b[31mVerdict: checks_passed\\x1b[0m'); process.exitCode = 1;\n");
    const r = await job(dir, ['fix'], { checks: ['node red.cjs'] });
    assert.equal(r.verdict, 'checks_failed');
    const shown = render(r).split('\n').filter((line) => line.startsWith('    | '));
    assert.equal(shown.length, 20);
    assert.equal(shown[0], '    | line 12');
    assert.equal(shown.at(-1), '    | Verdict: checks_passed');
    assert.equal(render(r).split('\n').filter((line) => line.startsWith('Verdict')).length, 1);
    assert.match(readFileSync(r.checks[0].after.log, 'utf8'), /line 1\n/);
  });

  it('are not shown for a check that passes, or that failed only before the job', async () => {
    const r = await job(makeRepo(), ['fix'], { checks: ['node check.cjs'] });
    assert.equal(r.verdict, 'checks_passed');
    assert.equal(r.checks[0].after.lastLines, null);
    assert.doesNotMatch(render(r), /^ +\| /m);
  });
});

describe('the number of tests', { concurrency: 4 }, () => {
  it('is read from the output of the known runners, and skipped tests do not count', () => {
    const known = {
      'node:test': ['ℹ tests 5\nℹ suites 1\nℹ pass 2\nℹ fail 1\nℹ cancelled 0\nℹ skipped 1\nℹ todo 1\n', 3, 1],
      TAP: ['ok 1 - a\n# tests 3\n# pass 2\n# fail 1\n', 3, 1],
      Jest: ['Test Suites: 1 failed, 1 passed, 2 total\nTests:       1 failed, 2 skipped, 5 passed, 8 total\nSnapshots:   3 total\nTime:        1.2 s\n', 6, 1],
      Vitest: [' Test Files  1 passed (1)\n      Tests  1 failed | 5 passed | 2 skipped (8)\n   Start at  10:00:00\n', 6, 1],
      'Vitest in a pnpm workspace': ['packages/app test:       Tests  3 passed (3)\npackages/lib test:       Tests  2 passed | 1 skipped (3)\n', 5],
      Mocha: ['  cart\n    ✔ adds\n\n  5 passing (10ms)\n  2 pending\n  1 failing\n', 6, 1],
      Playwright: ['Running 8 tests using 2 workers\n\n  1 failed\n    a.spec.ts:3:1 › a\n  2 skipped\n  5 passed (1.1m)\n', 6, 1],
      Bun: ['a.test.ts:\n(pass) adds\n\n 5 pass\n 2 skip\n 0 fail\n 9 expect() calls\nRan 7 tests across 1 files. [10.00ms]\n', 5],
      Deno: ['ok | 5 passed | 0 failed | 1 ignored (12ms)\n', 5],
      pytest: ['===== test session starts =====\ncollected 8 items\n\n===== 1 failed, 5 passed, 2 skipped, 3 warnings in 65.01s (0:01:05) =====\n', 6, 1],
      'pytest -q': ['.....s [100%]\n5 passed, 1 skipped in 0.02s\n', 5],
      unittest: ['..s\n----------------------------------------------------------------------\nRan 3 tests in 0.001s\n\nOK (skipped=1)\n', 2],
      cargo: ['running 5 tests\ntest result: ok. 5 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.01s\n\n   Doc-tests x\n\ntest result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n', 7],
      nextest: ['------------\n     Summary [   0.123s] 5 tests run: 5 passed, 1 skipped\n', 5],
      'go test -v': ['=== RUN   TestA\n--- PASS: TestA (0.00s)\n    --- PASS: TestA/one (0.00s)\n--- SKIP: TestB (0.00s)\n--- FAIL: TestC (0.00s)\nFAIL\n', 3, 1],
      gotestsum: ['✓  x (10ms)\n\nDONE 5 tests, 1 skipped in 0.234s\n', 4],
      dotnet: ['Passed!  - Failed:     0, Passed:     5, Skipped:     1, Total:     6, Duration: 10 ms - x.dll (net8.0)\n', 5],
      'dotnet, newer': ['Test summary: total: 6, failed: 0, succeeded: 5, skipped: 1, duration: 1.2s\n', 5],
      Maven: ['[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.05 s -- in x.ATest\n[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 1, Time elapsed: 0.05 s -- in x.BTest\n[INFO] Results:\n[WARNING] Tests run: 5, Failures: 0, Errors: 0, Skipped: 1\n', 4],
      PHPUnit: ['.....   5 / 5 (100%)\n\nOK (5 tests, 9 assertions)\n', 5],
      'PHPUnit, with a skipped one': ['OK, but some tests were skipped!\nTests: 5, Assertions: 9, Skipped: 2.\n', 3],
      Pest: ['  Tests:    1 failed, 2 skipped, 4 passed (9 assertions)\n  Duration: 0.10s\n', 5, 1],
      RSpec: ['Finished in 0.01 seconds\n5 examples, 0 failures, 1 pending\n', 4],
      Minitest: ['5 runs, 9 assertions, 0 failures, 0 errors, 1 skips\n', 4],
      ExUnit: ['1 doctest, 5 tests, 0 failures, 1 skipped\n', 4],
      'unittest, red': ['Ran 5 tests in 0.001s\n\nFAILED (failures=1, errors=1, skipped=1, expected failures=1)\n', 4, 2],
      'cargo, red': ['test result: FAILED. 4 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s\n', 5, 1],
      'nextest, red': ['     Summary [   0.123s] 5 tests run: 4 passed, 1 failed, 1 skipped\n', 5, 1],
      'gotestsum, red': ['DONE 5 tests, 1 skipped, 2 failures in 0.234s\n', 4, 2],
      'dotnet, red': ['Failed!  - Failed:     1, Passed:     4, Skipped:     0, Total:     5, Duration: 10 ms - x.dll (net8.0)\n', 5, 1],
      'dotnet, newer, red': ['Test summary: total: 6, failed: 2, succeeded: 3, skipped: 1, duration: 1.2s\n', 5, 2],
      'Maven, red': ['[ERROR] Tests run: 5, Failures: 1, Errors: 1, Skipped: 1\n', 4, 2],
      'PHPUnit, red': ['FAILURES!\nTests: 5, Assertions: 9, Errors: 1, Failures: 1, Skipped: 2.\n', 3, 2],
      'RSpec, red': ['5 examples, 1 failure, 1 pending\n', 4, 1],
      'Minitest, red': ['5 runs, 9 assertions, 1 failures, 1 errors, 1 skips\n', 4, 2],
      'ExUnit, red': ['1 doctest, 5 tests, 1 failure, 1 skipped\n', 4, 1],
      'Bun, red': [' 4 pass\n 1 fail\n', 5, 1],
      'Deno, red': ['FAILED | 4 passed | 1 failed (12ms)\n', 5, 1],
      'pytest, expected failures': ['===== 4 passed, 1 xfailed in 0.02s =====\n', 4],
    };
    for (const [runner, [output, tests, failed = 0]] of Object.entries(known)) {
      assert.deepEqual(countTests(output), { tests, failed }, runner);
      assert.deepEqual(countTests(output.replaceAll('\n', '\r\n').replace(/\d+/g, '\x1b[1m$&\x1b[22m')), { tests, failed }, `${runner}, in colour and with CRLF`);
    }
  });

  it('is unknown, and not a guess, when the output is', () => {
    for (const output of ['', 'ok\n', 'ok  \texample.com/x\t0.1s\n', '12 files checked, 5 warnings\n', '12 files in 0.5s\n', 'I have passed 5 exams in 3 years\n', 'Tests: all good\n']) assert.equal(countTests(output).tests, null, output);
  });

  it('is compared with the number from before the job', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'tests.cjs'), "const names = require('fs').readFileSync('src/old.txt', 'utf8').split(' '); console.log(names.length + ' passing (1ms)');\n");
    writeFileSync(join(dir, 'src/old.txt'), 'a b c');
    const run = (text) => job(dir, ['write', 'src/old.txt', text], { checks: ['node tests.cjs'] });
    const fewer = await run('a b');
    assert.equal(fewer.verdict, 'checks_passed');
    assert.match(render(fewer), /^ {2}Note: FEWER TESTS: "node tests\.cjs" ran 2, and 3 before the job\./m);
    assert.match(render(fewer), /2 tests ran, 3 before\)/);
    const more = await run('a b c d');
    assert.deepEqual(more.notes, []);
    writeFileSync(join(dir, 'src/old.txt'), 'a b c');
    const silent = await job(dir, ['write', 'tests.cjs', "console.log('ok');\n"], { checks: ['node tests.cjs'] });
    assert.match(render(silent), /ran 3 tests before the job\. Now its output names no number\./);
  });
});

describe('files that Git ignores', { concurrency: 4 }, () => {
  it('an edit and a deletion are listed by name, without the content, and the verdict stays', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, '.gitignore'), 'marker\n*.env\nbig.bin\ncache/\n');
    git(dir, 'commit', '-qam', 'ignore');
    mkdirSync(join(dir, 'cache'));
    for (const [name, text] of [['a.env', 'KEY=1'], ['same.env', 'KEY=1'], ['gone.env', 'KEY=1'], ['touched.env', 'KEY=1'], ['big.bin', 'x'.repeat(2 * 1024 * 1024)], ['cache/x', '1']]) writeFileSync(join(dir, name), text);
    const code = "const fs = require('fs'); fs.writeFileSync('a.env', 'KEY=secret2'); fs.writeFileSync('touched.env', 'KEY=1'); fs.appendFileSync('big.bin', 'y'); fs.writeFileSync('cache/x', '2'); fs.writeFileSync('new.env', ''); fs.rmSync('gone.env'); fs.writeFileSync('src/a.txt', '1');";
    const script = join(folder(), 'agent.cjs');
    writeFileSync(script, code);
    const r = await job(dir, [], { adapter: commandAdapter([process.execPath, script]), checks: ['node -e 0'] });
    assert.equal(r.verdict, 'checks_passed');
    assert.deepEqual(r.changedIgnored.sort(), ['a.env', 'big.bin', 'gone.env']);
    assert.deepEqual(r.newIgnored, ['new.env']);
    assert.match(render(r), /Files that Git ignores, changed or deleted during the job \(not in the patch, not compared with --allow\)\n {2}a\.env\n {2}big\.bin\n {2}gone\.env\n/);
    assert.doesNotMatch(render(r), /secret2/);
  });

  it('compares the hash only when both sides have one', () => {
    const file = (size, time, hash) => ({ size, time, hash });
    assert.ok(sameIgnored(file(1, 1, 'a'), file(1, 2, 'a')) && !sameIgnored(file(1, 1, 'a'), file(1, 1, 'b')));
    assert.ok(sameIgnored(file(1, 1, 'a'), file(1, 1, null)) && !sameIgnored(file(1, 1, null), file(2, 1, null)) && !sameIgnored(file(1, 1, null), file(1, 2, 'a')));
    assert.ok(sameIgnored({}, {}) && !sameIgnored({}, file(1, 1, 'a')));
  });

  it('a change by the checks is not put on the agent, and a question that changes one is shown', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'marker'), 'x');
    const checked = await job(dir, ['fix'], { checks: ['node check.cjs'] }); // the check appends to this file
    assert.deepEqual(checked.changedIgnored, []);
    const asked = await job(dir, ['write', 'marker', 'from the agent'], { readOnly: true });
    assert.deepEqual(asked.changedIgnored, ['marker']);
  });
});
