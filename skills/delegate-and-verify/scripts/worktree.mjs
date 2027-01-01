// --worktree: the whole job runs in its own copy of the project, so edits that you or another agent make meanwhile are not taken for its work.
// It is no `git worktree`, which would write into the user's .git: it is a Git repo of its own in the run folder that only reads the user's objects.
// Uncommitted and new files are in it. Files that Git ignores are not, except installed packages and what the user names.
import { copyFileSync, constants, existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { copyPackages, isInside, packagesOf } from './copy.mjs';
import { UsageError, checkOut, git, ignoredFiles, reposInside, takeSnapshot, unwatchedFiles } from './snapshot.mjs';

// Local settings that decide what a file looks like. All others stay behind: one could start a program, or push to a server.
const SETTINGS_TO_TAKE = ['core.autocrlf', 'core.eol', 'core.safecrlf', 'core.fileMode', 'core.symlinks', 'core.ignoreCase', 'core.precomposeUnicode', 'core.excludesFile', 'core.attributesFile'];

const ask = async (top, args) => (await git(top, args, { allowFail: true })).trim();

async function refuseWhatIsLost(repo) {
  const links = (await git(repo.top, ['ls-files', '-s', '-z'])).split('\0').filter((line) => line.startsWith('160000 '));
  if (links.length) throw new UsageError(`--worktree does not copy submodules or nested repos yet, and this repo has ${links.length}: ${links[0].slice(links[0].indexOf('\t') + 1)}. Run the job without it.`);
  const settings = (await git(repo.top, ['config', '-z', '--get-regexp', '^filter\\..*\\.(smudge|process)$'], { allowFail: true })).split('\0').filter(Boolean);
  for (const setting of settings) {
    const [name, program = ''] = setting.split('\n');
    const filter = name.slice('filter.'.length, name.lastIndexOf('.'));
    if (!program.trim() || program.trim() === 'cat' || !/^[\w.-]+$/.test(filter)) continue;
    const [file] = (await git(repo.top, ['ls-files', '-z', '--', `:(top,attr:filter=${filter})`], { allowFail: true })).split('\0');
    if (file) throw new UsageError(`--worktree does not handle files with a Git filter (${filter}, such as Git LFS) yet, and ${file} has one. Run the job without it.`);
  }
}

// `.venv\\Scripts\\pytest.exe` holds the path of the folder in which it was installed, so in the copy it would still test the files of the user.
// That could be green for the wrong reason. `python -m pytest` does the same and stays in the copy.
export function refuseLeadBack(programs, checks, env, names) {
  const active = Boolean(env.VIRTUAL_ENV) && names.some((name) => isInside(name, env.VIRTUAL_ENV));
  for (const program of programs) {
    const name = basename(program.replaceAll('\\', '/')).replace(/\.exe$/i, '');
    const start = new RegExp(`(?:^|[&|;(])\\s*(uv\\s+run\\s+(?:-\\S+\\s+)*)?["']?([^\\s"'&|;]*[\\\\/])?${name.replace(/[^\w-]/g, '\\$&')}(?:\\.exe)?["']?(?=\\s|$)`, 'i');
    for (const check of checks) {
      const [, uv, path] = start.exec(check) ?? [];
      if (uv || /venv[\\/]/i.test(path ?? '') || (active && start.test(check) && !path)) throw new UsageError(`--check "${check}" starts ${program}, and that program would test your folder and not the copy. Write "python -m ${name}" instead of "${name}", or run the job without --worktree.`);
    }
  }
}

export async function makeWorktree({ repo, runDir, bring = [], checks = [], signal, log, limitMs }) {
  const { top } = repo;
  await refuseWhatIsLost(repo);
  const fromTop = (path) => relative(repo.names.find((name) => isInside(name, path)) ?? top, path);
  const wanted = bring.map((text) => (isAbsolute(text) ? fromTop(text) : text).replaceAll('\\', '/').replace(/^(\.\/)+|\/+$/g, ''));
  for (const [i, path] of wanted.entries()) {
    const parts = path.split('/');
    if (/^(\.git|git~\d+)$/i.test(parts[0])) throw new UsageError('--bring does not take .git: the copy has a Git repo of its own, without your remotes, hooks and sign-ins.');
    if (!path || parts.includes('..') || parts.includes('.') || !existsSync(join(top, path))) throw new UsageError(`--bring "${bring[i]}" is no file or folder in the repo. Write each one from the root of the repo, such as --bring .env.`);
    if (parts.some((_, n) => lstatSync(join(top, ...parts.slice(0, n + 1))).isSymbolicLink())) throw new UsageError(`--bring "${bring[i]}" is a link, and a link could lead the agent out of the copy.`);
  }
  let folder = join(runDir, 'worktree', basename(top) || 'repo'); // the same name: Docker Compose and others name things after the folder
  try {
    log(`Making a copy of the project for this job: ${folder}`);
    const tree = await takeSnapshot(repo, runDir, 'start');
    const [format, branch, commit] = await Promise.all([ask(top, ['rev-parse', '--show-object-format']), ask(top, ['symbolic-ref', '--quiet', '--short', 'HEAD']), ask(top, ['rev-parse', '--verify', '--quiet', 'HEAD'])]);
    mkdirSync(folder, { recursive: true });
    await git(folder, ['init', '-q', '--template=', ...(format === 'sha256' ? ['--object-format=sha256'] : []), '-b', branch || 'main']);
    // The temporary folder can have two names (RUNNER~1 and runneradmin, /var and /private/var). Packages that hold a path get the one that Git uses from now on.
    folder = resolve((await git(folder, ['rev-parse', '--path-format=absolute', '--show-toplevel'])).trim());
    for (const name of ['objects/info', 'info']) mkdirSync(join(folder, '.git', name), { recursive: true });
    writeFileSync(join(folder, '.git/objects/info/alternates'), `${repo.objects}\n`);
    for (const name of ['shallow', 'info/exclude', 'info/attributes']) if (existsSync(join(repo.commonDir, name))) copyFileSync(join(repo.commonDir, name), join(folder, '.git', name));
    const refs = (await git(top, ['for-each-ref', '--format=%(if)%(symref)%(then)%(else)create %(refname) %(objectname)%(end)', 'refs/heads', 'refs/tags', 'refs/remotes'])).split(/\r?\n/).filter(Boolean);
    if (refs.length) await git(folder, ['update-ref', '--stdin'], { input: `${refs.join('\n')}\n` });
    if (commit && !branch) await git(folder, ['update-ref', '--no-deref', 'HEAD', commit]);
    for (const name of SETTINGS_TO_TAKE) {
      const value = await ask(top, ['config', '--get', name]);
      if (value) await git(folder, ['config', name, value]);
    }
    await git(folder, ['config', 'gc.auto', '0']);
    if (process.platform === 'win32') await git(folder, ['config', 'core.longpaths', 'true']); // this folder lies deeper than the user's
    if (commit) await git(folder, ['read-tree', 'HEAD']);
    await checkOut(repo, runDir, tree, folder);
    await git(folder, ['update-index', '-q', '--refresh'], { allowFail: true }); // else every later snapshot reads every file. It fails when files differ, and that is fine

    const packages = await packagesOf(repo);
    const folders = [...new Set([...packages, ...wanted.filter((path) => lstatSync(join(top, path)).isDirectory())])];
    if (folders.length) log(`Copying ${folders.join(', ')}. That can take some minutes`);
    const { leadBack, outside } = await copyPackages(repo, folder, folders, { signal, limitMs });
    refuseLeadBack(leadBack, checks, process.env, repo.names);
    for (const path of wanted) {
      if (folders.includes(path) || existsSync(join(folder, path))) continue;
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      copyFileSync(join(top, path), join(folder, path), constants.COPYFILE_EXCL);
    }
    const there = [...folders, ...wanted];
    const missing = (await ignoredFiles(repo)).filter((path) => !there.some((one) => path === one || path.startsWith(`${one}/`)));
    return { folder, run: runDir, top, names: repo.names, brought: wanted, missing, unwatched: await unwatchedFiles(repo), repos: await reposInside(repo, runDir, tree), outside };
  } catch (error) {
    for (const name of ['worktree', 'objects', 'index-start', 'index-tree']) rmSync(join(runDir, name), { recursive: true, force: true }); // --out is free again
    throw error instanceof UsageError ? error : new UsageError(`The copy for --worktree could not be made: ${error.message}`);
  }
}

// An activated virtual environment, PATH or PYTHONPATH can lead a check back to the real folder. Here they lead to the copy.
export function leadEnv(env, { top, names = [top], folder }) {
  if (isInside(top, homedir())) return env; // a repo of the whole home folder: the agent needs its real settings
  const lead = (part) => { const home = isAbsolute(part) && names.find((name) => isInside(name, part)); return home ? join(folder, relative(home, part)) : part; };
  return Object.fromEntries(Object.entries(env).map(([name, value]) => [name, value.split(delimiter).map(lead).join(delimiter)]));
}

// Does the patch still fit the folder of the user? Null when it does, else the words of Git.
export async function whyItDoesNotFit(top, patch) {
  try {
    await git(top, ['apply', '--check', '--whitespace=nowarn', patch]);
    return null;
  } catch (error) { return error.message; }
}
