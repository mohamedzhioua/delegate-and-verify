// The start of an agent, with a fake program on PATH in its place.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, it } from 'node:test';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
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
fs.writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args, stdin: fs.readFileSync(0, 'utf8'), brief: file ? fs.readFileSync(file, 'utf8') : null }));
if (${edits}) fs.writeFileSync('new.txt', 'x');
console.log(${JSON.stringify(lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'))});
`);
  if (process.platform === 'win32') writeFileSync(join(dir, `${name}.cmd`), '@ECHO off\r\n"%_prog%"  "%dp0%\\fake.js" %*\r\n');
  else { writeFileSync(join(dir, name), readFileSync(script)); chmodSync(join(dir, name), 0o755); }
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH');
  return { dir, env: { ...process.env, [key]: dir + delimiter + process.env[key] }, seen: () => JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')) };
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

describe('tools', () => {
  it('tools calls a program installed only when it answers with its version', () => {
    const { dir, env } = fake('codex', []);
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
    const tools = () => spawnSync(process.execPath, [CLI, 'tools'], { env: { ...env, [key]: dir }, encoding: 'utf8' }).stdout; // only this folder, so no real agent is asked
    assert.match(tools(), /^codex .* installed \(1\.2\.3\)$/m);
    const js = `#!${process.execPath}\nconsole.error('Not found. Run codex to install it.'); process.exit(127);\n`; // VS Code puts such a stub named copilot on PATH
    writeFileSync(join(dir, 'fake.js'), js);
    if (process.platform !== 'win32') writeFileSync(join(dir, 'codex'), js);
    const stdout = tools();
    assert.match(stdout, /^codex .* found, but asking for its version failed \(exit code 127: Not found\. Run codex to install it\.\)$/m);
    assert.match(stdout, /^claude .* not installed$/m);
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
