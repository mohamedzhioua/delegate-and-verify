// Tries --test-the-tests and --worktree with small real projects: node evals/real-projects.mjs [names, separated by commas]
// Each project has a bug that its tests do not see. A job repairs it, once with a good new test, and once with a weak one and in its own worktree.
// It starts no coding agent. It installs test programs from npm, PyPI and so on, in a temporary folder.
import { execSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { commandAdapter } from '../skills/delegate-and-verify/scripts/adapters/index.mjs';
import { runJob } from '../skills/delegate-and-verify/scripts/run.mjs';

const windows = process.platform === 'win32';
const python = windows ? '.venv\\Scripts\\python' : '.venv/bin/python';
const anyPython = windows ? 'python' : 'python3';
const NPM = 'npm install --no-audit --no-fund --ignore-scripts --loglevel=error';
const js = (from, a, b, result) => `import { expect, test } from 'vitest';\nimport { add } from '${from}';\ntest('${a} and ${b}', () => expect(add(${a}, ${b})).toBe(${result}));\n`;
const jest = (a, b, result) => `const { add } = require('../src/add');\ntest('${a} and ${b}', () => expect(add(${a}, ${b})).toBe(${result}));\n`;
const py = (name, a, b, result) => `from adder import add\n\n\ndef test_${name}():\n    assert add(${a}, ${b}) == ${result}\n`;
const go = (name, a, b, result) => `package adder\n\nimport "testing"\n\nfunc Test${name}(t *testing.T) {\n\tif Add(${a}, ${b}) != ${result} {\n\t\tt.Fatal("wrong sum")\n\t}\n}\n`;
const rust = (a, b, result) => `#[test]\nfn sum() {\n    assert_eq!(adder::add(${a}, ${b}), ${result});\n}\n`;
const cs = (name, a, b, result) => `namespace Adder.Tests;\n\npublic class ${name}Tests\n{\n    [Xunit.Fact]\n    public void Sum() => Xunit.Assert.Equal(${result}, Adder.Sum.Add(${a}, ${b}));\n}\n`;
const java = (name, a, b, result) => `import static org.junit.jupiter.api.Assertions.assertEquals;\nimport org.junit.jupiter.api.Test;\n\nclass ${name}Test {\n  @Test void sum() { assertEquals(${result}, Adder.add(${a}, ${b})); }\n}\n`;
const php = (name, a, b, result) => `<?php\nclass ${name}Test extends PHPUnit\\Framework\\TestCase {\n    public function testSum(): void { $this->assertSame(${result}, add(${a}, ${b})); }\n}\n`;
const PYPROJECT = '[project]\nname = "adder"\nversion = "0.1.0"\nrequires-python = ">=3.10"\n\n[build-system]\nrequires = ["setuptools>=61"]\nbuild-backend = "setuptools.build_meta"\n';
const EXPECTED = ['fails, the change is noticed', 'passes, the change is NOT noticed'];

// `code` is the file with the bug, `test(name, a, b, result)` the text of a test. `EXPECTED` is the outcome with the good and with the weak test.
const PROJECTS = {
  'npm-vitest': {
    needs: 'npm', setup: [NPM], check: 'npm test', code: ['src/add.ts', 'export const add = (a: number, b: number) => a - b;\n'],
    files: { 'package.json': '{"name":"x","type":"module","scripts":{"test":"tsc --noEmit && vitest run"},"devDependencies":{"typescript":"^5","vitest":"^3"}}', 'tsconfig.json': '{"compilerOptions":{"module":"nodenext","strict":true,"skipLibCheck":true},"include":["src"]}' },
    test: (name, ...n) => [`tests/${name}.test.ts`, js('../src/add', ...n)],
  },
  'npm-jest': {
    needs: 'npm', setup: [NPM], check: 'npx jest', code: ['src/add.js', 'exports.add = (a, b) => a - b;\n'],
    files: { 'package.json': '{"name":"x","devDependencies":{"jest":"^30"}}' }, test: (name, ...n) => [`tests/${name}.test.js`, jest(...n)],
  },
  'pnpm-workspace': {
    needs: 'pnpm', setup: ['pnpm install --ignore-scripts --silent'], check: 'pnpm -r test', code: ['packages/lib/index.js', 'export const add = (a, b) => a - b;\n'],
    files: {
      'package.json': '{"name":"x","private":true}', 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n', 'packages/lib/package.json': '{"name":"lib","version":"1.0.0","type":"module","exports":"./index.js"}',
      'packages/app/package.json': '{"name":"app","type":"module","scripts":{"test":"vitest run"},"dependencies":{"lib":"workspace:*"},"devDependencies":{"vitest":"^3"}}',
    },
    test: (name, ...n) => [`packages/app/tests/${name}.test.js`, js('lib', ...n)],
  },
  'python-venv': {
    needs: anyPython, setup: [`${anyPython} -m venv .venv`, `${python} -m pip install -q pytest`], check: `${python} -m pytest -q`, code: ['adder.py', 'def add(a, b):\n    return a - b\n'],
    test: (name, ...n) => [`tests/test_${name}.py`, py(name, ...n)],
  },
  'python-editable': {
    needs: anyPython, setup: [`${anyPython} -m venv .venv`, `${python} -m pip install -q pytest -e .`], check: windows ? `${python} -m pytest -q` : '. .venv/bin/activate && pytest -q', code: ['src/adder/__init__.py', 'def add(a, b):\n    return a - b\n'],
    files: { 'pyproject.toml': PYPROJECT }, test: (name, ...n) => [`tests/test_${name}.py`, py(name, ...n)],
  },
  'python-uv': {
    needs: 'uv', setup: ['uv add -q --dev pytest', 'uv sync -q'], check: windows ? 'uv run -q python -m pytest -q' : 'uv run -q pytest -q', code: ['src/adder/__init__.py', 'def add(a, b):\n    return a - b\n'],
    files: { 'pyproject.toml': PYPROJECT }, test: (name, ...n) => [`tests/test_${name}.py`, py(name, ...n)],
  },
  go: {
    needs: 'go version', check: 'go test -v ./...', code: ['add.go', 'package adder\n\nfunc Add(a, b int) int { return a - b }\n'],
    files: { 'go.mod': 'module adder\n\ngo 1.20\n' }, test: (name, ...n) => [`${name}_test.go`, go(name === 'old' ? 'Old' : 'New', ...n)],
  },
  rust: {
    needs: 'cargo', check: 'cargo test -q', code: ['src/lib.rs', 'pub fn add(a: i32, b: i32) -> i32 {\n    a - b\n}\n'],
    files: { 'Cargo.toml': '[package]\nname = "adder"\nversion = "0.1.0"\nedition = "2021"\n' }, test: (name, ...n) => [`tests/${name}.rs`, rust(...n)],
  },
  dotnet: {
    needs: 'dotnet', setup: ['dotnet new classlib -n Adder', 'dotnet new xunit -n Adder.Tests', 'dotnet add Adder.Tests reference Adder'], check: 'dotnet test Adder.Tests', count: 3, // the template has an empty test of its own
    code: ['Adder/Sum.cs', 'namespace Adder;\n\npublic static class Sum\n{\n    public static int Add(int a, int b) => a - b;\n}\n'],
    test: (name, ...n) => [`Adder.Tests/${name}Tests.cs`, cs(name, ...n)],
  },
  'java-maven': {
    needs: 'mvn', check: 'mvn -B test', code: ['src/main/java/Adder.java', 'class Adder {\n  static int add(int a, int b) { return a - b; }\n}\n'],
    files: { 'pom.xml': '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><groupId>x</groupId><artifactId>adder</artifactId><version>1</version><properties><maven.compiler.source>17</maven.compiler.source><maven.compiler.target>17</maven.compiler.target></properties><dependencies><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.11.4</version><scope>test</scope></dependency></dependencies><build><plugins><plugin><artifactId>maven-surefire-plugin</artifactId><version>3.5.2</version></plugin></plugins></build></project>' },
    test: (name, ...n) => [`src/test/java/${name === 'old' ? 'Old' : 'New'}Test.java`, java(name === 'old' ? 'Old' : 'New', ...n)],
  },
  'php-composer': {
    needs: 'composer', setup: ['composer install -q --no-interaction'], check: 'php vendor/bin/phpunit tests', code: ['src/add.php', '<?php\nfunction add($a, $b) { return $a - $b; }\n'],
    files: { 'composer.json': '{"require-dev":{"phpunit/phpunit":"*"},"autoload":{"files":["src/add.php"]}}' }, test: (name, ...n) => [`tests/${name === 'old' ? 'Old' : 'New'}Test.php`, php(name === 'old' ? 'Old' : 'New', ...n)],
  },
};

const root = mkdtempSync(join(tmpdir(), 'dav-old-'));
const runs = (command) => spawnSync(command.includes(' ') ? command : `${command} --version`, { shell: true, stdio: 'ignore' }).status === 0;
const put = (dir, files) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); } };

async function tryProject(name) {
  const { needs, setup = [], check, code: [path, text], files = {}, count = 2, test } = PROJECTS[name];
  if (!runs(needs)) return { name, line: 'not installed here' };
  const dir = join(root, name);
  const sh = (command) => execSync(command, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  put(dir, { '.gitignore': 'node_modules/\n.venv/\n__pycache__/\n.pytest_cache/\n*.egg-info/\ntarget/\nbin/\nobj/\nvendor/\n.phpunit*\n', [path]: text, ...files, ...Object.fromEntries([test('old', 3, 0, 3)]) });
  setup.forEach(sh);
  sh(check); // so that a lockfile, or whatever it writes, is there before the job
  for (const command of ['git init -q', 'git config user.name t', 'git config user.email t@example.invalid', 'git add -A', 'git commit -qm base']) sh(command);
  const found = [];
  let seconds = 0;
  for (const numbers of [[1, 2, 3], [5, 0, 5]]) {
    const [testPath, testText] = test('new', ...numbers);
    const agent = join(root, `${name}-agent.cjs`);
    writeFileSync(agent, `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(text.replace(/a - b|\$a - \$b/, (m) => m.replace('-', '+')))}); fs.writeFileSync(${JSON.stringify(testPath)}, ${JSON.stringify(testText)}); console.log('done');\n`);
    let started = 0;
    const worktree = found.length === 1;
    const r = await runJob({ adapter: commandAdapter([process.execPath, agent]), brief: 'Fix add().', cwd: dir, checks: [check], testTests: true, worktree, log: (line) => { if (line.startsWith('Testing')) started = Date.now(); } });
    seconds = Math.max(seconds, started ? (Date.now() - started) / 1000 : 0);
    const t = r.testTheTests;
    const c = t?.oldCode?.checks[0];
    const noticed = (p) => p.reason ?? (p.noticed === 1 ? 'the change is noticed' : p.unnoticed.length === 1 ? 'the change is NOT noticed' : JSON.stringify(p));
    found.push(r.verdict !== 'checks_passed' ? `${r.verdict} ${JSON.stringify(r.problems)}` : c ? `${c.why ?? c.outcome}, ${noticed(t.parts)}` : t?.reason ?? t?.oldCode?.reason);
    const counted = r.checks[0].after?.tests;
    if (counted !== count) found[found.length - 1] += `, but ${counted} tests were counted and not ${count}`;
    if (r.doesNotFit || r.notes.length) found[found.length - 1] += `, ${r.doesNotFit} ${r.notes}`;
    if (found.at(-1) !== EXPECTED[found.length - 1] && c) for (const key of ['run', 'without', 'control']) if (c[key]) console.log(`--- ${name} ${key} (exit ${c[key].exitCode})\n${readFileSync(c[key].log, 'utf8').slice(-1500)}`);
    const changed = sh('git status --porcelain -uall').split('\n').filter(Boolean).map((line) => line.slice(3)).sort();
    if (JSON.stringify(changed) !== JSON.stringify(worktree ? [] : [path, testPath].sort())) found.push(`THE REPO CHANGED: ${changed}`);
    sh('git checkout -q -- .');
    sh('git clean -fdq');
    rmSync(r.runDir, { recursive: true, force: true });
  }
  return { name, ok: JSON.stringify(found) === JSON.stringify(EXPECTED), line: `good test: ${found[0]}; weak test: ${found.slice(1).join(' ')}; up to ${seconds.toFixed(0)} s more` };
}

const names = process.argv[2]?.split(',') ?? Object.keys(PROJECTS);
const results = [];
await Promise.all([0, 1, 2].map(async () => { while (names.length) { const name = names.shift(); const r = await tryProject(name).catch((e) => ({ name, ok: false, line: `${e.message} ${e.stdout ?? ''}`.slice(0, 1500) })); results.push(r); console.log(`${r.ok === undefined ? '-' : r.ok ? 'ok ' : 'NOT AS EXPECTED '} ${r.name}: ${r.line}`); } }));
rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
process.exitCode = results.some((r) => r.ok === false) ? 1 : 0;
