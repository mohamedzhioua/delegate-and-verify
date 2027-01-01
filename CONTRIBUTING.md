# Contributing

## Run it with your agent

We only have Codex and Claude Code. If you use another agent, or macOS or Linux, one run from you helps everyone.

```bash
npx delegate-and-verify prove --to codex
npx delegate-and-verify prove --to copilot
npx delegate-and-verify prove --to command --name "My Agent" -- my-agent --some-flag "{brief}"
```

`tools` lists every name for `--to`. We have run only Codex and Claude Code. We wrote the other start commands from the makers'
documentation, so a report about one of them tells us if it works at all.

It runs five small real jobs in a temporary repo (four if we know no read-only mode for the agent), on your own account, and writes one JSON file. In our runs it took less
than two minutes. The file holds the agent's name and version, the model and effort you gave, your operating system, the Node version, the date, times and verdicts. Read it before you send it.

Then open a pull request that adds this one file to `evidence/`. Nothing else is needed: we add it to the README and the
page. A report with failures is just as useful: say what happened.

`{brief}` is replaced by the path of a file with the task. Without it, the task goes to the agent's stdin.
The agent must be able to edit files without asking questions. Keep the quotes around `"{brief}"`: PowerShell needs them.

## Add an agent

1. Add one object to `skills/delegate-and-verify/scripts/adapters/documented.mjs`: the start command, the risk and the link to the
   maker's documentation. Use only options that the maker documents, and the mildest mode that can edit without asking.
2. Add the expected command to `tests/documented.test.mjs`, and the row to the table in `README.md`. A test checks both.
3. If you can, run `prove` with it and add the report. It is welcome without one: the tool says that nobody here has run it.

Codex and Claude Code have their own files, `codex.mjs` and `claude.mjs`, because the tool reads their event output.

## Change the code

```bash
npm test
```

No dependencies, Node 20 or later. Every verdict has a test with a fake agent that behaves badly on purpose
(`tests/fake-agent.mjs`). If you fix a case, add it there first and watch it fail.

If you change `--test-the-tests` or `--worktree`, try them with real projects too: `node evals/real-projects.mjs`. It starts no agent, and skips the languages that are not installed.

If you change the description in `SKILL.md`, test when the skill starts. This runs 14 short requests on your own account:

```bash
node evals/run.mjs claude sonnet
node evals/run.mjs codex gpt-6-luna agents-md
```

Our last results are in `evals/`: 14 of 14 with Claude Code, and 9 of 14 with Codex and `gpt-6-luna`, one of the five a run that did not end in time. Codex 0.179 shows its model only
the names of skills (`omit_skill_descriptions` is on), so there a description cannot help. With the line for `AGENTS.md` from the README (`agents-md`) it is 14 of 14.
