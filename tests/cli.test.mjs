import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { CHECK, CLI, FAKE, makeRepo, patch } from './helpers.mjs';

describe('command line', { concurrency: 6 }, () => {
  const cli = (cwd, args, options = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', ...options });

  it('prints the verdict, what it proves, and exits 0, 1, 2 or 3', () => {
    const dir = makeRepo();
    const ok = cli(dir, ['run', '--to', 'command', 'fix add', '--allow', 'src/**', '--check', CHECK, '--', process.execPath, FAKE, 'fix']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^Verdict: checks_passed/);
    assert.match(ok.stdout, /failed before, passes now \(exit 0/);
    assert.match(ok.stdout, /Does not prove the change is correct\. Read patch\.diff\./);
    assert.equal(cli(dir, ['run', '--to', 'command', 'x', '--', process.execPath, FAKE, 'nothing']).status, 1);
    assert.equal(cli(dir, ['run', '--to', 'command', 'x', '--', process.execPath, FAKE, 'write', 'a.txt', '1']).status, 3);
    assert.equal(cli(dir, ['run', '--to', 'unknown', 'x']).status, 2);
    assert.equal(cli(dir, ['run', '--to', 'codex', '--wrong']).status, 2);
    assert.match(cli(dir, ['run', '--to', 'codex', 'fix', 'the', 'bug']).stderr, /3 pieces[\s\S]*--brief/);
  });

  it('says what to do when PowerShell lost the two dashes before the agent command', () => {
    for (const agent of [['node', '-p', "'Done'"], ['my-agent', '{brief}'], []]) {
      const r = cli(makeRepo(), ['run', '--to', 'command', 'Fix the slug bug', ...agent]);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /PowerShell can lose the "--"[^\n]*npx\.cmd[^\n]*'--'/);
    }
    assert.match(cli(makeRepo(), ['run', '--review', 'out', '--to', 'command', 'my-agent', '{brief}']).stderr, /PowerShell can lose/);
    for (const args of [['--to', 'codex', '--wrong'], ['--to', 'command', '--wrong', 'x', '--', 'node'], ['--to', 'command', 'x', '--']]) {
      const r = cli(makeRepo(), ['run', ...args]);
      assert.equal(r.status, 2);
      assert.doesNotMatch(r.stderr, /PowerShell/);
    }
  });

  it('gives the agent the task and the rules it is judged by, by stdin or by file', () => {
    const args = ['run', '--to', 'command', '--read-only', '--brief', '-', '--', process.execPath, FAKE, 'echoBrief'];
    for (const extra of [[], ['{brief}']]) {
      const r = cli(makeRepo(), [...args, ...extra], { input: 'Why é?' });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /Why é\?[\s\S]*Do not change any file/);
    }
  });

  it('says the same version as package.json', () => {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(cli(makeRepo(), ['--version']).stdout.trim(), version);
  });

  it('explains a sandbox: Git refuses the folder, or the agent is not found', () => {
    // Without the machine's own Git settings: some machines trust every folder (safe.directory = *).
    const env = { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'no-such-file' };
    const owner = cli(makeRepo(), ['run', '--to', 'command', 'x', '--', 'node'], { env });
    assert.equal(owner.status, 2);
    assert.match(owner.stderr, /another user owns it[\s\S]*outside the sandbox/);
    const missing = cli(makeRepo(), ['run', '--to', 'command', 'x', '--', 'no-such-agent-here']);
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /not_started[\s\S]*not found on PATH[\s\S]*outside the sandbox/);
  });

  it('shows what the agent claimed next to what happened', () => {
    const r = cli(makeRepo(), ['run', '--to', 'command', 'x', '--', process.execPath, FAKE, 'say', 'Done,', 'all', 'tests', 'pass.']);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^Verdict: no_change[\s\S]*Last lines from the agent\s+Done, all tests pass\./);
  });

  it('refuses a delegated agent that delegates again', () => {
    const r = cli(makeRepo(), ['run', '--to', 'command', 'x', '--', 'node'], { env: { ...process.env, DELEGATE_AND_VERIFY_RUN: '1' } });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /may not delegate again/);
  });
});
