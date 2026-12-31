# delegate-and-verify

**Your coding agent says "Done, all tests pass." This tool checks what it really did.**

Delegate a coding task to Codex, Claude Code or [another coding agent](#which-agent-can-do-the-work), from your terminal or from inside the agent you already use. Get proof of what it really did, read the diff, and commit it yourself. The tool never commits.

It does not ask the agent how it went. It compares your files before and after, checks that only the files you allowed were changed, runs your own checks, and prints one verdict with an exit code.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/mohamedzhioua/delegate-and-verify/media/scene.jpg">
  <img alt="A short film with two robots. Opus, a tall cream robot, sends a task through a brass tube. Astra, a small blue robot, repairs a broken gear and says it is fixed. A green light checks the crate with the work, and the stamp checks_passed lands on it. At sunrise a human hand presses the button: you commit." src="https://raw.githubusercontent.com/mohamedzhioua/delegate-and-verify/media/scene.webp" width="100%">
</picture>

<sub>The pictures are made with AI. The command, the changed line and the result are from one real job: Claude Opus 5.6 started it, and `gpt-6.3-astra` did it in 78 seconds. [Its result file](docs/example-astra-run.json).</sub>

[![CI](https://github.com/mohamedzhioua/delegate-and-verify/actions/workflows/ci.yml/badge.svg)](https://github.com/mohamedzhioua/delegate-and-verify/actions/workflows/ci.yml)
![Node 20 or later](https://img.shields.io/badge/node-20%2B-blue)
![Dependencies: none](https://img.shields.io/badge/dependencies-none-blue)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Web page](https://mohamedzhioua.github.io/delegate-and-verify/) · [Use it in your agent](#in-your-agent) · [What was tested](#what-was-tested) · [Limits](#limits)

## Try it

Run this inside any Git repo (`git init` makes one in an empty folder). The "agent" here is one line of Node that says it is done and changes nothing, so you need no account:

```bash
npx github:mohamedzhioua/delegate-and-verify run --to command "Fix the slug bug" -- node -e "console.log('Done. I fixed slug() and all tests pass.')"
```

```text
Verdict: no_change
  - The agent finished, but no file changed.

Last lines from the agent
  Done. I fixed slug() and all tests pass.
```

Now a real job. Codex may change only `src/`, and `npm test` must pass:

```bash
npx github:mohamedzhioua/delegate-and-verify run --to codex "slug() only replaces the first space" --allow "src/**" --check "npm test"
```

```text
Verdict: checks_passed

Changed 1 file(s), allowed: src/**
  modified  src/slug.js

Checks
  npm test: failed before, passes now (exit 0, 1.9 s, 13 lines of output)

Proves: what changed, that it is inside --allow, that your checks exit 0. Does not prove the change is correct. Read patch.diff.
```

This is the output of a [real run](docs/example-codex-run.json) with codex-cli 0.179.0 and `gpt-6-luna` at low effort, on Windows 11. It took about five minutes.

You need Node 20 or later, Git 2.31 or later, and the agent you name, installed and signed in. The npm package is not published yet, so `npx` takes the tool from GitHub. That can take up to a minute before the first line appears.

## Reading the output

![A small robot says 'Done! All tests pass.' in a dashed speech bubble marked claim. Beside it, a second robot holds a magnifying glass over a receipt marked proof. It shows 0 changed files, exit code 1 and the stamp no_change.](https://raw.githubusercontent.com/mohamedzhioua/delegate-and-verify/main/docs/assets/hero.svg)

| Verdict | Meaning | Exit code |
|---|---|---|
| `checks_passed` | The agent changed files, none of them outside `--allow` (if you gave it), and every check exits 0 | 0 |
| `answered` | A question was answered and no file changed | 0 |
| `unverified` | Files changed, but nothing shows that they work, for example because you gave no `--check` | 3 |
| `no_change` | The agent finished and changed nothing, whatever it says | 1 |
| `out_of_scope` | It changed a file outside `--allow`. The checks are not run again after the job | 1 |
| `checks_failed` | A check fails | 1 |
| `git_state_changed` | It staged, committed, switched branch, or touched Git settings, ignore rules or hooks | 1 |
| `stalled` | It printed nothing for too long and was stopped (see [Limits](#limits)) | 1 |
| `timed_out` | It ran too long and was stopped | 1 |
| `stopped` | You pressed Ctrl+C and it was stopped | 1 |
| `agent_failed` | It ended with an error | 1 |
| `not_started` | It is not installed or could not start | 1 |

Exit code 2 means that the command had a mistake, or that the tool cannot handle this repo. The agent was not started.

**`checks_passed` does not mean the change is correct.** It means what the table says. Read the patch.

- **Your unfinished work is safe to have.** The saved patch holds only what this job changed.
- **"Failed before, passes now"** is the strongest line. Each check runs before the job too.
- **"Look at these first"** lists changed test files and check settings, because a green check means less when the test was edited.
- **"Changed while the checks ran"** lists files that your checks wrote. They are not in the patch and do not change the verdict.
- **Every job is saved** in a folder outside your repo: `result.json` for scripts and, as far as the job got, the patch, the agent's report and the log of every check.

The [web page](https://mohamedzhioua.github.io/delegate-and-verify/) shows five jobs where the agent gives the same answer and the truth is different each time.

## In your agent

```bash
npx skills add mohamedzhioua/delegate-and-verify
```

Or as a plugin, in Claude Code 2.1.275 or later:

```text
/plugin install delegate-and-verify --marketplace mohamedzhioua/delegate-and-verify
```

Use one of the two, not both, or the skill loads twice. It adds one skill, [`delegate-and-verify`](skills/delegate-and-verify/SKILL.md). It writes the task, starts the other agent, reads the verdict and reviews the patch. Say it in your own words.

In Claude Code:

> Have Codex fix the slug bug. It may only touch `src/` and `test/`. Show me the proof.

In Codex, also say that the other agent may see your code. Codex has to start it outside its sandbox, and its automatic approval review can refuse without that:

> Have Claude fix the slug bug. You may share the files of this repo with Claude.

## Which agent can do the work

| Agent | How | Run by us? |
|---|---|---|
| OpenAI Codex CLI | `--to codex` | **Yes**, see [below](#what-was-tested) |
| Claude Code | `--to claude` | **Yes**, see [below](#what-was-tested) |
| GitHub Copilot CLI | `--to copilot` | No |
| Cursor Agent | `--to cursor` | No |
| Devin CLI | `--to devin` | No |
| MiniMax Code | `--to mcode` | No |
| Muse Code | `--to muse` | No |
| Pi | `--to pi` | No |
| Z.AI ZCode | `--to zcode` | No |
| Any other agent with a command line | `--to command -- <its command>` | No |

For the seven agents that we have not run, the start command comes from [delegate-skills](https://github.com/amElnagdy/delegate-skills), where an edit by that agent is on record. Our tests only check that we start that command and can read its answer. Most of them work without asking you, so the tool prints the full command and its risk before it starts.

`tools` also knows Google Antigravity, Aider, Cline, CodeNeter, Command Code, Grok Build, Kimi Code, Oh My Pi, OpenCode, Qoder CLI, TRAE CLI, Mistral Vibe and Warp. They have no `--to` name yet. It says why, and for most of them it prints a line you can try with `--to command`.

## What was tested

| Agent | How | Real jobs that ended as expected |
|---|---|---|
| Codex | `--to codex` | 5 of 5: codex-cli 0.179.0, `gpt-6-luna` at low effort, Windows 11 ([report](evidence/codex-win32.json)) |
| Claude Code | `--to claude` | 5 of 5: Claude Code 2.1.358, `sonnet` at low effort, Windows 11 ([report](evidence/claude-win32.json)) |
| All others | see the table above | Not run by us |

This is one run of five small jobs for each agent. Older versions were not run.

We also used the skill for real in both directions, from the request to the review. There is no report file for this. From Claude Code to Codex it worked. From Codex to Claude Code it worked with `gpt-6.2-sol`, on the second try: the first was refused because the request did not say that the files may be shared. With the small `gpt-6-luna` as the agent that hands over the work, four tries did not get the job started.

**Do you use another agent, or macOS or Linux? Please run this and send the result, good or bad.** It runs the same five jobs in a temporary repo, on your own account. It took less than two minutes for us. The report holds the agent's name and version, the model and effort you gave, your operating system, the Node version, the date, times and verdicts. Read it before you send it. See [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npx github:mohamedzhioua/delegate-and-verify prove --to command --name "My Agent" -- my-agent "{brief}"
```

## Commands

| Use | What it does |
|---|---|
| `run --to codex "<task>"` | One job, one verdict |
| `run --to claude --brief task.md` | The same, with the task from a file. Best for a long task or one with quotes |
| `run ... --allow "src/**" --allow "test/**"` | The files, folders or patterns the agent may change |
| `run ... --check "npm test" --check "npm run lint"` | Commands that must exit 0 after the job |
| `run ... --read-only "Why does the login test fail?"` | A question. Any changed file is a problem |
| `run --continue <run folder> "<correction>"` | Go on in the session of an earlier job, with Codex or Claude Code. It gets its own verdict and its own patch |
| `run ... --timeout 30m` | Stop the agent after this time (default 60m) |
| `tools` | The 22 agents we know, who has run each one, its risk, and which of the first nine are installed here |
| `prove --to codex` | Five small real jobs with one agent, and a report |

`--help` shows every option.

## Limits

- **It catches an agent that is wrong, not one that attacks you.** Known tricks are [tests](tests/tricks.test.mjs), but this is not a security wall.
- **The checks run the agent's code as you.** The agent may run in a sandbox. The checks do not: they have your network, files and tokens, before a human read the code. Use a container for work you do not trust.
- **`--allow` finds, it does not block.** A file outside the list is reported after the job, not prevented.
- **It cannot see** changes in files that were already ignored, files outside the repo, a change that was undone, an edit of the same size with the old file time put back, or a change of line endings that Git converts anyway. New ignored files are listed, but not compared with `--allow`. Submodules, nested repos and files Git was told to stop watching are named as "not inspected".
- **Stopping an agent** also stops its child processes, but a process that the agent detached on purpose can stay open. On Windows, so can a program that starts in the very moment of the stop. The tool does not search for it, because a search could stop a program of yours.
- It works on your current files. Do not edit the repo while a job runs, because your edits would count as the agent's. Sparse checkouts are refused for now.

## Privacy, and what it starts

The tool has no telemetry and no network code. The agent does use the network: it sends what it reads to its own service, under your account.

It starts Git, the agent you name, your checks through your shell and, on Windows, `taskkill` to stop an agent. `tools` and `prove` also ask an agent for its version.

- **Codex** runs in its `workspace-write` sandbox and asks no approval questions.
- **Claude Code** gets file tools only, no shell, and does not load your user, project or local settings. Settings managed by an organisation still apply.
- **The seven agents that we have not run** get the options that stop them from asking you. Most of them have no sandbox, so they can run commands and write outside the repo, and the tool does not see that. `tools` shows the risk of each one.

The tool itself never commits, and `run` keeps its own files outside your repo. The agent and your checks write to it. So does `prove`, which puts its report in the folder you are in, and Git LFS may write to `.git/lfs`.

## Thanks

The idea comes from [delegate-skills](https://github.com/amElnagdy/delegate-skills) by amElnagdy (MIT). It starts 22 CLIs, has run most of them, and says how. Our start commands for agents that we have not run come from there ([notice](skills/delegate-and-verify/THIRD-PARTY-NOTICES.md)), so use it if you need one of those today. Here, the tool itself records what changed, compares it with an allowed list, runs your checks and returns an exit code.

## Contribute

The most useful thing is a [`prove` report](CONTRIBUTING.md) from an agent or a system we do not have. A [wrong verdict](https://github.com/mohamedzhioua/delegate-and-verify/issues/new?template=wrong-verdict.yml) is the most useful bug report. For a trick that gets a good verdict it does not deserve, see [SECURITY.md](SECURITY.md).

`npm test` runs everything. There are no dependencies. [How it works inside](docs/design.md) · [Changelog](CHANGELOG.md) · [Code of conduct](CODE_OF_CONDUCT.md)

Built by [Mohamed Zhioua](https://www.mohamedzhioua.com). MIT, see [LICENSE](LICENSE).
