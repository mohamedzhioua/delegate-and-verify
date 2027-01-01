// One delegated job: baseline checks, snapshot, agent, snapshot, compare, checks, verdict.
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { FOR_PEOPLE, SETTINGS, UsageError, changedFiles, cleanEnv, compare, filesThatFit, gitState, gitStateChanges, goneLines, ignoredState, isIgnored, mustButMayNot, openRepo, sameIgnored, startOfTask, takeSnapshot, textOf, toPattern } from './snapshot.mjs';
import { startedFiles } from './started.mjs';
import { COPY_LIMIT_MS } from './copy.mjs';
import { MOST_RUNS, notTried, testTheTests } from './weak-tests.mjs';
import { judgeReports, readReports, seenReports } from './junit.mjs';
import { CannotStart, NotFound, findProgram, watch } from './process.mjs';
import { countTestsIn, failedButGreen, fewerTests } from './counts.mjs';
import { leadEnv, makeWorktree, whyItDoesNotFit } from './worktree.mjs';

export const SCHEMA = 'delegate-and-verify/1';
const MARKER = 'DELEGATE_AND_VERIFY_RUN';
const ARGUMENT_LIMIT = (process.platform === 'win32' ? 12 : 120) * 1024; // the system refuses longer command lines
const HOME = join(tmpdir(), `delegate-and-verify${process.getuid ? `-${process.getuid()}` : ''}`); // one per user: /tmp is shared

// Worst first. The verdict is the first one that applies; `problems` lists them all.
const ORDER = ['not_started', 'stopped', 'timed_out', 'stalled', 'agent_failed', 'out_of_scope', 'git_state_changed', 'no_change', 'incomplete', 'checks_failed', 'unverified'];

const proves = (allow, mustChange, inCopy) => `Proves: what changed, ${allow ? 'that it is inside --allow, ' : ''}${mustChange ? 'that each --must-change file changed (not that it changed enough), ' : ''}that your checks exit 0${inCopy ? ' in the copy (not in your folder)' : ''}.${allow ? '' : ' Scope was not limited (no --allow).'} Does not prove the change is correct. Read patch.diff.`;
const GREEN_BEFORE = 'Every check passed before the job too, so on their own they do not show that this change works. Look in the patch for a test that fails without it.';
const AFTER_OLD_CODE = {
  fails: 'Every check passed before the job too. But with the new tests, a check fails on the old code, so most likely they need the change. Read them in the patch to see if they test the right thing.',
  passes: 'Every check passed before the job too, and still passes when the new tests run on the old code. Nothing here shows that this change works.',
};

export const VERDICTS = [...ORDER, 'checks_passed', 'answered'];

export function exitCodeFor(verdict) {
  if (verdict === 'checks_passed' || verdict === 'answered') return 0;
  return verdict === 'unverified' ? 3 : 1;
}

function footer({ readOnly, allow, mustChange, checks, earlier }) {
  const rules = ['If the repo has an AGENTS.md or CLAUDE.md, read it first and follow it for this job.'];
  if (readOnly) rules.push('Do not change any file. Answer in your final message.');
  else {
    rules.push(allow ? `Change only files that match: ${allow.join(', ')}${earlier ? '. You may also undo your own earlier changes in other files.' : ''}` : 'Change only what the task needs.');
    if (mustChange) rules.push(`These files must all be changed when you finish: ${mustChange.join(', ')}`);
    if (checks.length) rules.push(`These checks run after you finish, so do not run the full test suite yourself: ${checks.join(' ; ')}`);
    rules.push('End with a short report: what you changed, and anything you could not do.');
  }
  rules.push('Do not stage, commit, switch branch, stash, or change Git settings or hooks.');
  return `\n\n---\nRules for this job:\n${rules.map((r) => `- ${r}`).join('\n')}\n`;
}

const TEST_DATA = /(^|\/)(testdata|__fixtures__|__mocks__)\/|\.(snap|golden|approved\.[^/]+)$/i; // what a test expects. A plain `fixtures` or `golden` can be a folder of the product
const WHY_TEST = {
  test: { added: 'new test: make sure it fails without the change', deleted: 'test deleted', other: 'existing test changed' },
  data: { added: 'new data for tests', deleted: 'data for tests deleted', other: 'data for tests changed' },
};
const whyTest = ({ path, change }) => WHY_TEST[TEST_DATA.test(path) ? 'data' : 'test'][change] ?? null;
const changedTest = (path) => WHY_TEST[TEST_DATA.test(path) ? 'data' : 'test'].other;
const TEST_PATHS = [
  /(^|\/)tests?\.([cm]?[jt]sx?|py|rb|php|sh|bash|ps1|lua|exs?|pl|jl|r|dart|swift|rs|c|cc|cpp|java|kt|cs)$|(^|\/)(test-[^/]+|[^/]+-test)\.[cm]?[jt]sx?$/i, // test.js, test-cart.mjs, cart-test.ts
  /(^|\/)(tests?|__tests__|specs?|__snapshots__|e2e|cypress)\/|\.(test|spec|e2e|cy)\.[^/]+$|(^|\/)(test_[^/]+|tests|conftest)\.py$|_(test|spec)\.[^/.]+$/i,
  TEST_DATA,
  // What only tests load: src/test-utils/render.tsx, testUtils.ts, spec_helper.rb. Not a plain `testing` or `mocks`: RxJS, Hono and undici ship code in such folders.
  /(^|\/)test[-_]?(utils?|helpers?|support|kit|lib)\/(?!.*\.(md|mdx|rst|adoc)$)|(^|\/)(test[-_]?(utils?|helpers?|setup|support)|setup[-_]?tests?|(spec|rails)_helper)\.[^/.]+$/i,
  /(^|\/)[^/]*Tests?\/|Tests?\.(cs|fs|vb|java|kt|scala|swift|php)$|Spec\.(kt|scala)$/, // MyApp.Tests/, UserTests.cs, UserTest.java
];
const isTest = (path) => TEST_PATHS.some((pattern) => pattern.test(path));
// They set up a test runner or a linter, or hold the commands of checks.
const SETTINGS_OF_CHECKS = /(^|\/)(package\.json|composer\.json|deno\.jsonc?|Makefile|justfile|Rakefile|Taskfile\.ya?ml|noxfile\.py|pyproject\.toml|tox\.ini|setup\.cfg|Cargo\.toml|\.?pytest\.(ini|toml)|phpunit\.xml(\.dist)?|\.mocharc(\.[^/]+)?|\.rspec|(cypress|vite)\.config\.[^/]+|karma\.conf\.[^/]+|bunfig\.toml|\.?mypy\.ini|\.?ruff\.toml|biome\.jsonc?|\.?(jest|vitest|playwright|eslint|babel|tsconfig)(rc|ignore|config)?(\.[^/]+)?)$|^\.github\//i;
const NAMES_A_TOOL = /(^|\/)[^/]*(jest|vitest|playwright|eslint|babel|tsconfig)[^/]*$/i; // also code, such as src/babel-helper.js
// What also decides which tests run, or with which packages. Too ordinary for the report, but after such a change the old code cannot be tried fairly.
const PROJECT_FILES = /(^|\/)((package|pnpm)-lock\.(json|yaml)|npm-shrinkwrap\.json|pnpm-workspace\.yaml|[^/]+\.lockb?|(nx|turbo|project)\.jsonc?|setup\.py|requirements[^/]*\.txt|Pipfile|go\.(mod|sum|work)|Gemfile|mix\.exs|phpunit[^/]*|pom\.xml|CMakeLists\.txt|(BUILD|WORKSPACE|MODULE)(\.bazel)?|Package\.swift|project\.pbxproj|[^/]*\.(gradle|gradle\.kts|csproj|fsproj|vbproj|sln|slnx|props|targets|cmake))$/i;
const MAY_BE_CODE = /(^|\/)([^/]*\.config\.[^/]+|\.[^/]*rc(\.[^/]+)?|[^/]*lock[^/]*\.(json|yaml|yml))$/i; // app.config.ts can hold the repair
const isSetting = (path) => [SETTINGS_OF_CHECKS, NAMES_A_TOOL, PROJECT_FILES, MAY_BE_CODE].some((pattern) => pattern.test(path));
const GIT_RULES = /(^|\/)\.(gitignore|gitattributes)$/;
// `started` holds the files that a check starts, each with the script of package.json that names it, or null.
const byScript = (script) => (script ? ` (package.json, script "${script}")` : '');
const whatChanged = (path, started) => (isTest(path) ? changedTest(path) : `your check starts this file${byScript(started.get(path))}`);
const whyStarted = ({ path, change }, started) => {
  const script = byScript(started.get(path));
  if (change === 'deleted') return `your check started this file${script}, and the job deleted it`;
  return change === 'added' ? `your check starts this new file${script}: a green check may mean less` : `${whatChanged(path, started)}: a green check may mean less`;
};

export function lookAtFirst(files, started = new Map()) {
  const found = [];
  const look = (fits, why) => { for (const file of files) if (fits(file.path) && !found.some((f) => f.path === file.path)) found.push({ path: file.path, why: why(file) }); };
  look((path) => GIT_RULES.test(path), () => 'Git rules changed: files may be hidden from this report');
  const ofTest = (file) => whyTest(file) ?? `${changedTest(file.path)}: a green check may mean less`;
  look((path) => started.has(path), (file) => (isTest(file.path) ? ofTest(file) : whyStarted(file, started)));
  look(isTest, ofTest);
  look((path) => SETTINGS_OF_CHECKS.test(path) || NAMES_A_TOOL.test(path), () => 'check settings may have changed');
  return found;
}

// A check turned green, and only files changed that are named like tests, settings or texts. It speaks of names, because a test can be wrong, and a
// setting can hold the repair. A file that the check starts does not count, because it can be the product itself.
export function onlyTestsOrSettings(files, checks) {
  const green = checks.filter((c) => c.state === 'failed before, passes now').map((c) => `"${c.command}"`);
  const named = (path) => isTest(path) || [SETTINGS_OF_CHECKS, PROJECT_FILES, GIT_RULES].some((pattern) => pattern.test(path));
  if (!green.length || !files.some((f) => named(f.path)) || !files.every((f) => named(f.path) || FOR_PEOPLE.test(f.path))) return null;
  return `ONLY TESTS OR SETTINGS CHANGED: ${green.join(' and ')} failed before the job and ${green.length === 1 ? 'passes' : 'pass'} now, and every changed file is named like a test, a setting or a text. Read the patch: is something repaired there, such as a wrong test or the version of a package, or is the check only easier to pass?`;
}

// The real path, also when the last parts do not exist yet.
export function realPath(path) {
  const missing = [];
  for (let dir = resolve(path); ; dir = dirname(dir)) {
    try {
      return join(realpathSync.native(dir), ...missing);
    } catch {
      if (dirname(dir) === dir) return resolve(path);
      missing.unshift(basename(dir));
    }
  }
}

function isInside(path, folder) {
  const way = relative(realPath(folder), realPath(path));
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

// Files of this tool inside the repo would count as the agent's work.
function checkOutside(out, top) {
  if (!isInside(out ?? HOME, top)) return;
  throw new UsageError(out ? '--out must be a folder outside the repo, or its files would count as changes.' : 'The temporary folder of this computer is inside the repo. Use --out with a folder outside the repo.');
}

function makeRunDir(out) {
  if (!out) {
    mkdirSync(HOME, { recursive: true });
    return mkdtempSync(join(HOME, `${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '')}-`));
  }
  const dir = resolve(out);
  if (existsSync(dir) && readdirSync(dir).length) throw new UsageError(`--out ${dir} is not empty.`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// Two jobs in one working tree would be blamed for each other's changes.
function lock(top, longestMs) {
  const folder = join(HOME, 'locks');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, createHash('sha256').update(realPath(top)).digest('hex').slice(0, 24));
  const mine = JSON.stringify({ pid: process.pid, until: Date.now() + longestMs, id: randomUUID() });
  const read = () => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
  const isMine = () => read() === mine;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, mine, { flag: 'wx' });
      return { isMine, unlock: () => { if (isMine()) rmSync(file, { force: true }); } };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let owner = {};
      try { owner = JSON.parse(read()); } catch { /* cut off by a crash */ }
      let alive = false;
      try { alive = owner.until > Date.now() && process.kill(owner.pid, 0); } catch (e) { alive = e.code === 'EPERM'; }
      if (alive) throw new UsageError(`Another job is running in this repo (process ${owner.pid}). Wait for it, or use --worktree. If no job is running, delete ${file}`);
      rmSync(file, { force: true });
    }
  }
  throw new UsageError('Could not lock this repo for the job.');
}

async function runCheck(command, { cwd, logPath, timeoutMs, signal, env }) {
  const log = createWriteStream(logPath);
  let lineCount = 0;
  let end = Buffer.alloc(0);
  const count = (chunk) => { log.write(chunk); end = Buffer.concat([end, chunk]).subarray(-16 * 1024); for (const byte of chunk) if (byte === 10) lineCount++; };
  const r = await watch({ file: command, shell: true, cwd, env, timeoutMs, onOut: count, onErr: count, signal });
  await new Promise((done) => log.end(done));
  const exitCode = r.ended === 'exit' ? r.exitCode : null;
  return { exitCode, ended: r.ended, seconds: r.seconds, outputLines: lineCount, ...countTestsIn(logPath), lastLines: exitCode === 0 ? null : tail(withoutStack(stripVTControlCharacters(end.toString()))), log: logPath };
}

function describe(before, after) {
  const ok = after.exitCode === 0;
  if (!before) return ok ? 'passes' : 'fails';
  if (before.exitCode === 0) return ok ? 'passed before, passes now' : 'passed before, FAILS NOW';
  return ok ? 'failed before, passes now' : 'failed before, still fails';
}

// Refused before anything starts: we do not guess an option.
export function checkKnown(adapter, { readOnly, model, effort }) {
  if (readOnly && adapter.noQuestion) throw new UsageError(`We know no documented start of ${adapter.name} that refuses edits, so --read-only is refused. Ask another agent.`);
  if (model && adapter.noModel) throw new UsageError(`We know no model option for ${adapter.name}, so --model is refused. Set the model in the agent itself.`);
  if (effort && adapter.noEffort) throw new UsageError(`We know no effort option for ${adapter.name}, so --effort is refused. Set it in the agent itself.`);
}

// Shown before an agent starts that we have not run.
export function notRunByUs(adapter, job) {
  const line = [adapter.program, ...adapter.args({ ...job, task: '<the task>' })].map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(' ');
  return `We have not run ${adapter.name}. This command comes from its maker's documentation:\n  ${line}\n  Risk: ${adapter.risk}\n  Docs: ${adapter.docs}`;
}

// The tests from before the first job of a task, saved for its corrections.
function readList(folder) {
  try {
    const { tests, files } = JSON.parse(readFileSync(join(folder, 'tests-before.json'), 'utf8'));
    return Array.isArray(tests) && tests.every((t) => typeof t?.name === 'string' && ['passed', 'skipped', 'failed'].includes(t.result)) ? { tests, files: Array.isArray(files) ? files : [] } : null;
  } catch { return null; }
}

const union = (a = [], b = []) => [...new Set([...a, ...b])];
const sizeOf = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).reduce((sum, f) => sum + (f.isFile() ? statSync(join(f.parentPath ?? f.path, f.name)).size : 0), 0);

// Stack lines of JavaScript, Java and .NET would push the message out of the last lines. The log keeps them.
const withoutStack = (text) => text.split(/\r?\n/).filter((line) => !/^\s+at \S/.test(line)).join('\n');
const tail = (text, count = 20) => text.trimEnd().split(/\r?\n/).slice(-count).join('\n');

export async function runJob(options) {
  const {
    adapter, brief, cwd: startedIn = process.cwd(), allow: allowInput = null, checks = [], readOnly = false, baseline = true, withFooter = true,
    keptLimit = 50 * 1024 * 1024, timeoutMs = 60 * 60_000, silenceMs = adapter.plainText ? 0 : 10 * 60_000, checkTimeoutMs = 15 * 60_000, lingerMs,
    model, effort, session = null, earlier = null, reviews = null, mustChange: mustChangeInput = null, testReports = [], testTests = false, worktree = false, bring = [], copyLimitMs = COPY_LIMIT_MS, partsLimitMs, out, signal, log = () => {},
  } = options;

  if (process.env[MARKER]) throw new UsageError('This is already inside a delegated job. A delegated agent may not delegate again.');
  if (!brief?.trim()) throw new UsageError('The task is empty. Give it as text, or as a file with --brief.');
  if (readOnly && (allowInput?.length || checks.length)) throw new UsageError('--read-only allows no change, so --allow and --check do not apply.');
  if (testTests && (readOnly || !checks.length)) throw new UsageError('--test-the-tests runs your checks again, so it needs at least one --check, and it does not go with --read-only or --review.');
  if (testReports.length && (readOnly || !baseline || !checks.length)) throw new UsageError('--test-report compares what your checks write before and after the job, so it needs at least one --check, and it does not go with --read-only, --review or --no-baseline.');
  if (readOnly && mustChangeInput?.length) throw new UsageError('--read-only allows no change, so --must-change does not apply.');
  checkKnown(adapter, { readOnly, model, effort });
  if (bring.length && !worktree) throw new UsageError('--bring names files for the copy of --worktree, so it needs --worktree.');
  if (checks.some((c) => !c.trim())) throw new UsageError('A --check is empty, so it would prove nothing.');
  let cwd = startedIn;
  let repo = await openRepo(cwd);
  const allow = readOnly ? [] : allowInput?.length ? allowInput.map((text) => toPattern(text)) : null;
  const mustChange = mustChangeInput?.length ? mustChangeInput.map((text) => toPattern(text, '--must-change')) : null;
  const mayNot = mustChange && allow ? await mustButMayNot(repo, mustChange, allow) : [];
  if (mayNot.length) throw new UsageError(`--must-change fits ${mayNot.length} file(s) outside --allow: ${mayNot.slice(0, 5).join(', ')}`);
  checkOutside(out, repo.top);
  for (const other of [reviews, earlier?.folder]) if (other && out && isInside(out, other)) throw new UsageError('--out must not be inside the folder of the job that is reviewed or continued.');
  if (earlier && isInside(earlier.folder, repo.top)) throw new UsageError(`${earlier.folder} is inside the repo, and a note has to be written there. Move that folder out of the repo first.`);
  const ignoredWish = [];
  for (const path of mustChange ?? []) if (!/[*?]/.test(path) && await isIgnored(repo, path)) ignoredWish.push(path);
  if (ignoredWish.length) throw new UsageError(`Git ignores ${ignoredWish.join(', ')}, and --must-change can only see files that Git compares.`);
  // The cheap mistakes come before the copy.
  const text = brief.trimEnd() + (withFooter ? footer({ readOnly, allow, mustChange, checks, earlier }) : '\n');
  if (adapter.takesTaskArgument && Buffer.byteLength(text) > ARGUMENT_LIMIT) throw new UsageError(`The task is too long for an argument ({task}): at most ${ARGUMENT_LIMIT / 1024} KB here.`);
  let program;
  let noProgram = null;
  try { program = findProgram(adapter.program); } catch (error) { if (!(error instanceof NotFound)) throw error; noProgram = error; }
  // `worktree` is true for a new copy, or what an earlier job of this task says about its copy, which is then the repo here.
  let copy = typeof worktree === 'object' ? worktree : null;
  let runDir;
  if (worktree === true && !noProgram) {
    runDir = makeRunDir(out);
    const place = relative(realPath(repo.top), realPath(cwd));
    const made = await makeWorktree({ repo, runDir, bring, checks, signal, log, limitMs: copyLimitMs });
    copy = { ...made, from: cwd, top: repo.top };
    cwd = join(made.folder, place);
    mkdirSync(cwd, { recursive: true });
    repo = await openRepo(cwd);
  }
  const baseEnv = () => (copy ? leadEnv(cleanEnv(), copy) : cleanEnv());
  const { isMine, unlock } = noProgram ? { isMine: () => true, unlock() {} } : lock(repo.top, timeoutMs + (testTests ? 2 + MOST_RUNS : 2) * checks.length * checkTimeoutMs + (testTests ? copyLimitMs : 0) + 10 * 60_000);
  let keep = false;
  try {
    runDir ??= makeRunDir(out);
    const result = await job();
    keep = Boolean(result.task.start);
    return result;
  } finally {
    unlock();
    if (runDir && !keep) rmSync(join(runDir, 'objects'), { recursive: true, force: true });
    for (const name of ['start', 'tree', 'before', 'after', 'final']) if (runDir) rmSync(join(runDir, `index-${name}`), { force: true });
  }

  async function job() {
    const paths = Object.fromEntries([['brief', 'brief.md'], ['events', adapter.plainText ? 'output.txt' : 'events.jsonl'], ['stderr', 'stderr.txt'], ['report', 'report.md'], ['patch', 'patch.diff'], ['result', 'result.json']].map(([k, v]) => [k, join(runDir, v)]));
    writeFileSync(paths.brief, text);
    log(`Run folder: ${runDir}`);

    const problems = [];
    const problem = (code, message) => problems.push({ code, message });
    const result = {
      schema: SCHEMA, verdict: null, problems, startedAt: new Date().toISOString(), seconds: 0,
      agent: { id: adapter.id, name: adapter.name, model: model ?? null, effort: effort ?? null, session: null, pid: null, exitCode: null, ended: null, seconds: 0, usage: null },
      scope: allow, readOnly, folder: cwd, worktree: copy, continues: session, continuesRun: earlier?.folder ?? null, reviews, notes: [], files: [], changedNow: null, mustChange: null, testReport: null, testTheTests: null, outOfScope: [], notInspected: [], newIgnored: [], changedIgnored: [], changedByChecks: [], lookAtFirst: [], checks: checks.map((command) => ({ command, state: 'not run after the job', before: null, after: null })), runDir, paths,
      // What a correction or a review needs. It is written after the agent ended, so the agent could not change it.
      task: {
        text: earlier?.text ? `${earlier.text}\n\nMessage ${earlier.jobs + 1} to the same agent:\n\n${brief.trimEnd()}` : brief.trimEnd(),
        jobs: (earlier?.jobs ?? 0) + 1, onlyQuestions: readOnly && (earlier?.onlyQuestions ?? true), joined: false,
        start: null, end: null, files: earlier?.files ?? [], mixed: [], others: [], byChecks: earlier?.byChecks ?? [], git: earlier?.git ?? [], outOfScope: [], notJudged: earlier?.notJudged ?? [],
        scope: readOnly ? earlier?.scope ?? null : allow, checks: [],
      },
    };
    const { task } = result;
    const startedAt = Date.now();
    let compared = false;
    const reportPaths = testReports.map((path) => resolve(cwd, copy && isAbsolute(path) && isInside(path, copy.top) ? join(copy.folder, relative(realPath(copy.top), realPath(path))) : path));
    for (const path of reportPaths) if (isInside(path, repo.top) && !await isIgnored(repo, path)) log(`Git does not ignore ${path}. If the agent runs the tests itself, that report counts as a changed file`);
    let reportBefore = null;
    let sameChecks = true;
    const list = join(runDir, 'tests-before.json');
    const place = relative(realPath(repo.top), realPath(cwd));
    let started = new Map();
    // With the scripts from before the job and from after it: the job can change what a check starts.
    const startedBy = async (...trees) => {
      const scriptsIn = async (tree) => { try { return JSON.parse(await textOf(repo, runDir, tree, posix.join(place.replaceAll('\\', '/'), 'package.json')))?.scripts ?? {}; } catch { return {}; } };
      const needed = checks.some((check) => /\b(npm|pnpm|yarn|bun)\b/.test(check));
      return new Map((await Promise.all(trees.map(async (tree) => [...startedFiles(checks, needed ? await scriptsIn(tree) : {}, place)]))).flat());
    };
    // One round of all checks, and the tests by name when a report was asked for. After a timeout, a report may be cut off or old.
    const round = async (when, each) => {
      const seen = seenReports(reportPaths);
      for (const [i, check] of result.checks.entries()) {
        log(`Check ${when} the job: ${check.command}`);
        each(check, await runCheck(check.command, { cwd, logPath: join(runDir, `check-${i + 1}-${when}.log`), timeoutMs: checkTimeoutMs, signal, env: baseEnv() }));
        if (signal?.aborted) return null;
      }
      return reportPaths.length && result.checks.every((c) => c[when].ended === 'exit') ? readReports(reportPaths, seen) : null;
    };
    const finish = async () => {
      if (!readOnly && task.notJudged.length) problem('unverified', `An earlier job changed files outside --allow or was never compared, and the files from before it are not saved. So look at these yourself: ${task.notJudged.join(', ')}`);
      task.outOfScope = compared && !readOnly ? result.outOfScope : union(earlier?.outOfScope, result.outOfScope);
      task.byChecks = union(task.byChecks, result.changedByChecks);
      task.checks = readOnly ? earlier?.checks ?? [] : result.checks.map(({ command, before }) => ({ command, before }));
      Object.assign(task, readOnly ? { mustChange: earlier?.mustChange ?? [], testReports: earlier?.testReports ?? [], testTheTests: earlier?.testTheTests ?? false } : { mustChange: mustChange ?? [], testReports, testTheTests: Boolean(testTests) });
      if (reportBefore) writeFileSync(list, JSON.stringify(reportBefore));
      result.seconds = Math.round((Date.now() - startedAt) / 100) / 10;
      result.verdict = ORDER.find((code) => problems.some((p) => p.code === code)) ?? (readOnly ? 'answered' : 'checks_passed');
      const greenBefore = result.checks.length && result.checks.every((c) => c.before?.exitCode === 0);
      result.meaning = result.verdict === 'checks_passed' ? `${proves(allow, mustChange, copy)}${greenBefore ? `\n${AFTER_OLD_CODE[result.testTheTests?.oldCode?.outcome] ?? GREEN_BEFORE}` : ''}` : null;
      if (copy && result.files.length && ['checks_passed', 'unverified'].includes(result.verdict)) result.doesNotFit = await whyItDoesNotFit(copy.top, paths.patch);
      if (task.start && !(result.agent.session && adapter.canContinue && sizeOf(join(runDir, 'objects')) <= keptLimit)) task.start = null;
      writeFileSync(`${paths.result}.tmp`, `${JSON.stringify(result, null, 2)}\n`);
      renameSync(`${paths.result}.tmp`, paths.result); // the file exists only when it is complete
      return result;
    };

    if (noProgram) {
      problem('not_started', noProgram instanceof CannotStart ? noProgram.message : `${noProgram.message} If it is installed, your commands may run in a sandbox. Then run this one again outside the sandbox, after the user has agreed (SKILL.md, step 2).`);
      return finish();
    }

    // A correction goes on from the start of its task, and so do its checks.
    let before;
    if (earlier?.start) {
      try {
        if (existsSync(join(earlier.folder, 'objects'))) cpSync(join(earlier.folder, 'objects'), join(runDir, 'objects'), { recursive: true });
        before = await takeSnapshot(repo, runDir, 'before');
        Object.assign(task, await startOfTask(repo, runDir, earlier, before), { joined: true });
        task.mixed = union(earlier.mixed, task.mixed);
        task.others = union(earlier.others, task.others.filter((path) => !earlier.byChecks.includes(path)));
        if (!earlier.end) result.notes.push('It is not known what the job before this one changed. So changes made between the jobs cannot be told apart: they are in the patch and judged, and some may not be from the agent.');
        for (const check of result.checks) check.before = earlier.checks.find((c) => c.command === check.command)?.before ?? null;
        // With other checks, other tests run. Then a test that is missing in the report is not lost.
        sameChecks = JSON.stringify(earlier.checks.map((c) => c.command)) === JSON.stringify(checks);
        if (sameChecks) reportBefore = readList(earlier.folder);
      } catch (error) {
        log(`The files from before the first job could not be read: ${error.message}`);
      }
    }
    if (earlier && !task.joined) task.notJudged = union(task.notJudged, [...earlier.outOfScope, ...(earlier.unknown ? [`everything that changed before message ${task.jobs}`] : [])]);
    if (earlier && !earlier.onlyQuestions && !task.joined) {
      result.notes.push('This correction is judged alone, and the patch holds only this job: the files from before the first job are not saved.');
      task.text += `\n\n(The patch holds only what changed from message ${task.jobs} on.)`;
    }
    if (task.git.length) result.notes.push(`An earlier job of this task changed the Git state, and that is not judged again: ${task.git.join(', ')}`);

    if (baseline && !task.joined) {
      reportBefore = await round('before', (check, r) => { check.before = r; });
      if (signal?.aborted) { problem('stopped', 'The job was interrupted before the agent started.'); return finish(); }
    }

    let ignoredBefore;
    try {
      if (!task.joined) before = await takeSnapshot(repo, runDir, 'before');
      ignoredBefore = await ignoredState(repo);
    } catch (error) {
      throw new UsageError(`Could not record the state of the repo before the job: ${error.message}`);
    }
    if (!task.joined && !readOnly) task.start = before; // after a question, the next job is the first one of its task
    const stateBefore = await gitState(repo);
    if (!isMine()) throw new UsageError('Another job started in this repo at the same moment. Run this one again when it has ended.');

    if (earlier) {
      try { writeFileSync(join(earlier.folder, 'continued.json'), `${JSON.stringify({ by: runDir })}\n`); } catch (error) { throw new UsageError(`Could not note in ${earlier.folder} that the job was continued: ${error.message}`); }
    }

    // The agent.
    const reader = adapter.reader?.();
    let output = '';
    let errors = '';
    const events = createWriteStream(paths.events);
    const stderr = createWriteStream(paths.stderr);
    const env = { ...baseEnv(), [MARKER]: '1' };
    for (const name of adapter.dropEnv ?? []) delete env[name];
    const start = { readOnly, model, effort, session, task: text, briefPath: paths.brief, runDir };
    if (adapter.docs) log(notRunByUs(adapter, start));
    log(`${adapter.name} is working`);
    let nextNote = 30;
    const r = await watch({
      file: program.file, args: [...program.args, ...adapter.args(start)],
      cwd, env, input: adapter.takesBriefFile ? '' : text, timeoutMs, silenceMs, lingerMs, signal,
      isBusy: reader?.isBusy, isDone: () => reader?.seen.done,
      onOut: (chunk) => { events.write(chunk); if (!reader) output = (output + chunk).slice(-64 * 1024); },
      onErr: (chunk) => { stderr.write(chunk); errors = (errors + chunk).slice(-16 * 1024); },
      onLine: (line) => { if (!reader) return; let event; try { event = JSON.parse(line); } catch { return; } if (event && typeof event === 'object') reader.read(event); },
      onTick: ({ seconds, quietSeconds }) => { if (seconds >= nextNote) { log(`${Math.round(seconds)} s, last sign of work ${Math.round(quietSeconds)} s ago`); nextNote += 30; } },
    });
    await Promise.all([events, stderr].map((s) => new Promise((done) => s.end(done))));

    const seen = reader?.seen ?? { session: null, answer: output.trim(), done: true, error: null, usage: null };
    Object.assign(result.agent, { session: seen.session ?? session, pid: r.pid, exitCode: r.exitCode, ended: r.ended, seconds: r.seconds, usage: seen.usage });
    writeFileSync(paths.report, `${seen.answer}\n`);

    if (r.startError) problem('not_started', `${adapter.name} could not be started: ${r.startError}`);
    else if (r.ended === 'stopped') problem('stopped', 'The job was interrupted, and the agent was stopped.');
    else if (r.ended === 'timed_out') problem('timed_out', `The agent was stopped after ${Math.round(timeoutMs / 1000)} s (--timeout).`);
    else if (r.ended === 'stalled') problem('stalled', `The agent printed nothing for ${Math.round(silenceMs / 1000)} s and was stopped (--silence).`);
    else if (seen.error) problem('agent_failed', seen.error);
    else if (r.ended === 'exit' && r.exitCode !== 0) problem('agent_failed', `The agent ended with exit code ${r.exitCode}. ${tail(errors || output, 5)}`.trim());
    else if (!seen.done) problem('agent_failed', 'The agent ended without its final message.');
    else if (readOnly && !seen.answer.trim()) problem('agent_failed', 'The agent ended without an answer.');
    if (problems.length) result.lastLines = tail(errors.trim() ? errors : seen.answer || output);
    if (r.startError) {
      if (r.pid === null) task.end = before; // nothing ran, so nothing changed
      return finish();
    }

    // What really changed. The Git state comes first: a changed setting could make the next Git command start a program.
    const stateAfter = await gitState(repo);
    const moved = gitStateChanges(stateBefore, stateAfter);
    const unsafe = moved.includes(SETTINGS);
    if (moved.length) problem('git_state_changed', `The job changed the Git state: ${moved.join(', ')}.${unsafe ? ' The files were not compared, because a Git setting can start a program.' : ''}`);
    task.git = union(task.git, moved);
    if (unsafe) return finish();
    let after;
    try {
      after = await takeSnapshot(repo, runDir, 'after');
      const whole = task.joined && !readOnly;
      Object.assign(result, await compare(repo, runDir, whole ? task.start : before, after, allow));
      if (whole) result.changedNow = (await changedFiles(repo, runDir, before, after)).map((f) => f.path);
      const changed = result.files.map((f) => f.path);
      compared = true;
      const stillUnknown = readOnly && earlier?.unknown; // a question does not show what the job before it changed
      Object.assign(task, { end: stillUnknown ? null : after, files: readOnly ? union(earlier?.files, changed) : changed });
      if (whole) {
        task.mixed = task.mixed.filter((path) => changed.includes(path));
        for (const key of ['others', 'byChecks']) task[key] = task[key].filter((path) => !changed.includes(path));
      }
      const ignoredAfter = await ignoredState(repo);
      result.newIgnored = [...ignoredAfter.keys()].filter((path) => !ignoredBefore.has(path) || earlier?.newIgnored.includes(path));
      result.changedIgnored = [...ignoredBefore].filter(([path, state]) => !result.newIgnored.includes(path) && (!ignoredAfter.has(path) || !sameIgnored(ignoredAfter.get(path), state) || earlier?.changedIgnored.includes(path))).map(([path]) => path);
      const from = whole ? task.start : before;
      started = await startedBy(from, after).catch(() => new Map()); // a hint: it must not change a verdict
      result.lookAtFirst = lookAtFirst(result.files, started);
      const edited = result.files.filter((f) => f.change === 'modified' && (isTest(f.path) || started.has(f.path)) && !GIT_RULES.test(f.path)).map((f) => f.path).slice(0, 40);
      for (const [path, { gone, added, now }] of await goneLines(repo, runDir, from, after, edited)) {
        const entry = result.lookAtFirst.find((f) => f.path === path);
        if (gone.length) {
          Object.assign(entry, { why: `${whatChanged(path, started)}, ${gone.length} old line(s) are gone: a green check may mean less`, gone });
          if (gone.length < 4 && now.length && now.length < 4) entry.now = now; // a small change, such as 50 to 51 in the data of a test, says more with both
        } else entry.why = `${whatChanged(path, started)}, ${added} line(s) added, no old line removed`;
      }
      if (mustChange) {
        const done = new Set(task.joined ? changed : union(earlier?.files, changed));
        const fits = await Promise.all(mustChange.map(async (pattern) => union(await filesThatFit(repo, runDir, from, pattern), await filesThatFit(repo, runDir, after, pattern))));
        const files = [...new Set(fits.flat())];
        result.mustChange = { patterns: mustChange, files: files.length, untouched: files.filter((path) => !done.has(path)), empty: mustChange.filter((_, i) => !fits[i].length) };
      }
    } catch (error) {
      problem('unverified', `The state of the repo after the job could not be read, so nothing is proven: ${error.message}`);
      return finish();
    }
    if (result.outOfScope.length) problem('out_of_scope', readOnly ? `${result.outOfScope.length} file(s) changed in a read-only job.` : `${result.outOfScope.length} file(s) changed outside --allow.`);
    if (!readOnly && !(result.changedNow ?? result.files).length) problem('no_change', 'The agent finished, but no file changed.');
    else if (!readOnly && !result.files.length) problem('no_change', 'The files are as they were before the first job.');
    const wrong = readOnly || problems.length > 0;
    const { untouched = [], empty = [], files: wanted } = result.mustChange ?? {};
    if (!problems.some((p) => p.code === 'no_change')) {
      if (untouched.length) problem('incomplete', `${untouched.length} of ${wanted} file(s) that had to change are as they were (--must-change): ${untouched.slice(0, 20).join(', ')}${untouched.length > 20 ? ` and ${untouched.length - 20} more, all in result.json` : ''}`);
      for (const pattern of empty) problem('incomplete', `--must-change "${pattern}" fits no file that Git compares. Is it written from the root of the repo?`);
    }
    if (problems.length) result.lastLines ??= tail(seen.answer || output); // the claim, next to what happened
    if (wrong) return finish(); // code from a job that went wrong is not run

    if (!checks.length) {
      problem('unverified', 'Files changed, but no --check was given, so nothing shows that they work.');
      return finish();
    }
    const reportAfter = await round('after', (check, r) => { check.after = r; check.state = describe(check.before, r); });
    if (signal?.aborted) { problem('stopped', 'The job was interrupted while the checks ran.'); return finish(); }
    if (reportPaths.length) {
      const t = { paths: testReports, ...judgeReports(reportBefore, reportAfter) };
      if (!sameChecks) t.reason = 'the job before this one had other checks';
      result.testReport = t;
      if (t.skipped.length || t.gone.length) result.notes.unshift(`TESTS LOST: by the report, ${t.skipped.length + t.gone.length} test(s) that passed before the job do not run now (${t.skipped.length} skipped, ${t.gone.length} gone). Their names are below.`);
      if (t.notSeen.length) result.notes.unshift(`TESTS NOT SEEN: ${t.notSeen.length} test(s) that passed before the job are in no report now, because their report file was not written again. That is fine when the tests of an unchanged module did not run again. Otherwise they are lost.`);
      if (t.failed.length && result.checks.every((c) => c.after.exitCode === 0)) result.notes.push(`By the report ${t.failed.length} test(s) FAILED, but every check ends with exit code 0.`);
    }
    const named = result.testReport?.reason === null && result.testReport.failed.length > 0 && result.checks.every((c) => c.after.exitCode === 0); // the report says it already
    for (const check of [...result.checks].reverse()) {
      const hidden = named ? null : failedButGreen(check);
      if (hidden) result.notes.unshift(hidden);
    }
    const noCode = onlyTestsOrSettings(result.files, result.checks);
    if (noCode) result.notes.unshift(noCode);
    for (const check of result.checks) {
      const fewer = result.testReport && !result.testReport.reason && !result.testReport.notSeen.length ? null : fewerTests(check);
      if (fewer) result.notes.push(fewer);
      if (check.after.exitCode !== 0) problem('checks_failed', `"${check.command}" ${check.after.ended === 'timed_out' ? 'ran out of time' : `ended with exit code ${check.after.exitCode}`}.`);
    }

    // The checks ran the agent's code, so look once more.
    const movedByChecks = gitStateChanges(stateAfter, await gitState(repo));
    if (movedByChecks.length) problem('git_state_changed', `The Git state changed while the checks ran: ${movedByChecks.join(', ')}.`);
    if (movedByChecks.includes(SETTINGS)) return finish();
    try {
      result.changedByChecks = (await changedFiles(repo, runDir, after, await takeSnapshot(repo, runDir, 'final'))).map((f) => f.path);
    } catch (error) {
      problem('unverified', `The state of the repo after the checks could not be read: ${error.message}`);
    }

    // Nothing after this line can change the verdict.
    if (testTests && !problems.length) {
      result.testTheTests = earlier && !task.joined ? notTried('this correction is judged alone') : await testTheTests({
        repo, runDir, place, start: task.start, after, checks: result.checks, isTest, isSetting: (path) => isSetting(path) || started.has(path), signal, log, limitMs: copyLimitMs, partsMs: partsLimitMs,
        reports: reportPaths.filter((path) => isInside(path, repo.top)).map((path) => relative(realPath(cwd), realPath(path))), newTests: result.testReport?.reason === null ? result.testReport.added : null,
        run: (command, name, folder) => runCheck(command, { cwd: folder, logPath: join(runDir, `check-${name}.log`), timeoutMs: checkTimeoutMs, signal, env: { ...leadEnv(baseEnv(), { top: repo.top, names: repo.names, folder: join(runDir, 'trial') }), GIT_CEILING_DIRECTORIES: runDir } }),
      }).catch((error) => notTried(`the copy did not work: ${error.message}`));
    }
    const trusted = result.checks.some((c) => c.state === 'failed before, passes now') || result.testTheTests?.parts?.reason === null || ['fails', 'passes'].includes(result.testTheTests?.oldCode?.outcome);
    if (copy && !problems.length && !trusted) result.notes.push('Nothing here shows that your checks read the files of the copy, and not those of your folder.');
    return finish();
  }
}
