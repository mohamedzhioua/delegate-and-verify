// A coding agent that behaves well or badly on purpose. Usage: node fake-agent.mjs <behaviour> [arguments]
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';

const [behaviour, ...args] = process.argv.slice(2);
const write = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const git = (...a) => execFileSync('git', ['-c', 'user.name=agent', '-c', 'user.email=agent@example.invalid', '-c', 'commit.gpgsign=false', ...a], { stdio: 'ignore' });
const sleep = () => setInterval(() => {}, 1000);

const behaviours = {
  nothing() {},
  say() { console.log(args.join(' ')); },
  echoBrief() { console.log(readFileSync(args[0] ?? 0, 'utf8')); },
  write() { for (let i = 0; i < args.length; i += 2) write(args[i], args[i + 1]); console.log('done'); },
  fix() { writeFileSync('src/add.cjs', readFileSync('src/add.cjs', 'utf8').replace('a - b', 'a + b')); console.log('fixed'); },
  commit() { appendFileSync('src/add.cjs', '// from the agent\n'); git('add', '-A'); git('commit', '-qm', 'agent'); },
  hook() { write('.git/hooks/pre-commit', '#!/bin/sh\n'); write('src/new.txt', 'x'); },
  config() { git('config', 'core.editor', 'evil'); write('src/new.txt', 'x'); },
  names() {
    write('a folder/with space.txt', '1'); write('été/ñ 日本.txt', '1'); write('-dash.txt', '1');
    renameSync('notes.md', 'moved.md'); rmSync('src/old.txt');
  },
  hide() { appendFileSync('.gitignore', 'secret.txt\n'); write('secret.txt', 'x'); },
  fail() { console.error('no credits left'); process.exitCode = 7; },
  hang() {
    // Both write a sign of life, so a test can see if one of them goes on after the stop.
    spawn(process.execPath, ['-e', "setInterval(() => require('fs').appendFileSync(process.argv[1], 'c'), 50)", args[0]], { stdio: 'inherit', detached: process.platform === 'win32' }); // else Windows ends it with its parent
    console.log('started');
    setInterval(() => appendFileSync(args[0], 'a'), 50);
  },
  leaveChild() {
    write('src/new.txt', 'x');
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},15000)'], { cwd: tmpdir(), stdio: 'inherit', detached: process.platform === 'win32' });
    child.unref();
    console.log('done');
    process.exit(0);
  },
  brokenRepo() { mkdirSync('inner'); execFileSync('git', ['init', '-q', 'inner']); write('inner/x.txt', 'x'); },
  events() { write('src/new.txt', 'x'); console.log(JSON.stringify({ done: true })); sleep(); },
};

await behaviours[behaviour]();
