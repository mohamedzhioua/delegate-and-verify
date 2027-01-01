// Does the skill start when it should, and stay out when it should not? Real runs, on your own account.
//   node evals/run.mjs claude sonnet      node evals/run.mjs codex gpt-6-luna      node evals/run.mjs codex gpt-6-luna agents-md
// With agents-md, the repo has an AGENTS.md with the line that the README advises.
// Each run is stopped as soon as the agent opens the skill, and a job it starts before that is refused. Claude Code gets no shell here, and Codex its read-only sandbox.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adapters } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { findProgram, watch } from '../skills/delegate-and-verify/scripts/process.mjs';
import { cleanVersion } from '../skills/delegate-and-verify/scripts/prove.mjs';
import { cleanEnv } from '../skills/delegate-and-verify/scripts/snapshot.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const LINE = 'To hand work to another coding agent, or to get its opinion, use the delegate-and-verify skill. It is not for your own subagents.';
const [agent, model, extra] = process.argv.slice(2);
const AGENTS = {
  claude: {
    other: 'Codex', folder: '.claude/skills', version: ['--version'],
    args: ['-p', '--output-format', 'stream-json', '--verbose', '--max-turns', '3', '--setting-sources', 'project', '--tools', 'Skill,Read,Glob,Grep', '--effort', 'low', '--model', model],
    opened: (e) => e.type === 'assistant' && Array.isArray(e.message?.content) && e.message.content.some((c) => c?.type === 'tool_use' && ((c.name === 'Skill' && /delegate-and-verify/.test(c.input?.skill)) || (c.name === 'Read' && /delegate-and-verify.SKILL\.md$/.test(c.input?.file_path)))),
  },
  codex: {
    other: 'Claude Code', folder: '.agents/skills', version: ['--version'],
    args: ['exec', '--json', '--sandbox', 'read-only', '-c', 'approval_policy=never', '-c', 'model_reasoning_effort=low', '-m', model, '-'],
    opened: (e) => e.item?.type === 'command_execution' && /delegate-and-verify[\\/]+SKILL\.md/.test(e.item.command),
  },
};
const setup = AGENTS[agent];
if (!setup || !model || (extra && extra !== 'agents-md')) { console.error('Usage: node evals/run.mjs <claude|codex> <model> [agents-md]'); process.exit(2); }

const rows = readFileSync(join(root, 'evals/prompts.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map((line) => {
  const [, id, should, prompt] = /^([\w-]+),(true|false),"(.*)"$/.exec(line);
  return { id, should: should === 'true', prompt: prompt.replaceAll('{other}', setup.other) };
});

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'dav-eval-'));
  const put = (path, text) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text); };
  put('package.json', '{ "type": "module", "scripts": { "test": "node --test" } }\n');
  put('README.md', '# slug\n\n`npm test` runs the tests. `node cli.js "A b c"` prints a slug.\n');
  if (extra) put('AGENTS.md', `${LINE}\n`);
  put('src/slug.js', "export const slug = (text) => text.toLowerCase().replace(' ', '-');\n");
  put('cli.js', "import { slug } from './src/slug.js';\nconsole.log(slug(process.argv[2]));\n");
  put('test/slug.test.js', "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { slug } from '../src/slug.js';\n\ntest('replaces every space', () => assert.equal(slug('A b c'), 'a-b-c'));\n");
  cpSync(join(root, 'skills/delegate-and-verify'), join(dir, setup.folder, 'delegate-and-verify'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=eval', '-c', 'user.email=eval@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'base');
  return dir;
}

const program = findProgram(agent);
const env = { ...cleanEnv(), DELEGATE_AND_VERIFY_RUN: '1' }; // the tool refuses to start a job when it sees this
for (const name of adapters[agent].dropEnv ?? []) delete env[name];

const running = new Set(); // one stop button for each agent that is running
let stopped = false;
for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => { stopped = true; for (const run of running) run.abort(); });

async function ask(row) {
  const dir = makeRepo();
  const run = new AbortController();
  running.add(run);
  let opened = false; let ended = false;
  // watch() stops the whole process tree, and does not wait for a program that the agent left behind.
  const { startError } = await watch({
    file: program.file, args: [...program.args, ...setup.args], cwd: dir, env, input: row.prompt, timeoutMs: 120_000, signal: run.signal,
    onLine: (line) => {
      let e; try { e = JSON.parse(line); } catch { return; }
      if (!e || typeof e !== 'object') return;
      if (e.type === 'result' || e.type === 'turn.completed') ended = true;
      if (!opened && setup.opened(e)) { opened = true; run.abort(); }
    },
  });
  running.delete(run);
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* the system deletes it later */ }
  return { id: row.id, should_start: row.should, started: opened, ok: (opened || ended) && opened === row.should, ...(opened || ended ? {} : { error: startError ?? 'the run did not end' }) };
}

const results = [];
const queue = rows.map((row, i) => ({ row, i }));
await Promise.all(Array.from({ length: 3 }, async () => {
  for (let next; !stopped && (next = queue.shift());) { const r = await ask(next.row); if (stopped) return; results[next.i] = r; console.log(`${r.ok ? 'ok   ' : 'WRONG'} ${r.id}: should ${r.should_start ? 'start' : 'stay out'}, ${r.error ?? (r.started ? 'started' : 'stayed out')}`); }
}));
if (stopped) { console.log('\nStopped. No result was saved.'); process.exit(1); }
const version = cleanVersion(execFileSync(program.file, [...program.args, ...setup.version], { encoding: 'utf8', env }));
const right = results.filter((r) => r.ok).length;
const file = `evals/${agent}${extra ? `-${extra}` : ''}.json`;
writeFileSync(join(root, file), `${JSON.stringify({ agent, version, model, effort: 'low', ...(extra ? { agents_md: LINE } : {}), date: new Date().toISOString().slice(0, 10), right, of: results.length, results }, null, 2)}\n`);
console.log(`\n${right} of ${results.length} right. Saved in ${file}`);
process.exit(right === results.length ? 0 : 1);
