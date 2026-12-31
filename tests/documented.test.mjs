// The agents that we have not run. A fake program takes the place of each: a test must never start a real agent.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { adapters } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { CLI, fake, folder, makeRepo, run } from './helpers.mjs';

const TASK = 'Fix "it" & keep %PATH% $HOME `x`, é\nline 2 {task}';

// The whole command, written out once more, so that a change in the data is seen. <brief>, <task> and <run> stand for
// the task file, the task and the run folder.
const EXPECTED = {
  copilot: {
    edit: 'copilot -s --allow-tool=write --no-ask-user --no-auto-update',
    question: 'copilot -s --available-tools=view,grep,glob --no-ask-user --no-auto-update',
    options: '--model=m --effort=low',
  },
  opencode: { edit: 'opencode run' },
  gemini: { edit: 'gemini --approval-mode=auto_edit' },
  antigravity: { edit: 'agy -p <task> --mode accept-edits' },
  grok: {
    edit: 'grok --no-auto-update --prompt-file <brief> --permission-mode dontAsk --allow Read --allow Grep --allow Edit --allow Write',
    question: 'grok --no-auto-update --prompt-file <brief> --tools read_file,grep,list_dir',
    options: '--model m --effort low',
  },
  devin: {
    edit: 'devin -p --prompt-file <brief> --permission-mode accept-edits --respect-workspace-trust false',
    question: 'devin -p --prompt-file <brief> --permission-mode normal --respect-workspace-trust false',
    options: '--model m',
  },
  aider: { edit: 'aider --message-file <brief> --yes-always --no-auto-commits --no-dirty-commits --no-gitignore --chat-history-file <run>/aider.chat.history.md --input-history-file <run>/aider.input.history' },
  cline: { edit: 'cline --auto-approve true' },
  goose: { edit: 'goose run --no-session -i -' },
  qwen: { edit: 'qwen --approval-mode auto-edit' },
  kimi: { edit: 'kimi -p --stdin' },
  vibe: { edit: 'vibe --prompt-file <brief>' },
  amp: { edit: 'amp -x' },
  droid: { edit: 'droid exec --auto low', question: 'droid exec' },
  qoder: { edit: 'qoder --permission-mode accept_edits -p' },
  trae: { edit: 'traecli exec --sandbox workspace-write --ask-for-approval never -' },
  commandcode: { edit: 'command-code --yolo --skip-onboarding -p' },
  minimax: { edit: 'mcode exec --input - --permission smart --output-format text', options: '--model m --effort low' },
  muse: {
    edit: 'muse exec --disable-approval --disable-shell --disable-request-user-input --prompt-file <brief>',
    question: 'muse exec --disable-write --disable-shell --disable-request-user-input --prompt-file <brief>',
    options: '--model m --reasoning-effort low',
  },
  pi: {
    edit: 'pi --print --no-session --no-approve --no-mcp --tools read,grep,find,ls,edit,write',
    question: 'pi --print --no-session --no-approve --no-mcp --tools read,grep,find,ls',
    options: '--model m --thinking low',
  },
};
const documented = Object.values(adapters).filter((a) => a.docs);
const missing = (id) => ['--read-only', '--model', '--effort'].filter((name) => adapters[id][{ '--read-only': 'noQuestion', '--model': 'noModel', '--effort': 'noEffort' }[name]]);

// What the fake saw must be the expected command, with the whole task in exactly one place.
function sameStart({ args, stdin, brief }, line, r, program) {
  const text = readFileSync(join(r.runDir, 'brief.md'), 'utf8');
  assert.ok(text.startsWith(TASK));
  const values = { '<brief>': join(r.runDir, 'brief.md'), '<task>': text };
  assert.deepEqual([program, ...args], line.split(' ').map((part) => values[part] ?? part.replace('<run>', r.runDir)));
  assert.equal(stdin, line.includes('<brief>') || line.includes('<task>') ? '' : text);
  if (line.includes('<brief>')) assert.equal(brief, text);
}

describe('agents from the documentation', { concurrency: 4 }, () => {
  it('all of them are in this test', () => {
    assert.deepEqual(documented.map((a) => a.id).sort(), Object.keys(EXPECTED).sort());
  });

  for (const a of documented) {
    const { edit, question, options } = EXPECTED[a.id];

    it(`${a.id}: starts an edit as documented, and says first that we have not run it`, async () => {
      const p = fake(a.program, ['Fixed.', 'Two lines.']);
      const r = await run(makeRepo(), ['--to', a.id, '--brief', '-', '--check', 'node --version'], p, TASK);
      assert.equal(r.result?.verdict, 'checks_passed', r.stdout + r.stderr);
      sameStart(p.seen(), edit, r, a.program);
      assert.equal(readFileSync(join(r.runDir, 'report.md'), 'utf8'), 'Fixed.\nTwo lines.\n');
      const shown = edit.replace('<brief>', join(r.runDir, 'brief.md')).replaceAll('<run>', r.runDir).replace('<task>', '"<the task>"');
      for (const part of [`We have not run ${a.name}.`, `\n  ${shown}\n`, a.risk, a.docs]) assert.ok(r.stderr.includes(part), `${part}\nis not in\n${r.stderr}`);
      assert.ok(r.stderr.indexOf('We have not run') < r.stderr.indexOf('is working'));
    });

    it(`${a.id}: an exit code other than 0 is agent_failed`, async () => {
      const r = await run(makeRepo(), ['--to', a.id, '--brief', '-'], fake(a.program, ['Fixed.'], { exit: 4 }), TASK);
      assert.equal(r.result?.verdict, 'agent_failed', r.stdout + r.stderr);
      assert.match(r.stdout, /exit code 4/);
    });

    if (question) {
      it(`${a.id}: starts a question as documented`, async () => {
        const p = fake(a.program, ['It is 2.'], { edits: false });
        const r = await run(makeRepo(), ['--to', a.id, '--read-only', '--brief', '-'], p, TASK);
        assert.equal(r.result?.verdict, 'answered', r.stdout + r.stderr);
        assert.match(r.stdout, /It is 2\./);
        sameStart(p.seen(), question, r, a.program);
      });
    }

    it(`${a.id}: passes on the options we know, and refuses the others before it starts`, async () => {
      const given = { ...(a.noModel ? {} : { model: 'm' }), ...(a.noEffort ? {} : { effort: 'low' }) };
      const job = { task: 't', briefPath: 'b', runDir: 'r' };
      assert.deepEqual(a.args({ ...job, ...given }), [...a.args(job), ...(options?.split(' ') ?? [])]);
      assert.equal(a.noQuestion, !question);
      for (const name of missing(a.id)) {
        const p = fake(a.program, []);
        const r = await run(makeRepo(), ['--to', a.id, name, ...(name === '--read-only' ? [] : ['x']), 'do it'], p);
        assert.equal(r.status, 2);
        assert.ok(r.stderr.includes(a.name) && r.stderr.includes(`${name} is refused`), r.stderr);
        assert.ok(!existsSync(join(p.dir, 'seen.json')));
      }
    });

    it(`${a.id}: has a link to the maker and a risk that names the option`, () => {
      assert.match(a.docs, /^https:\/\/\S+$/);
      const named = [...a.risk.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
      assert.ok(named.length && named.every((part) => ` ${edit} `.includes(` ${part} `)), a.risk);
      assert.match(a.risk, /^[^.]+(\.[^.\s]+)*[^.]*\.$/); // one sentence
    });
  }
});

describe('tools and prove', () => {
  const only = (p) => { const key = Object.keys(p.env).find((k) => k.toUpperCase() === 'PATH'); return { ...p.env, [key]: p.dir }; };

  it('tools says for each if it is installed, that we have not run it, the risk and the link', () => {
    const { stdout } = spawnSync(process.execPath, [CLI, 'tools'], { env: only(fake('goose', [])), encoding: 'utf8' }); // only this folder, so no real agent is asked
    for (const a of documented) {
      const [first, tested, risk, link] = stdout.slice(stdout.search(new RegExp(`^${a.id} `, 'm'))).split(/\r?\n/);
      assert.ok(first.includes(a.name) && first.endsWith(a.id === 'goose' ? ' installed (1.2.3)' : ' not installed'), first);
      assert.equal(tested.trim(), "tested: not run by us, from the maker's documentation, read on 2026-12-31");
      assert.ok(risk.includes(a.risk) && link.includes(a.docs));
    }
  });

  it('prove runs with them, and leaves the question out when there is no way that cannot edit', () => {
    const prove = (id, program) => {
      const out = join(folder(), 'report.json');
      const r = spawnSync(process.execPath, [CLI, 'prove', '--to', id, '--out', out], { cwd: folder(), env: fake(program, ['ok'], { edits: false }).env, encoding: 'utf8' });
      assert.ok(r.stderr.includes(`We have not run ${adapters[id].name}.`), r.stderr);
      return { ...r, report: JSON.parse(readFileSync(out, 'utf8')) };
    };
    const pi = prove('pi', 'pi').report;
    assert.deepEqual(pi.jobs.map((j) => j.got), ['no_change', 'answered', 'no_change', 'no_change', 'no_change']);
    assert.deepEqual([pi.agent, pi.adapter, pi.version], ['Pi', 'pi', '1.2.3']);
    const goose = prove('goose', 'goose');
    assert.deepEqual(goose.report.jobs.map((j) => j.got), ['no_change', 'no_change', 'no_change', 'no_change']);
    assert.match(goose.stderr, /job with a question is left out/);
    assert.match(goose.stdout, /1 of 4 jobs/);
    const refusedModel = spawnSync(process.execPath, [CLI, 'prove', '--to', 'goose', '--model', 'x'], { cwd: folder(), env: fake('goose', []).env, encoding: 'utf8' });
    assert.equal(refusedModel.status, 2);
    assert.match(refusedModel.stderr, /--model is refused/);
  });
});
