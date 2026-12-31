// Agents that we have not run ourselves. The start commands come from delegate-skills by amElnagdy
// (MIT, see THIRD-PARTY-NOTICES.md), commit 04fca1c. `seen` is what that project says it ran.
//
// `presets` have a name for --to. The rule: a live edit is on record there, the task goes by stdin or by file,
// and the tool works in the folder it is started in. All others are in `commands`, with the line to use.
// A preset moves to its own file when somebody has sent a `prove` report for it.
const SOURCE = 'not run by us. The command comes from delegate-skills, which ran it:';
// We have never seen these events ourselves, so every shape must be safe.
const text = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((c) => c?.type === 'text').map((c) => c.text).join('') : '');

// Reads one JSON event per line. `pick` puts what it finds into `seen`.
const events = (pick) => () => {
  const seen = { session: null, answer: '', done: false, error: null, usage: null };
  return { seen, isBusy: () => false, read: (event) => pick(event, seen) };
};

const presets = [
  {
    id: 'copilot', name: 'GitHub Copilot CLI', program: 'copilot', versionArgs: ['version'], seen: 'copilot 1.0.78 on Windows',
    risk: '--allow-all-tools: it runs commands without asking.',
    takesBriefFile: true,
    args: ({ readOnly, model, effort, briefPath, briefDir }) => ['--output-format', 'json', '--no-color', '--stream', 'off', ...(readOnly ? ['--mode', 'plan'] : ['--allow-all-tools']),
      ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []), '--add-dir', briefDir, '-p', `@${briefPath}`],
    reader: events((e, seen) => {
      if (e.ephemeral) return;
      if (e.type === 'tool.execution_complete' && e.data?.success === false && e.data.error?.code === 'denied') seen.error = `Copilot was not allowed to use a tool: ${text(e.data.error.message)}`; // it exits 0 all the same
      if (e.type === 'assistant.message') seen.answer = text(e.data?.content);
      if (e.type === 'result') seen.done = true;
    }),
  },
  {
    id: 'cursor', name: 'Cursor Agent', program: 'cursor-agent', seen: 'cursor-agent 2026.07.23 on Windows, edits only: its question mode is not on record there. A later version hung on Linux',
    risk: '--force and --trust: it runs commands without asking.',
    args: ({ readOnly, model }) => ['--print', '--output-format', 'stream-json', '--trust', ...(readOnly ? ['--mode', 'ask'] : ['--force']), ...(model ? ['--model', model] : [])],
    noEffort: true,
    reader: events((e, seen) => {
      if (e.type !== 'result') return;
      seen.done = true;
      seen.answer = text(e.result);
      if (e.is_error) seen.error = seen.answer || 'Cursor Agent ended with an error.';
    }),
  },
  {
    id: 'devin', name: 'Devin CLI', program: 'devin', seen: 'devin 3000.15.14 on Linux (WSL2)',
    risk: '--permission-mode smart: it edits, and runs the commands it judges safe, without asking. --respect-workspace-trust false: hooks in the repo can run.',
    takesBriefFile: true, plainText: true, noEffort: true,
    dropEnv: ['WINDSURF_API_KEY'], // it breaks the sign-in
    args: ({ readOnly, model, briefPath }) => ['--print', '--process-model', 'in-process', '--respect-workspace-trust', 'false', '--permission-mode', readOnly ? 'normal' : 'smart',
      ...(model ? ['--model', model] : []), '--prompt-file', briefPath],
  },
  {
    id: 'mcode', name: 'MiniMax Code', program: 'mcode', seen: 'mcode 0.6.13 on macOS, with the edit in a continued session',
    risk: '--permission smart: no sandbox, also for a question. It writes and deletes without asking.',
    args: ({ model, effort }) => ['exec', '--input', '-', '--output-format', 'stream-json', '--permission', 'smart', ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])],
    reader: events((e, seen) => {
      if (e.type === 'item.completed' && e.item?.type === 'agent_message') seen.answer = text(e.item.content);
      if (e.type !== 'exec.completed') return;
      seen.done = true;
      seen.answer = text(e.result?.output) || seen.answer;
      if (e.result?.status !== 'succeeded') seen.error = e.result?.error?.message ?? `MiniMax Code ended with "${e.result?.status}".`;
    }),
  },
  {
    id: 'muse', name: 'Muse Code', program: 'muse', seen: 'muse 1.4.7 on macOS',
    risk: '--disable-approval, --trust-workspace and --user-input-auto-resolve: it does not ask. Its sandbox stays on.',
    takesBriefFile: true,
    args: ({ readOnly, model, effort, briefPath, cwd }) => ['exec', '--json', '--prompt-file', briefPath, '--disable-approval', '--trust-workspace', '--workspace', cwd, '--user-input-auto-resolve',
      ...(readOnly ? ['--disable-write', '--disable-shell'] : []), ...(model ? ['--model', model] : []), ...(effort ? ['--reasoning-effort', effort] : [])],
    reader: events((e, seen) => {
      if (e.payload_type !== 'run.terminal.completed' && e.payload?.kind !== 'run_terminal') return;
      seen.done = true;
      seen.answer = text(e.payload?.text);
      const end = e.payload?.terminal;
      if (end && end !== 'completed') seen.error = `Muse Code ended with "${end}".`;
    }),
  },
  {
    id: 'pi', name: 'Pi', program: 'pi', seen: 'an edit by a contributor, and a question on macOS',
    risk: 'No sandbox and no permission system: it writes and runs commands without asking.',
    noEffort: true, endsWithExit: true,
    args: ({ readOnly, model }) => ['--mode', 'json', ...(model ? ['--model', model] : []), '--no-approve', ...(readOnly ? ['--tools', 'read,grep,find,ls'] : [])],
    reader: events((e, seen) => {
      if (e.type !== 'message_end' || e.message?.role !== 'assistant') return;
      seen.answer = text(e.message.content) || seen.answer;
      seen.error = ['error', 'aborted'].includes(e.message.stopReason) ? e.message.errorMessage ?? 'Pi ended with an error.' : null;
    }),
  },
  {
    id: 'zcode', name: 'Z.AI ZCode', program: 'zcode', seen: 'zcode 0.16.1 on Windows',
    risk: '--mode yolo: it does everything without asking.',
    takesBriefFile: true, plainText: true, noModel: true, noEffort: true,
    args: ({ readOnly, briefPath, cwd }) => ['--cwd', cwd, '--json', '--no-color', '--mode', readOnly ? 'plan' : 'yolo', '--attach', briefPath, '--prompt', 'Follow the attached brief exactly.'],
  },
];

export const others = Object.fromEntries(presets.map((p) => [p.id, { ...p, preset: true, tested: `${SOURCE} ${p.seen}` }]));

// No name for --to yet. `line` goes after `--to command --`.
export const commands = [
  { id: 'agy', name: 'Google Antigravity', why: 'its settings are JSON in an argument, which shells break' },
  { id: 'aider', name: 'Aider', why: 'delegate-skills has no live edit on record. It leaves .aider files in the repo, so add --allow ".aider*"', line: 'aider --yes-always --no-suggest-shell-commands --no-auto-commits --no-dirty-commits --no-gitignore --no-analytics --no-check-update --no-detect-urls --no-pretty --no-stream --message-file "{brief}"' },
  { id: 'cline', name: 'Cline', why: 'delegate-skills has no live edit on record with this command', line: 'cline --json -v --auto-approve true "Follow the task instructions provided on stdin."' },
  { id: 'codeneter', name: 'CodeNeter', why: 'it has no question mode, and without --auto it refuses commands and deletions', line: 'codeneter run --output-format stream-json --workspace .' },
  { id: 'commandcode', name: 'Command Code', why: 'its program has the name of the Windows shell (cmd), and its output can end before the result', line: `${process.platform === 'win32' ? 'cmdc' : 'cmd'} -p --output-format json --skip-onboarding --no-auto-update -t --yolo` }, // on Windows, cmd would run the task as shell commands
  { id: 'grok', name: 'Grok Build', why: 'delegate-skills has no live edit on record', line: 'grok --no-auto-update --no-alt-screen --output-format streaming-json --cwd . --always-approve --sandbox workspace --prompt-file "{brief}"' },
  { id: 'kimi', name: 'Kimi Code', why: 'it takes the task only as an argument', line: 'kimi --output-format stream-json "--prompt={task}"' },
  { id: 'omp', name: 'Oh My Pi', why: 'delegate-skills has no live run on record', line: 'omp --mode json --yolo --no-extensions --no-skills --no-rules' },
  { id: 'opencode', name: 'OpenCode', why: 'delegate-skills has no live run on record', line: 'opencode run --format json --agent build --model <provider/model> --auto' },
  { id: 'qoder', name: 'Qoder CLI', why: 'it takes the task only as an argument', line: 'qodercli --output-format stream-json --permission-mode auto -p "{task}"' },
  { id: 'trae', name: 'TRAE CLI', why: 'delegate-skills has no live edit on record', line: 'traecli exec --json -s workspace-write -' },
  { id: 'vibe', name: 'Mistral Vibe', why: 'delegate-skills has no live run on record', line: 'vibe --output streaming --agent accept-edits --trust "--prompt={task}"' },
  { id: 'warp', name: 'Warp Agent CLI', why: 'it wrote relative paths into the home folder, and that is not seen here' },
];
