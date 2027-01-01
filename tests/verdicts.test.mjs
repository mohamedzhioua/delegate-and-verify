import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { runJob } from '../skills/delegate-and-verify/scripts/run.mjs';
import { CHECK, FAKE, folder, git, job, makeRepo, patch, paths } from './helpers.mjs';

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// The hanging agent (a) and its child process (c) write a sign of life all the time.
async function bothStopped(signs) {
  await wait(500);
  const seen = readFileSync(signs, 'utf8');
  assert.match(seen, /a/);
  assert.match(seen, /c/);
  await wait(1000);
  assert.equal(readFileSync(signs, 'utf8').slice(seen.length), '', 'still running');
}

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
    assert.doesNotMatch(r.meaning, /passed before/);
  });

  it('checks_passed: says so when no check could show that the change works', async () => {
    const r = await job(makeRepo(), ['fix'], { checks: ['node -e "0"'] });
    assert.equal(r.verdict, 'checks_passed');
    assert.match(r.meaning, /Every check passed before the job too, so on their own they do not show that this change works\. Look in the patch for a test that fails without it\./);
    const notRunBefore = await job(makeRepo(), ['fix'], { checks: ['node -e "0"'], baseline: false });
    assert.equal(notRunBefore.verdict, 'checks_passed');
    assert.doesNotMatch(notRunBefore.meaning, /passed before/);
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
    await bothStopped(signs);
  });

  it('timed_out: the time limit stops the agent and its child process', async () => {
    const signs = join(folder(), 'signs');
    const r = await job(makeRepo(), ['hang', signs], { timeoutMs: 4000 });
    assert.equal(r.verdict, 'timed_out');
    await bothStopped(signs);
  });

  it('stopped: an interruption stops the agent and its child process, and still writes the result', async () => {
    const signs = join(folder(), 'signs');
    const abort = new AbortController();
    const running = job(makeRepo(), ['hang', signs], { signal: abort.signal });
    const seen = (sign) => existsSync(signs) && readFileSync(signs, 'utf8').includes(sign);
    while (!seen('a') || !seen('c')) await wait(50); // on a busy computer, the child can be the first
    abort.abort();
    const r = await running;
    assert.equal(r.verdict, 'stopped');
    assert.equal(JSON.parse(readFileSync(r.paths.result, 'utf8')).verdict, 'stopped');
    await bothStopped(signs);
  });

  it('stopped: an interruption before the start starts no agent', async () => {
    const r = await job(makeRepo(), ['write', 'src/new.txt', 'x'], { signal: AbortSignal.abort() });
    assert.equal(r.verdict, 'stopped');
    assert.equal(r.agent.pid, null);
    assert.deepEqual(r.files, []);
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
