// Starting programs without a shell, watching them, and stopping the whole process tree.
import { spawn } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';

const isWindows = process.platform === 'win32';

export class NotFound extends Error {}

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
  if (!target) throw new NotFound(`${path} is a script this tool cannot start safely. Give the real program instead (an .exe or a .js file).`);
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

// Full paths: Windows looks in the current folder first, and that is the repo the agent can write to.
const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const runHidden = (file, args) => new Promise((done) => {
  let text = '';
  const child = spawn(join(system, file), args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  child.stdout.on('data', (chunk) => { text += chunk.toString('latin1'); });
  child.on('error', () => done(''));
  child.on('close', () => done(text));
});

const LIST = 'Get-CimInstance -Query "SELECT ProcessId,ParentProcessId,CreationDate FROM Win32_Process" | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds())" }';
async function listPrograms() {
  const text = await runHidden('WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', LIST]);
  return [...text.matchAll(/^(\d+) (\d+) (\d+)/gm)].map(([, id, parent, created]) => ({ id: Number(id), parent: Number(parent), created: Number(created) }));
}

// taskkill takes a list of the programs first, so one that starts at that moment escapes it. This looks again until
// a list shows none of them. Resolves to false when that could not be confirmed.
async function stopWindowsTree(pid, since) {
  const stopped = new Map(); // process number -> when we stopped it. Windows gives old numbers to new programs.
  const kill = async (id) => {
    const text = await runHidden('taskkill.exe', ['/PID', String(id), '/T', '/F']);
    // The text also names the parent of each program, and the parent of the first one is this tool.
    for (const n of [id, ...(text.match(/\d+/g) ?? []).map(Number)]) if (n !== process.pid) stopped.set(n, Date.now());
  };
  await kill(pid);
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((done) => setTimeout(done, 200))) {
    const all = await listPrograms();
    if (!all.length) continue; // the list failed, so it says nothing
    const created = new Map(all.map((p) => [p.id, p.created]));
    const isOurs = (id) => stopped.has(id) && !(created.get(id) > stopped.get(id));
    const left = all.filter((p) => p.created >= since && (isOurs(p.id) || isOurs(p.parent))); // never one older than the agent
    if (!left.length) return true;
    for (const p of left) await kill(p.id);
  }
  return false;
}

export async function stopTree(pid, since = 0) {
  if (!pid) return true;
  if (isWindows) return stopWindowsTree(pid, since);
  try { process.kill(-pid, 'SIGTERM'); } catch { return true; }
  const hard = setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ } }, 3000);
  hard.unref();
  return true;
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
    let stopping = null;
    const child = spawn(file, args ?? [], { cwd, env, shell, stdio: ['pipe', 'pipe', 'pipe'], detached: !isWindows, windowsHide: true });
    const reader = lines((line) => onLine?.(line));

    const stop = (why) => {
      if (ended) return;
      ended = why;
      stopping = stopTree(child.pid, started);
      stopping.then(() => setTimeout(() => finish({ exitCode: null }), 5000).unref()); // if its end is never reported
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

    const finish = async (result) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      signal?.removeEventListener('abort', onAbort);
      reader.end();
      child.stdout?.destroy();
      child.stderr?.destroy();
      const allStopped = await (stopping ?? true);
      resolvePromise({ ended: ended ?? 'exit', allStopped, seconds: Math.round((Date.now() - started) / 100) / 10, pid: child.pid ?? null, ...result });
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
