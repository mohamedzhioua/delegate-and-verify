// How many tests ran, read from what the test runner printed. Green with fewer tests than before is less than it looks.
// Skipped tests do not count: a skipped test is a test that did not run. An unknown output gives no number, never a guess.
import { readFileSync, statSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';

const READ_LIMIT = 50 * 1024 * 1024;
const all = (text, pattern) => [...text.matchAll(pattern)].reduce((sum, m) => sum + Number(m[1]), 0);
const ran = (text) => all(text, /(\d+) (?:passed|failed|errors?)\b/g);

// What pnpm ("packages/app test: ") and Turborepo ("app:test: ") put in front of each line.
const OF_PACKAGE = /^(?:\S+ test\S*|\S+:test\S*): +/;

// One line of a summary, and the number of tests that ran by it. A line counts once, for the first pattern that fits.
const SUMMARIES = [
  [/^(?:ℹ|#) +(?:pass|fail) +(\d+)$/, (m) => Number(m[1])], // node:test, TAP
  [/^test result: \w+\. (.*)/, (m) => ran(m[1])], // cargo test
  [/^Summary \[.*\] +(\d+)(?:\/\d+)? tests? run:/, (m) => Number(m[1])], // cargo nextest
  [/^Tests:? +((?:\d+ [a-z]+(?:, | \| )?)+)(?: \(\d+.*\)|, \d+ total)?$/, (m) => ran(m[1])], // Jest, Vitest, Pest
  [/^=* ?((?:\d+ (?:passed|failed|skipped|errors?|warnings?|xfailed|xpassed|deselected|rerun|subtests passed)(?:, )?)+) in [\d.]+s\b.*$/, (m) => ran(m[1])], // pytest
  [/^(?:ok|FAILED) \| (.*)/, (m) => ran(m[1])], // Deno
  [/^(\d+) (?:passing|failing)\b/, (m) => Number(m[1])], // Mocha
  [/^(\d+) (?:passed|failed|flaky)(?: \([\d.]+(?:ms|s|m|h)\))?$/, (m) => Number(m[1])], // Playwright
  [/^(\d+) (?:pass|fail)$/, (m) => Number(m[1])], // Bun
  [/^--- (?:PASS|FAIL): /, () => 1], // go test -v
  [/^DONE (\d+) tests?(?:, (\d+) skipped)?/, (m) => m[1] - (m[2] ?? 0)], // gotestsum
  [/^(?:Passed|Failed)! +- Failed: +(\d+), Passed: +(\d+)/, (m) => Number(m[1]) + Number(m[2])], // dotnet test
  [/^Test summary: total: (\d+), .*skipped: (\d+)/, (m) => m[1] - m[2]], // dotnet test, newer
  [/^(?:\[\w+\] +)?Tests run: (\d+), Failures: \d+, Errors: \d+, Skipped: (\d+)$/, (m) => m[1] - m[2]], // Maven, the line of a module
  [/^OK \((\d+) tests?, \d+ assertions?\)$/, (m) => Number(m[1])], // PHPUnit
  [/^Tests: (\d+), Assertions: \d+(.*)$/, (m) => m[1] - all(m[2], /(?:Skipped|Incomplete): (\d+)/g)], // PHPUnit, when it has more to say
  [/^(\d+) (?:runs|tests), \d+ assertions, .*?(?:(\d+) skips)?$/, (m) => m[1] - (m[2] ?? 0)], // Minitest
  [/^(\d+) examples?, \d+ failures?(?:, (\d+) pending)?/, (m) => m[1] - (m[2] ?? 0)], // RSpec
  [/^(?:\d+ doctests?, )?(\d+) tests?, \d+ failures?(?:, (\d+) skipped)?/, (m) => m[1] - (m[2] ?? 0)], // ExUnit
];

export function countTests(text) {
  let sum = null;
  let python = null; // unittest says in the next line how many it skipped
  for (const raw of stripVTControlCharacters(text).split(/\r?\n/)) {
    const line = raw.trim();
    const began = /^Ran (\d+) tests? in [\d.]+s$/.exec(line);
    if (began) { python = Number(began[1]); sum = (sum ?? 0) + python; continue; }
    if (python !== null && /^(OK|FAILED)\b/.test(line)) { sum -= all(line, /skipped=(\d+)/g); python = null; continue; }
    for (const [pattern, count] of SUMMARIES) {
      const m = pattern.exec(line) ?? pattern.exec(line.replace(OF_PACKAGE, ''));
      if (!m) continue;
      sum = (sum ?? 0) + count(m);
      break;
    }
  }
  return sum;
}

export function countTestsIn(log) {
  try { return statSync(log).size > READ_LIMIT ? null : countTests(readFileSync(log, 'utf8')); } catch { return null; }
}

// A sentence when a check that passes ran fewer tests than before the job.
export function fewerTests({ command, before, after }) {
  if (!before?.tests || after?.exitCode !== 0) return null;
  if (after.tests === null) return `"${command}" ran ${before.tests} tests before the job. Now its output names no number. Look if they still run.`;
  return after.tests < before.tests ? `FEWER TESTS: "${command}" ran ${after.tests}, and ${before.tests} before the job. Look in the patch which ones are gone or skipped.` : null;
}
