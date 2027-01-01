// --test-the-tests: green checks say little when the tests are weak. Three questions, each answered by runs of the same checks in a copy:
// Do the new tests fail on the old code? Do the old tests pass on the new code? Which parts of the change does no check notice?
// The copy can mislead in both directions, so a red run counts only if the copy is green with the whole change,
// and a green one only if the copy turns red without the changed files.
import { COPY_LIMIT_MS, trialCopy } from './copy.mjs';
import { changedEntries, partsOf, takeBack, withEntries } from './snapshot.mjs';

const MOST_PARTS = 10;
const PARTS_LIMIT_MS = 15 * 60_000; // no new part is started after this
export const MOST_RUNS = 4 + MOST_PARTS;

const failed = (run) => run.ended === 'exit' && run.exitCode !== 0;
const removed = ({ path, object }) => ({ path, mode: '000000', object: '0'.repeat(object.length) });

export const notTried = (reason) => ({ reason, oldCode: null, oldTests: null, parts: null, copied: [], left: null });

// `start` and `after` are trees, `place` is the folder of the job in the repo, and `checks` have their results from before the job and after it.
export async function testTheTests({ repo, runDir, place, start, after, checks, isTest, isSetting, reports, newTests, run, signal, log, limitMs = COPY_LIMIT_MS, partsMs = PARTS_LIMIT_MS }) {
  const entries = await changedEntries(repo, runDir, start, after);
  const tests = entries.filter((e) => isTest(e.path));
  const code = entries.filter((e) => !isTest(e.path));
  if (!code.length) return notTried('every file that the job changed is named like a test');
  const newSettings = code.some((e) => isSetting(e.path));
  const ordinary = code.filter((e) => !isSetting(e.path));
  const copy = trialCopy({ repo, runDir, place, commands: checks.map((c) => c.command), reports, run, signal, log, limitMs });
  const result = { ...notTried(null), copied: copy.packages };
  log('Testing the tests, in a copy outside the repo');

  const whole = () => copy.run(after, 'whole', 'with the whole change');
  let bare = null;
  const withoutCode = async () => copy.run(bare ??= await withEntries(repo, runDir, after, ordinary.filter((e) => e.change !== 'D').map(removed)), 'without', 'without the changed files');

  // One experiment: `fails` or `passes` for each check, or `not_tested` and why. `least` is how many tests must have run for a green run to count.
  async function experiment(tree, name, what, { least, mayPass = null }) {
    const tried = await copy.run(tree, name, what);
    const runs = tried?.checks ?? [];
    const without = !mayPass && runs.some((r) => r.exitCode === 0) ? await withoutCode() : null;
    const nothingAway = without === tried || ordinary.every((e) => e.change === 'D');
    const control = runs.some(failed) ? await whole() : null;
    const judged = checks.map(({ command }, i) => {
      const c = { command, outcome: 'not_tested', why: null, run: runs[i] ?? null, without: without?.checks[i] ?? null, control: control?.checks[i] ?? null };
      if (signal?.aborted || !c.run) c.why = 'interrupted';
      else if ([c.run, c.run.exitCode === 0 ? c.without : c.control].some((r) => r?.ended === 'timed_out')) c.why = 'time';
      else if (c.run.exitCode !== 0) {
        if (c.control?.exitCode === 0) c.outcome = 'fails';
        else c.why = 'copy';
      } else if (mayPass) c.why = mayPass;
      else if (nothingAway) c.why = 'nothing to take away';
      else if (c.without.exitCode === 0) c.why = 'not from the copy';
      else if (c.run.tests !== null && c.run.tests < (least(checks[i]) ?? 0)) c.why = 'fewer tests';
      else c.outcome = 'passes';
      return c;
    });
    // One check that could not be tried may be the one with the tests in question, so "passes" needs all of them.
    const outcome = judged.some((c) => c.outcome === 'fails') ? 'fails' : judged.every((c) => c.outcome === 'passes') ? 'passes' : 'not_tested';
    return { reason: null, outcome, checks: judged, tests: tried?.tests ?? null };
  }

  const questions = {
    async oldCode() {
      const files = tests.filter((e) => e.change !== 'D').map((e) => e.path);
      const no = (reason) => ({ reason, outcome: 'not_tested', files, checks: [], newTests: [] });
      if (!files.length) return no('the job added or changed no file that is named like a test');
      if (checks.some((c) => !c.before)) return no('a check has no result from before the job');
      if (checks.some((c) => c.before.exitCode !== 0)) return no('a check failed before the job already, so a failure there would show nothing new');
      // With changed settings, the old ones may not have started the new tests. Then a green run says nothing.
      const { tests: seen, ...judged } = await experiment(await withEntries(repo, runDir, start, tests), 'old-code', 'the new tests on the old code', { least: (c) => c.after.tests, mayPass: newSettings ? 'new settings' : null });
      const found = new Map((seen ?? []).map((t) => [t.name, t]));
      return { files, ...judged, newTests: seen && newTests ? newTests.map((name) => ({ name, ...found.get(name) ?? { result: 'did not run' } })) : [] };
    },
    async oldTests() {
      const old = (await changedEntries(repo, runDir, after, start)).filter((e) => isTest(e.path) && e.change !== 'D'); // here D is a file that the job added
      const files = old.map((e) => e.path);
      if (!files.length) return { reason: 'the job changed and deleted no older test file', outcome: 'not_tested', files, checks: [], failing: [] };
      const { tests: seen, ...judged } = await experiment(await withEntries(repo, runDir, after, old), 'old-tests', 'the old tests on the new code', { least: (c) => c.before?.tests });
      return { files, ...judged, failing: (seen ?? []).filter((t) => t.result === 'failed').map((t) => t.name) };
    },
    async parts() {
      const { parts, others } = await partsOf(repo, runDir, start, after, ordinary);
      const no = (reason) => ({ reason, total: parts.length, tried: 0, noticed: 0, needed: [], unnoticed: [], others });
      if (!parts.length) return no('no changed file can be taken back in parts');
      const green = await whole();
      if (green?.checks.some((r) => r.exitCode !== 0)) return no('in the copy, a check fails with the whole change too');
      if (green?.checks.some((r, i) => r.tests !== null && r.tests < (checks[i].after.tests ?? 0))) return no('fewer tests ran in the copy than in your folder');
      const red = await withoutCode();
      if (red?.checks.every((r) => r.exitCode === 0)) return no('every check still passes when all changed files are taken away: the checks do not read them from the copy, or they cannot fail any more');
      const state = no(null);
      const end = Date.now() + partsMs;
      for (const [i, part] of parts.slice(0, MOST_PARTS).entries()) {
        if (signal?.aborted || Date.now() > end) break;
        let tried;
        try {
          tried = await copy.run(await takeBack(repo, runDir, after, part), `part-${i + 1}`, `without part ${i + 1} of ${Math.min(parts.length, MOST_PARTS)}`, { untilRed: true });
        } catch (error) {
          if (!state.tried) throw error;
          state.stopped = error.message; // what is known already stays
          break;
        }
        if (!tried) break;
        state.tried++;
        const red = tried.checks.findIndex((r) => r.exitCode !== 0); // the first one: after it, the trial ends
        if (red !== -1) { state.noticed++; state.needed.push({ path: part.path, place: part.place, lines: part.lines, check: checks[red].command }); }
        else state.unnoticed.push({ path: part.path, place: part.place, lines: part.lines });
      }
      if (signal?.aborted && !state.tried) state.reason = 'it was interrupted';
      return state;
    },
  };
  try {
    for (const [name, ask] of Object.entries(questions)) {
      try { result[name] = await ask(); } catch (error) { result[name] = { reason: signal?.aborted ? 'it was interrupted' : `the copy did not work: ${error.message}`, outcome: 'not_tested', files: [], checks: [], newTests: [], failing: [], total: 0, tried: 0, noticed: 0, needed: [], unnoticed: [], others: [] }; }
    }
  } finally {
    result.left = await copy.remove();
  }
  return result;
}
