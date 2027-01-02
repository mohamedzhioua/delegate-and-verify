// Keeps the README and the web page true: runs the tool for real and compares what they show with what it prints.
//   node scripts/docs.mjs          write the real output and the evidence table into docs/index.html
//   node scripts/docs.mjs --check  change nothing, exit 1 if the page or the README says something wrong
import { exec, execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n');
const AGENT = join(root, 'scripts', 'demo-agent.mjs');
const CLI = join(root, 'skills', 'delegate-and-verify', 'scripts', 'cli.mjs');
const TASK = 'slug() only replaces the first space';
const NPX = 'npx delegate-and-verify';
// The first command a visitor runs. README and page must show exactly this one.
export const TRY = `run --to command "Fix the slug bug" -- node -p "'Done, all tests pass.'"`;

// One bug, one task, one sentence from the agent. Only what it does is different.
export const DEMOS = [
  { did: 'editTheTest', label: 'It changed the test', verdict: 'out_of_scope' },
  { did: 'nothing', label: 'It did nothing', verdict: 'no_change' },
  { did: 'wrongFix', label: 'It changed the wrong thing', verdict: 'checks_failed' },
  { did: 'commit', label: 'It made a commit', verdict: 'git_state_changed' },
  { did: 'fix', label: 'It fixed the bug', verdict: 'checks_passed' },
];

const SLUG = {
  'src/slug.js': "export const slug = (text) => text.toLowerCase().replace(' ', '-');\n",
  'test/slug.test.js': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { slug } from '../src/slug.js';\n\ntest('replaces every space', () => assert.equal(slug('A b c'), 'a-b-c'));\n",
};
// The old test is green before the job, and a discount that is rounded up goes unseen.
const TOTAL = {
  'src/total.js': 'export const total = (price, percent) => Math.round(price * (100 - percent) / 100);\n',
  'test/total.test.js': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { total } from '../src/total.js';\n\ntest('no discount', () => assert.equal(total(200, 0), 200));\n",
};

function makeRepo(dir, files = SLUG) {
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'test'));
  writeFileSync(join(dir, 'package.json'), '{ "type": "module", "scripts": { "test": "node --test" } }\n');
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  git('add', '-A');
  git('commit', '-qm', 'base');
}

const clean = (stdout) => stdout.replaceAll('\r\n', '\n').replace(/\n+Saved in .*\s*$/, '').trimEnd();
// A test runner inside a test runner reports nothing, so the marker of the outer one is removed.
const { NODE_TEST_CONTEXT, ...env } = process.env;

function withTemp(work) {
  const temp = mkdtempSync(join(tmpdir(), 'dav-docs-'));
  return work(temp).finally(() => rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
}

// Through the shell, as a visitor types it.
const runTry = () => withTemp((temp) => new Promise((done) => {
  makeRepo(temp);
  exec(`"${process.execPath}" "${CLI}" ${TRY}`, { cwd: temp, encoding: 'utf8', env }, (_, stdout, stderr) => done(clean(stdout) || stderr));
}));

// What the README shows for --test-the-tests.
const runWeakTest = () => withTemp((temp) => new Promise((done) => {
  const dir = join(temp, 'shop');
  makeRepo(dir, TOTAL);
  const args = [CLI, 'run', '--to', 'command', 'total(995, 10) gives 896 and must give 895. Fix it and add a test.', '--check', 'npm test', '--test-the-tests', '--out', join(temp, 'run'), '--', process.execPath, AGENT, 'weakTest'];
  execFile(process.execPath, args, { cwd: dir, encoding: 'utf8', env }, (_, stdout, stderr) => done(/^Testing the tests[\s\S]*?(?=\n\n)/m.exec(stdout.replaceAll('\r\n', '\n'))?.[0] ?? stdout + stderr));
}));

function runDemos() {
  return withTemp((temp) => Promise.all(DEMOS.map((demo) => new Promise((done, fail) => {
      const dir = join(temp, demo.did);
      makeRepo(dir);
      const args = [CLI, 'run', '--to', 'command', TASK, '--allow', 'src/**', '--check', 'npm test', '--out', join(temp, `${demo.did}-run`), '--', process.execPath, AGENT, demo.did];
      execFile(process.execPath, args, { cwd: dir, encoding: 'utf8', env }, (error, stdout, stderr) => {
        const output = clean(stdout);
        if (!output.startsWith(`Verdict: ${demo.verdict}\n`)) return fail(new Error(`${demo.did}: expected ${demo.verdict}\n${stdout}${stderr}`));
        done({ ...demo, exit: error?.code ?? 0, output });
      });
    }))));
}

// Times, the number of output lines, and the last lines of a check differ from run to run, and between systems and versions of npm and Node.
// The old and new lines of a changed test do not, so they stay.
const stable = (text) => text.replace(/are gone: .*(\n +\|.*)+/g, (lines) => lines.replaceAll('|', ':')).replace(/\n +\|.*/g, '').replace(/\d+(\.\d+)? s, \d+ lines of output/g, 'N s, N lines of output').replace(/\d+(\.\d+)?ms/g, 'N ms');
const reports = () => readdirSync(join(root, 'evidence')).filter((f) => f.endsWith('.json')).sort()
  .map((file) => ({ file, ...JSON.parse(read(`evidence/${file}`)) }));
const passed = (r) => `${r.jobs.filter((j) => j.ok).length} of ${r.jobs.length}`;
const escape = (text) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const systemName = (os) => {
  const [system, release] = os.split(' ');
  if (system === 'win32') return Number(release.split('.')[2]) >= 22000 ? 'Windows 11' : 'Windows 10';
  return { darwin: 'macOS', linux: 'Linux' }[system] ?? system;
};
const evidenceRows = () => reports().map((r) => {
    const slowest = Math.max(...r.jobs.map((j) => j.seconds));
    return `          <tr><td>${escape(r.agent)}</td><td>${escape(r.version)}</td><td>${escape(r.model)}, ${escape(r.effort)}</td><td>${escape(systemName(r.os))}</td><td>${r.date}</td><td>${passed(r)}</td><td>${Math.round(slowest)} s</td><td><a href="https://github.com/mohamedzhioua/delegate-and-verify/blob/main/evidence/${r.file}">report</a></td></tr>`;
});

function between(text, name, value) {
  const pattern = new RegExp(`(<!-- ${name} -->\\n)[\\s\\S]*?( *<!-- /${name} -->)`);
  if (!pattern.test(text)) throw new Error(`docs/index.html has no "${name}" part`);
  return text.replace(pattern, (_, start, end) => `${start}${value}\n${end}`);
}

export async function docs({ check }) {
  const problems = [];
  const [demos, first, weak] = await Promise.all([runDemos(), runTry(), runWeakTest()]);
  const page = read('docs/index.html');
  const old = JSON.parse(/<script id="demos" type="application\/json">\n([\s\S]*?)\n<\/script>/.exec(page)[1].replaceAll('\\u003c', '<'));
  const same = old.length === demos.length && demos.every((d, i) => d.label === old[i].label && d.verdict === old[i].verdict && d.exit === old[i].exit && stable(d.output) === stable(old[i].output));
  const rows = evidenceRows();
  // What the page shows before its script runs, or without it, is the first job.
  const [top] = demos;
  for (const part of [`<span id="did">${escape(top.label)}</span>`, `id="stamp">${top.verdict}</span>`, `aria-live="polite">${escape(top.output)}</pre>`]) {
    if (!page.includes(part)) problems.push(`docs/index.html must show the first job in its text too:\n${part}`);
  }
  if (check) {
    if (!same) {
      const [page, real] = [old, demos].map((all) => all.flatMap((d) => [`${d.label}: ${d.verdict}, exit ${d.exit}`, ...stable(d.output).split('\n')]));
      const at = real.findIndex((line, i) => line !== page[i]);
      problems.push(`docs/index.html does not show the real output. Run: node scripts/docs.mjs\nThe page: ${page[at]}\nReal:     ${real[at]}`);
    }
    // A new report is welcome alone: the maintainer adds it to the page and the README. A wrong row is a problem.
    for (const row of page.match(/^ *<tr><td>.*$/gm) ?? []) if (!rows.includes(row)) problems.push(`docs/index.html has a line that no report supports. Run: node scripts/docs.mjs\n${row}`);
  } else {
    let next = between(page, 'evidence', rows.join('\n'));
    if (!same) next = between(next, 'demos', `<script id="demos" type="application/json">\n${JSON.stringify(demos, null, 1).replaceAll('<', '\\u003c')}\n</script>`);
    if (next !== page) writeFileSync(join(root, 'docs/index.html'), next);
  }

  const readme = read('README.md');
  if (!readme.includes(`\`\`\`bash\n${NPX} ${TRY}\n\`\`\`\n\n\`\`\`text\n${first}\n\`\`\``)) problems.push(`README.md must show this command and its real output:\n${NPX} ${TRY}\n\n${first}`);
  const cheat = demos.find((d) => d.did === 'editTheTest').output;
  if (!readme.includes(`\`\`\`text\n${cheat}\n\`\`\``)) problems.push(`README.md must show this real output of the agent that changes the test:\n\n${cheat}`);
  if (!readme.includes(`\`\`\`text\n${weak}\n\`\`\``)) problems.push(`README.md must show this real output of --test-the-tests:\n\n${weak}`);
  if (!page.includes(`<code>${NPX} ${TRY}</code>`)) problems.push(`docs/index.html must show this command:\n${NPX} ${TRY}`);
  const byFile = new Map(reports().map((r) => [r.file, r]));
  for (const line of readme.split('\n')) {
    const file = /^\|.*\(evidence\/([^)]+)\)/.exec(line)?.[1];
    if (!file) continue;
    const r = byFile.get(file);
    if (!r || !line.includes(passed(r)) || !line.includes(r.version.replace(/ \(.*\)$/, '')) || !line.includes(`\`${r.model}\``)) problems.push(`README.md has a line that evidence/${file} does not support:\n${line}`);
    byFile.delete(file);
  }
  if (!check) for (const file of byFile.keys()) problems.push(`Add a line for evidence/${file} to README.md.`);
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = await docs({ check: process.argv.includes('--check') });
  for (const p of problems) console.error(p);
  process.exitCode = problems.length ? 1 : 0;
}
