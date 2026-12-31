import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { watch } from '../skills/delegate-and-verify/scripts/process.mjs';
import { runJob } from '../skills/delegate-and-verify/scripts/run.mjs';
import { CHECK, FAKE, folder, git, job, makeRepo, patch, paths } from './helpers.mjs';

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

describe('verdicts', { concurrency: 6 }, () => {
  it('checks_passed: a red check turns green, and only this job is in the patch', async () => {
    const dir = makeRepo();
    appendFileSync(join(dir, 'src/add.cjs'), '// my unfinished line\n');
    const r = await job(dir, ['fix'], { allow: ['src/**'], checks: [CHECK] });
    assert.equal(r.verdict, 'checks_passed');
    assert.equal(r.checks[0].state, 'failed before, passes now');
    assert.equal(r.checks[0].after.outputLines, 1);
    assert.deepEqual(r.files, [{ change: 'modified', path: 'src/add.cjs' }]);
    assert.match(patch(r), /^\+module.exports = \(a, b\) => a \+ b;$/m);
    assert.doesNotMatch(patch(r), /^\+.*my unfinished line/m);
    assert.match(r.meaning, /Does not prove the change is correct/);
  });

  it('out_of_scope: one file inside, one outside, and the check is not run', async () => {
    const dir = makeRepo();
    const r = await job(dir, ['write', 'src/a.txt', '1', 'other/b.txt', '1'], { allow: ['src/**'], checks: [CHECK], baseline: false });
    assert.equal(r.verdict, 'out_of_scope');
    assert.deepEqual(r.outOfScope, ['other/b.txt']);
    assert.equal(r.checks[0].state, 'not run after the job');
    assert.equal(existsSync(join(dir, 'marker')), false);
  });

  it('no_change: exit 0 at once with no output and no work', async () => {
    const r = await job(makeRepo(), ['nothing'], { checks: [CHECK], baseline: false });
    assert.equal(r.verdict, 'no_change');
  });

  it('read-only: an empty answer is a failure, an answer is answered, a change is out_of_scope', async () => {
    assert.equal((await job(makeRepo(), ['nothing'], { readOnly: true })).verdict, 'agent_failed');
    const r = await job(makeRepo(), ['say', 'it', 'subtracts'], { readOnly: true });
    assert.equal(r.verdict, 'answered');
    assert.equal(readFileSync(r.paths.report, 'utf8').trim(), 'it subtracts');
    assert.equal((await job(makeRepo(), ['write', 'src/x.txt', '1'], { readOnly: true })).verdict, 'out_of_scope');
  });

  it('stalled: a silent agent and its child process are both stopped', async () => {
    const signs = join(folder(), 'signs');
    const r = await job(makeRepo(), ['hang', signs], { silenceMs: 3000 });
    assert.equal(r.verdict, 'stalled');
    await wait(500);
    const seen = readFileSync(signs, 'utf8');
    assert.match(seen, /a/);
    assert.match(seen, /c/);
    await wait(1000);
    assert.equal(readFileSync(signs, 'utf8').slice(seen.length), '', 'still running (a: the agent, c: its child process)');
  });

  it('timed_out: the time limit stops the agent', async () => {
    const r = await job(makeRepo(), ['hang', join(folder(), 'pids')], { timeoutMs: 1500 });
    assert.equal(r.verdict, 'timed_out');
  });

  it('stopped: nothing survives an interruption while the agent is starting', async () => {
    for (const ms of [20, 40, 60, 80]) {
      const signs = join(folder(), 'signs');
      const abort = new AbortController();
      setTimeout(() => abort.abort(), ms);
      const r = await watch({ file: process.execPath, args: [FAKE, 'hang', signs], cwd: folder(), env: process.env, signal: abort.signal });
      assert.equal(r.ended, 'stopped');
      const size = () => (existsSync(signs) ? readFileSync(signs).length : 0);
      await wait(500);
      const seen = size();
      await wait(500);
      assert.equal(size(), seen, `interrupted after ${ms} ms, and a program of the agent goes on`);
    }
    const already = await watch({ file: process.execPath, args: [FAKE, 'nothing'], signal: AbortSignal.abort() });
    assert.equal(already.pid, null, 'an interrupted job starts nothing');
  });

  it('stopped: an interruption stops the agent and still writes the result', async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 1500);
    const r = await job(makeRepo(), ['hang', join(folder(), 'pids')], { signal: abort.signal });
    assert.equal(r.verdict, 'stopped');
    assert.equal(JSON.parse(readFileSync(r.paths.result, 'utf8')).verdict, 'stopped');
  });

  it('git_state_changed: the agent commits over unfinished work, and the patch holds only its change', async () => {
    const dir = makeRepo();
    appendFileSync(join(dir, 'src/add.cjs'), '// my unfinished line\n');
    const r = await job(dir, ['commit'], { allow: ['src/**'], checks: [CHECK], baseline: false });
    assert.equal(r.verdict, 'git_state_changed');
    assert.match(r.problems[0].message, /commit/);
    assert.match(patch(r), /^\+\/\/ from the agent$/m);
    assert.doesNotMatch(patch(r), /^\+.*my unfinished line/m);
  });

  it('git_state_changed: a new hook and a changed config are seen', async () => {
    const hook = await job(makeRepo(), ['hook'], { checks: [CHECK], baseline: false });
    assert.match(hook.problems[0].message, /Git hooks/);
    const config = await job(makeRepo(), ['config'], { checks: [CHECK], baseline: false });
    assert.match(config.problems[0].message, /\.git\/config/);
  });

  it('agent_failed: a bad exit code, with its last words', async () => {
    const r = await job(makeRepo(), ['fail']);
    assert.equal(r.verdict, 'agent_failed');
    assert.match(r.problems[0].message, /exit code 7.*no credits left/);
  });

  it('checks_failed: a check that passed before and fails now', async () => {
    const r = await job(makeRepo(), ['write', 'src/a.txt', '1'], { checks: ['node -e "process.exit(require(\'fs\').existsSync(\'src/a.txt\')?1:0)"'] });
    assert.equal(r.verdict, 'checks_failed');
    assert.equal(r.checks[0].state, 'passed before, FAILS NOW');
  });

  it('unverified: files changed and no check was given', async () => {
    assert.equal((await job(makeRepo(), ['write', 'src/a.txt', '1'])).verdict, 'unverified');
  });

  it('unverified: the repo cannot be read after the job', async () => {
    const r = await job(makeRepo(), ['brokenRepo'], { checks: [CHECK], baseline: false });
    assert.equal(r.verdict, 'unverified');
    assert.equal(r.checks[0].state, 'not run after the job');
  });

  it('not_started: the agent is not installed', async () => {
    const r = await runJob({ adapter: commandAdapter(['no-such-agent-here']), brief: 'x', cwd: makeRepo(), out: join(folder(), 'run') });
    assert.equal(r.verdict, 'not_started');
  });
});

describe('the end of a job', { concurrency: 4 }, () => {
  it('does not wait for a process the agent left behind', async () => {
    const r = await job(makeRepo(), ['leaveChild']);
    assert.equal(r.verdict, 'unverified');
    assert.ok(r.agent.seconds < 8, `took ${r.agent.seconds} s`);
  });

  it('goes on when the agent reported its end but does not exit', async () => {
    const seen = { session: null, answer: 'x', done: false, error: null, usage: null };
    const adapter = { id: 'x', name: 'x', program: process.execPath, args: () => [FAKE, 'events'], reader: () => ({ seen, isBusy: () => false, read: (e) => { seen.done = e.done; } }) };
    const r = await runJob({ adapter, brief: 'x', cwd: makeRepo(), out: join(folder(), 'run'), lingerMs: 500 });
    assert.equal(r.agent.ended, 'lingered');
    assert.equal(r.verdict, 'unverified');
  });
});
