import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, it } from 'node:test';
import { adapters, commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { findProgram } from '../skills/delegate-and-verify/scripts/process.mjs';
import { lookAtFirst } from '../skills/delegate-and-verify/scripts/run.mjs';

// Event lines as printed by codex-cli 0.179.0 and Claude Code 2.1.358, cut to the fields that are read.
const feed = (adapter, events) => { const reader = adapter.reader(); const busy = []; for (const e of events) { reader.read(e); busy.push(reader.isBusy()); } return { ...reader.seen, busy }; };

describe('codex', () => {
  it('reads the session, the last message, the usage and the end', () => {
    const seen = feed(adapters.codex, [
      { type: 'thread.started', thread_id: 'abc' },
      { type: 'turn.started' },
      { type: 'item.started', item: { id: 'item_1', type: 'command_execution', status: 'in_progress' } },
      { type: 'item.completed', item: { id: 'item_1', type: 'command_execution', status: 'completed', exit_code: 0 } },
      { type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: 'Fixed.' } },
      { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 2 } },
    ]);
    assert.deepEqual(seen, { session: 'abc', answer: 'Fixed.', done: true, error: null, usage: { inputTokens: 10, outputTokens: 2 }, busy: [false, false, true, false, false, false] });
  });

  it('reports a failed turn', () => {
    assert.equal(feed(adapters.codex, [{ type: 'turn.failed', error: { message: 'usage limit reached' } }]).error, 'usage limit reached');
  });

  it('uses the read-only sandbox for a question', () => {
    const args = adapters.codex.args({ readOnly: true, model: 'm', effort: 'low' });
    assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
    assert.ok(args.includes('model_reasoning_effort=low'));
    assert.ok(adapters.codex.args({}).includes('workspace-write'));
  });
});

describe('claude', () => {
  it('reads the result event', () => {
    const seen = feed(adapters.claude, [
      { type: 'system', subtype: 'init', session_id: 's1' },
      { type: 'result', subtype: 'success', is_error: false, result: 'Fixed.', session_id: 's1', total_cost_usd: 0.02, usage: { input_tokens: 10, output_tokens: 304 } },
    ]);
    assert.deepEqual([seen.session, seen.answer, seen.done, seen.error, seen.usage.costUsd], ['s1', 'Fixed.', true, null, 0.02]);
    assert.equal(feed(adapters.claude, [{ type: 'result', subtype: 'error', is_error: true, result: 'Not signed in' }]).error, 'Not signed in');
  });

  it('never gives the agent a shell, and gives no edit tool for a question', () => {
    const tools = (options) => { const a = adapters.claude.args(options); return a[a.indexOf('--tools') + 1]; };
    assert.equal(tools({}), 'Read,Glob,Grep,Edit,Write');
    assert.equal(tools({ readOnly: true }), 'Read,Glob,Grep');
  });
});

describe('any command', () => {
  it('replaces {brief} and otherwise uses stdin', () => {
    const a = commandAdapter(['x', '--file={brief}', 'y']);
    assert.equal(a.takesBriefFile, true);
    assert.deepEqual(a.args({ briefPath: '/tmp/b.md' }), ['--file=/tmp/b.md', 'y']);
    assert.equal(commandAdapter(['x']).takesBriefFile, false);
  });
});

describe('finding a program on Windows', { skip: process.platform !== 'win32' }, () => {
  it('starts the real program behind an npm .cmd file, and refuses other scripts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dav-shim-'));
    try {
      mkdirSync(join(dir, 'node_modules'));
      for (const f of ['a.js', 'b.exe']) writeFileSync(join(dir, 'node_modules', f), '');
      writeFileSync(join(dir, 'viajs.cmd'), '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\a.js" %*\r\n');
      writeFileSync(join(dir, 'viaexe.cmd'), '@ECHO off\r\n"%dp0%\\node_modules\\b.exe"   %*\r\n');
      writeFileSync(join(dir, 'other.cmd'), '@echo hello\r\n');
      const env = { Path: ['C:\\nowhere', dir].join(delimiter) };
      assert.deepEqual(findProgram('viajs', env), { file: process.execPath, args: [join(dir, 'node_modules', 'a.js')] });
      assert.deepEqual(findProgram('viaexe', env), { file: join(dir, 'node_modules', 'b.exe'), args: [] });
      assert.throws(() => findProgram('other', env), /cannot start safely/);
      assert.throws(() => findProgram('missing', env), /not found on PATH/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('look at these first', () => {
  it('lists changed tests and check settings, once each', () => {
    const files = ['src/a.js', 'src/a.test.js', 'tests/b.py', 'package.json', '.github/workflows/ci.yml', 'src/latest.js', 'src/contest.go'].map((path) => ({ path }));
    assert.deepEqual(lookAtFirst(files).map((f) => f.path), ['src/a.test.js', 'tests/b.py', 'package.json', '.github/workflows/ci.yml']);
  });
});
