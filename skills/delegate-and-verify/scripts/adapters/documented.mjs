// Agents that we have not run. Every line below is put together from the maker's own documentation.
//
//   edit, question  the arguments for a job, and for --read-only. No question: we know no documented start that refuses edits.
//                   {brief} is the path of the task file, {task} the task itself, {run} the run folder. Without {brief}
//                   and {task}, the task goes to stdin.
//   model, effort   the option, if we know one. An option that ends with = takes its value in the same argument.
//   risk            names the option that stops the questions. It is the mildest one we found that can still edit.
//
// The answer is the text the agent prints, the end is its exit code, and the files show what it did.
export const READ_ON = '2026-12-31';

export default [
  {
    id: 'copilot', name: 'GitHub Copilot CLI', program: 'copilot',
    edit: ['-s', '--allow-tool=write', '--no-ask-user', '--no-auto-update'],
    question: ['-s', '--available-tools=view,grep,glob', '--no-ask-user', '--no-auto-update'],
    model: '--model=', effort: '--effort=',
    docs: 'https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference',
    risk: '`--allow-tool=write` lets it create and change files without asking, and other requests that need a yes are refused.',
  },
  {
    id: 'opencode', name: 'OpenCode', program: 'opencode',
    // That it reads the task from stdin comes from the maker's source code, not from its docs page.
    edit: ['run'], // not --auto: that also says yes where the default rules would ask, such as for .env files
    docs: 'https://opencode.ai/docs/cli/',
    risk: '`opencode run` does not ask: by default it changes files and runs commands with the rights of your account.',
  },
  {
    id: 'gemini', name: 'Gemini CLI', program: 'gemini',
    edit: ['--approval-mode=auto_edit'],
    docs: 'https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/cli-reference.md',
    risk: '`--approval-mode=auto_edit` lets it change files without asking.',
  },
  {
    id: 'antigravity', name: 'Google Antigravity CLI', program: 'agy',
    edit: ['-p', 'Your task: {task}', '--mode', 'accept-edits'], // plain text only as an argument, and a task can begin with -
    docs: 'https://antigravity.google/docs/cli/reference/',
    risk: '`--mode accept-edits` lets it change files without asking, and a refused action does not end the job with an error.',
  },
  {
    id: 'grok', name: 'Grok Build', program: 'grok',
    // The modes are on https://docs.grok.com/build/enterprise. The guide below is for version 1.0.45.
    edit: ['--no-auto-update', '--prompt-file', '{brief}', '--permission-mode', 'dontAsk', '--allow', 'Read', '--allow', 'Grep', '--allow', 'Edit', '--allow', 'Write'],
    question: ['--no-auto-update', '--prompt-file', '{brief}', '--permission-mode', 'dontAsk', '--tools', 'read_file,grep,list_dir'],
    model: '--model', effort: '--effort',
    docs: 'https://github.com/xai-org/grok-build/blob/2bdd1d6a63/crates/codegen/xai-grok-pager/docs/user-guide/14-headless-mode.md',
    risk: '`--permission-mode dontAsk` stops the questions: it may read and change any file, and everything else is refused.',
  },
  {
    id: 'devin', name: 'Devin CLI', program: 'devin',
    edit: ['-p', '--prompt-file', '{brief}', '--permission-mode', 'accept-edits'],
    question: ['-p', '--prompt-file', '{brief}', '--permission-mode', 'normal'],
    model: '--model',
    docs: 'https://docs.devin.ai/cli/reference/commands',
    risk: '`--permission-mode accept-edits` lets it change files in the folder without asking, but only in a folder that you have trusted in Devin.',
  },
  {
    id: 'aider', name: 'Aider', program: 'aider',
    edit: [
      '--message-file', '{brief}', '--yes-always', '--no-auto-commits', '--no-dirty-commits', '--no-gitignore',
      '--no-check-update', '--no-show-release-notes', '--no-suggest-shell-commands', '--no-detect-urls', // --yes-always would say yes to these too
      '--chat-history-file', '{run}/aider.chat.history.md', '--input-history-file', '{run}/aider.input.history', // else they are new files in the repo
    ],
    docs: 'https://aider.chat/docs/scripting.html',
    risk: '`--yes-always` says yes to every question that it would ask you.',
  },
  {
    id: 'cline', name: 'Cline CLI', program: 'cline',
    edit: ['--auto-approve', 'true'],
    docs: 'https://docs.cline.bot/cli/cli-reference.md',
    risk: '`--auto-approve true` turns off all its safety checks: it changes files and runs commands without asking.',
  },
  {
    id: 'goose', name: 'Goose', program: 'goose',
    edit: ['run', '--no-session', '-i', '-'],
    docs: 'https://goose-docs.ai/docs/guides/running-tasks',
    risk: '`goose run` does not ask by default: it can change and delete files, run commands and use its extensions.',
  },
  {
    id: 'qwen', name: 'Qwen Code', program: 'qwen',
    edit: ['--approval-mode', 'auto-edit'],
    docs: 'https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/headless.md',
    risk: '`--approval-mode auto-edit` lets it change files without asking.',
  },
  {
    id: 'kimi', name: 'Kimi Code', program: 'kimi',
    edit: ['-p', '--stdin'],
    docs: 'https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command.html',
    risk: '`-p` lets it change files and run commands without asking, and only the deny rules in your own settings stop it.',
  },
  {
    id: 'vibe', name: 'Mistral Vibe', program: 'vibe',
    edit: ['--prompt-file', '{brief}'], // not --auto-approve: the default already lets it edit
    docs: 'https://github.com/mistralai/mistral-vibe/blob/main/docs/programmatic-mode.md',
    risk: '`--prompt-file` starts it without questions: it changes files, and commands that need a yes are refused.',
  },
  {
    id: 'amp', name: 'Amp', program: 'amp',
    edit: ['-x'],
    docs: 'https://ampcode.com/docs/cli/execute-mode',
    risk: '`amp -x` uses all its tools without asking, shell commands included.',
  },
  {
    id: 'droid', name: 'Factory Droid', program: 'droid',
    edit: ['exec', '--auto', 'low'],
    question: ['exec'],
    docs: 'https://docs.factory.com/droid-exec/overview.md',
    risk: '`--auto low` lets it create and change files in the project without asking, and a bigger step ends the job with an error.',
  },
  {
    id: 'qoder', name: 'Qoder CLI', program: 'qoder',
    edit: ['--permission-mode', 'accept_edits', '-p'],
    docs: 'https://docs.qoder.com/cli/run-in-scripts.md',
    risk: '`--permission-mode accept_edits` lets it change files without asking, but only in a folder that you have trusted in Qoder.',
  },
  {
    id: 'trae', name: 'TRAE CLI', program: 'traecli',
    edit: ['exec', '--sandbox', 'workspace-write', '--ask-for-approval', 'never', '-'],
    docs: 'https://docs.trae.cn/cli_non-interactive-execution.md',
    risk: '`--ask-for-approval never` stops the questions: it changes files and runs commands, and only its own sandbox limits it.',
  },
  {
    id: 'commandcode', name: 'Command Code', program: 'command-code', // its short name is cmd, which is the Windows shell
    edit: ['--yolo', '--skip-onboarding', '-p'],
    docs: 'https://commandcode.ai/docs/headless',
    risk: '`--yolo` lets it change files and run commands without asking.',
  },
  {
    id: 'minimax', name: 'MiniMax Code', program: 'mcode',
    edit: ['exec', '--input', '-', '--permission', 'smart', '--output-format', 'text'],
    model: '--model', effort: '--effort',
    docs: 'https://agent.minimax.io/docs/cli/automation.md',
    risk: '`--permission smart` lets it decide which actions are safe without asking you, commands included.',
  },
  {
    id: 'muse', name: 'Muse Code', program: 'muse',
    edit: ['exec', '--disable-approval', '--disable-shell', '--disable-request-user-input', '--prompt-file', '{brief}'],
    question: ['exec', '--disable-write', '--disable-shell', '--disable-request-user-input', '--prompt-file', '{brief}'],
    model: '--model', effort: '--reasoning-effort',
    docs: 'https://dev.meta.ai/docs/muse-code/extending.md',
    risk: '`--disable-approval` lets it change files without asking, and its sandbox stays on but does not cover MCP tools.',
  },
  {
    id: 'pi', name: 'Pi', program: 'pi',
    edit: ['--print', '--no-session', '--no-approve', '--no-mcp', '--tools', 'read,grep,find,ls,edit,write'],
    question: ['--print', '--no-session', '--no-approve', '--no-mcp', '--tools', 'read,grep,find,ls'],
    model: '--model', effort: '--thinking',
    docs: 'https://docs.earendil.com/pi/latest/cli',
    risk: 'It never asks and has no sandbox: the tools in `--tools` can change any file that your account can change.',
  },
];
