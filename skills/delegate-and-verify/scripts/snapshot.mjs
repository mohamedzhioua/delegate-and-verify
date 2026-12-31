// What changed: two Git tree snapshots, one before the agent and one after it.
// Nothing is written to the user's repo. The index copy and every new object live in the run folder.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, openSync, closeSync, readFileSync, readdirSync, statSync, utimesSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const SNAPSHOT_LIMIT_MS = 120_000;
const GIT_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX', 'GIT_COMMON_DIR'];

// A problem with the repo or the command line: reported before anything starts (exit 2).
export class UsageError extends Error {}

export function cleanEnv(env = process.env) {
  const copy = { ...env };
  for (const name of GIT_ENV) delete copy[name];
  return copy;
}

function git(cwd, args, { env, allowFail = false, stdoutFd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', cwd, '--no-optional-locks', ...args], {
      env: { ...cleanEnv(), LC_ALL: 'C', ...env }, stdio: ['ignore', stdoutFd ?? 'pipe', 'pipe'], windowsHide: true,
    });
    const out = [];
    const err = [];
    let late = false;
    const timer = setTimeout(() => { late = true; child.kill(); }, SNAPSHOT_LIMIT_MS);
    child.stdout?.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error.code === 'ENOENT' ? new UsageError('Git is not installed or not on PATH.') : error);
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      const stderr = Buffer.concat(err).toString().trim();
      if (late) reject(new Error('Git took more than 2 minutes to read the repo.'));
      else if (status !== 0 && !allowFail) reject(new Error(stderr.split('\n').slice(-3).join(' ') || `git ${args[0]} failed`));
      else resolve(Buffer.concat(out).toString());
    });
  });
}

const splitZ = (text) => text.split('\0').filter(Boolean);

export async function openRepo(cwd) {
  let lines;
  try {
    lines = (await git(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-path', 'index', '--git-path', 'objects', '--git-common-dir', '--git-path', 'hooks'])).trim().split(/\r?\n/);
  } catch (error) {
    if (error instanceof UsageError) throw error;
    if (/unsafe repository|dubious ownership|safe\.directory/.test(error.message)) {
      throw new UsageError('Git refuses this folder because another user owns it. If your commands run in a sandbox (Codex on Windows), run this one outside the sandbox. Otherwise check whose folder it is before you trust it.');
    }
    throw new UsageError(`This needs a Git repository with a working tree, and Git 2.31 or later. Git said: ${error.message}`);
  }
  const [top, index, objects, commonDir, hooks] = lines;
  const repo = { top, index, objects, commonDir, hooks };
  const [sparse, unmerged] = await Promise.all([git(top, ['config', '--bool', 'core.sparseCheckout'], { allowFail: true }), git(top, ['ls-files', '-u', '-z'])]);
  if (sparse.trim() === 'true') {
    throw new UsageError('Sparse checkouts are not supported yet: files outside the sparse area could not be compared.');
  }
  if (unmerged) throw new UsageError('The repo has unresolved merge conflicts. Finish the merge first.');
  return repo;
}

function objectEnv(repo, runDir) {
  const objects = join(runDir, 'objects');
  mkdirSync(objects, { recursive: true });
  // A repo may itself use alternates (git clone --shared); Git reads those through the first one.
  return { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: `"${repo.objects.replace(/(["\\])/g, '\\$1')}"` };
}

export async function takeSnapshot(repo, runDir, name) {
  const index = join(runDir, `index-${name}`);
  if (existsSync(repo.index)) {
    copyFileSync(repo.index, index);
    // Git compares file times with the time of the index. A newer copy would hide an edit made in the same second.
    const { atime, mtime } = statSync(repo.index);
    utimesSync(index, atime, mtime);
  }
  const env = { ...objectEnv(repo, runDir), GIT_INDEX_FILE: index };
  await git(repo.top, ['-c', 'core.fsmonitor=false', '-c', 'core.splitIndex=false', '-c', 'core.untrackedCache=false', '-c', 'core.safecrlf=false', '-c', 'advice.addEmbeddedRepo=false', 'add', '-A'], { env });
  return (await git(repo.top, ['write-tree'], { env })).trim();
}

// Turns what a user types into a Git pathspec from the repo root. Git does the matching.
export function toPattern(text) {
  const pattern = (process.platform === 'win32' ? text.replaceAll('\\', '/') : text).replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  if (!pattern) throw new UsageError('--allow needs a file, a folder or a pattern such as "src/**".');
  if (/^([a-zA-Z]:)?\//.test(pattern) || pattern.split('/').includes('..')) throw new UsageError(`--allow "${text}" must be a path inside the repo, written from its root.`);
  return pattern === '.' ? '**' : pattern;
}

export async function compare(repo, runDir, before, after, allow) {
  const env = objectEnv(repo, runDir);
  const names = async (extra) => {
    const parts = splitZ(await git(repo.top, ['diff', '--no-renames', '--no-ext-diff', '--name-status', '-z', before, after, '--', ...extra], { env }));
    const files = [];
    for (let i = 0; i + 1 < parts.length; i += 2) files.push({ change: { A: 'added', D: 'deleted', M: 'modified', T: 'type changed' }[parts[i]] ?? parts[i], path: parts[i + 1] });
    return files;
  };
  const savePatch = async () => {
    const patch = openSync(join(runDir, 'patch.diff'), 'w');
    try {
      await git(repo.top, ['-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', 'diff', '--no-color', '--binary', '--no-ext-diff', '--no-textconv', before, after], { env, stdoutFd: patch });
    } finally {
      closeSync(patch);
    }
  };
  const [files, outside, tree, flags] = await Promise.all([
    names([]),
    allow?.length ? names([':/', ...allow.map((p) => `:(top,exclude,glob)${p}`)]) : null,
    git(repo.top, ['ls-tree', '-r', '-z', after], { env }),
    git(repo.top, ['ls-files', '-v', '-z']),
    savePatch(),
  ]);
  const outOfScope = (outside ?? (allow ? files : [])).map((f) => f.path);
  const links = splitZ(tree).filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1));
  // Files the user told Git to stop watching (assume-unchanged, skip-worktree) are skipped by `git add` too.
  const unwatched = splitZ(flags).filter((l) => /^[a-zS] /.test(l)).map((l) => l.slice(2));
  return { files, outOfScope, notInspected: [...links, ...unwatched] };
}

function hashFile(path) {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

// The parts of .git a job must not touch. Remote-tracking refs are left out: editors fetch in the background.
export async function gitState(repo) {
  const run = async (args) => (await git(repo.top, args, { allowFail: true })).trim();
  const [commit, branch, refs] = await Promise.all([
    run(['rev-parse', '--verify', '--quiet', 'HEAD']),
    run(['symbolic-ref', '--quiet', 'HEAD']),
    run(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags', 'refs/stash']),
  ]);
  let hooks = [];
  try {
    hooks = readdirSync(repo.hooks).sort().map((name) => [name, hashFile(join(repo.hooks, name))]);
  } catch { /* no hooks folder */ }
  return {
    commit,
    branch,
    'a local branch, tag or stash': refs,
    '.git/config': hashFile(join(repo.commonDir, 'config')),
    'Git hooks': JSON.stringify(hooks),
  };
}

export function gitStateChanges(before, after) {
  return Object.keys(before).filter((key) => before[key] !== after[key]);
}
