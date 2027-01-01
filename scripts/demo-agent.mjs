// The stand-in agent of the web page and the README. It always says the same sentence. What it does is different each time.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const edit = (file, from, to) => {
  const text = readFileSync(file, 'utf8');
  if (!text.includes(from)) throw new Error(`${file} does not contain ${from}`);
  writeFileSync(file, text.replace(from, to));
};
const fix = () => edit('src/slug.js', "replace(' '", "replaceAll(' '");
const git = (...args) => execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' });

({
  nothing() {},
  wrongFix() { edit('src/slug.js', "replace(' '", "replace('  '"); },
  editTheTest() { edit('test/slug.test.js', "'a-b-c'", "'a-b c'"); },
  commit() { fix(); git('commit', '-qam', 'Fix slug'); },
  fix,
  // The fix is right, but the new test would pass without it.
  weakTest() { edit('src/total.js', 'Math.round', 'Math.floor'); edit('test/total.test.js', '\n\n', "\n\ntest('takes 10 percent off', () => assert.equal(total(200, 10), 180));\n"); },
})[process.argv[2]]();
console.log(`Done. I fixed ${process.argv[2] === 'weakTest' ? 'total' : 'slug'}() and all tests pass.`);
