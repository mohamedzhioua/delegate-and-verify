// Which files of the repo a check starts, as far as its own words say so. "Starts" can be known, "runs" cannot:
// what such a file loads is not followed, and where the words leave a doubt, nothing is said.
import { posix } from 'node:path';

const PROGRAMS = /^(?:node|bun|deno|tsx|python3?|sh|bash|pwsh|ruby|php)$/;
const MANAGERS = /^(?:npm|pnpm|yarn|bun)$/;
const MOST_SCRIPTS = 200;
const LEAVES = /^(?:cd|chdir|pushd|popd)$/; // the rest runs in another folder
const ELSEWHERE = /^(?:-w|--?ws|-r|-C|-F|--(?:prefix|workspaces?|filter|recursive|dir|cwd)(?:=.*)?)$/; // the script of another package
const SHORT = { t: 'test', tst: 'test' };
const ONLY_NPM = /^(?:test|start|stop|restart)$/; // the scripts that npm starts without the word "run"
// Commands of pnpm and yarn. A script with such a name needs the word "run".
const OWN = /^(?:add|audit|ci|config|create|dedupe|dlx|exec|i|import|info|init|install|link|list|outdated|pack|patch|prune|publish|rebuild|remove|store|up|update|upgrade|version|why|workspace|workspaces|x)$/;

// The commands of one line, each as a list of words. Brackets can change the folder or hold any other text, so such a line says nothing.
function commandsOf(line) {
  if (/[`(){}]/.test(line.replace(/"[^"]*"|'[^']*'/g, ''))) return [];
  const commands = [[]];
  for (const [word] of line.matchAll(/&&|\|\||[;|&\n]|(?:"[^"]*"|'[^']*'|[^\s"';|&])+/g)) {
    if (/^(?:&&|\|\||[;|&\n])$/.test(word)) commands.push([]);
    else if (commands.at(-1).length || !/^\w+=/.test(word)) commands.at(-1).push(word.replace(/["']/g, ''));
  }
  return commands.filter((words) => words.length);
}

// Path in the repo -> the script of package.json that starts it, or null when the check itself does. `place` is the folder of the job in the repo.
export function startedFiles(checks, scripts = {}, place = '') {
  const found = new Map();
  const seen = new Set();
  const add = (word, script, forNode) => {
    if (!word || /^-|^(?:[a-z]:)?[\\/]/i.test(word)) return;
    const path = posix.join(place.replaceAll('\\', '/'), word.replaceAll('\\', '/'));
    for (const name of forNode ? [path, `${path}.js`, `${path}/index.js`] : [path]) if (!found.has(name)) found.set(name, script);
  };
  const readScript = (name, around) => {
    for (const each of around ? [`pre${name}`, name, `post${name}`] : [name]) {
      if (seen.size >= MOST_SCRIPTS || seen.has(each) || !Object.hasOwn(scripts, each) || typeof scripts[each] !== 'string') continue;
      seen.add(each);
      read(scripts[each], each);
    }
  };
  function read(line, script) {
    for (const words of commandsOf(line)) {
      const [first, next, third] = words;
      if (LEAVES.test(first)) return;
      const program = first.split(/[\\/]/).at(-1).toLowerCase().replace(/\.(?:exe|cmd)$/, '');
      if (/[\\/]/.test(first)) add(first, script);
      const runs = /^run(?:-script)?$/.test(next ?? '');
      if (MANAGERS.test(program)) {
        const end = words.indexOf('--');
        if (words.slice(1, end < 0 ? undefined : end).some((word) => ELSEWHERE.test(word))) continue;
        const name = runs ? third : SHORT[next] ?? next;
        if (name && (runs || (program === 'npm' ? ONLY_NPM.test(name) : program !== 'bun' && !OWN.test(name)))) {
          if (Object.hasOwn(scripts, name)) { readScript(name, program !== 'yarn'); continue; } // Yarn 2 and later run no `pre` and `post`
        }
      }
      if (!PROGRAMS.test(program)) continue;
      if (!/^(?:bun|deno)$/.test(program)) add(next, script, program === 'node');
      else if (/\.\w+$/.test((runs ? third : next) ?? '')) add(runs ? third : next, script); // `bun test` names no file
    }
  }
  for (const check of checks) read(check, null);
  return found;
}
