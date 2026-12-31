---
name: delegate-and-verify
description: >-
  Hand a coding task or a question to another coding agent (Codex, Claude Code or any agent with a command line), then check
  the result: files changed, files allowed, the user's own checks, one verdict. Use when the user wants another agent to do
  or review something, such as "have Codex fix this" or "get a second opinion from Claude". Not for your own subagents, and
  not when the user did not ask for another agent.
license: MIT
compatibility: Needs Node 20 or later, Git 2.31 or later, and the other agent installed and signed in.
---

# Delegate and verify

Delegate the task, read the diff, commit it yourself. Another agent does the work. The tool in this folder starts it, compares the files before and after, runs the checks and
prints one verdict. You write the task, read the proof and decide. Never judge the job by what the agent says it did.

`<skill>` below is the folder you read this file from, usually one of these: `.agents/skills/delegate-and-verify`,
`.claude/skills/delegate-and-verify`, the same path in the home folder, or the folder of the Claude Code plugin. If `cli.mjs` is not found there, you used the
wrong folder: look at the path you read this file from, and run the command again.

## 1. Write the task

The other agent sees only your text and the repo, not this conversation. Always put it in a file, because quotes inside a
task break in some shells. Save it in the system temp folder (`$env:TEMP` or `/tmp`), not in the repo:

- the goal, and how it behaves today
- **Done when:** what must be true at the end, with exact values or examples
- what must stay as it is
- facts from this conversation it cannot find in the repo

One task per job. Find the project's real check commands first (package.json, Makefile, CI files, AGENTS.md). Strongest proof:
write the failing test yourself first and watch it fail. Then delegate the fix with that test in `--check`, and without the test
folder in `--allow`: if the agent changes the test, the job ends as `out_of_scope`.

## 2. Start it

```bash
node "<skill>/scripts/cli.mjs" run --to codex --brief <task file> --allow "src/billing/**" --allow "tests/billing/**" --check "npm test"
```

**In Codex, the user decides whether this may start.** Codex runs commands in a sandbox without network, and the other agent
needs the network and its own sign-in. So it has to run outside that sandbox, and it sends the task and the files it reads to its own
service. Tell the user which agent you want to start and both of these facts. If they named that agent for this task, or said that this repo
may be shared with it, that is their yes. If not, ask, and wait for the answer. Then request the approval in the `exec_command` call
that starts the tool (tried with codex-cli 0.179.0):

```text
sandbox_permissions: "require_escalated"
justification: "May I start <agent> outside the sandbox? It needs the network and its own sign-in, and it sends the files it reads to its own service."
```

If the approval is refused, stop and tell the user. Do not look for a way around it and do not change Git settings. Never write that
they agreed if they did not say so. Without this request the agent is "not found", or Git says that another
user owns the folder: then run it again with the request.

- `--to`: `codex` or `claude`. `tools` lists more names, such as `copilot` or `opencode`, with what is installed and the risk of each. We have not run
  those: tell the user the risk and ask before you start one. `command` is for any other agent, with its own command after `--`: read that agent's help
  for the option that lets it edit without asking, and ask the user before you use it.
- `--allow`: every file, folder or pattern it may change. Include the test files if it should write tests.
- `--check`: a command that must exit 0. Give at least one, or the job can only end as `unverified`.
- A question or a second opinion: `--read-only`, without `--allow` and `--check`.
- Time limit: `--timeout 30m` (default 60m). All options: `--help`.
- Exit code 2 means the command had a mistake and the agent did not start. Correct it and run it again; it is not a refusal.

**Run it in the background.** A job can take longer than your own command limit, and if the command is killed the agent
may go on without a verdict. Its first line on stderr names the run folder: `[delegate-and-verify] Run folder: ...`. The job is over when `result.json` exists there.
If the command is gone and there is no `result.json`, treat the job as failed and look at `git status` yourself.

Do not change files in the repo while a job runs: your edits would count as the agent's.

## 3. Read the verdict

| Verdict | What to do |
|---|---|
| `checks_passed` | Go to step 4. It does not mean the change is correct, and less so when every check passed before the job too. |
| `unverified` | Nothing shows that it works. Run a check yourself, then step 4. |
| `checks_failed` | Read the check log in the run folder. Decide between a new job with the error and fixing it yourself. |
| `out_of_scope` | Files outside `--allow` changed, so the checks did not run. Look at each one before you run anything. |
| `git_state_changed` | It staged, committed, switched branch, or changed Git settings or hooks. Tell the user. |
| `no_change` | It did nothing, whatever it says. Read `report.md` for the reason. |
| `stalled`, `timed_out`, `stopped` | It was stopped and may have left half a change. Look before you retry. |
| `agent_failed`, `not_started` | Read the last lines: often a sign-in or a usage limit. Tell the user. |
| `answered` | The answer is in the output. Check its claims against the code. |

## 4. Review the change

Read all of `patch.diff` in the run folder. It holds this job only, not work that was already there.
New ignored files, and files changed while the checks ran, are not in it: the output lists them.

1. Start with "Look at these first": changed tests and check settings can make a check pass for the wrong reason.
2. Compare it with the task: is anything missing, and is anything there that nobody asked for?
3. Look for made-up results, errors that are caught and hidden, and calls to functions that do not exist.

If the user wants a second opinion on the job: `node "<skill>/scripts/cli.mjs" run --review <run folder> --to <agent>`, started like
any job (step 2). That agent gets the task and the patch, not the report. Its findings are claims too: check each one against the
patch and the code before you pass it on or act on it.

## 5. Decide

- **Good:** tell the user what changed, the verdict and the check results. The tool never commits. You commit only if they asked you to.
- **Needs a correction:** with Codex or Claude Code, add `--continue <run folder>` instead of `--to`, and write only what is
  wrong and what must stay. Give `--allow`, `--check`, `--model` and `--effort` again: they are not taken over. With another agent, start a new job.
  After two failed corrections, stop and tell the user.
- **Wrong:** ask before you undo anything. The repo may also hold the user's own unfinished work.

Always report the verdict word, the checks with their exit codes, and anything you did not verify.

## Several tasks

One job at a time, in order. Never start two jobs in the same working tree.

1. Cut the work into tasks that can be reviewed and tested alone. Show the list to the user.
2. Start the next job only after a good verdict and your review of the last patch.
3. Commit between jobs only if the user asked you to. If not, go on: each patch holds its own job only.
4. Stop and tell the user when a job fails twice, or when a task needs a decision that is theirs.
