// What changed: two Git tree snapshots, one before the agent and one after it.
// Nothing is written to the user's repo. The index copy and every new object live in the run folder.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, openSync, closeSync, readFileSync, readdirSync, realpathSync, statSync, utimesSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { NotFound, findProgram } from './process.mjs';

const SNAPSHOT_LIMIT_MS = 120_000;
// For every command that writes our copy of the index: a split index would put a part of it into the user's .git.
const PLAIN_INDEX = ['-c', 'core.splitIndex=false', '-c', 'core.untrackedCache=false'];
const GIT_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX', 'GIT_COMMON_DIR',
  'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS'];

// A problem with the repo or the command line: reported before anything starts (exit 2).
export class UsageError extends Error {}

export function cleanEnv(env = process.env) {
  const copy = { ...env };
  for (const name of GIT_ENV) delete copy[name];
  return copy;
}

// The full path of Git: by name alone, Windows would start a git.exe that lies in the repo.
let gitProgram;
function findGit() {
  try {
    return gitProgram ??= findProgram('git');
  } catch (error) {
    throw error instanceof NotFound ? new UsageError('Git is not installed or not on PATH.') : error;
  }
}

export function git(cwd, args, { env, allowFail = false, stdoutFd, input, encoding } = {}) {
  return new Promise((resolve, reject) => {
    const program = findGit();
    const child = spawn(program.file, [...program.args, '-C', cwd, '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
      env: { ...cleanEnv(), LC_ALL: 'C', ...env }, stdio: [input === undefined ? 'ignore' : 'pipe', stdoutFd ?? 'pipe', 'pipe'], windowsHide: true,
    });
    const out = [];
    const err = [];
    let late = false;
    const timer = setTimeout(() => { late = true; child.kill(); }, SNAPSHOT_LIMIT_MS);
    child.stdin?.on('error', () => {}); // Git ended early: its exit code says why
    child.stdin?.end(input);
    child.stdout?.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      const stderr = Buffer.concat(err).toString().trim();
      if (late) reject(new Error('Git took more than 2 minutes to read the repo.'));
      else if (status !== 0 && !allowFail) reject(new Error(stderr.split('\n').slice(-3).join(' ') || `git ${args[0]} failed`));
      else resolve(Buffer.concat(out).toString(encoding));
    });
  });
}

const splitZ = (text) => text.split('\0').filter(Boolean);

// One folder can have several names: /var and /private/var on macOS, RUNNER~1 and runneradmin on Windows, or a link. Installed packages may hold any of them.
function namesOf(top, cwd) {
  const real = (path) => { try { return realpathSync.native(path); } catch { return ''; } };
  const itself = real(top);
  const names = [resolve(top), ...(itself ? [itself] : [])];
  for (const start of [cwd, process.env.PWD, top.replace(/^\/private(?=\/)/, '')]) {
    let dir = resolve(start ?? top);
    while (real(dir) !== itself && dirname(dir) !== dir) dir = dirname(dir);
    if (itself && real(dir) === itself) names.push(dir);
  }
  return [...new Set(names)].sort((a, b) => b.length - a.length); // one can be the end of another
}

export async function openRepo(cwd) {
  let lines;
  try {
    lines = (await git(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-path', 'index', '--git-path', 'objects', '--git-common-dir', '--git-path', 'hooks'])).trim().split(/\r?\n/);
  } catch (error) {
    if (error instanceof UsageError) throw error;
    if (/unsafe repository|dubious ownership|safe\.directory/.test(error.message)) {
      throw new UsageError('Git refuses this folder because another user owns it. If your commands run in a sandbox (Codex on Windows), run this one again outside the sandbox, after the user has agreed (SKILL.md, step 2). Otherwise check whose folder it is before you trust it.');
    }
    const none = /not a git repository \(or any/.test(error.message) ? ' In a folder without one, run git init first.' : '';
    throw new UsageError(`This needs a Git repository with a working tree, and Git 2.31 or later.${none} Git said: ${error.message}`);
  }
  const [top, index, objects, commonDir, hooks] = lines;
  const repo = { top, index, objects, commonDir, hooks, names: namesOf(top, cwd) };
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
  await git(repo.top, [...PLAIN_INDEX, '-c', 'core.safecrlf=false', '-c', 'advice.addEmbeddedRepo=false', 'add', '-A'], { env });
  return (await git(repo.top, [...PLAIN_INDEX, 'write-tree'], { env })).trim();
}

// What differs between two trees, in the form that `withEntries` takes.
export async function changedEntries(repo, runDir, from, to) {
  const parts = splitZ(await git(repo.top, ['diff', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', '-z', from, to], { env: objectEnv(repo, runDir) }));
  const entries = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode, , object, change] = parts[i].split(' ');
    entries.push({ mode, object, change, path: parts[i + 1] });
  }
  return entries;
}

// The tree in which these files are as the entries say. Only our own copy of the index is used.
export async function withEntries(repo, runDir, tree, entries) {
  if (!entries.length) return tree;
  const env = { ...objectEnv(repo, runDir), GIT_INDEX_FILE: join(runDir, 'index-tree') };
  await git(repo.top, [...PLAIN_INDEX, 'read-tree', tree], { env });
  await git(repo.top, [...PLAIN_INDEX, 'update-index', '-z', '--index-info'], { env, input: entries.map(({ mode, object, path }) => `${mode} ${object}\t${path}\0`).join('') });
  const made = (await git(repo.top, [...PLAIN_INDEX, 'write-tree'], { env })).trim();
  // A file that became a folder can push out another entry.
  const known = new Set(entries.map((e) => e.path));
  if ((await changedEntries(repo, runDir, tree, made)).some((e) => !known.has(e.path))) throw new Error('a file and a folder have the same name');
  return made;
}

const PLAIN_DIFF = ['-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', 'diff', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv'];
// The patch of one file as [header, part, part, ...]. Latin-1 keeps every byte, whatever the encoding of the file is.
async function patchOf(repo, runDir, from, to, path, ...options) {
  const patch = await git(repo.top, [...PLAIN_DIFF, ...options, from, to, '--', `:(top,literal)${path}`], { env: objectEnv(repo, runDir), encoding: 'latin1' });
  return patch.split(/^(?=@@ )/m);
}
const readable = (latin1) => Buffer.from(latin1, 'latin1').toString();
const linesOf = (part) => part.split('\n').slice(1).filter((line) => /^[-+]/.test(line)).map((line) => readable(line).trimEnd());

// The text of a file in a tree, or null when it is not there or larger than `most` bytes.
export async function textOf(repo, runDir, tree, path, most = 1024 * 1024) {
  const from = { env: objectEnv(repo, runDir), allowFail: true };
  const size = await git(repo.top, ['cat-file', '-s', `${tree}:${path}`], from);
  return size.trim() && Number(size) <= most ? git(repo.top, ['cat-file', 'blob', `${tree}:${path}`], from) : null;
}

// What was taken out of these files, and how much came in. A line that only moved or got another indent is not gone.
export async function goneLines(repo, runDir, from, to, paths) {
  const found = new Map();
  for (const path of paths) {
    const [, ...parts] = await patchOf(repo, runDir, from, to, path, '-U0');
    const lines = parts.flatMap(linesOf).filter((line) => line.slice(1).trim());
    const added = lines.filter((line) => line[0] === '+').map((line) => line.slice(1).trim());
    const left = [...added];
    const gone = lines.filter((line) => line[0] === '-').filter((line) => { const at = left.indexOf(line.slice(1).trim()); if (at !== -1) left.splice(at, 1); return at === -1; });
    if (parts.length) found.set(path, { gone: gone.map((line) => line.slice(1).trim()), added: added.length, now: left });
  }
  return found;
}

// The change as parts that can be taken back one at a time: each block of the patch, and each new file as a whole. One of each file comes first.
export const FOR_PEOPLE = /\.(md|mdx|rst|adoc)$/i; // no check reads them
export async function partsOf(repo, runDir, from, to, entries) {
  const files = [];
  const others = [];
  for (const entry of entries) {
    const { path, change, mode } = entry;
    const [header, ...blocks] = 'AM'.includes(change) && mode.startsWith('100') && !FOR_PEOPLE.test(path) ? await patchOf(repo, runDir, from, to, path) : [''];
    if (!blocks.length) others.push(path);
    else if (change === 'A') files.push([{ path, place: 'the whole new file', lines: [], remove: entry }]);
    else files.push(blocks.map((block) => ({ path, place: /^@@ [^@]*@@/.exec(block)[0], lines: linesOf(block), patch: header + block })));
  }
  const parts = [];
  for (let i = 0; files.some((file) => i < file.length); i++) parts.push(...files.filter((file) => i < file.length).map((file) => file[i]));
  return { parts, others };
}

export async function takeBack(repo, runDir, tree, { path, patch, remove }) {
  if (remove) return withEntries(repo, runDir, tree, [{ path, mode: '000000', object: '0'.repeat(remove.object.length) }]);
  const env = { ...objectEnv(repo, runDir), GIT_INDEX_FILE: join(runDir, 'index-tree') };
  await git(repo.top, [...PLAIN_INDEX, 'read-tree', tree], { env });
  await git(repo.top, [...PLAIN_INDEX, '-c', 'apply.ignoreWhitespace=no', 'apply', '--cached', '-R', '--whitespace=nowarn', '-'], { env, input: Buffer.from(patch, 'latin1') });
  const made = (await git(repo.top, [...PLAIN_INDEX, 'write-tree'], { env })).trim();
  const changed = await changedEntries(repo, runDir, tree, made);
  if (changed.length !== 1 || changed[0].path !== path) throw new Error(`a part of ${path} could not be taken back`);
  return made;
}

// Writes the files of a tree into a folder outside the repo, over what is there. No filter program is started, so nothing is downloaded (Git LFS).
export async function checkOut(repo, runDir, tree, folder) {
  const env = { ...objectEnv(repo, runDir), GIT_INDEX_FILE: join(runDir, 'index-tree') };
  const names = splitZ(await git(repo.top, ['config', '--name-only', '-z', '--get-regexp', '^filter\\..*\\.(smudge|process|required)$'], { allowFail: true }));
  const filters = [...new Set(names.map((name) => name.slice(0, name.lastIndexOf('.'))))].flatMap((name) => ['-c', `${name}.smudge=`, '-c', `${name}.process=`, '-c', `${name}.required=false`]);
  await git(repo.top, [...PLAIN_INDEX, 'read-tree', tree], { env });
  await git(repo.top, [...PLAIN_INDEX, ...filters, '-c', 'core.longpaths=true', 'checkout-index', '-a', '-f', `--prefix=${process.platform === 'win32' ? folder.replaceAll('\\', '/') : folder}/`], { env });
}

// A correction is compared with the files from before the first job of its task, or the changes of that job would go unseen.
// What only the user changed since then is put into that start, so that it is not taken for the agent's work.
// `earlier` is the state after the last job: the trees `start` and `end`, and the `files` the agent had changed by then.
export async function startOfTask(repo, runDir, earlier, before) {
  const own = new Set(earlier.files);
  const between = earlier.end ? await changedEntries(repo, runDir, earlier.end, before) : [];
  const others = between.filter((e) => !own.has(e.path));
  const start = await withEntries(repo, runDir, earlier.start, others);
  await git(repo.top, ['diff', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', start, before], { env: objectEnv(repo, runDir) }); // fails when a file of the start cannot be read
  return { start, mixed: between.filter((e) => own.has(e.path)).map((e) => e.path), others: others.map((e) => e.path) };
}

// Turns what a user types into a Git pathspec from the repo root. Git does the matching.
export function toPattern(text, option = '--allow') {
  const pattern = (process.platform === 'win32' ? text.replaceAll('\\', '/') : text).replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  if (!pattern) throw new UsageError(`${option} needs a file, a folder or a pattern such as "src/**".`);
  if (/^([a-zA-Z]:)?\//.test(pattern) || pattern.split('/').includes('..')) throw new UsageError(`${option} "${text}" must be a path inside the repo, written from its root.`);
  return pattern === '.' ? '**' : pattern;
}

// [ and ] are ordinary characters, as in `app/[lang]/page.tsx`. Written so for Git, a folder no longer stands for the files in it, so they are named too.
// `src/*` does not get that: it stands for the files directly in src.
function pathspecs(pattern, magic = '') {
  const plain = pattern.replace(/(?<!\\)[[\]]/g, '\\$&');
  return (/[*?\\]/.test(pattern) ? [plain] : [plain, `${plain}/**`]).map((p) => `:(top,${magic}glob)${p}`);
}

export async function changedFiles(repo, runDir, before, after, specs = []) {
  const parts = splitZ(await git(repo.top, ['diff', '--no-renames', '--no-ext-diff', '--name-status', '-z', before, after, '--', ...specs], { env: objectEnv(repo, runDir) }));
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push({ change: { A: 'added', D: 'deleted', M: 'modified', T: 'type changed' }[parts[i]] ?? parts[i], path: parts[i + 1] });
  return files;
}

// The files of a tree that a pattern of the user fits, by the rules of --allow.
export async function filesThatFit(repo, runDir, tree, pattern) {
  const env = objectEnv(repo, runDir);
  const nothing = (await git(repo.top, ['hash-object', '-t', 'tree', '--stdin'], { env, input: '' })).trim();
  return splitZ(await git(repo.top, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', nothing, tree, '--', ...pathspecs(pattern)], { env }));
}

// Files that must change and may not. Found before anything starts.
export async function mustButMayNot(repo, mustChange, allow) {
  const fit = async (patterns) => splitZ(await git(repo.top, ['ls-files', '-c', '-o', '--exclude-standard', '-z', '--', ...patterns.flatMap((p) => pathspecs(p))]));
  const [must, may] = await Promise.all([fit(mustChange), fit(allow)]); // in one call, `ls-files` forgets files when a pattern is left out of another one
  const allowed = new Set(may);
  return must.filter((path) => !allowed.has(path));
}

export const isIgnored = async (repo, path) => Boolean(await git(repo.top, ['check-ignore', '--', path], { allowFail: true }));

// Ignored files are not in a snapshot. Their names are compared, so that new ones can at least be listed.
export async function ignoredFiles(repo) {
  const all = splitZ(await git(repo.top, ['ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z']));
  const folders = new Set(all.filter((path) => path.endsWith('/')));
  const insideOne = (path) => {
    for (let i = path.indexOf('/'); i !== -1 && i < path.length - 1; i = path.indexOf('/', i + 1)) if (folders.has(path.slice(0, i + 1))) return true;
    return false;
  };
  return all.filter((path) => !insideOne(path));
}

// For an ignored file that was there before, such as .env: has it changed? Folders are not looked into.
const HASH_LIMIT = 1024 * 1024; // above this, or after 100 MB in all, the size and the time decide
export const sameIgnored = (a, b) => a?.size === b?.size && (a?.hash && b?.hash ? a.hash === b.hash : a?.time === b?.time);
export async function ignoredState(repo) {
  const state = new Map();
  let left = 100 * HASH_LIMIT;
  for (const path of await ignoredFiles(repo)) {
    const file = join(repo.top, path);
    let sign = {};
    if (!path.endsWith('/')) {
      try {
        const { size, mtimeMs } = statSync(file); // of the file that a link leads to: an agent can write through it
        const small = size <= HASH_LIMIT && (left -= size) > 0;
        sign = { size, time: mtimeMs, hash: small ? hashFile(file) : null };
      } catch { /* not readable */ }
    }
    state.set(path, sign);
  }
  return state;
}

// Files the user told Git to stop watching (assume-unchanged, skip-worktree) are skipped by `git add` too.
const unwatched = (flags) => splitZ(flags).filter((l) => /^[a-zS] /.test(l)).map((l) => l.slice(2));
export const unwatchedFiles = async (repo) => unwatched(await git(repo.top, ['ls-files', '-v', '-z']));

// Submodules, and repos inside the repo. A snapshot knows only their commit.
export const reposInside = async (repo, runDir, tree) => splitZ(await git(repo.top, ['ls-tree', '-r', '-z', tree], { env: objectEnv(repo, runDir) })).filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1));

export async function compare(repo, runDir, before, after, allow) {
  const env = objectEnv(repo, runDir);
  const savePatch = async () => {
    const patch = openSync(join(runDir, 'patch.diff'), 'w');
    try {
      await git(repo.top, ['-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', 'diff', '--no-color', '--binary', '--no-ext-diff', '--no-textconv', before, after], { env, stdoutFd: patch });
    } finally {
      closeSync(patch);
    }
  };
  const [files, outside, links, flags] = await Promise.all([
    changedFiles(repo, runDir, before, after),
    allow?.length ? changedFiles(repo, runDir, before, after, [':/', ...allow.flatMap((p) => pathspecs(p, 'exclude,'))]) : null,
    reposInside(repo, runDir, after),
    git(repo.top, ['ls-files', '-v', '-z']),
    savePatch(),
  ]);
  const outOfScope = (outside ?? (allow ? files : [])).map((f) => f.path);
  return { files, outOfScope, notInspected: [...links, ...unwatched(flags)] };
}

function hashFile(path) {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

// Git settings can name programs that `git add` starts (filters), so this one is compared before the second snapshot.
export const SETTINGS = 'Git settings (.git/config)';

// The parts of .git a job must not touch. Remote-tracking refs are left out: editors fetch in the background.
export async function gitState(repo) {
  const run = async (args) => (await git(repo.top, args, { allowFail: true })).trim();
  const [commit, branch, refs, settings, staged, flags] = await Promise.all([
    run(['rev-parse', '--verify', '--quiet', 'HEAD']),
    run(['symbolic-ref', '--quiet', 'HEAD']),
    run(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags', 'refs/stash']),
    run(['config', '--list', '-z']),
    run(['ls-files', '-s', '-z']),
    run(['ls-files', '-v', '-z']),
  ]);
  let hooks = [];
  try {
    hooks = readdirSync(repo.hooks).sort().map((name) => [name, hashFile(join(repo.hooks, name))]);
  } catch { /* no hooks folder */ }
  return {
    commit,
    branch,
    'a local branch, tag or stash': refs,
    [SETTINGS]: settings,
    'ignore rules in .git/info': ['exclude', 'attributes'].map((name) => hashFile(join(repo.commonDir, 'info', name))).join(),
    'staged files': staged,
    'files Git was told to stop watching': splitZ(flags).filter((l) => /^[a-zS] /.test(l)).join('\0'),
    'Git hooks': JSON.stringify(hooks),
  };
}

export function gitStateChanges(before, after) {
  return Object.keys(before).filter((key) => before[key] !== after[key]);
}
