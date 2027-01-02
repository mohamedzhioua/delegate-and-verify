#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { adapters, commandAdapter } from './adapters/index.mjs';
import { READ_ON } from './adapters/documented.mjs';
import { CannotStart, findProgram, watch } from './process.mjs';
import { prove } from './prove.mjs';
import { checkFolder, readEarlier, readReview, readResult } from './review.mjs';
import { exitCodeFor, runJob } from './run.mjs';
import { UsageError, cleanEnv } from './snapshot.mjs';

// The names in lines of six, for the help text.
function notRunNames() {
  const names = Object.values(adapters).filter((a) => a.docs).map((a) => a.id);
  const rows = [];
  while (names.length) rows.push(`${' '.repeat(25)}${names.splice(0, 6).join(', ')},`);
  return rows.join('\n');
}

const HELP = `delegate-and-verify: give a coding task to any coding agent and get back evidence, not a claim.

  delegate-and-verify run --to codex "median() is wrong for an even count of numbers" --allow "src/**" --check "npm test"
  delegate-and-verify run --to claude --brief task.md --allow src/billing --check "npm test"
  delegate-and-verify run --to codex --read-only "Why does the login test fail?"
  delegate-and-verify run --review <run folder> --to claude
  delegate-and-verify run --to command --brief task.md --check "npm test" -- my-agent --file "{brief}"
  delegate-and-verify tools
  delegate-and-verify prove --to codex

run: start one job and print one verdict
  --to <name>            codex or claude (run for real by us),
                         or one that we have not run, started as its maker documents it:
${notRunNames()}
                         or command (any other agent: put its command after --; {brief} is the task file, {task} the task itself)
  "<task>"               the task as text, or:
  --brief <file>         the task from a file (- reads it from stdin)
  --allow <pattern>      a file, folder or pattern the agent may change, from the repo root; repeat for more. * ** and ? are special, [ ] are not
  --check <command>      a command that must exit 0 after the job; repeat for more
  --read-only            ask a question; any changed file is a problem (refused when we know no start that refuses edits)
  --continue <run folder>  go on in the session of an earlier job (Codex and Claude Code), for a correction; the verdict covers the whole task,
                         and --allow, --must-change, --check, --test-report, --test-the-tests, --model and --effort are taken over unless given again (--read-only too, while there
                         were only questions)
  --review <run folder>  let the agent named with --to review an earlier job: it gets the task and the patch, not the report,
                         and may not change a file; without a task text, --brief, --allow, --check and --continue
  --cd <folder>          work in this folder (default: here)
  --timeout <time>       stop the agent after this long (default 60m)
  --silence <time>       stop the agent when it prints nothing for this long (default 10m for Codex and Claude Code, off for all others; 0 = off)
  --check-timeout <time> stop one check after this long (default 15m)
  --must-change <pattern>  a file, folder or pattern of which every file must be changed by the job; repeat for more. One that is as it was
                         makes the verdict incomplete
  --test-report <path>   the JUnit XML file (or the folder with them) that your checks write: tests that passed before the job and are
                         skipped or gone now are listed by name; repeat for more
  --test-the-tests       when all is green, run the checks again in a copy outside the repo: the new tests on the old code, the old tests
                         on the new code, and the change with one part taken back at a time (at most 10). It never changes the verdict.
                         It copies the installed packages and can run every check 14 more times. What a check does outside its folder
                         (a database, an install) happens again too
  --worktree             do the whole job in a copy of the project in the run folder, with your uncommitted files and the installed packages.
                         So you can go on working in your folder, or start a second job. You take the patch over with git apply
  --bring <path>         with --worktree: also copy this file or folder that Git ignores, such as .env; repeat for more
  --no-baseline          do not run the checks before the job
  --model, --effort      passed to the agent (refused when we know no option for it)
  --out <folder>         where to save the run (default: a new temporary folder)

tools: the built-in agents, what is installed here, and how each was tested
prove: run five small real jobs with one agent in a temporary repo and write a report (four when --read-only is refused)
  --to, --model, --effort, --out <file>, --name <agent name, for "command">

Verdicts (exit code): checks_passed, answered (0); unverified (3);
  no_change, incomplete, out_of_scope, checks_failed, git_state_changed, agent_failed, stalled, timed_out, stopped, not_started (1);
  a mistake in the command, or a repo this tool cannot handle (2, and the agent was not started).
`;

const OPTIONS = {
  to: { type: 'string' }, brief: { type: 'string' }, allow: { type: 'string', multiple: true }, check: { type: 'string', multiple: true },
  'read-only': { type: 'boolean' }, cd: { type: 'string' }, timeout: { type: 'string' }, silence: { type: 'string' }, 'check-timeout': { type: 'string' },
  'no-baseline': { type: 'boolean' }, 'must-change': { type: 'string', multiple: true }, 'test-report': { type: 'string', multiple: true }, 'test-the-tests': { type: 'boolean' }, worktree: { type: 'boolean' }, bring: { type: 'string', multiple: true }, model: { type: 'string' }, effort: { type: 'string' }, out: { type: 'string' }, name: { type: 'string' },
  continue: { type: 'string' }, review: { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
};

export function parseTime(text, option) {
  const m = /^(\d+(?:\.\d+)?)(s|m|h)?$/.exec(text);
  if (!m || (!m[2] && Number(m[1]) !== 0)) throw new UsageError(`${option} "${text}" is not a time. Write it like 90s, 30m or 2h.`);
  const ms = Number(m[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[m[2] ?? 's'];
  if (ms > 24 * 3_600_000) throw new UsageError(`${option} can be at most 24h.`);
  return ms;
}

// The npx of some npm versions is a PowerShell script, and PowerShell takes the "--" away before the script sees it. So we never get what the user typed.
const NO_COMMAND = '--to command needs the agent command after --, for example: --to command -- my-agent --file "{brief}"';
const NO_DASHES = 'PowerShell can lose the "--" before the agent command. There, write npx.cmd in place of npx, or put the two dashes in quotes: \'--\'';

function pickAdapter(to, command) {
  if (!to) throw new UsageError('Say who should do the work: --to codex, --to claude, or --to command -- <any agent command>.');
  if (to === 'command') {
    if (!command.length) throw new UsageError(NO_COMMAND);
    return commandAdapter(command);
  }
  if (!Object.hasOwn(adapters, to)) throw new UsageError(`"${to}" is not built in (built in: ${Object.keys(adapters).join(', ')}). Any other agent works with: --to command -- <its command>`);
  if (command.length) throw new UsageError('A command after -- is only for --to command.');
  return adapters[to];
}

// The earlier job, from its result.json. What is not given again is taken over from it.
function readSession(folder, v, cwd) {
  const { to } = v;
  const old = readResult(folder, 'continue');
  const { id, session } = old.agent ?? {};
  if (!adapters[id]?.canContinue) throw new UsageError(`A job of ${old.agent?.name ?? 'this agent'} cannot be continued. Start a new job and say what is wrong.`);
  if (to && to !== id) throw new UsageError(`That job was done by ${id}, so it cannot continue with ${to}.`);
  if (typeof session !== 'string' || !/^\w[\w-]*$/.test(session)) throw new UsageError('That job has no session to continue. Start a new job.');
  checkFolder(old, cwd, 'Continue');
  const earlier = readEarlier(old, folder);
  if (v.worktree && !old.worktree) throw new UsageError('That job ran in your folder, and --continue goes on there, so --worktree does not apply.');
  if (v.bring) throw new UsageError('--bring is only for the first job of a --worktree.');
  const readOnly = v['read-only'] ?? (!v.allow && !v.check && earlier.onlyQuestions);
  const known = { model: old.agent.model, effort: old.agent.effort, ...(readOnly ? {} : { allow: earlier.scope, 'must-change': earlier.mustChange, check: earlier.checks.map((c) => c.command), ...(v['no-baseline'] ? {} : { 'test-report': earlier.testReports }) }) };
  const taken = Object.entries(known).filter(([name, value]) => v[name] === undefined && value?.length);
  const words = taken.flatMap(([name, value]) => [value].flat().map((one) => `--${name} ${one}`));
  const again = !readOnly && earlier.testTheTests && !v['test-the-tests'];
  if (again) words.push('--test-the-tests');
  if (readOnly && !v['read-only']) words.push('--read-only (give --allow or --check for a job that may change files)');
  return { to: id, session, earlier, readOnly, folder: old.folder, copy: old.worktree ?? false, ...v, ...Object.fromEntries(taken), testTests: again || v['test-the-tests'], takenOver: words.length ? `Taken over from ${folder}: ${words.join(' ')}` : null };
}

function readStdin() {
  try { return readFileSync(0, 'utf8'); } catch { return ''; }
}

// Text from the agent may hold codes that move the cursor or clear the screen, and so fake a verdict.
const plain = (text) => text.replaceAll('\t', '  ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '');

// Word for word from the log of a check that failed (without stack lines), or from Git. The mark in front shows that the tool did not write it.
const quote = (lines, most, indent = '    ') => [...lines.slice(0, most).map((line) => `${indent}| ${line.length > 160 ? `${line.slice(0, 160)}...` : line}`), ...(lines.length > most ? [`${indent}  and ${lines.length - most} more`] : [])];
const lastLinesOf = (run, most = 20, indent) => (run?.lastLines ? quote(run.lastLines.split('\n').slice(-most), most, indent) : []);
const inShell = (path) => (process.platform === 'win32' || !/["$`\\]/.test(path) ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`);
const some = (names, most = 20) => `${names.slice(0, most).join(', ')}${names.length > most ? ` and ${names.length - most} more` : ''}`;

const WHY_NOT = {
  copy: (c) => `It ${c.control ? `also fails in a copy of the files from after the job (exit ${c.control.exitCode ?? 'none'}). So the reason may be the copy: it has no other file that Git ignores (.env, build output), it is no Git repo, and a port or a database may be in use. Log: ${c.control.log}` : 'did not end by itself.'}`,
  'not from the copy': () => 'It passes there, and still passes when the changed files are taken away. So it does not read them from the copy (a link to the installed project, a fixed path), it does not use them, or it cannot fail any more.',
  'new settings': () => 'It passes there, but the job also changed settings, packages or a file that the check starts, and with the old ones the new tests may not have run.',
  'nothing to take away': () => 'It passes there, but nothing could be taken away to make sure that the check reads the copy.',
  'fewer tests': (c) => `It passes there, but only ${c.run.tests} tests ran in the copy. Some may be skipped there, for example without a file that Git ignores (.env).`,
  time: () => 'It ran out of time (--check-timeout).',
  interrupted: () => 'It was interrupted.',
};

function renderTestTheTests({ testTheTests: t, task, checks }) {
  const before = task.joined ? 'the first job' : 'the job';
  const left = t.left ? [`  The copy could not be deleted: ${t.left}`] : [];
  if (t.reason) return [`The tests were not tested: ${t.reason}.`, ...left];
  const out = ['Testing the tests: the same checks in a copy of the project. This never changes the verdict'];
  const question = (title, q, where, text) => {
    if (q.reason) { out.push(`  ${title}: not tried, because ${q.reason}.`); return; }
    out.push(`  ${title}: ${some(q.files, 3)}${where}`);
    for (const c of q.checks) out.push(...(c.outcome === 'not_tested' ? [`    ${c.command}: could not be tried. ${WHY_NOT[c.why](c)}`] : text[c.outcome](c)));
  };
  question('New tests on the old code', t.oldCode, `, on the files from before ${before}`, {
    fails: (c) => [
      `    ${c.command}: fails there (exit ${c.run.exitCode}), and passes in a copy with the change. So most likely the new tests need the change. It fails like this. Is it the assertion of a new test, or only an import or a missing name?`,
      ...lastLinesOf(c.run, 12, '      '), `      Log: ${c.run.log}`],
    passes: (c) => [`    ${c.command}: ${t.oldCode.outcome === 'passes' ? 'PASSES THERE TOO' : 'passes there too'}, and fails when the changed files are taken away. So no test that it runs from the copy fails without the change.`],
  });
  if (t.oldCode.newTests.length && t.oldCode.outcome !== 'not_tested') {
    out.push('    The new tests there, by the report:');
    for (const n of t.oldCode.newTests.slice(0, 20)) out.push(`      ${n.name.slice(0, 200)}: ${{ passed: 'PASSED there too', failed: `${n.word}${n.message ? `: ${n.message.slice(0, 200)}` : ''}` }[n.result] ?? n.result}`);
    if (t.oldCode.newTests.length > 20) out.push(`      and ${t.oldCode.newTests.length - 20} more, all in result.json`);
  }
  question('Old tests on the new code', t.oldTests, `, as before ${before}`, {
    fails: (c) => [
      `    ${c.command}: FAILS THERE (exit ${c.run.exitCode}), and passes with the tests from after the job. So this green check needed the tests to change. A new test may need what was added to these files. If not, and the task did not ask for another behaviour, an old test or helper was weakened.`,
      ...lastLinesOf(c.run, 12, '      '), `      Log: ${c.run.log}`],
    passes: (c) => [`    ${c.command}: passes there too. So it did not need the changes in these test files.`],
  });
  if (t.oldTests.failing.length) out.push(`    Failed there, by the report: ${some(t.oldTests.failing)}`);
  const { parts: p } = t;
  if (p.reason) out.push(`  Parts of the change, taken back one at a time: not tried, because ${p.reason}.`);
  else {
    out.push(`  Parts of the change, taken back one at a time: ${p.tried} of ${p.total} tried${p.tried < p.total ? ' (at most 10, and no new one after 15 minutes)' : ''}${p.stopped ? `. It ended early: ${p.stopped}` : ''}`);
    if (p.noticed) {
      out.push(`    Without ${p.noticed} of them a check fails. That shows that they are used, not that they are tested well: code that no longer compiles fails too.`);
      const green = checks.filter((c) => c.state === 'failed before, passes now').map((c) => `"${c.command}"`);
      if (green.length) out.push(`    ${green.join(' and ')} failed before ${before} and ${green.length > 1 ? 'pass' : 'passes'} now. Are these the repair, or something that only tests use?${checks.length > 1 ? ' Each line names the first check that fails. The checks after it were not run.' : ''}`);
      const small = (lines) => ['-', '+'].every((sign) => lines.filter((line) => line[0] === sign).length < 4);
      for (const n of p.needed) out.push(`      ${n.path}, ${n.place}${checks.length > 1 ? `: "${n.check}" fails` : ''}`, ...(green.length && small(n.lines) ? quote(n.lines, 6, '        ') : []));
    }
    if (p.unnoticed.length) {
      out.push(`    Without ${p.unnoticed.length} of them EVERY CHECK STILL PASSES:`);
      for (const u of p.unnoticed) out.push(`      ${u.path}, ${u.place}`, ...quote(u.lines, 6, '        '));
      out.push('    No check notices these parts. They may be untested, or the checks may not need them: a comment, a rename, a text, code that does the same as before. Or a check reads the file from another place than the copy.');
    }
    if (p.others.length) out.push(`    Not tried: ${some(p.others, 5)} (deleted, binary, only the mode changed, or a text for people)`);
  }
  return [...out, ...left];
}

function renderTestReport(t) {
  if (t.reason) return [`Tests by name: NOT COMPARED, ${t.reason} (--test-report ${t.paths.join(', ')}).${t.notRead.length ? ` Not readable as JUnit XML: ${some(t.notRead, 5)}` : ''}`];
  const out = [`Tests by name, by the report that the checks wrote: ${t.passedBefore} passed before the job, ${t.passedNow} now`];
  const list = (title, names) => { if (names.length) out.push(`  ${title}:`, ...names.slice(0, 20).map((name) => `    ${name.slice(0, 200)}`), ...(names.length > 20 ? [`    and ${names.length - 20} more, all in result.json`] : [])); };
  list('Passed before, SKIPPED now', t.skipped);
  list('Passed before, GONE now (a renamed test is here and under "New")', t.gone);
  if (t.notSeen?.length) list('Passed before, NOT SEEN now (their report file was not written again)', t.notSeen);
  list('New', t.added);
  list('FAILED now', t.failed);
  if (t.notWritten.length) out.push(`  Written before the job and NOT WRITTEN now: ${some(t.notWritten, 5)}`);
  if (t.notRead.length) out.push(`  Not readable as JUnit XML: ${some(t.notRead, 5)}`);
  return out;
}

export function render(r) {
  const out = [`Verdict: ${r.verdict}`];
  for (const p of r.problems) out.push(`  - ${p.message}`);
  for (const note of r.notes) out.push(`  Note: ${note}`);
  if (r.worktree) {
    out.push('', ...(r.verdict === 'not_started' ? [`The copy for this job: ${r.worktree.folder}`] : [`The job ran in a copy: ${r.worktree.folder}`, '  The agent and the checks were started there. This tool wrote nothing into your folder.']));
    if (r.worktree.brought.length) out.push(`  Brought into the copy: ${some(r.worktree.brought, 10)}`);
    if (r.worktree.missing.length) out.push(`  Not in the copy, because Git ignores them (--bring <path> copies one): ${some(r.worktree.missing, 10)}`);
    if (r.worktree.repos?.length) out.push(`  Empty in the copy, because each is a Git repo of its own: ${some(r.worktree.repos, 10)}`);
    if (r.worktree.outside?.length) out.push(`  Links that lead out of the copy, as they do in your folder (writing there changes the real files): ${some(r.worktree.outside, 5)}`);
    if (r.worktree.unwatched.length) out.push(`  In the copy as Git knows them, without your edits, because you told Git to stop watching them: ${some(r.worktree.unwatched, 10)}`);
  }
  if (r.verdict === 'answered') out.push('', readFileSync(r.paths.report, 'utf8').trim());
  if (r.files.length) {
    out.push('', `Changed ${r.files.length} file(s)${r.changedNow ? ' since before the first job' : ''}${r.readOnly ? '' : r.scope ? `, allowed: ${r.scope.join(', ')}` : ', scope: not limited (no --allow)'}`);
    for (const f of r.files.slice(0, 40)) out.push(`  ${f.change.padEnd(9)} ${f.path}${r.outOfScope.includes(f.path) ? '   <- outside the allowed files' : ''}`);
    if (r.files.length > 40) out.push(`  ... and ${r.files.length - 40} more, all in result.json`);
  }
  if (r.changedNow?.length) out.push(`  This job changed: ${r.changedNow.slice(0, 20).join(', ')}${r.changedNow.length > 20 ? ` and ${r.changedNow.length - 20} more` : ''}`);
  if (r.checks.length) {
    out.push('', r.task.joined ? 'Checks ("before" is before the first job)' : 'Checks');
    for (const c of r.checks) {
      const tests = Number.isInteger(c.after?.tests) ? `, ${c.after.tests} test${c.after.tests === 1 ? '' : 's'} ran${Number.isInteger(c.before?.tests) ? `, ${c.before.tests} before` : ''}` : '';
      out.push(`  ${c.command}: ${c.state}${c.after ? ` (exit ${c.after.exitCode ?? 'none'}, ${c.after.seconds} s, ${c.after.outputLines} lines of output${tests})` : ''}`, ...lastLinesOf(c.after));
      if (c.state === 'failed before, passes now' && c.before.lastLines) out.push('    Before the job it failed like this:', ...lastLinesOf(c.before, 8));
    }
  }
  if (r.testReport) out.push('', ...renderTestReport(r.testReport));
  if (r.testTheTests) out.push('', ...renderTestTheTests(r));
  if (r.lookAtFirst.length) {
    out.push('', 'Look at these first');
    let most = 15; // old lines in all. The new ones of a small change, at most 3, come on top
    for (const f of r.lookAtFirst) {
      const lines = f.gone?.length && most > 0 ? quote([...f.gone.map((line) => `- ${line}`), ...(f.now ?? []).map((line) => `+ ${line}`)], f.now ? 6 : Math.min(5, most)) : [];
      most -= f.now ? f.gone.length : lines.length;
      out.push(`  ${f.path}: ${f.why}`, ...lines);
    }
  }
  const list = (title, names) => { if (names.length) out.push('', title, ...names.slice(0, 20).map((n) => `  ${n}`), ...(names.length > 20 ? [`  ... and ${names.length - 20} more, all in result.json`] : [])); };
  list('Changed by the agent, and then again between the jobs (both are in the patch)', r.task.mixed);
  list('Changed between the jobs, it is not known by whom (not in the patch, not judged)', r.task.others);
  list('Changed while the checks of an earlier job ran (not in the patch)', r.task.byChecks.filter((path) => !r.changedByChecks.includes(path)));
  list('New files that Git ignores (not in the patch, not compared with --allow)', r.newIgnored);
  list('Files that Git ignores, changed or deleted during the job (not in the patch, not compared with --allow)', r.changedIgnored);
  list('Changed while the checks ran (not in the patch)', r.changedByChecks);
  if (r.notInspected.length) out.push('', `Not inspected (submodules, nested repos, or files Git was told to stop watching): ${r.notInspected.join(', ')}`);
  if (r.lastLines) out.push('', 'Last lines from the agent', ...r.lastLines.split('\n').map((l) => `  ${l}`));
  if (r.meaning) out.push('', r.meaning);
  if (r.worktree) {
    if (!r.files.length) out.push('');
    else if (!['checks_passed', 'unverified'].includes(r.verdict)) out.push('', 'The change is only in the copy, and it is not ready to take over. Correct it, or read patch.diff.');
    else out.push('', 'The change is only in the copy. To take it over into your folder:', `  git -C ${inShell(r.worktree.top)} apply ${inShell(r.paths.patch)}`, r.doesNotFit ? `  IT DOES NOT FIT your folder as it is now: ${r.doesNotFit}` : '  It fits your folder as it is now.');
    out.push(`  The copy stays for --continue and --review. When you need neither, delete ${r.worktree.run}`);
  }
  out.push('', `Saved in ${r.runDir}`);
  return plain(out.join('\n'));
}

async function showTools() {
  for (const adapter of Object.values(adapters)) {
    let state = 'not installed';
    try {
      const program = findProgram(adapter.program);
      let text = '';
      let errors = '';
      const end = await watch({ file: program.file, args: [...program.args, '--version'], env: cleanEnv(), timeoutMs: 15_000, onOut: (c) => { text += c; }, onErr: (c) => { errors += c; } });
      const line = (text.trim() || errors.trim()).split(/\r?\n/)[0];
      state = end.exitCode === 0 ? `installed (${line || 'no version shown'})` : `found, but asking for its version failed (exit code ${end.exitCode ?? 'none'}${line ? `: ${line}` : ''})`; // VS Code puts a stub named copilot on PATH
    } catch (error) {
      if (error instanceof CannotStart) state = `found, but ${error.message}`;
    }
    console.log(`${adapter.id.padEnd(11)} ${adapter.name.padEnd(22)} ${state}\n            tested: ${adapter.tested ?? `not run by us, from the maker's documentation, read on ${READ_ON}`}${adapter.docs ? `\n            risk:   ${adapter.risk}\n            docs:   ${adapter.docs}` : ''}`);
  }
  console.log('\nAny other agent that can edit files without asking works with --to command, too.');
}

async function main(argv) {
  const cut = argv.indexOf('--');
  const command = cut === -1 ? [] : argv.slice(cut + 1);
  let parsed;
  try {
    parsed = parseArgs({ args: cut === -1 ? argv : argv.slice(0, cut), options: OPTIONS, allowPositionals: true });
  } catch (error) {
    const agentIsCommand = argv.some((word, i) => word === '--to=command' || (word === 'command' && argv[i - 1] === '--to'));
    throw new UsageError(cut === -1 && agentIsCommand ? `${error.message}\n${NO_DASHES}` : error.message);
  }
  const { values: v, positionals: [action, ...rest] } = parsed;
  if (v.version) return console.log(JSON.parse(readFileSync(new URL('./version.json', import.meta.url), 'utf8')).version);
  if (v.help || !action || action === 'help') return console.log(HELP);
  if (action === 'tools') return showTools();
  if (action !== 'run' && action !== 'prove') throw new UsageError(`"${action}" is not a command. Use run, tools or prove.`);
  if (cut === -1 && v.to === 'command' && v.continue === undefined) throw new UsageError(`${NO_COMMAND}\nDid you write it? ${NO_DASHES}`);

  const abort = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => abort.abort());
  const log = (text) => console.error(`[delegate-and-verify] ${text}`);
  const cwd = resolve(v.cd ?? '.');
  if (v.review !== undefined) {
    if (action === 'prove') throw new UsageError('--review is only for run.');
    if (rest.length || ['brief', 'allow', 'must-change', 'check', 'test-report', 'test-the-tests', 'continue'].some((name) => v[name] !== undefined)) throw new UsageError('--review writes the task itself and allows no change, so it takes no task text, --brief, --allow, --must-change, --check, --test-report, --test-the-tests or --continue.');
  }
  const old = v.continue === undefined ? null : readSession(resolve(v.continue), v, cwd);
  if (old && action === 'prove') throw new UsageError('--continue is only for run.');
  const review = v.review === undefined ? null : readReview(resolve(v.review), cwd);
  const adapter = pickAdapter(old?.to ?? v.to, command);
  const shared = { adapter, model: (old ?? v).model, effort: (old ?? v).effort, signal: abort.signal, log };

  if (action === 'prove') {
    if (rest.length) throw new UsageError(`Unexpected text: ${rest.join(' ')}`);
    const ok = await prove({ ...shared, name: v.name, out: v.out && resolve(v.out) });
    process.exitCode = ok ? 0 : 1;
    return;
  }

  if (rest.length > 1) throw new UsageError(`The task arrived in ${rest.length} pieces, so nothing was started. Quotes inside a task confuse some shells: put the task in a file and use --brief <file>.`);
  if (rest.length && v.brief) throw new UsageError('Give the task once: as text, or with --brief.');
  let brief = review?.brief ?? rest[0];
  if (v.brief) {
    try { brief = v.brief === '-' ? readStdin() : readFileSync(v.brief, 'utf8'); } catch { throw new UsageError(`Could not read the task file ${v.brief}.`); }
  }
  if (old?.takenOver) log(plain(old.takenOver));
  const time = (key) => (v[key] === undefined ? undefined : parseTime(v[key], `--${key}`));
  const result = await runJob({
    ...shared, brief, cwd: old?.copy ? old.folder : review?.cwd ?? cwd, worktree: (old ? old.copy : review?.worktree) || Boolean(v.worktree), bring: v.bring, session: old?.session, earlier: old?.earlier, reviews: review?.folder, allow: (old ?? v).allow, checks: (old ?? v).check, readOnly: review ? true : old ? old.readOnly : v['read-only'], baseline: !v['no-baseline'], mustChange: (old ?? v)['must-change'], testReports: (old ?? v)['test-report'], testTests: old ? old.testTests : v['test-the-tests'],
    timeoutMs: time('timeout'), silenceMs: time('silence'), checkTimeoutMs: time('check-timeout'), out: v.out,
  });
  if (review) console.log(plain(`Review of ${review.folder}: written by ${review.writer}, verdict ${review.verdict}, reviewed by ${adapter.name}`).replaceAll('\n', ' '));
  console.log(render(result));
  process.exitCode = exitCodeFor(result.verdict);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof UsageError ? `delegate-and-verify: ${error.message}` : error);
  process.exitCode = error instanceof UsageError ? 2 : 1;
});
