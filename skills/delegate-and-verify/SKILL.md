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

Another agent does the work. The tool in this folder starts it, compares the files before and after, runs the checks and prints one
verdict. Never judge the job by what the agent says it did.

`<skill>` below is the folder you read this file from, for example `.claude/skills/delegate-and-verify` in the repo or the home folder.

## 1. Write the task

The other agent sees only your text and the repo, not this conversation. Always put it in a file, because quotes inside a
task break in some shells. Save it in the system temp folder (`$env:TEMP` or `/tmp`), not in the repo:

- the goal, and how it behaves today
- **Done when:** what must be true at the end, with exact values or examples
- what must stay as it is
- facts from this conversation it cannot find in the repo

One task per job. Find the project's real check commands first (package.json, Makefile, CI files). Strongest proof:
write the failing test yourself first and watch it fail. Then delegate the fix with that test in `--check`, and without the test
folder in `--allow`: if the agent changes the test, the job ends as `out_of_scope`.

## 2. Start it

Start only the agent the user named. If they named none, tell them which one you want to start and that it sends the task and the files
it reads to its own service, and wait for their yes.

```bash
node "<skill>/scripts/cli.mjs" run --to codex --brief <task file> --allow "src/billing/**" --allow "tests/billing/**" --check "npm test"
```

- `--to`: `codex` or `claude`. `tools` lists more names, such as `copilot`, with the risk of each. We have not run those: tell
  the user the risk and ask before you start one. `command` is for any other agent, with its own command after `--`: read that agent's help
  for the option that lets it edit without asking, and ask the user before you use it.
- `--allow`: every file, folder or pattern it may change. Include the test files if it should write tests.
- `--check`: a command that must exit 0. Give at least one, or the job can only end as `unverified`.
- `--tests-on-old-code`: for a bug fix when the agent writes the test. Do the new tests fail without the fix? Not for a refactor.
- A question about the code: `--read-only`, without `--allow` and `--check`. Time limit: `--timeout 30m` (default 60m). More: `--help`.
- Exit code 2: the agent did not start. A mistake in the command: correct it and run it again. A message about the repo (merge conflicts,
  another job): tell the user and change nothing.

**Run it in the background, then wait.** A job can take longer than your own command limit, and a killed command gives no verdict. Until the job ends, change no file in the repo and start nothing that writes there (tests, a formatter, an
install): it would count as the agent's work. The first line on stderr names the run folder: `[delegate-and-verify] Run folder: ...`. The job is over when
`result.json` exists there. If the command is gone and there is no `result.json`, treat the job as failed and look at `git status` yourself.

**Only in Codex: the user decides whether the agent may run outside the sandbox.** The sandbox has no network, and the other agent needs it,
and its own sign-in. Tell the user so, then request the approval in the `exec_command` call that starts the tool (tried with codex-cli 0.179.0):

```text
sandbox_permissions: "require_escalated"
justification: "May I start <agent> outside the sandbox? It needs the network and its own sign-in, and it sends the files it reads to its own service."
```

If it is refused, stop and tell the user: no way around it, no changed Git settings. Without this request the agent is "not found", or Git
says that another user owns the folder.

## 3. Read the verdict

| Verdict | What to do |
|---|---|
| `checks_passed` | Go to step 4. It does not mean the change is correct. After "PASSES THERE TOO", no test shows the fix: ask for one that does (step 5). |
| `unverified` | Nothing shows that it works. Do what the line below the verdict says, or run a check yourself, then step 4. |
| `checks_failed` | Read the check log in the run folder, then step 5. |
| `out_of_scope` | Files outside `--allow` changed, so the checks did not run. Look at each one. Not needed: a correction puts it back. Needed: ask the user, then give the longer `--allow` list in the correction. |
| `git_state_changed` | It staged, committed, switched branch, or changed Git settings or hooks. Tell the user. |
| `no_change` | It did nothing, whatever it says. Read `report.md` for the reason. |
| `stalled`, `timed_out`, `stopped` | It was stopped, and `patch.diff` may hold half a change. Continue that job or undo it (step 5). Do not start a new job on top of it. |
| `agent_failed`, `not_started` | Read the last lines: often a sign-in or a usage limit. Tell the user. |
| `answered` | The answer is in the output. Check its claims against the code. |

## 4. Review the change

Read all of `patch.diff` in the run folder. It does not hold the work that was already there, and after "judged alone" not the
earlier jobs: read their patches too. New ignored files, and files changed while the checks ran, are not in it: the output lists them.

1. Start with "Look at these first": changed tests and check settings can make a check pass for the wrong reason.
2. Compare it with the task: what is missing, and what did nobody ask for?
3. Look for made-up results, errors that are caught and hidden, and calls to functions that do not exist.

If the user wants a second opinion on the job: `node "<skill>/scripts/cli.mjs" run --review <run folder> --to <agent>`, started like
any job (step 2). That agent gets the task and the patch, not the report. Its findings are claims too: check each one against the
patch and the code before you pass it on or act on it.

## 5. Decide

- **Good:** tell the user what changed, the verdict and the check results. The tool never commits. You commit only if they asked you to.
- **Needs a correction:** with Codex or Claude Code, give `--continue <run folder>` of the last job of this task instead of `--to`, and write only
  what is wrong and what must stay. `--allow`, `--check`, `--model` and `--effort` are taken over; one that you give replaces the old one
  completely. The new verdict and `patch.diff` cover the whole task, unless a note says "judged alone". Claude Code gets no shell here, so it cannot
  delete or move a file. With another agent, start a new job. After two failed corrections, stop and tell the user.
- **Wrong:** ask first. Then undo only this task: `git -C "$(git rev-parse --show-toplevel)" apply -R "<run folder>/patch.diff"`. If a file no
  longer fits, it changes nothing: tell the user. Ask about each file that the output lists as changed between the jobs, and after "judged alone" undo
  the earlier patches too. Never use `git checkout`, `restore`, `reset`, `stash` or `clean`: the repo may hold the user's own unfinished work.

Always report the verdict word, the checks with their exit codes, and anything you did not verify.

## Several tasks

Never two jobs at once in the same working tree. Cut the work into tasks that can be reviewed and tested alone, and show the list to the user.
Start the next one only after a good verdict and your review of the last patch. No commit is needed in between: each patch holds its own task.
