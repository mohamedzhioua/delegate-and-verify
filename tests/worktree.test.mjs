// --worktree: the job runs in its own copy. What happens in the user's folder meanwhile is not the agent's work, and the other way round.
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, it } from 'node:test';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { render } from '../skills/delegate-and-verify/scripts/cli.mjs';
import { copyPackages } from '../skills/delegate-and-verify/scripts/copy.mjs';
import { leadEnv, refuseLeadBack } from '../skills/delegate-and-verify/scripts/worktree.mjs';
import { CHECK, fake, folder, git, job, makeRepo, patch, paths, refused, run } from './helpers.mjs';
import { FIX, GOOD, WEAK, outcomes, project, put, sum, tryIt } from './trial-project.mjs';

const all = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath ?? f.path, f.name)).sort().map((file) => [file.slice(dir.length), readFileSync(file).toString('base64')]));
const own = { worktree: true };
// An agent from a piece of code, and ME is the folder of the user.
const coded = (dir, code, options) => {
  const script = join(folder(), 'agent.cjs');
  writeFileSync(script, `const fs = require('fs'); const ME = ${JSON.stringify(dir)}; ${code}; console.log('done');`);
  return job(dir, [], { adapter: commandAdapter([process.execPath, script]), ...own, ...options });
};
const EDIT = "fs.writeFileSync('src/add.cjs', fs.readFileSync('src/add.cjs', 'utf8').replace('a - b', 'a + b'))";

describe('--worktree', { concurrency: 3 }, () => {
  it('leaves the folder of the user as it is, byte for byte, and has their unfinished work in the copy', async () => {
    const dir = makeRepo();
    appendFileSync(join(dir, 'src/add.cjs'), '// my unfinished line\n');
    writeFileSync(join(dir, 'staged.txt'), 'staged\n');
    git(dir, 'add', 'staged.txt');
    writeFileSync(join(dir, 'new é.txt'), 'new\n');
    const before = all(dir);
    const r = await coded(dir, `${EDIT}; fs.writeFileSync('seen.txt', [fs.readFileSync('src/add.cjs', 'utf8').includes('my unfinished'), fs.existsSync('staged.txt'), fs.existsSync('new é.txt'), process.cwd().startsWith(ME)].join(' '))`, { allow: ['src', 'seen.txt'], checks: [CHECK] });
    assert.equal(r.verdict, 'checks_passed', render(r));
    assert.deepEqual(all(dir), before);
    assert.deepEqual(paths(r), ['seen.txt', 'src/add.cjs']);
    assert.match(patch(r), /^\+true true true false$/m);
    assert.doesNotMatch(patch(r), /^[-+].*my unfinished/m);
    assert.match(render(r), /The job ran in a copy: .*\n {2}The agent and the checks were started there\. This tool wrote nothing into your folder\./);
    assert.match(r.meaning, /your checks exit 0 in the copy \(not in your folder\)/);

    // The command that the report prints, from a folder inside the repo.
    assert.match(render(r), /It fits your folder as it is now\./);
    git(join(dir, 'src'), '-C', r.worktree.top, 'apply', r.paths.patch);
    assert.match(readFileSync(join(dir, 'src/add.cjs'), 'utf8'), /a \+ b;\n\/\/ my unfinished line/);
  });

  it('does not count what the user edits meanwhile, and says when the change does not fit any more', async () => {
    const dir = makeRepo();
    const other = await coded(dir, `${EDIT}; fs.appendFileSync(ME + '/notes.md', 'mine'); fs.writeFileSync(ME + '/mine.txt', '')`, { allow: ['src'], checks: [CHECK] });
    assert.equal(other.verdict, 'checks_passed', render(other));
    assert.equal(other.doesNotFit, null);
    const same = await coded(makeRepo(), "fs.writeFileSync('src/old.txt', 'from the agent'); fs.writeFileSync(ME + '/src/old.txt', 'from me')", { checks: ['node -e 0'] });
    assert.equal(same.verdict, 'checks_passed', render(same));
    assert.match(render(same), /IT DOES NOT FIT your folder as it is now: .*src\/old\.txt/);
    assert.match(render(same), /Note: Nothing here shows that your checks read the files of the copy/);
  });

  it('two jobs can run in one repo at the same time', async () => {
    const dir = makeRepo();
    const wait = "const end = Date.now() + 3000; while (Date.now() < end);";
    const [a, b] = await Promise.all([coded(dir, `${wait} fs.writeFileSync('src/a.txt', 'a')`), coded(dir, `${wait} fs.writeFileSync('src/b.txt', 'b')`)]);
    assert.deepEqual([paths(a), paths(b)], [['src/a.txt'], ['src/b.txt']]);
  });

  it('has the same history: branches, tags, origin, a detached HEAD, a shallow clone, no commit at all, and the same subfolder', async () => {
    const dir = makeRepo();
    git(dir, 'tag', 'v1');
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    const ask = (...names) => `const git = (...a) => require('child_process').execFileSync('git', a, { encoding: 'utf8' }).trim(); fs.writeFileSync('answer.txt', [${names.join(', ')}].join('|'))`;
    const answer = (r) => /^\+([^+\n]*)$/m.exec(patch(r))[1];
    const commit = git(dir, 'rev-parse', 'HEAD').trim();
    assert.equal(answer(await coded(dir, ask("git('describe', '--tags')", "git('rev-parse', 'origin/main')", "git('symbolic-ref', '--short', 'HEAD')", "git('remote')", "git('status', '--short')"))), `v1|${commit}|main||`);
    git(dir, 'checkout', '-q', '--detach');
    appendFileSync(join(dir, 'notes.md'), 'x');
    assert.equal(answer(await coded(join(dir, 'src'), ask("git('rev-parse', 'HEAD')", "git('status', '--short')", "require('path').basename(process.cwd())"))), `${commit}|M ../notes.md|src`);
    const shallow = folder();
    git(dir, 'commit', '-qam', 'two');
    git(shallow, 'clone', '-q', '--depth', '1', `file:///${dir.replaceAll('\\', '/').replace(/^\//, '')}`, 'x');
    assert.equal(answer(await coded(join(shallow, 'x'), ask("git('rev-list', '--count', 'HEAD')"))), '1');
    assert.deepEqual(paths(await coded(makeRepo({ commit: false }), "fs.writeFileSync('src/a.txt', '1')")), ['src/a.txt']);
  });

  it('copies the packages, names the ignored files that are missing, and brings one when it is asked to', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, '.gitignore'), 'marker\n.env\ndist/\nnode_modules/\ncerts/\n');
    for (const name of ['dist', 'certs', 'node_modules/dep']) mkdirSync(join(dir, name), { recursive: true });
    for (const name of ['.env', 'dist/x.js', 'certs/a.pem', 'node_modules/dep/index.js']) writeFileSync(join(dir, name), '1');
    const look = `fs.writeFileSync('src/seen.txt', ['.env', 'dist/x.js', 'certs/a.pem', 'node_modules/dep/index.js'].map((f) => fs.existsSync(f)).join(' ')); fs.writeFileSync('.env', 'changed')`;
    const without = await coded(dir, look);
    assert.match(patch(without), /^\+false false false true$/m);
    assert.match(render(without), /Not in the copy, because Git ignores them \(--bring <path> copies one\): \.env, certs\/, dist\//);
    const brought = await coded(dir, look, { bring: ['.env', 'certs/'] });
    assert.match(patch(brought), /^\+true false true true$/m);
    assert.deepEqual([brought.worktree.brought, brought.worktree.missing, brought.changedIgnored], [['.env', 'certs'], ['dist/'], ['.env']]);
    assert.equal(readFileSync(join(dir, '.env'), 'utf8'), '1');
  });

  it('refuses what it cannot copy faithfully, before the agent starts', async () => {
    const sub = makeRepo();
    git(sub, 'submodule', 'add', '-q', makeRepo(), 'lib');
    await refused(coded(sub, ''), /--worktree does not copy submodules or nested repos yet, and this repo has 1: lib/);
    const lfs = makeRepo();
    writeFileSync(join(lfs, '.gitattributes'), '*.bin filter=big\n');
    writeFileSync(join(lfs, 'a.bin'), 'x');
    git(lfs, 'add', '-A');
    git(lfs, 'config', 'filter.big.smudge', 'git-big smudge');
    await refused(coded(lfs, ''), /does not handle files with a Git filter \(big, such as Git LFS\) yet, and a\.bin has one/);
    const dir = makeRepo();
    for (const bring of ['.git', '.GIT/config', dir.replaceAll('\\', '/') + '/.git']) await refused(coded(dir, '', { bring: [bring] }), /--bring does not take \.git/);
    for (const bring of ['../x', 'nothing', '', '.', './', dir, 'src/.']) await refused(coded(dir, '', { bring: [bring] }), /is no file or folder in the repo/);
    symlinkSync(folder(), join(dir, 'link'), 'junction');
    await refused(coded(dir, '', { bring: ['link'] }), /is a link/);
    mkdirSync(join(dir, 'link/inner'));
    await refused(coded(dir, '', { bring: ['link/inner'] }), /is a link/);
    await refused(job(dir, ['nothing'], { bring: ['x'] }), /it needs --worktree/);
  });

  it('names what is different in the copy: links that lead out, repos of their own, and ignored files that stay behind', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, '.gitignore'), 'marker\nnode_modules/\nconfig/local.json\n.env\n');
    const lib = folder();
    for (const name of ['node_modules', 'config']) mkdirSync(join(dir, name));
    for (const name of ['config/local.json', '.env']) writeFileSync(join(dir, name), '1');
    symlinkSync(lib, join(dir, 'node_modules/lib'), 'junction');
    cpSync(makeRepo(), join(dir, 'other'), { recursive: true });
    const r = await coded(dir, EDIT, { bring: ['config'], checks: [CHECK] });
    assert.equal(r.verdict, 'checks_passed', render(r));
    assert.deepEqual([r.worktree.missing, r.worktree.repos, r.worktree.outside.length], [['.env'], ['other'], 1]);
    assert.match(render(r), /Empty in the copy, because each is a Git repo of its own: other\n {2}Links that lead out of the copy, .*: node_modules.lib -> /);
    assert.deepEqual(paths(r), ['src/add.cjs']);
  });

  it('makes no copy when the agent is not there, leaves --out free after a mistake, and gives no git apply for a change that is not ready', async () => {
    const dir = makeRepo();
    const lines = [];
    const none = await job(dir, [], { adapter: commandAdapter(['no-such-agent-at-all']), ...own, log: (line) => lines.push(line) });
    assert.deepEqual([none.verdict, none.worktree, lines.filter((line) => /copy/.test(line))], ['not_started', null, []]);
    const out = join(folder(), 'run');
    await refused(coded(dir, '', { bring: ['nothing'], out }), /is no file/);
    const red = await coded(dir, "fs.writeFileSync('src/x.txt', '1')", { out, checks: [CHECK] });
    assert.equal(red.verdict, 'checks_failed');
    assert.match(render(red), /The change is only in the copy, and it is not ready to take over\./);
    assert.doesNotMatch(render(red), /git -C/);
    const nothing = await coded(dir, '');
    assert.equal(nothing.verdict, 'no_change');
    assert.match(render(nothing), /The copy stays for --continue and --review\. When you need neither, delete .*run\n/);
  });

  it('a correction and a review go on in the copy, from the folder of the user', async () => {
    const dir = makeRepo();
    const claude = (edits) => fake('claude', [{ type: 'result', result: 'Done.', session_id: 'abc-1' }], { edits });
    const one = await run(dir, ['--to', 'claude', '--worktree', '--allow', 'src', '--check', CHECK, 'Fix add().'], claude("fs.writeFileSync('src/more.txt', 'x');"));
    assert.equal(one.result.verdict, 'checks_failed', one.stdout + one.stderr);
    const two = await run(dir, ['--continue', one.runDir, 'Not like that.'], claude(EDIT));
    assert.equal(two.result.verdict, 'checks_passed', two.stdout + two.stderr);
    assert.deepEqual([paths(two.result), two.result.folder, two.result.worktree.top], [['src/add.cjs', 'src/more.txt'], one.result.folder, one.result.worktree.top]);
    assert.match(two.stdout, /git -C ".*" apply ".*patch\.diff"/);
    assert.ok(two.stdout.includes(`When you need neither, delete ${one.result.runDir}\n`), two.stdout); // the run folder that holds the copy, and never one above it
    const review = await run(dir, ['--review', two.runDir, '--to', 'claude'], claude(false));
    assert.equal(review.result.verdict, 'answered', review.stdout + review.stderr);
    assert.equal(review.result.folder, one.result.folder);
    assert.equal(git(dir, 'status', '--short'), '');
    const wrong = await run(dir, ['--continue', two.runDir, '--bring', 'x', 'More.'], claude(false));
    assert.match(wrong.stderr, /--bring is only for the first job/);
    rmSync(join(one.runDir, 'worktree'), { recursive: true });
    const gone = await run(dir, ['--continue', two.runDir, 'More.'], claude(false));
    assert.equal(gone.status, 2);
    assert.match(gone.stderr, /ran in its own copy, and .* is not there any more/);
  });

  it('works together with --test-the-tests', async () => {
    const r = await tryIt(project(), [...FIX, ...GOOD], own);
    assert.equal(r.testTheTests.oldCode.outcome, 'fails', render(r));
    assert.equal(r.testTheTests.parts.noticed, 1);
    assert.doesNotMatch(render(r), /Nothing here shows that your checks read/);
    assert.ok(existsSync(r.worktree.folder));
    assert.deepEqual(readdirSync(r.runDir).filter((name) => /^trial|^index-/.test(name)), []);
  });

  // C:\\Users\\RUNNER~1 and C:\\Users\\runneradmin, or /var and /private/var: the temporary folder often has two names. A link stands for that here.
  it('a link between packages leads to the copy, also when the run folder has two names', async () => {
    const dir = project({ 'tests/old.test.cjs': sum(3, 0, 3).replace('../src/', '../node_modules/lib/') });
    mkdirSync(join(dir, 'node_modules'));
    symlinkSync(join(dir, 'src'), join(dir, 'node_modules/lib'), 'junction');
    const base = folder();
    mkdirSync(join(base, 'real'));
    symlinkSync(join(base, 'real'), join(base, 'link'), 'junction');
    const viaPackage = ([path, text]) => [path, text.replace('../src/', '../node_modules/lib/')];
    const good = await tryIt(dir, [...FIX, ...viaPackage(GOOD)], { ...own, out: join(base, 'link/good') });
    assert.equal(good.verdict, 'checks_passed');
    assert.deepEqual(outcomes(good), ['fails']);
    const weak = await tryIt(dir, [...FIX, ...viaPackage(WEAK)], { ...own, out: join(base, 'link/weak') });
    assert.deepEqual(outcomes(weak), ['passes']);
  });

  it('refuses a check whose program would test the folder of the user', async () => {
    const dir = project({ '.gitignore': '.venv/\n' });
    put(dir, { '.venv/Scripts/pytest.exe': `MZ\0\0#!${dir.toLowerCase()}\\.venv\\Scripts\\python.exe`, '.venv/Scripts/other.exe': 'MZ\0\0#!C:\\Python\\python.exe' });
    await refused(() => coded(dir, EDIT, { checks: ['.venv\\Scripts\\pytest.exe -q'] }), /starts \.venv.Scripts.pytest\.exe, and that program would test your folder and not the copy\. Write "python -m pytest"/);
    const top = join(homedir(), 'x', 'repo');
    const stops = (check, env = {}) => { try { refuseLeadBack([join('.venv', 'Scripts', 'pytest.exe')], [check], env, [top]); return false; } catch { return true; } };
    const active = { VIRTUAL_ENV: join(top, '.venv') };
    for (const check of ['.venv\\Scripts\\pytest', 'cd x && ".venv/Scripts/pytest.exe" -q', 'uv run pytest', 'uv run -q pytest -x']) assert.ok(stops(check), check);
    for (const check of ['pytest', 'ruff check && pytest -q']) assert.ok(stops(check, active) && !stops(check), check);
    for (const check of ['python -m pytest', '.venv\\Scripts\\python -m pytest', 'uv run python -m pytest', 'npm test -- pytest', 'pytest-watch', 'C:\\tools\\pytest.exe -q']) assert.ok(!stops(check, active), check);
  });

  it('writes the path of the copy once, and only in the place of this project', async () => {
    const top = join(folder(), 'app');
    const other = join(folder(), 'x'); // a second name of the same project
    const to = join(folder(), 'run', 'app');
    const text = (one) => [`#!${one}/.venv/bin/python`, `"${one.replaceAll('\\', '\\\\')}"`, one.replaceAll('\\', '/'), one].join('\n');
    const others = [`${top}-2`, `${top}.v2`, `/opt${top}/y`, `${top}s`].join('\n');
    put(top, { '.venv/bin/tool': [text(top), text(other), others].join('\n') });
    await copyPackages({ top, names: [top, other] }, to, ['.venv'], { limitMs: 60_000 });
    assert.equal(readFileSync(join(to, '.venv/bin/tool'), 'utf8'), [text(to), text(to), others].join('\n'));
  });

  it('paths of the environment lead to the copy', () => {
    const top = join(homedir(), 'x', 'repo');
    const copy = join(folder(), 'repo');
    const env = { PATH: [join(top, '.venv', 'bin'), join(homedir(), 'bin'), `${top}-2`].join(delimiter), VIRTUAL_ENV: join(top, '.venv'), HOME: homedir(), OTHER: 'a:b;c' };
    assert.deepEqual(leadEnv(env, { top, folder: copy }), { ...env, PATH: [join(copy, '.venv', 'bin'), join(homedir(), 'bin'), `${top}-2`].join(delimiter), VIRTUAL_ENV: join(copy, '.venv') });
    assert.deepEqual(leadEnv(env, { top: homedir(), folder: copy }), env);
    const other = { VIRTUAL_ENV: join(homedir(), 'link', '.venv') };
    assert.deepEqual(leadEnv(other, { top, names: [top, join(homedir(), 'link')], folder: copy }), { VIRTUAL_ENV: join(copy, '.venv') });
  });
});
