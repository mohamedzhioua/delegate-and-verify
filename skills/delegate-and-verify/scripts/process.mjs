// Starting programs without a shell, watching them, and stopping the whole process tree.
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';

const isWindows = process.platform === 'win32';

export class NotFound extends Error {}
export class CannotStart extends NotFound {} // it is there, but we cannot start it safely

function isFile(path) {
  try {
    if (!statSync(path).isFile()) return false;
    if (!isWindows) accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// npm installs a .cmd file on Windows. Starting it needs cmd.exe, which mangles arguments,
// so read which program it points to and start that one.
function readShim(path) {
  const targets = [...readFileSync(path, 'utf8').matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+\.(?:c?js|mjs|exe))"/gi)].map((m) => m[1]).filter((t) => !/^node\.exe$/i.test(t));
  const target = targets.at(-1);
  if (!target) throw new CannotStart(`${path} is a script this tool cannot start safely. Give the real program instead (an .exe or a .js file).`);
  const file = join(dirname(path), target);
  return /\.exe$/i.test(file) ? { file, args: [] } : { file: process.execPath, args: [file] };
}

export function findProgram(name, env = process.env) {
  const pathValue = env[Object.keys(env).find((k) => k.toUpperCase() === 'PATH')] ?? '';
  const folders = isAbsolute(name) || /[\\/]/.test(name) ? [''] : pathValue.split(delimiter).filter((f) => isAbsolute(f));
  const endings = isWindows && !extname(name) ? ['.exe', '.cmd', '.bat'] : [''];
  for (const folder of folders) {
    for (const ending of endings) {
      const path = folder ? join(folder, name + ending) : resolve(name + ending);
      if (!isFile(path)) continue;
      return isWindows && /\.(cmd|bat)$/i.test(path) ? readShim(path) : { file: path, args: [] };
    }
  }
  throw new NotFound(`"${name}" was not found on PATH.`);
}

export function stopTree(pid) {
  if (!pid) return;
  if (isWindows) {
    // A program that starts at this very moment can escape. Do not search for it: Windows gives the numbers of ended
    // programs to new ones, so a search could stop a program that is not from the agent.
    // The full path: Windows looks in the current folder first, and that is the repo the agent can write to.
    spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try { process.kill(-pid, 'SIGTERM'); } catch { return; }
  const hard = setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ } }, 3000);
  hard.unref();
}

function lines(onLine) {
  const decoder = new TextDecoder();
  let rest = '';
  return {
    push(chunk) {
      const parts = (rest + decoder.decode(chunk, { stream: true })).split('\n');
      rest = parts.pop();
      for (const line of parts) onLine(line);
    },
    end() {
      if (rest) onLine(rest);
      rest = '';
    },
  };
}

// Runs one program to its end. `ended` says why it ended: exit, timed_out, stalled, stopped or lingered.
export function watch({ file, args, cwd, env, shell = false, input, timeoutMs, silenceMs, lingerMs = 30_000, isBusy, isDone, onLine, onOut, onErr, onTick, signal }) {
  return new Promise((resolvePromise) => {
    if (signal?.aborted) return resolvePromise({ ended: 'stopped', seconds: 0, pid: null, exitCode: null });
    const started = Date.now();
    let lastOutput = started;
    let doneAt = null;
    let ended = null;
    let settled = false;
    let child;
    try {
      child = spawn(file, args ?? [], { cwd, env, shell, stdio: ['pipe', 'pipe', 'pipe'], detached: !isWindows, windowsHide: true });
    } catch (error) { // a damaged program on Windows, for example: no 'error' event comes for it
      return resolvePromise({ ended: 'exit', seconds: 0, pid: null, exitCode: null, startError: error.message });
    }
    const reader = lines((line) => onLine?.(line));

    const stop = (why) => {
      if (ended) return;
      ended = why;
      stopTree(child.pid);
    };
    const timer = setInterval(() => {
      const now = Date.now();
      if (isBusy?.()) lastOutput = now;
      if (isDone?.()) doneAt ??= now;
      if (timeoutMs && now - started >= timeoutMs) stop('timed_out');
      else if (doneAt && now - doneAt >= lingerMs) stop('lingered');
      else if (!doneAt && silenceMs && now - lastOutput >= silenceMs) stop('stalled');
      onTick?.({ seconds: (now - started) / 1000, quietSeconds: (now - lastOutput) / 1000 });
    }, 250);
    const onAbort = () => stop('stopped');
    signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      signal?.removeEventListener('abort', onAbort);
      reader.end();
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolvePromise({ ended: ended ?? 'exit', seconds: Math.round((Date.now() - started) / 100) / 10, pid: child.pid ?? null, ...result });
    };

    child.stdout.on('data', (chunk) => { lastOutput = Date.now(); onOut?.(chunk); reader.push(chunk); });
    child.stderr.on('data', (chunk) => { lastOutput = Date.now(); onErr?.(chunk); });
    child.stdin.on('error', () => { /* the program closed its input early */ });
    child.stdin.end(input ?? '');
    child.on('error', (error) => finish({ exitCode: null, startError: error.message }));
    child.on('exit', (code, exitSignal) => {
      clearInterval(timer); // from here on the process number may belong to another program
      signal?.removeEventListener('abort', onAbort);
      // A process the agent left behind can keep the pipes open for ever, so do not wait for them.
      if (!isWindows) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* nothing left */ } }
      const result = { exitCode: code, exitSignal };
      const late = setTimeout(() => finish(result), 2000);
      child.on('close', () => { clearTimeout(late); finish(result); });
    });
  });
}
