// Do the new tests fail without the change? They run on the files from before the job, in a copy outside the repo.
// The copy can mislead in both directions, so each answer is checked once more before it is given.
import { constants, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, readlink, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { changedEntries, checkOut, withEntries } from './snapshot.mjs';

const COPY_LIMIT_MS = 180_000;
// What decides how the tests run, next to the settings that the report names.
const PROJECT = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-(lock|workspace)\.yaml|yarn\.lock|bun\.lockb?|deno\.jsonc?|setup\.py|pytest\.ini|requirements[^/]*\.txt|uv\.lock|poetry\.lock|Pipfile(\.lock)?|go\.(mod|sum|work)|Cargo\.lock|Gemfile(\.lock)?|composer\.(json|lock)|pom\.xml|[^/]*\.(gradle|gradle\.kts|csproj|fsproj|vbproj|sln|slnx|props|targets))$/i;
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

// A real copy, never a link to the folder of the user: a check may write there, and somebody may delete the copy.
// A link inside the repo, such as a workspace package, leads to the same place inside the copy.
async function copyPackages(top, copy, folders, { signal, limitMs }) {
  const end = Date.now() + limitMs;
  const queue = folders.map((path) => path.slice(0, -1));
  const copyFolder = async (path) => {
    if (signal?.aborted) throw new Error('it was interrupted');
    if (Date.now() > end) throw new Error(`copying ${folders.join(', ')} took more than ${Math.round(limitMs / 1000)} s`);
    await mkdir(join(copy, path), { recursive: true });
    for (const item of await readdir(join(top, path), { withFileTypes: true })) {
      const from = join(top, path, item.name);
      const to = join(copy, path, item.name);
      if (item.isDirectory()) queue.push(join(path, item.name));
      else if (item.isSymbolicLink()) {
        const target = resolve(dirname(from), await readlink(from));
        const way = relative(top, target);
        const inside = way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
        const isFolder = await stat(from).then((s) => s.isDirectory(), () => null);
        if (isFolder === null) continue; // leads nowhere
        if (process.platform === 'win32' && !isFolder) await copyFile(from, to); // Windows may refuse links to files
        else await symlink(inside ? join(copy, way) : target, to, 'junction');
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

// `old` and `after` are trees, `place` is the folder of the job in the repo, and `run(command, name, cwd)` runs one check.
export async function testsOnOldCode({ repo, runDir, place, old, after, commands, ignored, isTest, isSetting, run, signal, log, limitMs = COPY_LIMIT_MS }) {
  const result = { tried: false, reason: null, testFiles: [], copied: [], left: null, checks: [] };
  const entries = await changedEntries(repo, runDir, old, after);
  const tests = entries.filter((e) => isTest(e.path));
  const code = entries.filter((e) => !isTest(e.path));
  const newSettings = code.some((e) => isSetting(e.path) || PROJECT.test(e.path));
  result.testFiles = tests.filter((e) => e.change !== 'D').map((e) => e.path);
  if (!result.testFiles.length) return { ...result, reason: 'the job added or changed no test file' };
  if (!code.length) return { ...result, reason: 'the job changed only test files' };
  const copy = join(runDir, 'old-code');
  const used = `${copy}-used`;
  const cwd = join(copy, place);
  const checks = commands.map((command) => ({ command, outcome: 'not_tested', why: null, oldCode: null, without: null, control: null }));
  // Every time in a new copy, so nothing is left of the run before, such as build output. Only the packages move over.
  // No single file is ever deleted in a copy: a check could have put a link to the real project there.
  const runIn = async (tree, name) => {
    if (signal?.aborted) return;
    const first = !existsSync(copy);
    if (!first) await retry(() => renameSync(copy, used));
    await checkOut(repo, runDir, tree, copy);
    if (first) await copyPackages(repo.top, copy, result.copied, { signal, limitMs });
    else {
      for (const path of result.copied) {
        mkdirSync(dirname(join(copy, path)), { recursive: true });
        await retry(() => renameSync(join(used, path), join(copy, path)));
      }
      await remove(used);
    }
    mkdirSync(cwd, { recursive: true });
    for (const [i, check] of checks.entries()) if (!signal?.aborted) check[name] = await run(check.command, `${i + 1}-${name}`, cwd);
  };
  try {
    log('Trying the new tests on the old code, in a copy outside the repo');
    result.copied = ignored.filter((path) => PACKAGES.test(path));
    if (result.copied.length) log(`Copying ${result.copied.join(', ')}. This can take a minute or more.`);
    const mixed = await withEntries(repo, runDir, old, tests);
    await runIn(mixed, 'oldCode');
    result.checks = checks;

    // It passes. Does it run the copy at all? A link to the installed project, or a fixed path, would run the new code.
    // So without the changed files it must fail. With changed settings, the old ones may not have started the new tests.
    const away = code.filter((e) => e.change !== 'A').map(({ path, object }) => ({ path, mode: '000000', object: '0'.repeat(object.length) }));
    if (checks.some((c) => c.oldCode?.exitCode === 0) && away.length && !newSettings) await runIn(await withEntries(repo, runDir, mixed, away), 'without');

    // It fails. Because of the old code, or because the copy lacks something? So the same with the files from after the job.
    if (checks.some((c) => c.oldCode?.ended === 'exit' && c.oldCode.exitCode !== 0)) await runIn(after, 'control');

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
    result.tried = true;
  } catch (error) {
    result.reason = `the copy could not be made: ${error.message}`;
  } finally {
    for (const folder of [used, copy]) if (!await remove(folder)) result.left = folder;
  }
  return result;
}
