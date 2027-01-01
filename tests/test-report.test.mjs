// The tests by name, from a JUnit XML report.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compareTests, judgeReports, readTests } from '../skills/delegate-and-verify/scripts/junit.mjs';

const pytest = (cases) => `<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="0" failures="0" skipped="0" tests="${cases.length}" time="0.1" timestamp="2027-01-01T10:00:00" hostname="x">${cases.map(([name, inner]) => `<testcase classname="tests.test_cart" name="${name}" time="0.001"${inner ? `>${inner}</testcase>` : ' />'}`).join('')}</testsuite></testsuites>`;
const SKIP = '<skipped type="pytest.skip" message="later">tests/test_cart.py:3: later</skipped>';

describe('the report of a test runner', () => {
  it('41 passed before and 41 now: the lost test has a name', () => {
    const others = Array.from({ length: 40 }, (_, i) => [`test_${i}`]);
    const before = readTests(pytest([...others, ['test_discount']]));
    const skipped = compareTests(before, readTests(pytest([...others, ['test_discount', SKIP], ['test_nothing']])));
    assert.deepEqual(skipped, { passedBefore: 41, passedNow: 41, skipped: ['tests.test_cart > test_discount'], gone: [], added: ['tests.test_cart > test_nothing'] });
    const gone = compareTests(before, readTests(pytest([...others, ['test_nothing']])));
    assert.deepEqual([gone.passedBefore, gone.passedNow, gone.skipped, gone.gone], [41, 41, [], ['tests.test_cart > test_discount']]);
  });

  it('is read for the runners that we know, with their own ways to say skipped and failed', () => {
    const read = (xml) => readTests(xml).map((t) => `${t.name} = ${t.result}`);
    // node --test --test-reporter=junit: every class is "test", and a name can hold a ">"
    assert.deepEqual(read(`<testsuites>
	<testsuite name="cart &amp; co" tests="2"><testcase name="gives &lt;b>" time="0" classname="test" file="C:\\a.mjs"/>
		<testcase name="late" classname="test"><skipped type="todo" message="true"/></testcase></testsuite>
	<testcase name="top" classname="test" failure="1 !== 2"><failure type="testCodeFailure" message="1 !== 2">[Error: <testcase name="no"/>]</failure></testcase>
	<!-- tests 3 <testcase name="no"/> --></testsuites>`.replace('<testcase name="no"/>]', '&lt;testcase name="no"/&gt;]')), ['cart & co > gives <b> = passed', 'cart & co > late = skipped', 'top = failed']);
    // Maven Surefire, one file for each class
    assert.deepEqual(read(`<testsuite xmlns:xsi="x" name="com.x.CartTest" tests="2"><properties><property name="a" value="1>0"/></properties><testcase name="adds" classname="com.x.CartTest" time="0"><system-out><![CDATA[<testcase name="no"/>]]></system-out></testcase><testcase name="off" classname="com.x.CartTest"><skipped/></testcase></testsuite>`), ['com.x.CartTest > adds = passed', 'com.x.CartTest > off = skipped']);
    // Vitest, and an error and not a failure
    assert.deepEqual(read(`<testsuites name="vitest tests"><testsuite name="src/a.test.ts"><testcase classname="src/a.test.ts" name="cart &gt; adds" time="0"></testcase><testcase classname="src/a.test.ts" name="breaks"><error message="x"/></testcase></testsuite></testsuites>`), ['src/a.test.ts > cart > adds = passed', 'src/a.test.ts > breaks = failed']);
    // GoogleTest says it in an attribute
    assert.deepEqual(read(`<testsuites><testsuite name="Cart"><testcase name="Off" status="notrun" classname="Cart" /></testsuite></testsuites>`), ['Cart > Off = skipped']);
  });

  it('is no report when the file is something else, and an empty report has no tests', () => {
    assert.equal(readTests('<html><body>404</body></html>'), null);
    assert.equal(readTests(''), null);
    assert.deepEqual(readTests('<testsuites/>'), []);
  });

  it('a test is not lost when its report file was not written again', () => {
    const t = (name, file, result = 'passed') => ({ name, file, result });
    const before = { tests: [t('a', 'one.xml'), t('same', 'one.xml'), t('b', 'two.xml'), t('same', 'two.xml')], files: ['one.xml', 'two.xml'] };
    const r = judgeReports(before, { tests: [t('same', 'one.xml')], files: ['one.xml'], notRead: [] });
    assert.deepEqual([r.gone, r.notSeen, r.notWritten], [['a'], ['same', 'b'], ['two.xml']]);
    const moved = judgeReports(before, { tests: before.tests.map((test) => ({ ...test, file: 'three.xml' })), files: ['three.xml'], notRead: [] });
    assert.deepEqual([moved.gone, moved.notSeen, moved.added], [[], [], []]);
  });

  it('counts tests with the same name, and leaves a failed one to the check itself', () => {
    const t = (name, result = 'passed') => ({ name, result });
    assert.deepEqual(compareTests([t('a'), t('a'), t('b')], [t('a'), t('b')]).gone, ['a']);
    assert.deepEqual(compareTests([t('a')], [t('a', 'failed')]), { passedBefore: 1, passedNow: 0, skipped: [], gone: [], added: [] });
    assert.deepEqual(compareTests([t('a', 'skipped')], []).gone, []);
  });
});
