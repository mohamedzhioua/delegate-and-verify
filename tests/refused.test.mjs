import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { CHECK, folder, git, job, makeRepo, refused } from './helpers.mjs';

describe('refused before anything starts', { concurrency: 6 }, () => {
  it('no repo, a merge conflict, a sparse checkout, a broken nested repo', async () => {
    await refused(job(folder(), ['nothing']), /needs a Git repository[\s\S]*git init/);
    await refused(job(join(folder(), 'not-there'), ['nothing']), /needs a Git repository(?![\s\S]*git init)/);
    const dir = makeRepo();
    git(dir, 'checkout', '-qb', 'other'); writeFileSync(join(dir, 'notes.md'), 'a\n'); git(dir, 'commit', '-qam', 'a');
    git(dir, 'checkout', '-q', 'main'); writeFileSync(join(dir, 'notes.md'), 'b\n'); git(dir, 'commit', '-qam', 'b');
    assert.throws(() => git(dir, 'merge', 'other'));
    await refused(job(dir, ['nothing']), /merge conflicts/);
    const sparse = makeRepo();
    git(sparse, 'config', 'core.sparseCheckout', 'true');
    await refused(job(sparse, ['nothing']), /Sparse/);
    const nested = makeRepo();
    git(nested, 'init', '-q', 'inner'); writeFileSync(join(nested, 'inner/x.txt'), 'x');
    await refused(job(nested, ['nothing']), /Could not record/);
  });

  it('a second job in the same repo, but not after the first one ended', async () => {
    const dir = makeRepo();
    let first;
    await new Promise((started) => { first = job(dir, ['hang', join(folder(), 'pids')], { timeoutMs: 4000, log: started }); });
    await refused(job(dir, ['nothing']), /Another job is running/);
    await first;
    assert.equal((await job(dir, ['nothing'])).verdict, 'no_change');
  });

  it('an empty task, a path outside the repo, an output folder inside it', async () => {
    const dir = makeRepo();
    await refused(job(dir, ['nothing'], { brief: ' ' }), /task is empty/);
    await refused(job(dir, ['nothing'], { allow: ['../x'] }), /inside the repo/);
    await refused(job(dir, ['nothing'], { out: join(dir, 'run') }), /outside the repo/);
    await refused(job(dir, ['nothing'], { readOnly: true, checks: [CHECK] }), /read-only/);
  });
});
