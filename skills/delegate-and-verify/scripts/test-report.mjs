// Which tests ran, by name, from the JUnit XML report that almost every test runner can write.
// A count is not enough: skip the test that matters, add one that always passes, and the number stays the same.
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

// Every test as { name, result }. The same name can come more than once.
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
    } else if (open && !closing && RESULTS[tag] && WORST[RESULTS[tag]] > WORST[open.result]) open.result = RESULTS[tag];
  }
  return isReport ? tests : null;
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
