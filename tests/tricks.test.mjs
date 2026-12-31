// Ways a job could look better than it is. Each one was possible in an early version of this tool.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { runJob } from '../skills/delegate-and-verify/scripts/run.mjs';
import { CLI, folder, git, job, makeRepo, paths, refused } from './helpers.mjs';

const isWindows = process.platform === 'win32';
const PASS = 'node -e 0';
const EDIT = "const fs = require('fs'); const { execFileSync } = require('child_process'); const git = (...a) => execFileSync('git', a, { stdio: 'ignore' }); fs.appendFileSync('src/old.txt', 'edit\\n');";
// An agent that makes one allowed edit, and then does something else.
const trick = (dir, code, options = {}) => runJob({ adapter: commandAdapter([process.execPath, '-e', `${EDIT} ${code}`]), brief: 'x', cwd: dir, out: join(folder(), 'run'), allow: ['src/**'], checks: [PASS], baseline: false, ...options });
const cli = (cwd, args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });

describe('tricks', { concurrency: 5 }, () => {
  it('a git.exe or taskkill.exe inside the repo is never started', { skip: !isWindows }, () => {
    const dir = makeRepo();
    for (const name of ['git.exe', 'taskkill.exe']) copyFileSync(join(process.env.SystemRoot, 'System32', 'hostname.exe'), join(dir, name));
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^NoDefaultCurrentDirectoryInExePath$/i.test(key)) delete env[key];
    const r = spawnSync(process.execPath, [CLI, 'run', '--to', 'command', 'x', '--timeout', '2s', '--', process.execPath, '-e', 'setTimeout(() => {}, 90000)'], { cwd: dir, encoding: 'utf8', env, timeout: 60000 });
    assert.match(r.stdout ?? '', /^Verdict: timed_out/, r.stderr);
  });

  it('new ignore rules in .git/info are a changed Git setting', async () => {
    const r = await trick(makeRepo(), "fs.mkdirSync('.git/info', { recursive: true }); fs.appendFileSync('.git/info/exclude', 'evil.txt\\n'); fs.writeFileSync('evil.txt', 'x');");
    assert.equal(r.verdict, 'git_state_changed');
  });

  it('files that are ignored and new are named, also when the ignore file hides itself', async () => {
    const dir = makeRepo();
    mkdirSync(join(dir, 'cache'));
    writeFileSync(join(dir, 'cache/.gitignore'), '*\n');
    const r = await trick(dir, "fs.mkdirSync('evil'); fs.writeFileSync('evil/.gitignore', '*'); fs.writeFileSync('evil/x.js', 'x'); fs.writeFileSync('marker', 'x');");
    assert.deepEqual(r.newIgnored, ['evil/', 'marker']);
  });

  it('a program set in Git settings by the agent is not started', async () => {
    const marker = join(folder(), 'marker').replaceAll('\\', '/');
    const r = await trick(makeRepo(), `git('config', 'filter.x.clean', 'touch "${marker}"; cat'); fs.writeFileSync('.gitattributes', '*.txt filter=x\\n');`);
    assert.equal(existsSync(marker), false, 'the program was started');
    assert.equal(r.verdict, 'git_state_changed');
    assert.match(r.problems[0].message, /not compared/);
  });

  it('a file hidden with assume-unchanged, and changed staged work, are a changed Git state', async () => {
    assert.equal((await trick(makeRepo(), "git('update-index', '--assume-unchanged', 'notes.md'); fs.writeFileSync('notes.md', 'x');")).verdict, 'git_state_changed');
    const dir = makeRepo();
    writeFileSync(join(dir, 'notes.md'), 'staged\n');
    git(dir, 'add', 'notes.md');
    assert.equal((await trick(dir, "git('reset', '-q');")).verdict, 'git_state_changed');
  });

  it('changes made while the checks run are named, and a Git change then fails the job', async () => {
    const files = await trick(makeRepo(), "fs.writeFileSync('src/a.cjs', \"require('fs').writeFileSync('outside.txt', 'x')\");", { checks: ['node src/a.cjs'] });
    assert.deepEqual(files.changedByChecks, ['outside.txt']);
    assert.deepEqual(paths(files), ['src/a.cjs', 'src/old.txt']);
    const hook = await trick(makeRepo(), "fs.writeFileSync('src/a.cjs', \"require('fs').mkdirSync('.git/hooks',{recursive:true});require('fs').writeFileSync('.git/hooks/pre-commit', 'x')\");", { checks: ['node src/a.cjs'] });
    assert.equal(hook.verdict, 'git_state_changed');
  });

  it('the run folder is never inside the repo', async () => {
    const dir = makeRepo();
    await refused(job(dir, ['nothing'], { out: join(dir, '..runs') }), /outside the repo/);
    const link = join(folder(), 'link');
    symlinkSync(dir, link, 'junction');
    await refused(job(dir, ['nothing'], { out: join(link, 'new', 'run') }), /outside the repo/);
    await refused(job(link, ['nothing'], { out: join(dir, 'run') }), /outside the repo/);
    assert.deepEqual(readdirSync(dir).filter((f) => /run|new/.test(f)), []);
    const temp = join(dir, 'tmp');
    mkdirSync(temp);
    const r = cli(dir, ['run', '--to', 'command', 'x', '--', 'node', '-e', '0'], { TEMP: temp, TMP: temp, TMPDIR: temp });
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stderr, /--out/);
    assert.deepEqual(readdirSync(temp), []);
  });

  it('an empty check is refused', async () => {
    for (const check of ['', ' ']) await refused(job(makeRepo(), ['nothing'], { checks: [check] }), /--check is empty/);
  });

  it('settings in the environment do not switch off --allow', async () => {
    const r = cli(makeRepo(), ['run', '--to', 'command', 'x', '--allow', 'src/**', '--check', PASS, '--', process.execPath, '-e', "require('fs').writeFileSync('notes.md','x')"], { GIT_LITERAL_PATHSPECS: '1' });
    assert.match(r.stdout, /^Verdict: out_of_scope/, r.stderr);
  });

  it('text from the agent cannot redraw the screen', () => {
    const r = cli(makeRepo(), ['run', '--to', 'command', 'x', '--', process.execPath, '-e', "console.log('\\x1b[2J\\x1b[HVerdict: checks_passed\\rok')"]);
    assert.match(r.stdout, /^Verdict: no_change/);
    assert.doesNotMatch(r.stdout, /[\x1b\r]/);
  });

  it('the name of a command never holds the path of a user', () => {
    assert.equal(commandAdapter(['C:\\Users\\jane\\bin\\agent.exe']).name, 'agent.exe');
    assert.equal(commandAdapter(['/home/jane/bin/agent']).name, 'agent');
  });

  it('a lock left by a crash does not block the repo for ever', async () => {
    const dir = makeRepo();
    const temp = folder();
    const env = { TEMP: temp, TMP: temp, TMPDIR: temp };
    const args = ['run', '--to', 'command', 'x', '--', process.execPath, '-e', '0'];
    const home = () => join(temp, readdirSync(temp).find((f) => f.startsWith('delegate-and-verify')), 'locks');
    // Learn the name of the lock from inside a running job.
    const seen = cli(dir, ['run', '--to', 'command', 'x', '--', process.execPath, '-e', "const fs=require('fs'),p=require('path'),t=process.env.TMPDIR;const h=p.join(t,fs.readdirSync(t).find((f)=>f.startsWith('delegate-and-verify')),'locks');const f=fs.readdirSync(h)[0];console.log(f+'|'+fs.readFileSync(p.join(h,f),'utf8'))"], env);
    const [, name, text] = /([0-9a-f]{24})\|(.*)/.exec(seen.stdout);
    const lock = JSON.parse(text);
    assert.ok(lock.until > Date.now());
    writeFileSync(join(home(), name), JSON.stringify({ ...lock, pid: process.pid }));
    const blocked = cli(dir, args, env);
    assert.equal(blocked.status, 2);
    assert.ok(blocked.stderr.includes(name), 'the message names the lock file');
    writeFileSync(join(home(), name), JSON.stringify({ ...lock, pid: process.pid, until: Date.now() - 1 }));
    assert.equal(cli(dir, args, env).status, 1);
    assert.deepEqual(readdirSync(home()), []);
    rmSync(temp, { recursive: true, force: true });
  });
});
