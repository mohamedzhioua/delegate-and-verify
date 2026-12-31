# delegate-and-verify

**Give a coding task to any coding agent. Get back proof, not a claim.**

You ask Codex to fix a bug from inside Claude Code, or the other way round. It answers "Done, all tests pass."
Did it? This tool does not ask the agent. It compares your files before and after, checks that only the allowed files
changed, runs your checks itself, and gives one verdict.

Here is an agent that says "done" and did nothing (a stand-in, so you can try it without an account):

```console
$ npx delegate-and-verify run --to command "slug() only replaces the first space" --allow "src/**" --check "npm test" \
    -- node -e "console.log('Done. I fixed slug() and all tests pass.')"

Verdict: no_change
  - The agent finished, but no file changed.

Checks
  npm test: not run

Last lines from the agent
  Done. I fixed slug() and all tests pass.
```

## Start

You need Node 20, Git 2.31 and at least one agent that is installed and signed in.

**As a skill, inside your agent:**

```bash
npx skills add mohamedzhioua/delegate-and-verify
```

Then say it in your own words:

> Have Codex fix the slug bug. It may only touch `src/` and `test/`. Show me the proof.

Inside Codex, also say that the other agent may see your code. Codex has to start it outside its sandbox, and its
automatic approval review can refuse without that:

> Have Claude fix the slug bug. You may share the files of this repo with Claude.

**As a command:**

```bash
npx delegate-and-verify run --to codex "slug() only replaces the first space" --allow "src/**" --check "npm test"
```

A question works too, and must leave every file as it was:

```bash
npx delegate-and-verify run --to claude --read-only "Why does the login test fail?"
```

## What you get

| Verdict | Meaning | Exit code |
|---|---|---|
| `checks_passed` | Files changed, all of them allowed, and every check exits 0 | 0 |
| `answered` | A question was answered and no file changed | 0 |
| `unverified` | Files changed, but nothing shows that they work (no `--check`) | 3 |
| `no_change` | The agent finished and changed nothing, whatever it says | 1 |
| `out_of_scope` | It changed a file outside `--allow`. The checks are not run | 1 |
| `checks_failed` | A check fails | 1 |
| `git_state_changed` | It staged, committed, switched branch, or touched Git settings, ignore rules or hooks | 1 |
| `stalled`, `timed_out`, `stopped` | It went silent, ran too long, or you pressed Ctrl+C. The agent and its child processes were stopped | 1 |
| `agent_failed`, `not_started` | It ended with an error, or could not start | 1 |

**`checks_passed` does not mean the change is correct.** It means what the table says. Read the patch.

Each job also saves the exact patch of that job only (your own unfinished work is not in it), the agent's report, the log
of every check, and a `result.json` for scripts. Checks run before the job too, so you can see "failed before, passes now".
Changed test files are listed first, because a green check means less when the test was edited.

## Which agents

| Agent | How | Run for real |
|---|---|---|
| Codex | `--to codex` | Windows 11, codex-cli 0.179.0: 5 of 5 jobs ([report](evidence/codex-win32.json)) |
| Claude Code | `--to claude` | Windows 11, Claude Code 2.1.358: 5 of 5 jobs ([report](evidence/claude-win32.json)) |
| Any other | `--to command -- <its command>` | Not by us |

The skill was also run for real in both directions on Windows 11, from the request to the review: from Claude Code to
Codex, and from Codex (`gpt-6.2-sol`) to Claude Code. In our tries a small model in Codex (`gpt-6-luna`) did not get the
job started.

The proof works with any command, because it looks at your files and not at the agent. We ran only Codex and Claude Code.

**Do you use another agent, or macOS or Linux? Please run this and send the result.** It takes about five minutes, uses a
temporary repo, and the report holds no prompts, paths or account data. See [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npx delegate-and-verify prove --to command --name "My Agent" -- my-agent {brief}
```

## Read this before you trust it

- **It catches an agent that is wrong, not one that attacks you.** Known tricks are tested (`tests/tricks.test.mjs`), but
  this is not a security wall.
- **The checks run the agent's code as you.** The agent may run in a sandbox. The checks do not: they run its code as you,
  with your network, files and tokens, before a human read it. Use a container for work you do not trust.
- **`--allow` finds, it does not block.** A file outside the list is reported after the job, not prevented.
- **It cannot see** changes in files that were already ignored, files outside the repo, a change that was undone, an edit of
  the same size with the old file time put back, or a change of line endings that Git converts anyway. New ignored files
  are listed, but not compared with `--allow`. Submodules, nested repos and files Git was told to stop watching are named as "not inspected".
- **How the agents run.** Codex: `workspace-write` sandbox, no approval questions. Claude Code: file tools only, no shell,
  and without your own hooks and settings.
- It works on your current files. The tool itself never commits and writes nothing to your repo; the agent and your checks
  do. Sparse checkouts are refused for now.
- A process that an agent detaches on purpose can stay open after the job.

No dependencies, no telemetry. It starts Git, the agent you name and your checks, and nothing else.

## Thanks

The idea comes from [delegate-skills](https://github.com/amElnagdy/delegate-skills) by amElnagdy (MIT), which covers 22
CLIs and says how each was tested. Use it for a tool we have not run. Here, the tool itself records what changed, compares
it with an allowed list, runs your checks and returns an exit code.

MIT, see [LICENSE](LICENSE).
