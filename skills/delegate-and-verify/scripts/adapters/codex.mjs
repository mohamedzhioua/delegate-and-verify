// OpenAI Codex CLI. `codex exec --json` prints one JSON event per line.
export default {
  id: 'codex',
  name: 'OpenAI Codex CLI',
  canContinue: true,
  program: 'codex',
  tested: 'codex-cli 0.179.0 on Windows 11, 2026-12-31: 5 of 5 real jobs',

  args({ readOnly, model, effort, session }) {
    return [
      'exec', '--json',
      '--sandbox', readOnly ? 'read-only' : 'workspace-write',
      ...(session ? ['resume', session] : []), // the settings below must follow it to count for this turn
      '-c', 'approval_policy=never',
      ...(model ? ['-m', model] : []),
      ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []),
      '-', // the brief comes from stdin
    ];
  },

  reader() {
    const running = new Set();
    const seen = { session: null, answer: '', done: false, error: null, usage: null };
    return {
      seen,
      isBusy: () => running.size > 0, // a long test run prints nothing until it ends
      read(event) {
        const item = event.item ?? {};
        if (event.type === 'thread.started') seen.session = event.thread_id ?? null;
        if (item.type === 'command_execution') {
          if (event.type === 'item.started') running.add(item.id);
          if (event.type === 'item.completed') running.delete(item.id);
        }
        if (event.type === 'item.completed' && item.type === 'agent_message') seen.answer = item.text ?? '';
        if (event.type === 'turn.completed') {
          seen.done = true;
          if (event.usage) seen.usage = { inputTokens: event.usage.input_tokens, outputTokens: event.usage.output_tokens };
        }
        if (event.type === 'turn.failed') {
          seen.done = true;
          seen.error = event.error?.message ?? 'Codex reported that the turn failed.';
        }
      },
    };
  },
};
