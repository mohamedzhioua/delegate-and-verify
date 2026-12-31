// One delegated job: baseline checks, snapshot, agent, snapshot, compare, checks, verdict.
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { UsageError, cleanEnv, compare, gitState, gitStateChanges, openRepo, takeSnapshot, toPattern } from './snapshot.mjs';
import { NotFound, findProgram, watch } from './process.mjs';

export const SCHEMA = 'delegate-and-verify/1';
const MARKER = 'DELEGATE_AND_VERIFY_RUN';
const HOME = join(tmpdir(), `delegate-and-verify${process.getuid ? `-${process.getuid()}` : ''}`); // one per user: /tmp is shared

// Worst first. The verdict is the first one that applies; `problems` lists them all.
const ORDER = ['not_started', 'stopped', 'timed_out', 'stalled', 'agent_failed', 'out_of_scope', 'git_state_changed', 'no_change', 'checks_failed', 'unverified'];

export const PROVES = 'Proves: what changed, that it is inside --allow, that your checks exit 0. Does not prove the change is correct. Read patch.diff.';
const PROVES_NO_SCOPE = 'Proves: what changed, that your checks exit 0. Scope was not limited (no --allow). Does not prove the change is correct. Read patch.diff.';

export function exitCodeFor(verdict) {
  if (verdict === 'checks_passed' || verdict === 'answered') return 0;
  return verdict === 'unverified' ? 3 : 1;
}

function footer({ readOnly, allow, checks }) {
  const rules = ['If the repo has an AGENTS.md or CLAUDE.md, read it first and follow it for this job.'];
  if (readOnly) rules.push('Do not change any file. Answer in your final message.');
  else {
    rules.push(allow ? `Change only files that match: ${allow.join(', ')}` : 'Change only what the task needs.');
    if (checks.length) rules.push(`These checks run after you finish, so do not run the full test suite yourself: ${checks.join(' ; ')}`);
    rules.push('End with a short report: what you changed, and anything you could not do.');
  }
  rules.push('Do not commit, switch branch, stash, or change Git settings or hooks.');
  return `\n\n---\nRules for this job:\n${rules.map((r) => `- ${r}`).join('\n')}\n`;
}

const LOOK_AT_FIRST = [
  [/(^|\/)\.(gitignore|gitattributes)$/, 'Git rules changed: files may be hidden from this report'],
  [/(^|\/)(tests?|__tests__|specs?|__snapshots__)\/|\.(test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py|rb|exs)$|(^|\/)conftest\.py$/i, 'test file changed: a green check may mean less'],
  [/(^|\/)(package\.json|Makefile|justfile|pyproject\.toml|tox\.ini|setup\.cfg|Cargo\.toml|[^/]*(jest|vitest|playwright|eslint|babel|tsconfig)[^/]*)$|^\.github\//i, 'check settings may have changed'],
];

export function lookAtFirst(files) {
  const found = [];
  for (const [pattern, why] of LOOK_AT_FIRST) {
    for (const { path } of files) if (pattern.test(path) && !found.some((f) => f.path === path)) found.push({ path, why });
  }
  return found;
}

function makeRunDir(out, top) {
  if (!out) {
    mkdirSync(HOME, { recursive: true });
    return mkdtempSync(join(HOME, `${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '')}-`));
  }
  const dir = resolve(out);
  const inside = relative(top, dir);
  if (!inside.startsWith('..') && !isAbsolute(inside)) throw new UsageError('--out must be a folder outside the repo, or its files would count as changes.');
  if (existsSync(dir) && readdirSync(dir).length) throw new UsageError(`--out ${dir} is not empty.`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// Two jobs in one working tree would be blamed for each other's changes.
function lock(top) {
  const folder = join(HOME, 'locks');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, createHash('sha256').update(realpathSync(top)).digest('hex').slice(0, 24));
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' });
      return () => rmSync(file, { force: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = Number(readFileSync(file, 'utf8'));
      let alive = false;
      try { alive = owner > 0 && process.kill(owner, 0); } catch (e) { alive = e.code === 'EPERM'; }
      if (alive) throw new UsageError(`Another job is running in this repo (process ${owner}). Wait for it, or use a separate worktree.`);
      rmSync(file, { force: true });
    }
  }
  throw new UsageError('Could not lock this repo for the job.');
}

async function runCheck(command, { cwd, logPath, timeoutMs, signal }) {
  const log = createWriteStream(logPath);
  let lineCount = 0;
  const count = (chunk) => { log.write(chunk); for (const byte of chunk) if (byte === 10) lineCount++; };
  const r = await watch({ file: command, shell: true, cwd, env: cleanEnv(), timeoutMs, onOut: count, onErr: count, signal });
  await new Promise((done) => log.end(done));
  return { exitCode: r.ended === 'exit' ? r.exitCode : null, ended: r.ended, seconds: r.seconds, outputLines: lineCount, log: logPath };
}

function describe(before, after) {
  const ok = after.exitCode === 0;
  if (!before) return ok ? 'passes' : 'fails';
  if (before.exitCode === 0) return ok ? 'passed before, passes now' : 'passed before, FAILS NOW';
  return ok ? 'failed before, passes now' : 'failed before, still fails';
}

const tail = (text, count = 20) => text.trimEnd().split(/\r?\n/).slice(-count).join('\n');

export async function runJob(options) {
  const {
    adapter, brief, cwd = process.cwd(), allow: allowInput = null, checks = [], readOnly = false, baseline = true, withFooter = true,
    timeoutMs = 60 * 60_000, silenceMs = adapter.plainText ? 0 : 10 * 60_000, checkTimeoutMs = 15 * 60_000, lingerMs,
    model, effort, out, signal, log = () => {},
  } = options;

  if (process.env[MARKER]) throw new UsageError('This is already inside a delegated job. A delegated agent may not delegate again.');
  if (!brief?.trim()) throw new UsageError('The task is empty. Give it as text, or as a file with --brief.');
  if (readOnly && (allowInput?.length || checks.length)) throw new UsageError('--read-only allows no change, so --allow and --check do not apply.');
  const repo = await openRepo(cwd);
  const allow = readOnly ? [] : allowInput?.length ? allowInput.map(toPattern) : null;
  const unlock = lock(repo.top);
  let runDir;
  try {
    runDir = makeRunDir(out, repo.top);
    return await job();
  } finally {
    unlock();
    if (runDir) rmSync(join(runDir, 'objects'), { recursive: true, force: true });
    for (const name of ['before', 'after']) if (runDir) rmSync(join(runDir, `index-${name}`), { force: true });
  }

  async function job() {
    const paths = Object.fromEntries([['brief', 'brief.md'], ['events', adapter.plainText ? 'output.txt' : 'events.jsonl'], ['stderr', 'stderr.txt'], ['report', 'report.md'], ['patch', 'patch.diff'], ['result', 'result.json']].map(([k, v]) => [k, join(runDir, v)]));
    const text = brief.trimEnd() + (withFooter ? footer({ readOnly, allow, checks }) : '\n');
    writeFileSync(paths.brief, text);
    log(`Run folder: ${runDir}`);

    const problems = [];
    const problem = (code, message) => problems.push({ code, message });
    const result = {
      schema: SCHEMA, verdict: null, problems, startedAt: new Date().toISOString(), seconds: 0,
      agent: { id: adapter.id, name: adapter.name, model: model ?? null, effort: effort ?? null, session: null, pid: null, exitCode: null, ended: null, seconds: 0, usage: null },
      scope: allow, readOnly, files: [], outOfScope: [], notInspected: [], lookAtFirst: [], checks: checks.map((command) => ({ command, state: 'not run', before: null, after: null })), runDir, paths,
    };
    const startedAt = Date.now();
    const finish = () => {
      result.seconds = Math.round((Date.now() - startedAt) / 100) / 10;
      result.verdict = ORDER.find((code) => problems.some((p) => p.code === code)) ?? (readOnly ? 'answered' : 'checks_passed');
      result.meaning = result.verdict === 'checks_passed' ? (allow ? PROVES : PROVES_NO_SCOPE) : null;
      writeFileSync(`${paths.result}.tmp`, `${JSON.stringify(result, null, 2)}\n`);
      renameSync(`${paths.result}.tmp`, paths.result); // the file exists only when it is complete
      return result;
    };

    let program;
    try {
      program = findProgram(adapter.program);
    } catch (error) {
      if (!(error instanceof NotFound)) throw error;
      problem('not_started', `${error.message} If it is installed, your commands may run in a sandbox: run this one outside the sandbox.`);
      return finish();
    }

    if (baseline) {
      for (const [i, check] of result.checks.entries()) {
        log(`Check before the job: ${check.command}`);
        check.before = await runCheck(check.command, { cwd, logPath: join(runDir, `check-${i + 1}-before.log`), timeoutMs: checkTimeoutMs, signal });
        if (signal?.aborted) { problem('stopped', 'The job was interrupted before the agent started.'); return finish(); }
      }
    }

    let before;
    try {
      before = await takeSnapshot(repo, runDir, 'before');
    } catch (error) {
      throw new UsageError(`Could not record the state of the repo before the job: ${error.message}`);
    }
    const stateBefore = await gitState(repo);

    // The agent.
    const reader = adapter.reader?.();
    let output = '';
    let errors = '';
    const events = createWriteStream(paths.events);
    const stderr = createWriteStream(paths.stderr);
    const env = { ...cleanEnv(), [MARKER]: '1' };
    for (const name of adapter.dropEnv ?? []) delete env[name];
    log(`${adapter.name} is working`);
    let nextNote = 30;
    const r = await watch({
      file: program.file, args: [...program.args, ...adapter.args({ readOnly, model, effort, briefPath: paths.brief })],
      cwd, env, input: adapter.takesBriefFile ? '' : text, timeoutMs, silenceMs, lingerMs, signal,
      isBusy: reader?.isBusy, isDone: () => reader?.seen.done,
      onOut: (chunk) => { events.write(chunk); if (!reader) output = (output + chunk).slice(-64 * 1024); },
      onErr: (chunk) => { stderr.write(chunk); errors = (errors + chunk).slice(-16 * 1024); },
      onLine: (line) => { if (!reader) return; let event; try { event = JSON.parse(line); } catch { return; } if (event && typeof event === 'object') reader.read(event); },
      onTick: ({ seconds, quietSeconds }) => { if (seconds >= nextNote) { log(`${Math.round(seconds)} s, last sign of work ${Math.round(quietSeconds)} s ago`); nextNote += 30; } },
    });
    await Promise.all([events, stderr].map((s) => new Promise((done) => s.end(done))));

    const seen = reader?.seen ?? { session: null, answer: output.trim(), done: true, error: null, usage: null };
    Object.assign(result.agent, { session: seen.session, pid: r.pid, exitCode: r.exitCode, ended: r.ended, seconds: r.seconds, usage: seen.usage });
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
    if (r.startError) return finish();

    // What really changed.
    try {
      const after = await takeSnapshot(repo, runDir, 'after');
      Object.assign(result, await compare(repo, runDir, before, after, allow));
      result.lookAtFirst = lookAtFirst(result.files);
    } catch (error) {
      problem('unverified', `The state of the repo after the job could not be read, so nothing is proven: ${error.message}`);
      return finish();
    }
    if (result.outOfScope.length) problem('out_of_scope', readOnly ? `${result.outOfScope.length} file(s) changed in a read-only job.` : `${result.outOfScope.length} file(s) changed outside --allow.`);
    const moved = gitStateChanges(stateBefore, await gitState(repo));
    if (moved.length) problem('git_state_changed', `The job changed the Git state: ${moved.join(', ')}.`);
    if (!readOnly && !result.files.length) problem('no_change', 'The agent finished, but no file changed.');
    if (problems.length) result.lastLines ??= tail(seen.answer || output); // the claim, next to what happened
    if (readOnly || problems.length) return finish(); // code from a job that went wrong is not run

    if (!checks.length) {
      problem('unverified', 'Files changed, but no --check was given, so nothing shows that they work.');
      return finish();
    }
    for (const [i, check] of result.checks.entries()) {
      log(`Check after the job: ${check.command}`);
      check.after = await runCheck(check.command, { cwd, logPath: join(runDir, `check-${i + 1}-after.log`), timeoutMs: checkTimeoutMs, signal });
      if (signal?.aborted) { problem('stopped', 'The job was interrupted while the checks ran.'); return finish(); }
      check.state = describe(check.before, check.after);
      if (check.after.exitCode !== 0) problem('checks_failed', `"${check.command}" ${check.after.ended === 'timed_out' ? 'ran out of time' : `ended with exit code ${check.after.exitCode}`}.`);
    }
    return finish();
  }
}
