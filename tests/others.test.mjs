// The agents we have not run: a fake program with the right name checks how each one is started and read.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, it } from 'node:test';
import { adapters, commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { commands, others } from '../skills/delegate-and-verify/scripts/adapters/others.mjs';
import { CLI, folder, job, makeRepo, refused } from './helpers.mjs';

// Puts a program with this name on PATH. It writes down how it was started, changes a file unless told not to,
// and prints the given lines.
function fake(name, lines, { edits = true } = {}) {
  const dir = folder();
  const script = join(dir, 'fake.js');
  writeFileSync(script, `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
if (args.at(-1) === '--version' || args[0] === 'version') { console.log('1.2.3'); process.exit(0); }
const file = args.map((a) => a.replace(/^@/, '')).find((a) => a.endsWith('brief.md'));
fs.writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args, stdin: fs.readFileSync(0, 'utf8'), brief: file ? fs.readFileSync(file, 'utf8') : null, windsurf: process.env.WINDSURF_API_KEY ?? null }));
if (${edits}) fs.writeFileSync('new.txt', 'x');
console.log(${JSON.stringify(lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'))});
`);
  if (process.platform === 'win32') writeFileSync(join(dir, `${name}.cmd`), '@ECHO off\r\n"%_prog%"  "%dp0%\\fake.js" %*\r\n');
  else { writeFileSync(join(dir, name), readFileSync(script)); chmodSync(join(dir, name), 0o755); }
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH');
  return { dir, env: { ...process.env, [key]: dir + delimiter + process.env[key], WINDSURF_API_KEY: 'x' }, seen: () => JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')) };
}

// Always with a fake on PATH: a test must never start a real agent.
async function run(dir, args, { env }) {
  const child = spawn(process.execPath, [CLI, 'run', '--out', join(folder(), 'run'), ...args], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.stderr.on('data', (c) => { stderr += c; });
  const [status] = await once(child, 'close');
  const runDir = /^Saved in (.*)$/m.exec(stdout)?.[1];
  return { status, stdout, stderr, runDir, result: runDir && JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8')) };
}

const say = (content) => [{ type: 'text', text: content }];
// BRIEF, DIR and REPO stand for the task file, its folder and the repo.
const EXPECTED = {
  copilot: {
    edit: '--output-format json --no-color --stream off --allow-all-tools --model m --effort high --add-dir DIR -p @BRIEF',
    ask: '--output-format json --no-color --stream off --mode plan --add-dir DIR -p @BRIEF',
    lines: [{ type: 'assistant.message', data: { content: 'Working.' } }, { type: 'assistant.message', data: { content: 'Fixed.' } }, { type: 'result', sessionId: 's' }],
  },
  cursor: {
    edit: '--print --output-format stream-json --trust --force --model m', ask: '--print --output-format stream-json --trust --mode ask',
    lines: [{ type: 'result', result: 'Fixed.', is_error: false }], bad: [{ type: 'result', result: 'Not signed in', is_error: true }],
  },
  devin: {
    edit: '--print --process-model in-process --respect-workspace-trust false --permission-mode smart --model m --prompt-file BRIEF',
    ask: '--print --process-model in-process --respect-workspace-trust false --permission-mode normal --prompt-file BRIEF', lines: ['Fixed.'],
  },
  mcode: {
    edit: 'exec --input - --output-format stream-json --permission smart --model m --effort high', ask: 'exec --input - --output-format stream-json --permission smart',
    lines: [{ type: 'item.completed', item: { type: 'agent_message', content: 'Fixed.' } }, { type: 'exec.completed', result: { status: 'succeeded' } }],
    bad: [{ type: 'exec.completed', result: { status: 'failed', error: { message: 'Not signed in' } } }],
  },
  muse: {
    edit: 'exec --json --prompt-file BRIEF --disable-approval --trust-workspace --workspace REPO --user-input-auto-resolve --model m --reasoning-effort high',
    ask: 'exec --json --prompt-file BRIEF --disable-approval --trust-workspace --workspace REPO --user-input-auto-resolve --disable-write --disable-shell',
    lines: [{ payload_type: 'run.terminal.completed', payload: { text: 'Fixed.', terminal: 'completed' } }],
    bad: [{ payload_type: 'run.terminal.completed', payload: { text: '', terminal: 'failed' } }],
  },
  pi: {
    edit: '--mode json --model m --no-approve', ask: '--mode json --no-approve --tools read,grep,find,ls',
    lines: [{ type: 'message_end', message: { role: 'assistant', content: say('Fixed.'), stopReason: 'stop' } }],
    bad: [{ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Not signed in' } }],
  },
  zcode: {
    edit: '--cwd REPO --json --no-color --mode yolo --attach BRIEF --prompt Follow the attached brief exactly.',
    ask: '--cwd REPO --json --no-color --mode plan --attach BRIEF --prompt Follow the attached brief exactly.', lines: ['{ "response": "Fixed." }'],
  },
};

describe('agents we have not run', { concurrency: 4 }, () => {
  for (const [id, want] of Object.entries(EXPECTED)) {
    it(`${id}: the start command, the task, the answer and an error`, async () => {
      const adapter = others[id];
      const started = (seen, r) => seen.args.join(' ').replaceAll(r.result.paths.brief, 'BRIEF').replaceAll(r.runDir, 'DIR').replaceAll(r.result.folder, 'REPO');

      const p = fake(adapter.program, want.lines);
      const options = [...(adapter.noModel ? [] : ['--model', 'm']), ...(adapter.noEffort ? [] : ['--effort', 'high'])];
      const edit = await run(makeRepo(), ['--to', id, ...options, 'fix it'], p);
      assert.equal(edit.result?.verdict, 'unverified', edit.stdout + edit.stderr);
      assert.equal(started(p.seen(), edit), want.edit);
      assert.match(adapter.takesBriefFile ? p.seen().brief : p.seen().stdin, /^fix it\n/);
      assert.match(readFileSync(edit.result.paths.report, 'utf8'), /Fixed\./);
      assert.match(edit.stderr, new RegExp(`We have not run ${adapter.name} ourselves`));
      if (id === 'devin') assert.equal(p.seen().windsurf, null);

      const q = fake(adapter.program, want.lines, { edits: false });
      const ask = await run(makeRepo(), ['--to', id, '--read-only', 'why?'], q);
      assert.equal(ask.result?.verdict, 'answered', ask.stdout + ask.stderr);
      assert.equal(started(q.seen(), ask), want.ask);

      if (want.bad) {
        const failed = await run(makeRepo(), ['--to', id, '--read-only', 'why?'], fake(adapter.program, want.bad, { edits: false }));
        assert.equal(failed.result?.verdict, 'agent_failed', failed.stdout);
      }
    });
  }

  it('says which part of a start command is a risk, and that we have not run it', () => {
    assert.deepEqual(Object.keys(others), Object.keys(EXPECTED));
    for (const a of Object.values(others)) {
      assert.match(a.tested, /^not run by us\./);
      assert.ok(a.risk, `${a.id} needs a risk text`);
      for (const flag of a.args({ briefPath: '', briefDir: '', cwd: '' }).filter((x) => /yolo|smart|force|yes-always|auto-approve|allow-all|disable-approval|auto-resolve|trust/.test(x))) assert.ok(a.risk.includes(flag), `${a.id}: the risk text does not name ${flag}`);
    }
  });

  it('an event in a shape that we do not know never ends the tool', () => {
    for (const a of Object.values(others).filter((x) => x.reader)) {
      for (const odd of [5, null, {}, [null, 7], [{ type: 'text' }]]) {
        const reader = a.reader();
        for (const e of [{ type: 'result', result: odd }, { type: 'assistant.message', data: { content: odd } }, { type: 'assistant.message' }, { type: 'tool.execution_complete', data: odd }, { type: 'item.completed', item: { type: 'agent_message', content: odd } },
          { type: 'exec.completed', result: odd }, { payload_type: 'run.terminal.completed', payload: odd }, { type: 'message_end', message: { role: 'assistant', content: odd } }, { type: 'message_end', message: odd }]) reader.read(e);
        assert.equal(typeof reader.seen.answer, 'string', a.id);
      }
    }
  });

  it('tools calls a program installed only when it answers with its version', () => {
    const { dir, env } = fake('copilot', []);
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
    const tools = () => spawnSync(process.execPath, [CLI, 'tools'], { env: { ...env, [key]: dir }, encoding: 'utf8' }).stdout; // only this folder, so no real agent is asked
    assert.match(tools(), /^copilot .* installed \(1\.2\.3\)$/m);
    const js = `#!${process.execPath}\nconsole.error('Not found. Run copilot to install it.'); process.exit(127);\n`; // as the stub of VS Code does
    writeFileSync(join(dir, 'fake.js'), js);
    if (process.platform !== 'win32') writeFileSync(join(dir, 'copilot'), js);
    const stdout = tools();
    assert.match(stdout, /^copilot .* found, but asking for its version failed \(exit code 127: Not found\. Run copilot to install it\.\)$/m);
    assert.match(stdout, /^codex .* not installed$/m);
  });

  it('copilot: a tool it was not allowed to use is a failure, although it exits 0', async () => {
    const denied = { type: 'tool.execution_complete', data: { success: false, error: { code: 'denied', message: 'shell' } } };
    const r = await run(makeRepo(), ['--to', 'copilot', '--read-only', 'why?'], fake('copilot', [denied, ...EXPECTED.copilot.lines], { edits: false }));
    assert.equal(r.result.verdict, 'agent_failed');
    assert.match(r.stdout, /not allowed to use a tool: shell/);
  });

  it('gives a command to try, and no name, for the others', () => {
    assert.equal(commands.find((c) => c.id === 'commandcode').line.split(' ')[0], process.platform === 'win32' ? 'cmdc' : 'cmd'); // cmd is the shell of Windows
    for (const c of commands) {
      assert.ok(!Object.hasOwn(adapters, c.id) && c.why, c.id);
      const r = spawnSync(process.execPath, [CLI, 'run', '--to', c.id, 'x'], { encoding: 'utf8' });
      assert.equal(r.status, 2);
      assert.ok(!c.line || r.stderr.includes(c.line), r.stderr);
    }
    assert.equal(Object.keys(adapters).length + commands.length, 22);
  });

  it('refuses a model or effort that we cannot pass on', async () => {
    assert.match((await run(makeRepo(), ['--to', 'zcode', '--model', 'm', 'x'], fake('zcode', []))).stderr, /no model option for Z\.AI ZCode/);
    assert.match((await run(makeRepo(), ['--to', 'pi', '--effort', 'high', 'x'], fake('pi', []))).stderr, /no effort option for Pi/);
  });
});

describe('the task as an argument', () => {
  it('arrives whole, and is refused when it is too long for the system', async () => {
    const show = commandAdapter([process.execPath, '-e', 'console.log(process.argv[1])', '--', 'task: {task}']);
    const text = 'Say "é" & %PATH% $HOME `x`\nline 2 {brief}';
    const r = await job(makeRepo(), [], { adapter: show, brief: text, readOnly: true });
    assert.equal(r.verdict, 'answered');
    assert.ok(readFileSync(r.paths.report, 'utf8').startsWith(`task: ${text}`), readFileSync(r.paths.report, 'utf8'));
    await refused(job(makeRepo(), [], { adapter: show, brief: 'x'.repeat(130 * 1024), readOnly: true }), /too long for an argument/);
  });
});

describe('--continue', { concurrency: 4 }, () => {
  const LINES = {
    codex: [{ type: 'thread.started', thread_id: 'abc-1' }, { type: 'item.completed', item: { type: 'agent_message', text: 'Fixed.' } }, { type: 'turn.completed' }],
    claude: [{ type: 'result', result: 'Fixed.', session_id: 'abc-1' }],
  };
  for (const [id, lines] of Object.entries(LINES)) {
    it(`${id}: goes on in the session of the earlier job, in the same folder`, async () => {
      const p = fake(id, lines);
      const dir = makeRepo();
      const first = await run(dir, ['--to', id, 'fix it'], p);
      assert.equal(first.result.agent.session, 'abc-1');
      assert.ok(!p.seen().args.includes('abc-1'));

      const next = await run(dir, ['--continue', first.runDir, 'not like that'], fake(id, lines, { edits: false }));
      assert.equal(next.result.verdict, 'no_change', next.stdout + next.stderr); // judged alone, not with the first job
      const again = await run(dir, ['--continue', first.runDir, '--effort', 'low', 'not like that'], p);
      assert.equal(again.result.continues, 'abc-1');
      const { args } = p.seen();
      assert.equal(args[args.indexOf('abc-1') - 1], id === 'codex' ? 'resume' : '--resume');
      if (id === 'codex') assert.ok(args.indexOf('-c') > args.indexOf('abc-1') && args.indexOf('--sandbox') < args.indexOf('resume'), args.join(' '));

      assert.match((await run(makeRepo(), ['--continue', first.runDir, 'x'], p)).stderr, /That job ran in/);
      assert.match((await run(dir, ['--continue', first.runDir, '--to', id === 'codex' ? 'claude' : 'codex', 'x'], p)).stderr, /cannot continue with/);
    });
  }

  it('refuses a folder without a job, and an agent that cannot continue', async () => {
    const p = fake('codex', []);
    const dir = makeRepo();
    assert.match((await run(dir, ['--continue', dir, 'x'], p)).stderr, /no job to continue/);
    const old = folder();
    for (const [agent, message] of [[{ id: 'cursor', name: 'Cursor Agent', session: 'a' }, /cannot be continued/], [{ id: 'codex', session: null }, /no session/], [{ id: 'codex', session: '--last' }, /no session/], [{ id: 'codex', session: 'abc-1' }, /did not save its folder/]]) {
      writeFileSync(join(old, 'result.json'), JSON.stringify({ agent }));
      const r = await run(dir, ['--continue', old, 'x'], p);
      assert.equal(r.status, 2);
      assert.match(r.stderr, message);
    }
  });
});
