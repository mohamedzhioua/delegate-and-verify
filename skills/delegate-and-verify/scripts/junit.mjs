// Which tests ran, by name, from the JUnit XML report that almost every test runner can write.
// A count is not enough: skip the test that matters, add one that always passes, and the number stays the same.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const FILE_LIMIT = 20 * 1024 * 1024;
const TOKENS = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const text = (value) => value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, number, name) => {
  const code = hex ? parseInt(hex, 16) : Number(number);
  return name ? ENTITIES[name] ?? all : code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

function attributes(source) {
  const found = {};
  for (const [, name, double, single] of source.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) found[name] = text(double ?? single);
  return found;
}

const RESULTS = { skipped: 'skipped', disabled: 'skipped', failure: 'failed', error: 'failed' };
const WORST = { passed: 0, skipped: 1, failed: 2 };

// Every test as { name, result }, and what the report says about a red one: `failure` or `error`, and its message. The same name can come more than once.
export function readTests(xml) {
  const tests = [];
  const suites = [];
  let open = null;
  let isReport = false;
  for (const [, closing, tag, source, empty] of xml.matchAll(TOKENS)) {
    if (!tag) continue;
    if (tag === 'testsuite' || tag === 'testsuites') {
      isReport = true;
      if (closing) suites.pop();
      else if (!empty) suites.push(tag === 'testsuite' ? attributes(source).name ?? '' : '');
    } else if (tag === 'testcase') {
      if (closing) { open = null; continue; }
      const { name = '', classname = '', status = '' } = attributes(source);
      const place = classname && classname !== 'test' ? [classname] : suites.filter(Boolean); // Node calls every class "test"
      const test = { name: [...place, name].join(' > '), result: /^(skipped|disabled|ignored|notrun)$/i.test(status) ? 'skipped' : 'passed' };
      tests.push(test);
      open = empty ? null : test;
    } else if (open && !closing && RESULTS[tag] && WORST[RESULTS[tag]] > WORST[open.result]) {
      open.result = RESULTS[tag];
      if (open.result === 'failed') Object.assign(open, { word: tag, message: (attributes(source).message ?? '').replace(/\s+/g, ' ').trim() });
    }
  }
  return isReport && !suites.length ? tests : null; // a report that was cut off is none
}

// The files behind a path: the file, or every .xml file in the folder. Each with its size and time, so that an old report is not taken for a new one.
function look(paths) {
  const found = new Map();
  const add = (file) => { const { size, mtimeMs } = statSync(file); found.set(file, { sign: `${size} ${mtimeMs}`, size }); };
  for (const path of paths) {
    try {
      if (statSync(path).isDirectory()) for (const name of readdirSync(path, { recursive: true })) { if (/\.xml$/i.test(name)) add(join(path, name)); }
      else add(path);
    } catch { /* not there */ }
  }
  return found;
}

export const seenReports = look;

// The tests of every report that was written since `seen`. Null when there is none.
export function readReports(paths, seen) {
  const files = [];
  const notRead = [];
  let tests = null;
  for (const [file, { sign, size }] of look(paths)) {
    if (seen.get(file)?.sign === sign) continue;
    let found = null;
    try { found = size > FILE_LIMIT ? null : readTests(readFileSync(file, 'utf8')); } catch { /* not readable */ }
    if (found) { files.push(file); tests = [...tests ?? [], ...found.map((test) => ({ ...test, file }))]; } else notRead.push(file);
  }
  return { tests, files, notRead };
}

// What happened to the tests that passed before. A test is found again by its full name; one name can stand for several tests.
export function compareTests(before, after) {
  const count = (tests) => {
    const names = new Map();
    for (const { name, result } of tests) {
      if (!names.has(name)) names.set(name, { passed: 0, skipped: 0, failed: 0 });
      names.get(name)[result]++;
    }
    return names;
  };
  const [old, now] = [count(before), count(after)];
  const result = { passedBefore: before.filter((t) => t.result === 'passed').length, passedNow: after.filter((t) => t.result === 'passed').length, skipped: [], gone: [], added: [] };
  for (const [name, was] of old) {
    const is = now.get(name) ?? { passed: 0, skipped: 0, failed: 0 };
    if (!was.passed || is.passed >= was.passed || is.failed) continue; // a test that fails is seen by the check itself
    result[is.skipped > was.skipped ? 'skipped' : 'gone'].push(name);
  }
  for (const name of now.keys()) if (!old.has(name)) result.added.push(name);
  return result;
}

// Both rounds of the checks together. `before` and `after` come from readReports, or are null when that round has no report to trust.
export function judgeReports(before, after) {
  const found = { reason: null, passedBefore: null, passedNow: null, skipped: [], gone: [], notSeen: [], added: [], failed: [], notWritten: (before?.files ?? []).filter((file) => !after?.files.includes(file)), notRead: after?.notRead ?? [] };
  const reason = !before?.tests ? 'no report was written before the job' : !after?.tests ? 'no report was written after the job' : null;
  if (reason) return { ...found, reason };
  const all = compareTests(before.tests, after.tests);
  // A file that was not written again may belong to a module that did not run again because nothing changed there. Its tests are not lost.
  const gone = compareTests(before.tests.filter((t) => !found.notWritten.includes(t.file)), after.tests).gone;
  return { ...found, ...all, gone, notSeen: all.gone.filter((name) => !gone.includes(name)), failed: after.tests.filter((t) => t.result === 'failed').map((t) => t.name) };
}
