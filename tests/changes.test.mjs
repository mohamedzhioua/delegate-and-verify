import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { CHECK, folder, git, job, makeRepo, paths } from './helpers.mjs';

describe('what changed', { concurrency: 6 }, () => {
  it('sees spaces, other alphabets, a leading dash, a rename and a deletion', async () => {
    const r = await job(makeRepo(), ['names']);
    assert.deepEqual(paths(r), ['-dash.txt', 'a folder/with space.txt', 'moved.md', 'notes.md', 'src/old.txt', 'été/ñ 日本.txt'].sort());
  });

  it('sees an edit of the same size made in the same second', async () => {
    for (let i = 0; i < 3; i++) {
      const dir = makeRepo();
      const r = await job(dir, ['write', 'src/old.txt', 'new\n']);
      assert.deepEqual(paths(r), ['src/old.txt']);
    }
  });

  it('puts a changed .gitignore first and does not claim to see ignored files', async () => {
    const r = await job(makeRepo(), ['hide']);
    assert.deepEqual(paths(r), ['.gitignore']);
    assert.match(r.lookAtFirst[0].why, /may be hidden/);
  });

  it('writes nothing to the repo', async () => {
    const dir = makeRepo();
    appendFileSync(join(dir, 'notes.md'), 'unsaved\n');
    writeFileSync(join(dir, 'untracked.txt'), 'x');
    const look = () => JSON.stringify([readdirSync(join(dir, '.git'), { recursive: true }).sort(), readFileSync(join(dir, '.git/index')).toString('base64'), statSync(join(dir, '.git/index')).mtimeMs]);
    const before = look();
    await job(dir, ['nothing']);
    assert.equal(look(), before);
  });

  it('works in a linked worktree, in a repo with no commit, and from a subfolder', async () => {
    const dir = makeRepo();
    const tree = join(folder(), 'tree');
    git(dir, 'worktree', 'add', '-q', tree, '-b', 'side');
    assert.equal((await job(tree, ['fix'], { allow: ['src'], checks: [CHECK] })).verdict, 'checks_passed');
    assert.deepEqual(paths(await job(makeRepo({ commit: false }), ['write', 'src/a.txt', '1'])), ['src/a.txt']);
    const sub = await job(join(makeRepo(), 'src'), ['write', 'a.txt', '1', '../notes.md', '2'], { allow: ['src/**'] });
    assert.deepEqual(sub.outOfScope, ['notes.md']);
  });

  it('does not report untouched files when Git converts line endings', async () => {
    const dir = makeRepo();
    git(dir, 'config', 'core.autocrlf', 'true');
    rmSync(join(dir, 'notes.md'));
    git(dir, 'checkout', '-q', '--', 'notes.md');
    assert.deepEqual(paths(await job(dir, ['write', 'src/a.txt', '1'])), ['src/a.txt']);
  });

  it('works with a split index', async () => {
    const dir = makeRepo();
    git(dir, 'update-index', '--split-index');
    assert.deepEqual(paths(await job(dir, ['write', 'src/a.txt', '1'])), ['src/a.txt']);
  });

  it('names submodules as not inspected', async () => {
    const dir = makeRepo();
    git(dir, 'submodule', 'add', '-q', makeRepo(), 'lib');
    git(dir, 'commit', '-qm', 'sub');
    assert.deepEqual((await job(dir, ['write', 'src/a.txt', '1'])).notInspected, ['lib']);
  });

  it('understands files, folders and patterns in --allow', async () => {
    const run = async (...allow) => (await job(makeRepo(), ['write', 'src/a.txt', '1', 'src/deep/b.txt', '1', 'srcs/c.txt', '1'], { allow })).outOfScope;
    assert.deepEqual(await run('src'), ['srcs/c.txt']);
    assert.deepEqual(await run('./src/'), ['srcs/c.txt']);
    assert.deepEqual(await run('src/*'), ['src/deep/b.txt', 'srcs/c.txt']);
    assert.deepEqual(await run('src/a.txt', 'srcs/**'), ['src/deep/b.txt']);
    assert.deepEqual(await run('.'), []);
  });
});
