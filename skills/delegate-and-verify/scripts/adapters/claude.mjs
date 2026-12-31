// Claude Code. `claude -p --output-format stream-json` prints one JSON event per line.
// The agent gets no shell: it reads and edits files, and this tool runs the checks.
export default {
  id: 'claude',
  name: 'Claude Code',
  canContinue: true,
  program: 'claude',
  tested: 'Claude Code 2.1.358 on Windows 11, 2026-12-31: 5 of 5 real jobs',

  args({ readOnly, model, effort, session }) {
    return [
      '-p', ...(session ? ['--resume', session] : []), '--output-format', 'stream-json', '--verbose',
      '--restricted', '--strict-mcp-config', '--disable-slash-commands',
      '--tools', readOnly ? 'Read,Glob,Grep' : 'Read,Glob,Grep,Edit,Write',
      ...(readOnly ? [] : ['--permission-mode', 'acceptEdits']),
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
    ];
  },

  // Set when this tool is itself started from inside Claude Code.
  dropEnv: ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT'],

  reader() {
    const seen = { session: null, answer: '', done: false, error: null, usage: null };
    return {
      seen,
      isBusy: () => false,
      read(event) {
        if (event.session_id) seen.session = event.session_id;
        if (event.type !== 'result') return;
        seen.done = true;
        seen.answer = typeof event.result === 'string' ? event.result : '';
        if (event.is_error) seen.error = seen.answer || `Claude Code ended with "${event.subtype}".`;
        if (event.usage) seen.usage = { inputTokens: event.usage.input_tokens, outputTokens: event.usage.output_tokens, costUsd: event.total_cost_usd };
      },
    };
  },
};
