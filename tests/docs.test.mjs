// The documents may not say something that the code or the evidence does not.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { docs } from '../scripts/docs.mjs';
import { adapters } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { commands } from '../skills/delegate-and-verify/scripts/adapters/others.mjs';
import { VERDICTS, exitCodeFor } from '../skills/delegate-and-verify/scripts/run.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n');
const json = (path) => JSON.parse(read(path));
const DOCS = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md', 'CODE_OF_CONDUCT.md', 'docs/design.md', 'docs/releasing.md', 'skills/delegate-and-verify/SKILL.md'];
const anchors = (text) => [...text.matchAll(/^#+ (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-'));

describe('documents', { concurrency: 4 }, () => {
  it('README and page show the real output and the real evidence', async () => {
    assert.deepEqual(await docs({ check: true }), []);
  });

  it('the version is the same everywhere', () => {
    const { version } = json('package.json');
    assert.equal(json('skills/delegate-and-verify/scripts/version.json').version, version);
    assert.equal(json('.claude-plugin/plugin.json').version, version);
    assert.equal(/^## (\S+) - \d{4}-\d\d-\d\d$/m.exec(read('CHANGELOG.md'))[1], version);
  });

  it('README and skill list every verdict, the README with its exit code', () => {
    const rows = [...read('README.md').matchAll(/^\| `(\w+)` \|.*\| (\d) \|$/gm)].map((m) => [m[1], Number(m[2])]);
    assert.deepEqual(Object.fromEntries(rows), Object.fromEntries(VERDICTS.map((v) => [v, exitCodeFor(v)])));
    const skill = read('skills/delegate-and-verify/SKILL.md');
    for (const verdict of VERDICTS) assert.ok(skill.includes(`\`${verdict}\``), verdict);
  });

  it('every built-in agent says what its report says', () => {
    for (const file of readdirSync(join(root, 'evidence'))) {
      const r = json(`evidence/${file}`);
      if (!adapters[r.adapter]) continue;
      const { tested } = adapters[r.adapter];
      for (const part of [r.version.replace(/ \(.*\)$/, ''), r.date, `${r.jobs.filter((j) => j.ok).length} of ${r.jobs.length}`]) assert.ok(tested.includes(part), `${r.adapter}: "${tested}" does not say ${part}`);
    }
  });

  it('README names every agent, and says for each if we have run it', () => {
    const readme = read('README.md');
    for (const a of Object.values(adapters)) assert.ok(readme.includes(`| ${a.name} | \`--to ${a.id}\` | ${a.preset ? 'No' : '**Yes**'}`), a.name);
    const list = /^`tools` also knows .*$/m.exec(readme)[0];
    for (const c of commands) assert.ok(list.includes(c.name.replace(/ Agent CLI$/, '')), c.name);
  });

  it('no document tells people to run the npm name before we own it', () => {
    for (const path of [...DOCS.filter((d) => d !== 'docs/releasing.md'), 'docs/index.html']) assert.doesNotMatch(read(path), /npx (-y |--yes )?delegate-and-verify/, path);
  });

  it('every local link leads somewhere', () => {
    for (const path of DOCS) {
      for (const [, target] of read(path).matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z]+:/.test(target)) continue;
        const [file, anchor] = target.split('#');
        const full = file ? join(dirname(path), file) : path;
        assert.ok(existsSync(join(root, full)), `${path}: ${target}`);
        if (anchor) assert.ok(anchors(read(full)).includes(anchor), `${path}: ${target}`);
      }
    }
    const page = read('docs/index.html');
    for (const [, id] of page.matchAll(/href="#([^"]+)"/g)) assert.ok(page.includes(`id="${id}"`), id);
    for (const [, anchor] of page.matchAll(/delegate-and-verify#([\w-]+)"/g)) assert.ok(anchor === 'readme' || anchors(read('README.md')).includes(anchor), anchor);
    for (const [, src] of page.matchAll(/(?:src|href)="(assets\/[^"]+)"/g)) assert.ok(existsSync(join(root, 'docs', src)), src);
  });
});
