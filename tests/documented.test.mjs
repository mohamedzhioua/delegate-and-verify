// The agents that we have not run. What we know about them is data, so most of it is checked without starting anything.
// Where the tool is started, a fake program takes the place of the agent: a test must never start a real one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import documented from '../skills/delegate-and-verify/scripts/adapters/documented.mjs';
import { adapters } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { checkKnown, notRunByUs } from '../skills/delegate-and-verify/scripts/run.mjs';
import { UsageError } from '../skills/delegate-and-verify/scripts/snapshot.mjs';
import { CLI, fake, folder, makeRepo, run } from './helpers.mjs';

const TASK = '- Fix "it" & keep %PATH% $HOME `x`, é\nline 2 {task}';

// The whole command, written out once more, so that a change in the data is seen. <brief> and <run> stand for the task
// file and the run folder, <task> for "Your task: " and the task in one argument. Without <brief> and <task>: stdin.
const EXPECTED = {
  copilot: {
    edit: 'copilot -s --allow-tool=write --no-ask-user --no-auto-update',
    question: 'copilot -s --available-tools=view,grep,glob --no-ask-user --no-auto-update',
    model: '--model=m', effort: '--effort=low',
  },
  opencode: { edit: 'opencode run' },
  gemini: { edit: 'gemini --approval-mode=auto_edit' },
  antigravity: { edit: 'agy -p <task> --mode accept-edits' },
  grok: {
    edit: 'grok --no-auto-update --prompt-file <brief> --permission-mode dontAsk --allow Read --allow Grep --allow Edit --allow Write',
    question: 'grok --no-auto-update --prompt-file <brief> --permission-mode dontAsk --tools read_file,grep,list_dir',
    model: '--model m', effort: '--effort low',
  },
  devin: {
    edit: 'devin -p --prompt-file <brief> --permission-mode accept-edits',
    question: 'devin -p --prompt-file <brief> --permission-mode normal',
    model: '--model m',
  },
  aider: { edit: 'aider --message-file <brief> --yes-always --no-auto-commits --no-dirty-commits --no-gitignore --no-check-update --no-show-release-notes --no-suggest-shell-commands --no-detect-urls --chat-history-file <run>/aider.chat.history.md --input-history-file <run>/aider.input.history' },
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
  minimax: { edit: 'mcode exec --input - --permission smart --output-format text', model: '--model m', effort: '--effort low' },
  muse: {
    edit: 'muse exec --disable-approval --disable-shell --disable-request-user-input --prompt-file <brief>',
    question: 'muse exec --disable-write --disable-shell --disable-request-user-input --prompt-file <brief>',
    model: '--model m', effort: '--reasoning-effort low',
  },
  pi: {
    edit: 'pi --print --no-session --no-approve --no-mcp --tools read,grep,find,ls,edit,write',
    question: 'pi --print --no-session --no-approve --no-mcp --tools read,grep,find,ls',
    model: '--model m', effort: '--thinking low',
  },
};

// The options that say yes to everything, and the only agents that may have one: we found nothing milder for them.
const YES_TO_ALL = /(?<= )--(yolo|dangerously\S*|yes-always|auto-approve( true)?|allow-all\S*)(?= )/g;
const MAY_SAY_YES = { aider: ['--yes-always'], cline: ['--auto-approve true'], commandcode: ['--yolo'] };

const command = (line, { brief, task, run: runDir }) => line.split(' ').map((part) => ({ '<brief>': brief, '<task>': `Your task: ${task}` })[part] ?? part.replace('<run>', runDir));
const route = (line) => (line.includes('<brief>') ? 'file' : line.includes('<task>') ? 'argument' : 'stdin');

describe('the data of each agent', () => {
  it('all of them are in this test', () => {
    assert.deepEqual(documented.map((a) => a.id), Object.keys(EXPECTED));
  });

  for (const { id } of documented) {
    const a = adapters[id];
    const { edit, question, model, effort } = EXPECTED[id];
    const values = { brief: '/tmp/run/brief.md', task: TASK, run: '/tmp/run' };
    const start = { task: TASK, briefPath: values.brief, runDir: values.run };

    it(`${id}: the command, how the task goes in, and what is shown before the start`, () => {
      assert.deepEqual([a.program, ...a.args(start)], command(edit, values));
      assert.equal(a.takesBriefFile, route(edit) !== 'stdin'); // then stdin stays empty
      assert.equal(a.takesTaskArgument, route(edit) === 'argument');
      const shown = edit.replace('<brief>', values.brief).replaceAll('<run>', values.run).replace('<task>', '"Your task: <the task>"');
      assert.equal(notRunByUs(a, start), `We have not run ${a.name}. This command comes from its maker's documentation:\n  ${shown}\n  Risk: ${a.risk}\n  Docs: ${a.docs}`);
      if (!question) return;
      assert.deepEqual([a.program, ...a.args({ ...start, readOnly: true })], command(question, values));
      assert.equal(route(question), route(edit));
    });

    it(`${id}: passes on the options we know, and refuses the others`, () => {
      const added = (options) => a.args({ ...start, ...options }).slice(a.args(start).length).join(' ');
      for (const [name, options, known] of [['--read-only', { readOnly: true }, question], ['--model', { model: 'm' }, model], ['--effort', { effort: 'low' }, effort]]) {
        if (!known) assert.throws(() => checkKnown(a, options), (e) => e instanceof UsageError && e.message.includes(a.name) && e.message.includes(`${name} is refused`));
        else {
          checkKnown(a, options);
          if (!options.readOnly) assert.equal(added(options), known);
        }
      }
    });

    it(`${id}: a link to the maker, a risk that names the option, and no yes to everything unless it is on the list`, () => {
      assert.match(a.docs, /^https:\/\/\S+$/);
      const named = [...a.risk.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
      assert.ok(named.length && named.every((part) => ` ${edit} `.includes(` ${part} `)), a.risk);
      assert.match(a.risk, /^[^.]+(\.[^.\s]+)*[^.]*\.$/); // one sentence
      assert.deepEqual(` ${a.args(start).join(' ')} `.match(YES_TO_ALL) ?? [], MAY_SAY_YES[id] ?? []);
      if (question) assert.deepEqual(` ${a.args({ ...start, readOnly: true }).join(' ')} `.match(YES_TO_ALL), null);
    });
  }
});

describe('a real start, with a fake program', { concurrency: 4 }, () => {
  // What the fake saw must be the expected command, with the whole task in exactly one place.
  function sameStart({ args, stdin, brief }, line, r, program) {
    const file = join(r.runDir, 'brief.md');
    const text = readFileSync(file, 'utf8');
    assert.ok(text.startsWith(TASK));
    assert.deepEqual([program, ...args], command(line, { brief: file, task: text, run: r.runDir }));
    assert.equal(stdin, route(line) === 'stdin' ? text : '');
    if (route(line) === 'file') assert.equal(brief, text);
  }

  for (const [id, way] of [['copilot', 'by stdin'], ['grok', 'as a file'], ['antigravity', 'as an argument that does not begin with -'], ['aider', 'as a file, and its own files go to the run folder']]) {
    it(`${id}: the task arrives whole, ${way}`, async () => {
      const { name, program, risk } = adapters[id];
      const p = fake(program, ['Fixed.', 'Two lines.']);
      const r = await run(makeRepo(), ['--to', id, '--brief', '-', '--check', 'node --version'], p, TASK);
      assert.equal(r.result?.verdict, 'checks_passed', r.stdout + r.stderr);
      sameStart(p.seen(), EXPECTED[id].edit, r, program);
      assert.equal(readFileSync(join(r.runDir, 'report.md'), 'utf8'), 'Fixed.\nTwo lines.\n');
      const warning = r.stderr.indexOf(`We have not run ${name}.`);
      assert.ok(warning !== -1 && r.stderr.includes(risk) && warning < r.stderr.indexOf('is working'), r.stderr);
    });
  }

  it('a question starts the read-only command', async () => {
    const p = fake('devin', ['It is 2.'], { edits: false });
    const r = await run(makeRepo(), ['--to', 'devin', '--read-only', '--brief', '-'], p, TASK);
    assert.equal(r.result?.verdict, 'answered', r.stdout + r.stderr);
    assert.match(r.stdout, /It is 2\./);
    sameStart(p.seen(), EXPECTED.devin.question, r, 'devin');
  });

  it('an exit code other than 0 is agent_failed', async () => {
    const r = await run(makeRepo(), ['--to', 'goose', 'x'], fake('goose', ['Fixed.'], { exit: 4 }));
    assert.equal(r.result?.verdict, 'agent_failed', r.stdout + r.stderr);
    assert.match(r.stdout, /exit code 4/);
  });

  for (const option of [['--read-only'], ['--model', 'm'], ['--effort', 'low']]) {
    it(`${option[0]} is refused where we know no option for it, and nothing starts`, async () => {
      const p = fake('goose', []);
      const r = await run(makeRepo(), ['--to', 'goose', ...option, 'x'], p);
      assert.equal(r.status, 2);
      assert.ok(r.stderr.includes(`${option[0]} is refused`), r.stderr);
      assert.ok(!existsSync(join(p.dir, 'seen.json')));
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

  it('prove runs with them, and leaves the question out when there is no start that refuses edits', () => {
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
