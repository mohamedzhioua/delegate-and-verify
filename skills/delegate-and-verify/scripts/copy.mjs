// A copy of the project outside the repo, with its installed packages.
import { constants, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, readlink, stat, statfs, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { checkOut, ignoredFiles } from './snapshot.mjs';
import { readReports, seenReports } from './junit.mjs';

export const COPY_LIMIT_MS = 5 * 60_000;
const KEEP_FREE = 1024 ** 3; // bytes on the drive of the copy
const PACKAGES = /(^|\/)(node_modules|\.venv|venv|vendor)\/$/; // installed packages: Git ignores them, and most tests need them
// Text files of Python that hold the path of the project: an install in place (`pip install -e`, `uv sync`), and the programs of a virtual environment.
// On Windows those programs are .exe files. They stay as they are and lead to the real project: `copyPackages` names them.
const LEADS_TO_PROJECT = /\.pth$|(^|[\\/])__editable__[^\\/]*\.py$|(^|[\\/])\.?venv[\\/](bin|Scripts)[\\/][^\\/]+$/;

const FORMS = [(path) => path, (path) => path.replaceAll('\\', '\\\\'), (path) => path.replaceAll('\\', '/')];
// Each name of the repo becomes the path of the copy, in each way that such a file may write it. True for a program, which still leads to the repo.
async function leadToCopy(file, names, copy) {
  const bytes = await readFile(file);
  const letters = (buffer) => buffer.toString('latin1').toLowerCase();
  if (bytes.includes(0)) return names.some((name) => letters(bytes).includes(letters(Buffer.from(name))));
  const old = bytes.toString('utf8');
  // All at once, or a path that was just written would be found again. Not `proj-2` or `proj.v2` for `proj`, and not `/opt/app` for `/app`.
  const ways = new Map(FORMS.flatMap((write) => names.map((name) => [write(name), write(copy)])));
  const found = [...ways.keys()].sort((a, b) => b.length - a.length).map((way) => way.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const any = process.platform === 'win32' ? 'gi' : 'g';
  const small = new Map([...ways].map(([way, to]) => [way.toLowerCase(), to]));
  const text = old.replace(new RegExp(`(?<![\\w.-])(?:${found})(?![\\w.-])`, any), (way) => ways.get(way) ?? small.get(way.toLowerCase()));
  if (text !== old) await writeFile(file, text);
  return false;
}

export function isInside(folder, path) {
  const way = relative(folder, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

export const packagesOf = async (repo) => (await ignoredFiles(repo)).filter((path) => PACKAGES.test(path)).map((path) => path.slice(0, -1));

// A real copy, never a link to the folder of the user: a check may write there, and somebody may delete the copy.
// A link inside the repo, such as a workspace package, leads to the same place inside the copy. One that leads out of the repo still does: without it
// the checks would not run. `outside` names those, and `leadBack` the programs that still hold the path of the repo.
export async function copyPackages({ top, names }, copy, folders, { signal, limitMs }) {
  const end = Date.now() + limitMs;
  const queue = [...folders];
  const leadBack = [];
  const outside = [];
  const copyFolder = async (path) => {
    if (signal?.aborted) throw new Error('it was interrupted');
    if (Date.now() > end) throw new Error(`copying ${folders.join(', ')} took more than ${Math.round(limitMs / 1000)} s`);
    await mkdir(join(copy, path), { recursive: true });
    const { bavail, bsize } = await statfs(copy);
    if (bavail * bsize < KEEP_FREE) throw new Error('less than 1 GB is free on that drive');
    for (const item of await readdir(join(top, path), { withFileTypes: true })) {
      const from = join(top, path, item.name);
      const to = join(copy, path, item.name);
      if (item.isDirectory()) queue.push(join(path, item.name));
      else if (item.isSymbolicLink()) {
        const target = resolve(dirname(from), await readlink(from));
        const isFolder = await stat(from).then((s) => s.isDirectory(), () => null);
        if (isFolder === null) continue; // leads nowhere
        if (process.platform === 'win32' && !isFolder) await copyFile(from, to); // Windows may refuse links to files
        else {
          const home = names.find((name) => isInside(name, target));
          if (isFolder && !home) outside.push(`${join(path, item.name)} -> ${target}`);
          await symlink(home ? join(copy, relative(home, target)) : target, to, 'junction');
        }
      } else if (item.isFile()) {
        await copyFile(from, to, constants.COPYFILE_FICLONE);
        if (LEADS_TO_PROJECT.test(join(path, item.name)) && await leadToCopy(to, names, copy)) leadBack.push(join(path, item.name));
      }
    }
  };
  let working = 0;
  let failure = null;
  await Promise.all(Array.from({ length: 16 }, async () => {
    while (!failure && (queue.length || working)) {
      if (!queue.length) { await new Promise((done) => setTimeout(done, 5)); continue; }
      working++;
      try { await copyFolder(queue.pop()); } catch (error) { failure ??= error; } finally { working--; }
    }
  }));
  if (failure) throw failure; // only now, when nobody writes to the copy any more
  return { leadBack, outside };
}

// On Windows a program can hold a folder for a moment after it has ended.
async function retry(action) {
  for (let tries = 0; ; tries++) {
    try { return action(); } catch (error) { if (tries === 25) throw error; }
    await new Promise((done) => setTimeout(done, 200));
  }
}

const remove = (folder) => retry(() => rmSync(folder, { recursive: true, force: true })).then(() => true, () => false);

// Runs the checks on any tree, each time in a new copy, so nothing is left of the run before, such as build output. Only the packages move over.
// No single file is ever deleted in a copy: a check could have put a link to the real project there.
// The same tree runs once. `run(command, name, folder)` runs one check, and `reports` are paths from the folder of the job.
export function trialCopy({ repo, runDir, place, commands, reports = [], run, signal, log, limitMs = COPY_LIMIT_MS }) {
  const copy = join(runDir, 'trial');
  const used = `${copy}-used`;
  const cwd = join(copy, place);
  const known = new Map();
  const packages = [];
  let first = true;
  let broken = null; // a copy that failed once is not tried again

  async function prepare(tree) {
    if (!first) await retry(() => renameSync(copy, used));
    await checkOut(repo, runDir, tree, copy);
    if (first) {
      packages.push(...await packagesOf(repo));
      if (packages.length) log(`Copying ${packages.join(', ')}. That can take some minutes`);
      await copyPackages(repo, copy, packages, { signal, limitMs });
    } else {
      for (const path of packages) {
        if (!isInside(realpathSync(used), realpathSync(join(used, path)))) throw new Error(`a check put a link in the place of ${path}`); // it may lead to the real one
        mkdirSync(dirname(join(copy, path)), { recursive: true });
        await retry(() => renameSync(join(used, path), join(copy, path)));
      }
      await remove(used);
    }
    first = false;
    mkdirSync(cwd, { recursive: true });
  }

  return {
    packages,
    // { checks: one result for each command, tests: from the report }. With `untilRed` it ends at the first check that fails. Null after an interruption.
    async run(tree, name, what, { untilRed = false } = {}) {
      if (known.has(tree)) return known.get(tree);
      if (signal?.aborted) return null;
      if (broken) throw broken;
      try { await prepare(tree); } catch (error) { broken = error; throw error; }
      const paths = reports.map((path) => resolve(cwd, path));
      const seen = seenReports(paths);
      const checks = [];
      for (const [i, command] of commands.entries()) {
        if (signal?.aborted) return null;
        log(`In the copy, ${what}: ${command}`);
        checks.push(await run(command, `${i + 1}-${name}`, cwd));
        if (untilRed && checks.at(-1).exitCode !== 0) break;
      }
      if (signal?.aborted) return null;
      const result = { checks, tests: paths.length ? readReports(paths, seen).tests : null };
      known.set(tree, result);
      return result;
    },
    // The folder that could not be deleted, or null.
    async remove() {
      let left = null;
      for (const folder of [used, copy]) if (!await remove(folder)) left = folder;
      return left;
    },
  };
}
