// A correction is judged together with the job that it corrects.
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { readEarlier, readReview } from '../skills/delegate-and-verify/scripts/review.mjs';
import { CHECK, agent as fakeAgent, fake, folder, git, job, makeRepo, patch, paths, refused, run } from './helpers.mjs';

const agent = (edits) => fake('claude', [{ type: 'result', result: 'Done.', session_id: 'abc-1' }], { edits });
const first = (dir, edits, ...more) => run(dir, ['--to', 'claude', '--allow', 'src', '--check', CHECK, ...more, 'Fix add().'], agent(edits));
const next = (dir, before, edits, ...more) => run(dir, ['--continue', before.runDir, ...more, 'Not like that.'], agent(edits));
const FIX = "fs.writeFileSync('src/add.cjs', fs.readFileSync('src/add.cjs', 'utf8').replace('a - b', 'a + b'));";
const STRAY = "fs.appendFileSync('notes.md', 'stray\\n');";

describe('a correction', { concurrency: 4 }, () => {
  it('does not hide a file that an earlier job changed outside --allow', async () => {
    const dir = makeRepo();
    const one = await first(dir, FIX + STRAY);
    assert.equal(one.result.verdict, 'out_of_scope');
    const two = await next(dir, one, "fs.appendFileSync('src/add.cjs', '// a comment\\n');");
    assert.equal(two.result.verdict, 'out_of_scope', two.stdout);
    assert.deepEqual(two.result.outOfScope, ['notes.md']);
    assert.equal(two.result.checks[0].after, null);
  });

  it('can put such a file back, and then the job is good', async () => {
    const dir = makeRepo();
    const one = await first(dir, FIX + STRAY);
    const two = await next(dir, one, "fs.writeFileSync('notes.md', 'notes\\n');");
    assert.equal(two.result.verdict, 'checks_passed', two.stdout);
    assert.deepEqual(paths(two.result), ['src/add.cjs']);
    assert.match(patch(two.result), /a \+ b/);
    assert.doesNotMatch(patch(two.result), /notes\.md/);
  });

  it('does not count the damage of an earlier job as the state before the task', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'src/add.cjs'), 'module.exports = (a, b) => a + b;\n'); // the check is green before the task
    const one = await first(dir, "fs.writeFileSync('src/add.cjs', 'module.exports = () => 0;\\n');");
    assert.equal(one.result.verdict, 'checks_failed');
    const ran = readFileSync(join(dir, 'marker'), 'utf8').length;
    const two = await next(dir, one, "fs.writeFileSync('src/add.cjs', 'module.exports = (a, b) => b + a;\\n');");
    assert.equal(two.result.verdict, 'checks_passed', two.stdout);
    assert.equal(two.result.checks[0].state, 'passed before, passes now');
    assert.match(two.stdout, /Every check passed before the job too/);
    assert.equal(readFileSync(join(dir, 'marker'), 'utf8').length, ran + 1); // not run again before the correction
  });

  it('still names a test that an earlier job changed', async () => {
    const dir = makeRepo();
    const weaker = "fs.mkdirSync('src/tests'); fs.writeFileSync('src/tests/add.test.js', '// weaker\\n');";
    const one = await first(dir, weaker);
    const two = await next(dir, one, FIX);
    assert.equal(two.result.verdict, 'checks_passed', two.stdout);
    assert.deepEqual(two.result.lookAtFirst.map((f) => f.path), ['src/tests/add.test.js']);
  });

  it('takes over the files, checks, model and effort, unless they are given again', async () => {
    const dir = makeRepo();
    const one = await first(dir, FIX, '--model', 'some-model', '--effort', 'low');
    const p = agent("fs.writeFileSync('notes.md', 'x');");
    const two = await run(dir, ['--continue', one.runDir, 'x'], p);
    assert.equal(two.result.verdict, 'out_of_scope', two.stdout);
    assert.deepEqual(two.result.scope, ['src']);
    assert.deepEqual(two.result.checks.map((c) => c.command), [CHECK]);
    assert.ok(['some-model', 'low'].every((word) => p.seen().args.includes(word)), p.seen().args.join(' '));
    assert.match(p.seen().stdin, /match: src\. You may also undo your own earlier changes in other files\./);
    const three = await next(dir, two, "fs.writeFileSync('notes.md', 'y');", '--allow', 'src', '--allow', 'notes.md', '--check', 'node -e 0');
    assert.equal(three.result.verdict, 'checks_passed', three.stdout);
    assert.deepEqual(three.result.checks.map((c) => c.state), ['passes']); // nobody ran this one before the task
  });

  it('goes on with the same files and checks after a question in between', async () => {
    const dir = makeRepo();
    const one = await first(dir, FIX + STRAY);
    const question = await next(dir, one, false, '--read-only');
    assert.equal(question.result.verdict, 'answered', question.stdout);
    const two = await next(dir, question, "fs.writeFileSync('src/b.txt', 'b');");
    assert.equal(two.result.verdict, 'out_of_scope', two.stdout);
    assert.deepEqual([two.result.readOnly, two.result.scope, two.result.outOfScope], [false, ['src'], ['notes.md']]);
    assert.equal(two.result.checks[0].before.exitCode, 1); // from before the first job
    assert.match(two.stderr, /Taken over from .*: --allow src --check node check\.cjs/);
    const asked = await run(dir, ['--to', 'claude', '--read-only', 'Why?'], agent(false));
    const again = await next(dir, asked, false);
    assert.equal(again.result.readOnly, true);
    assert.match(again.stderr, /Taken over from .*--read-only \(give --allow or --check/);
    assert.match(two.stdout, /since before the first job[\s\S]*notes\.md {3}<- outside[\s\S]*This job changed: src\/b\.txt[\s\S]*"before" is before the first job/);
  });
});

// The same without the command line: an agent with a session, and the next message to it.
const SESSION = { canContinue: true, plainText: false, reader: () => ({ seen: { session: 'abc-1', answer: 'Done.', done: true, error: null, usage: null }, read() {} }) };
const work = (dir, behaviour, options) => job(dir, [], { adapter: { ...fakeAgent(...behaviour), ...SESSION }, ...options });
const more = (dir, before, behaviour, options) => work(dir, behaviour, { brief: 'again', earlier: readEarlier(JSON.parse(readFileSync(before.paths.result, 'utf8')), before.runDir), ...options });
const gitFolder = (dir) => Object.fromEntries(readdirSync(join(dir, '.git'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath ?? f.path, f.name)).sort().map((file) => [file, readFileSync(file).toString('base64')]));
const src = { allow: ['src'] };

describe('the start of a task', { concurrency: 4 }, () => {
  it('keeps the work of the user out of the patch: from before the first job and from between the jobs', async () => {
    const dir = makeRepo();
    appendFileSync(join(dir, 'src/add.cjs'), '// mine, before\n');
    writeFileSync(join(dir, 'mine.txt'), 'mine, before\n');
    const before = gitFolder(dir);
    const one = await work(dir, ['fix'], src);
    appendFileSync(join(dir, 'mine.txt'), 'mine, between\n');
    writeFileSync(join(dir, 'new mine é.txt'), 'x\n');
    rmSync(join(dir, 'notes.md'));
    const two = await more(dir, one, ['write', 'src/b.txt', 'b\n'], src);
    assert.deepEqual(two.outOfScope, [], 'the user may change what they want');
    assert.deepEqual(paths(two), ['src/add.cjs', 'src/b.txt']);
    assert.deepEqual(two.task.others.sort(), ['mine.txt', 'new mine é.txt', 'notes.md']);
    assert.deepEqual(two.changedNow, ['src/b.txt']);
    assert.doesNotMatch(patch(two), /^[+-].*mine/m);
    const three = await more(dir, two, ['write', 'mine.txt', 'taken over\n'], src); // now the agent touches a file of the user
    assert.deepEqual(three.outOfScope, ['mine.txt']);
    assert.match(patch(three), /^-mine, between$/m);
    assert.deepEqual(gitFolder(dir), before);
  });

  it('names a file that the agent and the user both changed', async () => {
    const dir = makeRepo();
    const one = await work(dir, ['fix'], src);
    appendFileSync(join(dir, 'src/add.cjs'), '// mine, between\n');
    const two = await more(dir, one, ['write', 'src/b.txt', 'b\n'], src);
    assert.deepEqual(two.task.mixed, ['src/add.cjs']);
    assert.deepEqual((await more(dir, two, ['write', 'src/c.txt', 'c\n'], src)).task.mixed, ['src/add.cjs']);
  });

  it('stays the same over a commit of the user and a question in between', async () => {
    const dir = makeRepo();
    const one = await work(dir, ['write', 'notes.md', 'stray\n', 'src/b.txt', 'b\n'], src);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'all of it');
    const question = await more(dir, one, ['nothing'], { readOnly: true });
    assert.equal(question.verdict, 'answered');
    const two = await more(dir, question, ['write', 'src/c.txt', 'c\n'], src);
    assert.deepEqual(two.outOfScope, ['notes.md']);
    assert.deepEqual(paths(two), ['notes.md', 'src/b.txt', 'src/c.txt']);
    assert.equal(two.task.jobs, 3);
  });

  it('is the next job when the first one was a question', async () => {
    const dir = makeRepo();
    const question = await work(dir, ['nothing'], { readOnly: true });
    assert.ok(!existsSync(join(question.runDir, 'objects')));
    writeFileSync(join(dir, 'notes.md'), 'mine\n');
    const r = await more(dir, question, ['fix'], { ...src, checks: [CHECK] });
    assert.equal(r.verdict, 'checks_passed');
    assert.equal(r.checks[0].state, 'failed before, passes now');
    assert.deepEqual(r.notes, []);
  });

  it('a correction that takes everything back is no_change', async () => {
    const dir = makeRepo();
    const old = readFileSync(join(dir, 'notes.md'), 'utf8');
    const two = await more(dir, await work(dir, ['write', 'notes.md', 'x'], src), ['write', 'notes.md', old], src);
    assert.equal(two.verdict, 'no_change');
    assert.match(two.problems[0].message, /as they were before the first job/);
  });

  it('says so when it is not known, and names what the job before did', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'mine.txt'), 'only saved in the run folder\n');
    const one = await work(dir, ['write', 'mine.txt', 'x'], src);
    const file = one.paths.result;
    const saved = readFileSync(file, 'utf8');
    const alone = async (change) => {
      writeFileSync(file, JSON.stringify(change(JSON.parse(saved))));
      const r = await more(dir, one, ['write', 'src/b.txt', String(Math.random())], { ...src, checks: ['node -e 0'] });
      assert.equal(r.verdict, 'unverified'); // not good: it is known that a file outside --allow was changed
      assert.match(r.notes.join(), /judged alone/);
      assert.match(r.problems[0].message, /outside --allow.*mine\.txt/);
      rmSync(join(one.runDir, 'continued.json'));
      assert.match(readReview(r.runDir, dir).brief, /only what changed from message 2 on/);
      assert.equal(r.checks[0].state, 'passed before, passes now'); // run again, because nothing is known
      assert.equal(r.task.joined, false);
    };
    await alone((r) => ({ ...r, task: undefined, outOfScope: ['mine.txt'] })); // version 0.4
    await alone((r) => ({ ...r, task: { ...r.task, start: `--output=${join(dir, 'evil')}` } }));
    assert.ok(!existsSync(join(dir, 'evil')));
    await alone((r) => ({ ...r, task: { ...r.task, start: 'a'.repeat(40) } }));
    rmSync(join(one.runDir, 'objects'), { recursive: true });
    await alone((r) => r);
  });

  it('refuses a job that was already continued, or the job in between would go unseen', async () => {
    const dir = makeRepo();
    const one = await work(dir, ['fix'], src);
    const two = await more(dir, one, ['write', 'notes.md', 'stray\n'], src);
    assert.equal(two.verdict, 'out_of_scope');
    await refused((async () => more(dir, one, ['write', 'src/c.txt', 'c\n'], src))(), /was continued in .*Continue that one/);
    rmSync(two.paths.result); // that job was killed, so nothing says what it changed
    const three = await more(dir, one, ['write', 'src/c.txt', 'c\n'], src);
    assert.deepEqual(three.outOfScope, ['notes.md']);
    assert.match(three.notes.join(), /cannot be told apart/);
  });

  it('remembers what the checks of an earlier job changed', async () => {
    const dir = makeRepo();
    const plant = { ...src, checks: [`node -e "require('fs').writeFileSync('planted.txt','x')"`] };
    const one = await work(dir, ['fix'], { ...plant, baseline: false });
    assert.deepEqual(one.changedByChecks, ['planted.txt']);
    const two = await more(dir, one, ['write', 'src/b.txt', 'b\n'], plant);
    assert.deepEqual([two.changedByChecks, two.task.others, two.task.byChecks], [[], [], ['planted.txt']]);
    const three = await more(dir, two, ['write', 'src/c.txt', 'c\n'], plant);
    assert.deepEqual([three.task.others, three.task.byChecks], [[], ['planted.txt']]);
  });

  it('does not take the work of the user for its own after a job that could not start', async () => {
    const dir = makeRepo();
    const one = await work(dir, ['fix'], src);
    const broken = join(folder(), process.platform === 'win32' ? 'broken.exe' : 'broken');
    writeFileSync(broken, 'not a program');
    chmodSync(broken, 0o755);
    const two = await more(dir, one, [], { ...src, adapter: { ...fakeAgent(), ...SESSION, program: broken, args: () => [] } });
    assert.ok(['not_started', 'agent_failed'].includes(two.verdict), two.verdict); // a shell script without a first line can start on some systems
    writeFileSync(join(dir, 'mine.txt'), 'mine\n');
    const three = await more(dir, two, ['write', 'src/b.txt', 'b\n'], src);
    assert.deepEqual([three.outOfScope, three.task.others], [[], ['mine.txt']]);
    assert.deepEqual(paths(three), ['src/add.cjs', 'src/b.txt']);
  });

  it('says that it cannot tell who changed what after a job that changed a Git setting', async () => {
    const dir = makeRepo();
    const one = await work(dir, ['config'], src);
    assert.equal(one.task.end, null);
    writeFileSync(join(dir, 'mine.txt'), 'mine\n');
    const two = await more(dir, one, ['write', 'src/b.txt', 'b\n'], src);
    assert.deepEqual(two.outOfScope, ['mine.txt']);
    assert.match(two.notes.join(), /cannot be told apart/);
  });

  it('does not forget known damage over a job that was never compared', async () => {
    const lose = (r) => rmSync(join(r.runDir, 'objects'), { recursive: true });
    const dir = makeRepo();
    writeFileSync(join(dir, 'mine.txt'), 'only saved in the run folder\n');
    const one = await work(dir, ['write', 'mine.txt', 'x'], src);
    const two = await more(dir, one, [], { ...src, adapter: { ...fakeAgent(), ...SESSION, program: process.execPath, args: () => ['-e', '0'], reader: undefined } }); // changes nothing
    assert.deepEqual(two.task.outOfScope, ['mine.txt']);
    const setting = await more(dir, { ...two, paths: two.paths }, ['config'], src);
    assert.equal(setting.verdict, 'git_state_changed');
    assert.deepEqual(setting.task.outOfScope, ['mine.txt']);
    const question = await more(dir, setting, ['nothing'], { readOnly: true });
    assert.equal(question.task.end, null); // still not known
    lose(question);
    const last = await more(dir, question, ['write', 'src/b.txt', 'b\n'], { ...src, checks: ['node -e 0'] });
    assert.equal(last.verdict, 'unverified');
    assert.match(last.problems[0].message, /mine\.txt, everything that changed before message 5$/);
  });

  it('refuses a run folder inside the repo, and --out inside the older one', async () => {
    const dir = makeRepo();
    const one = await work(dir, ['fix'], { ...src });
    await refused(more(dir, one, ['nothing'], { ...src, out: join(one.runDir, 'next') }), /inside the folder of the job/);
    cpSync(one.runDir, join(dir, 'run'), { recursive: true });
    await refused(more(dir, { ...one, runDir: join(dir, 'run') }, ['nothing'], src), /is inside the repo/);
    assert.ok(!existsSync(join(dir, 'run/continued.json')));
  });

  it('is not proven when a question changed a file', async () => {
    const dir = makeRepo();
    const question = await work(dir, ['write', 'notes.md', 'stray\n'], { readOnly: true });
    assert.equal(question.verdict, 'out_of_scope');
    const r = await more(dir, question, ['fix'], { ...src, checks: [CHECK] });
    assert.equal(r.verdict, 'unverified');
    assert.equal(r.checks[0].state, 'failed before, passes now');
    assert.match(r.problems[0].message, /outside --allow.*notes\.md/);
    assert.equal((await more(dir, r, ['write', 'src/b.txt', 'b\n'], { ...src, checks: [CHECK] })).verdict, 'unverified'); // and it stays so
  });

  it('works with a split index, and when a file became a folder', async () => {
    const dir = makeRepo();
    git(dir, 'config', 'core.splitIndex', 'true');
    git(dir, 'update-index', '--split-index');
    const before = gitFolder(dir);
    const one = await work(dir, ['fix'], src);
    rmSync(join(dir, 'notes.md'));
    mkdirSync(join(dir, 'notes.md'));
    writeFileSync(join(dir, 'notes.md/mine.txt'), 'mine\n');
    const two = await more(dir, one, ['write', 'src/b.txt', 'b\n'], src);
    assert.deepEqual(paths(two), ['src/add.cjs', 'src/b.txt']);
    assert.deepEqual(two.task.others.sort(), ['notes.md', 'notes.md/mine.txt']);
    assert.deepEqual(gitFolder(dir), before);
  });

  it('is judged alone when the work of the user would hide a change of the agent', async () => {
    const dir = makeRepo();
    const js = "const fs=require('fs'); fs.rmSync('src/old.txt'); fs.mkdirSync('src/old.txt'); fs.writeFileSync('src/old.txt/y','y')";
    const one = await work(dir, [], { adapter: { ...fakeAgent(), ...SESSION, program: process.execPath, args: () => ['-e', js] }, ...src });
    assert.deepEqual(paths(one), ['src/old.txt', 'src/old.txt/y']);
    writeFileSync(join(dir, 'src/old.txt/z'), 'mine\n');
    const two = await more(dir, one, ['write', 'src/b.txt', 'b\n'], src);
    assert.ok(!two.task.joined || paths(two).includes('src/old.txt'), two.stdout);
  });

  it('is not saved when the files are too large, or the agent cannot go on', async () => {
    const big = await work(makeRepo(), ['fix'], { ...src, keptLimit: 10 });
    const other = await job(makeRepo(), ['fix'], src);
    const dir = makeRepo();
    const joined = await more(dir, await work(dir, ['fix'], src), ['write', 'src/b.txt', 'b\n'], { ...src, keptLimit: 10 });
    assert.equal(joined.task.joined, true);
    for (const r of [big, other, joined]) {
      assert.equal(r.task.start, null);
      assert.ok(!existsSync(join(r.runDir, 'objects')));
    }
  });

  it('does not forget that an earlier job committed', async () => {
    const dir = makeRepo();
    const one = await work(dir, ['commit'], src);
    assert.equal(one.verdict, 'git_state_changed');
    const two = await more(dir, one, ['write', 'src/b.txt', 'b\n'], src);
    assert.deepEqual(paths(two), ['src/add.cjs', 'src/b.txt']);
    assert.match(two.notes.join(), /changed the Git state, and that is not judged again: commit/);
  });

  for (const autocrlf of ['false', 'true']) {
    it(`git apply -R takes back the whole task and nothing else (core.autocrlf=${autocrlf})`, async () => {
      const dir = makeRepo();
      git(dir, 'config', 'core.autocrlf', autocrlf);
      const end = autocrlf === 'true' ? '\r\n' : '\n';
      writeFileSync(join(dir, 'src/add.cjs'), `module.exports = (a, b) => a - b;${end}// mine${end}`);
      writeFileSync(join(dir, 'src/picture.bin'), Buffer.from([0, 1, 2, 255, 13, 10, 0]));
      writeFileSync(join(dir, 'mine.txt'), `mine${end}`);
      writeFileSync(join(dir, 'src/old.txt'), `old${end}`); // Git restores a file with the line endings of the repo
      const files = () => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath ?? f.path, f.name)).filter((f) => !f.includes(`${join(dir, '.git')}${join('/')}`)).sort().map((f) => [f, readFileSync(f).toString('latin1')]));
      const before = files();
      const own = (code) => ({ adapter: { ...fakeAgent(), ...SESSION, program: process.execPath, args: () => ['-e', code] } });
      const one = await work(dir, [], { ...own("fs.writeFileSync('src/add.cjs', fs.readFileSync('src/add.cjs','utf8').replace('a - b','a + b')); fs.rmSync('src/old.txt'); fs.mkdirSync('src/deep'); fs.writeFileSync('src/deep/new.txt','new\\n')"), ...src });
      const two = await more(dir, one, [], { ...own("fs.writeFileSync('src/picture.bin', Buffer.from([0,9,9,255,10,0]))"), ...src });
      assert.deepEqual(paths(two), ['src/add.cjs', 'src/deep/new.txt', 'src/old.txt', 'src/picture.bin']);
      mkdirSync(join(dir, 'empty')); // from a folder inside the repo, Git would skip the other files and say nothing
      git(join(dir, 'empty'), '-C', git(join(dir, 'empty'), 'rev-parse', '--show-toplevel').trim(), 'apply', '-R', two.paths.patch);
      rmdirSync(join(dir, 'empty'));
      assert.deepEqual(files(), before);
    });
  }

  it('a review gets every message and the whole patch', async () => {
    const dir = makeRepo();
    const two = await more(dir, await work(dir, ['fix'], { ...src, brief: 'Fix add().' }), ['write', 'src/b.txt', 'b\n'], { ...src, brief: 'Add b.txt too.' });
    const { brief } = readReview(two.runDir, dir);
    assert.match(brief, /given:\n\nFix add\(\)\.\n\nMessage 2 to the same agent:\n\nAdd b\.txt too\.\n\nThe patch/);
    assert.match(brief, /a \+ b[\s\S]*b\.txt/);
  });
});
