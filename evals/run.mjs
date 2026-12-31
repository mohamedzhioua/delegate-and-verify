// Does the skill start when it should, and stay out when it should not? Real runs, on your own account.
//   node evals/run.mjs claude sonnet      node evals/run.mjs codex gpt-6-luna
// Each run is stopped as soon as the agent opens the skill, so no job starts. Claude Code gets no shell here, and Codex its read-only sandbox.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findProgram, stopTree } from '../skills/delegate-and-verify/scripts/process.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const [agent, model] = process.argv.slice(2);
const AGENTS = {
  claude: {
    other: 'Codex', folder: '.claude/skills', version: ['--version'],
    args: ['-p', '--output-format', 'stream-json', '--verbose', '--max-turns', '3', '--setting-sources', 'project', '--tools', 'Skill,Read,Glob,Grep', '--effort', 'low', '--model', model],
    opened: (e) => e.type === 'assistant' && e.message.content.some((c) => c.type === 'tool_use' && ((c.name === 'Skill' && /delegate-and-verify/.test(c.input.skill)) || (c.name === 'Read' && /delegate-and-verify.SKILL\.md$/.test(c.input.file_path)))),
  },
  codex: {
    other: 'Claude Code', folder: '.agents/skills', version: ['--version'],
    args: ['exec', '--json', '--sandbox', 'read-only', '-c', 'model_reasoning_effort=low', '-m', model, '-'],
    opened: (e) => e.item?.type === 'command_execution' && /delegate-and-verify[\\/]+SKILL\.md/.test(e.item.command),
  },
};
const setup = AGENTS[agent];
if (!setup || !model) { console.error('Usage: node evals/run.mjs <claude|codex> <model>'); process.exit(2); }

const rows = readFileSync(join(root, 'evals/prompts.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map((line) => {
  const [, id, should, prompt] = /^([\w-]+),(true|false),"(.*)"$/.exec(line);
  return { id, should: should === 'true', prompt: prompt.replaceAll('{other}', setup.other) };
});

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'dav-eval-'));
  const put = (path, text) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text); };
  put('package.json', '{ "type": "module", "scripts": { "test": "node --test" } }\n');
  put('README.md', '# slug\n\n`npm test` runs the tests. `node cli.js "A b c"` prints a slug.\n');
  put('src/slug.js', "export const slug = (text) => text.toLowerCase().replace(' ', '-');\n");
  put('cli.js', "import { slug } from './src/slug.js';\nconsole.log(slug(process.argv[2]));\n");
  put('test/slug.test.js', "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { slug } from '../src/slug.js';\n\ntest('replaces every space', () => assert.equal(slug('A b c'), 'a-b-c'));\n");
  cpSync(join(root, 'skills/delegate-and-verify'), join(dir, setup.folder, 'delegate-and-verify'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=eval', '-c', 'user.email=eval@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'base');
  return dir;
}

const program = findProgram(agent);
function ask(row) {
  const dir = makeRepo();
  return new Promise((done) => {
    let opened = false; let ended = false; let rest = '';
    const child = spawn(program.file, [...program.args, ...setup.args], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'], detached: process.platform !== 'win32' });
    const timer = setTimeout(() => stopTree(child.pid), 120_000);
    child.stdin.end(row.prompt);
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      const lines = (rest + chunk).split('\n'); rest = lines.pop();
      for (const line of lines) {
        let e; try { e = JSON.parse(line); } catch { continue; }
        if (e.type === 'result' || e.type === 'turn.completed') ended = true;
        if (!opened && setup.opened(e)) { opened = true; stopTree(child.pid); }
      }
    });
    child.on('close', () => {
      clearTimeout(timer);
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* the system deletes it later */ }
      done({ id: row.id, should_start: row.should, started: opened, ok: (opened || ended) && opened === row.should, ...(opened || ended ? {} : { error: 'the run did not end' }) });
    });
  });
}

const results = [];
const queue = rows.map((row, i) => ({ row, i }));
await Promise.all(Array.from({ length: 3 }, async () => {
  for (let next; (next = queue.shift());) { const r = await ask(next.row); results[next.i] = r; console.log(`${r.ok ? 'ok   ' : 'WRONG'} ${r.id}: should ${r.should_start ? 'start' : 'stay out'}, ${r.error ?? (r.started ? 'started' : 'stayed out')}`); }
}));
const version = execFileSync(program.file, [...program.args, ...setup.version], { encoding: 'utf8' }).trim();
const right = results.filter((r) => r.ok).length;
writeFileSync(join(root, `evals/${agent}.json`), `${JSON.stringify({ agent, version, model, effort: 'low', date: new Date().toISOString().slice(0, 10), right, of: results.length, results }, null, 2)}\n`);
console.log(`\n${right} of ${results.length} right. Saved in evals/${agent}.json`);
process.exit(right === results.length ? 0 : 1);
