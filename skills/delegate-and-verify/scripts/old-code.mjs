// Do the new tests fail without the change? They run on the files from before the job, in a copy outside the repo.
// The copy can mislead in both directions, so each answer is checked once more before it is given.
import { constants, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, readlink, stat, statfs, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { changedEntries, checkOut, ignoredFiles, withEntries } from './snapshot.mjs';

export const COPY_LIMIT_MS = 5 * 60_000;
const KEEP_FREE = 1024 ** 3; // bytes on the drive of the copy
const PACKAGES = /(^|\/)(node_modules|\.venv|venv|vendor)\/$/; // installed packages: Git ignores them, and most tests need them
// Text files of Python that hold the path of the project: an install in place (`pip install -e`, `uv sync`), and the programs of a virtual environment.
// On Windows those programs are .exe files. They stay as they are and lead to the real project, which the second run then shows.
const LEADS_TO_PROJECT = /\.pth$|(^|[\\/])__editable__[^\\/]*\.py$|(^|[\\/])\.?venv[\\/](bin|Scripts)[\\/][^\\/]+$/;

// The path of the repo becomes the path of the copy, in each way that such a file may write it.
async function leadToCopy(file, top, copy) {
  const bytes = await readFile(file);
  if (bytes.includes(0)) return; // a program
  const old = bytes.toString('utf8');
  let text = old;
  for (const write of [(path) => path, (path) => path.replaceAll('\\', '\\\\'), (path) => path.replaceAll('\\', '/')]) text = text.replaceAll(write(resolve(top)), () => write(copy));
  if (text !== old) await writeFile(file, text);
}

function isInside(folder, path) {
  const way = relative(folder, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

// A real copy, never a link to the folder of the user: a check may write there, and somebody may delete the copy.
// A link inside the repo, such as a workspace package, leads to the same place inside the copy.
async function copyPackages(top, copy, folders, { signal, limitMs }) {
  const end = Date.now() + limitMs;
  const queue = [...folders];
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
        else await symlink(isInside(top, target) ? join(copy, relative(top, target)) : target, to, 'junction');
      } else if (item.isFile()) {
        await copyFile(from, to, constants.COPYFILE_FICLONE);
        if (LEADS_TO_PROJECT.test(join(path, item.name))) await leadToCopy(to, top, copy);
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
}

// On Windows a program can hold a folder for a moment after it has ended.
async function retry(action) {
  for (let tries = 0; ; tries++) {
    try { return action(); } catch (error) { if (tries === 25) throw error; }
    await new Promise((done) => setTimeout(done, 200));
  }
}

const remove = (folder) => retry(() => rmSync(folder, { recursive: true, force: true })).then(() => true, () => false);

export const notTried = (reason) => ({ tried: false, reason, outcome: 'not_tested', testFiles: [], copied: [], left: null, checks: [] });

// `old` and `after` are trees, `place` is the folder of the job in the repo, and `run(command, name, cwd)` runs one check.
export async function testsOnOldCode({ repo, runDir, place, old, after, commands, isTest, isSetting, run, signal, log, limitMs = COPY_LIMIT_MS }) {
  const result = notTried(null);
  const copy = join(runDir, 'old-code');
  const used = `${copy}-used`;
  const cwd = join(copy, place);
  const checks = commands.map((command) => ({ command, outcome: 'not_tested', why: null, oldCode: null, without: null, control: null }));
  let first = true;
  // Every time in a new copy, so nothing is left of the run before, such as build output. Only the packages move over.
  // No single file is ever deleted in a copy: a check could have put a link to the real project there.
  const runIn = async (tree, name, what) => {
    if (signal?.aborted) return;
    if (!first) await retry(() => renameSync(copy, used));
    await checkOut(repo, runDir, tree, copy);
    if (first) await copyPackages(repo.top, copy, result.copied, { signal, limitMs });
    else {
      for (const path of result.copied) {
        if (!isInside(realpathSync(used), realpathSync(join(used, path)))) throw new Error(`a check put a link in the place of ${path}`); // it may lead to the real one
        mkdirSync(dirname(join(copy, path)), { recursive: true });
        await retry(() => renameSync(join(used, path), join(copy, path)));
      }
      await remove(used);
    }
    first = false;
    mkdirSync(cwd, { recursive: true });
    for (const [i, check] of checks.entries()) {
      if (signal?.aborted) return;
      log(`In the copy, ${what}: ${check.command}`);
      check[name] = await run(check.command, `${i + 1}-${name}`, cwd);
    }
  };
  try {
    const entries = await changedEntries(repo, runDir, old, after);
    const tests = entries.filter((e) => isTest(e.path));
    const code = entries.filter((e) => !isTest(e.path));
    const newSettings = code.some((e) => isSetting(e.path));
    result.testFiles = tests.filter((e) => e.change !== 'D').map((e) => e.path);
    if (!result.testFiles.length) return { ...result, reason: 'the job added or changed no file that is named like a test' };
    if (!code.length) return { ...result, reason: 'every file that the job changed is named like a test' };
    result.copied = (await ignoredFiles(repo)).filter((path) => PACKAGES.test(path)).map((path) => path.slice(0, -1));
    log(`The new tests on the old code, in a copy outside the repo${result.copied.length ? `. Copying ${result.copied.join(', ')} can take some minutes` : ''}`);
    const mixed = await withEntries(repo, runDir, old, tests);
    await runIn(mixed, 'oldCode', 'with the old code');

    // It passes. Does it run the copy at all? A link to the installed project, or a fixed path, would run the new code.
    // So without the changed files it must fail. With changed settings, the old ones may not have started the new tests.
    const away = code.filter((e) => e.change !== 'A').map(({ path, object }) => ({ path, mode: '000000', object: '0'.repeat(object.length) }));
    if (checks.some((c) => c.oldCode?.exitCode === 0) && away.length && !newSettings) await runIn(await withEntries(repo, runDir, mixed, away), 'without', 'without the changed files');

    // It fails. Because of the old code, or because the copy lacks something? So the same with the files from after the job.
    if (checks.some((c) => c.oldCode?.ended === 'exit' && c.oldCode.exitCode !== 0)) await runIn(after, 'control', 'with the change');

    for (const c of checks) {
      if (signal?.aborted) c.why = 'interrupted';
      else if ([c.oldCode, c.oldCode.exitCode === 0 ? c.without : c.control].some((r) => r?.ended === 'timed_out')) c.why = 'time';
      else if (c.oldCode.exitCode !== 0) {
        if (c.control?.exitCode === 0) c.outcome = 'fails_without_change';
        else c.why = 'copy';
      } else if (newSettings) c.why = 'new settings';
      else if (!c.without) c.why = 'nothing to take away';
      else if (c.without.exitCode === 0) c.why = 'not from the copy';
      else c.outcome = 'passes_without_change';
    }
    // One check that could not be tried may be the one with the new tests, so an alarm needs all of them.
    result.outcome = checks.some((c) => c.outcome === 'fails_without_change') ? 'fails_without_change' : checks.every((c) => c.outcome === 'passes_without_change') ? 'passes_without_change' : 'not_tested';
    return Object.assign(result, { tried: true, checks });
  } catch (error) {
    return Object.assign(result, { reason: signal?.aborted ? 'it was interrupted' : `the copy could not be made: ${error.message}` });
  } finally {
    for (const folder of [used, copy]) if (!await remove(folder)) result.left = folder;
  }
}
