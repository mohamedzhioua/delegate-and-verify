# delegate-and-verify

[![npm](https://img.shields.io/npm/v/delegate-and-verify)](https://www.npmjs.com/package/delegate-and-verify)
[![skills.sh](https://img.shields.io/badge/skills.sh-delegate--and--verify-blue)](https://www.skills.sh/mohamedzhioua/delegate-and-verify)
[![CI](https://github.com/mohamedzhioua/delegate-and-verify/actions/workflows/ci.yml/badge.svg)](https://github.com/mohamedzhioua/delegate-and-verify/actions/workflows/ci.yml)
![Node 20 or later](https://img.shields.io/badge/node-20%2B-blue)
![Dependencies: none](https://img.shields.io/badge/dependencies-none-blue)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Your coding agent says "Done, all tests pass." This tool checks what it really did.**

A command line tool, which your agent can also use as a skill. It gives one coding task to Codex, Claude Code or [another coding agent](#which-agent-can-do-the-work), then compares your files before and after, reports changes outside the files you allowed, runs your own checks, and prints one verdict. You read the diff and commit it yourself. The tool never commits.

Try it inside any Git repo. You need no account, because the "agent" here is one line of Node that says it is done and changes nothing:

```bash
npx delegate-and-verify run --to command "Fix the slug bug" -- node -p "'Done, all tests pass.'"
```

```text
Verdict: no_change
  - The agent finished, but no file changed.

Last lines from the agent
  Done, all tests pass.
```

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/mohamedzhioua/delegate-and-verify/media/scene.jpg">
  <img alt="A short film with two robots. Opus, a tall cream robot, sends a task through a brass tube. Astra, a small blue robot, repairs a broken gear and says it is fixed. A green light checks the crate with the work, and the stamp checks_passed lands on it. At sunrise a human hand presses the button: you commit." src="https://raw.githubusercontent.com/mohamedzhioua/delegate-and-verify/media/scene.webp" width="100%">
</picture>

<sub>The pictures are made with AI. The command, the changed line and the result are from one real job: Claude Opus 5.6 started it, and `gpt-6.3-astra` did it in 78 seconds. [Its result file](docs/example-astra-run.json).</sub>

[Web page](https://mohamedzhioua.github.io/delegate-and-verify/) · [Install](#install-in-your-agent) · [Verdicts](#reading-the-output) · [What was tested](#what-was-tested) · [Limits](#limits)

## Why not trust the answer?

Anthropic's guide for Claude Code says it in one sentence: ["All tests pass" on its own tells you very little](https://code.claude.com/docs/en/best-practices). It tells you to ask for the evidence. OpenAI's guide for Codex suggests a ["Done when"](https://developers.openai.com/codex/learn/best-practices) line in the task.

This tool does both. `--check` and `--allow` say what must be true, and the tool looks for itself. It is not made or approved by either company.

## A real job

This is the job in the film. `slug()` should turn `A b c` into `a-b-c`, but it replaces only the first space. Codex may change only `src/`, and `npm test` must pass:

```bash
npx delegate-and-verify run --to codex "slug() only replaces the first space. Fix it. Keep everything else as it is." --allow "src/**" --check "npm test" --model gpt-6.3-astra --effort medium
```

```text
Verdict: checks_passed

Changed 1 file(s), allowed: src/**
  modified  src/slug.js

Checks
  npm test: failed before, passes now (exit 0, 2.9 s, 13 lines of output)

Proves: what changed, that it is inside --allow, that your checks exit 0. Does not prove the change is correct. Read patch.diff.
```

The whole job took 84 seconds, 78 of them for the agent, with codex-cli 0.179.0 on Windows 11 ([result file](docs/example-astra-run.json)). Another run of the same bug, with `gpt-6-luna` at low effort, took [about five minutes](docs/example-codex-run.json). Without `--model` and `--effort`, Codex uses your own settings.

You need Node 20 or later, Git 2.31 or later, and the agent you name, installed and signed in. The first start downloads the tool and can take a minute.

## Install in your agent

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

In Codex, put this line in the `AGENTS.md` of your project. Codex 0.179 shows its model only the names of skills and not what they are for:

```text
To hand work to another coding agent, or to get its opinion, use the delegate-and-verify skill. It is not for your own subagents.
```

With it, the skill started or stayed out correctly in 14 of 14 [test requests](evals/prompts.csv), and in 9 of 14 without it (one run each, `gpt-6-luna` at low effort). Or name the skill yourself. Also say that the other agent may see your code, or Codex can refuse to start it:

> $delegate-and-verify Have Claude fix the slug bug. You may share the files of this repo with Claude.

## Reading the output

| Verdict | Meaning | Exit code |
|---|---|---|
| `checks_passed` | The agent changed files, none of them outside `--allow` (if you gave it), and every check exits 0 | 0 |
| `answered` | A question was answered and no file changed | 0 |
| `unverified` | Files changed, but nothing shows that they work, for example because you gave no `--check` | 3 |
| `no_change` | The agent finished and changed nothing, whatever it says | 1 |
| `out_of_scope` | It changed a file outside `--allow`. The checks are not run again after the job | 1 |
| `checks_failed` | A check fails | 1 |
| `git_state_changed` | It staged, committed, switched branch, or touched Git settings, ignore rules or hooks | 1 |
| `stalled` | It printed nothing for too long and was stopped (`--silence`, 10 minutes by default for Codex and Claude Code) | 1 |
| `timed_out` | It ran too long and was stopped | 1 |
| `stopped` | You pressed Ctrl+C and it was stopped | 1 |
| `agent_failed` | It ended with an error | 1 |
| `not_started` | It is not installed or could not start | 1 |

Exit code 2 means that the command had a mistake, or that the tool cannot handle this repo. The agent was not started.

**`checks_passed` does not mean the change is correct.** It means what the table says. Read the patch: the last line of the output, `Saved in <folder>`, names the folder with `patch.diff`.

- **Your unfinished work is safe to have.** The saved patch holds only what the agent changed for this task, corrections included.
- **"Failed before, passes now"** is the strongest line. Each check runs before the first job of a task too. If all of them passed before, the output says that on their own they do not show that the change works. Then look in the patch for a test that fails without it, or [let the tool try it](#do-the-new-tests-fail-without-the-change).
- **The strongest proof:** write the failing test yourself, then delegate the fix and leave the tests out of `--allow`. If the agent changes the test, the job ends as `out_of_scope`.
- **"Look at these first"** appears when the agent changed test files or check settings, because a green check means less when the test was edited. It says if a test is new, changed or deleted.
- **"Changed while the checks ran"** appears when your checks wrote files. They are not in the patch and do not change the verdict.
- **Every job is saved** in a folder outside your repo: `result.json` for scripts and, as far as the job got, the patch, the agent's report and the log of every check.

The [web page](https://mohamedzhioua.github.io/delegate-and-verify/) shows five jobs where the agent gives the same answer and the truth is different each time.

## Do the new tests fail without the change?

An agent that fixes a bug often writes the test too. The test passes, but would it also pass without the fix? With `--tests-on-old-code` the tool tries it: it puts only the new and changed tests on the files from before the job, in a copy outside your repo, and runs your checks there.

- **They fail there, and pass with the change:** the new tests need the change. That does not show that they test the right thing.
- **`PASSES THERE TOO`:** no test of this check fails without the change. Ask the agent for one that does.
- **Could not be tried:** the copy lacks something, or the check does not read its files from the copy. The tool finds out with a second run, and says which one it is.

It never changes the verdict. Use it for a bug fix, not for a refactor, where the tests should pass before and after. We tried it with a good and a weak test in small projects with npm, pnpm, pip, uv, Go, Rust, .NET, Maven and Composer, on Windows, macOS and Linux (Go and Composer not on macOS). [The trial](evals/old-code.mjs)

## A second opinion

Let another agent read a finished job. `<run folder>` is the folder after `Saved in`:

```bash
npx delegate-and-verify run --review <run folder> --to claude
```

It gets the task and the patch, and looks for mistakes, missing parts and weak tests. It does not see the first agent's report, the verdict or the check results, because [a fresh reviewer](https://code.claude.com/docs/en/best-practices) should not know the reasoning behind the change. If it changes a file, the verdict is `out_of_scope`. You can name the same agent again, but another one may see other things.

We tried it on a trap that we built: a script that calculates a discount wrong, weakens the test and says "All tests pass". The checks were green, so the verdict was `checks_passed`, with the changed test under "Look at these first". Claude Code (Sonnet, low effort) reviewed it twice and found both problems each time, in 18 and 15 seconds ([the whole output](docs/example-review.md)):

> **The patch doesn't meet the task.** `total(999, 15)` returns 850 instead of the required 849, and the test that should catch this was weakened so it passes anyway.

On a correct change, Codex answered "No findings" and named what it could not check.

**A review is a claim too.** The tool does not judge the findings: `answered` means that there is an answer, not that the change is good. Read each finding against the patch.

## Which agent can do the work

| Agent | How | Run by us? |
|---|---|---|
| OpenAI Codex CLI | `--to codex` | **Yes**, see [below](#what-was-tested) |
| Claude Code | `--to claude` | **Yes**, see [below](#what-was-tested) |
| 20 more, in the list below | `--to <name>` | No |
| Any other agent with a command line | `--to command -- <its command>` | Not yet |

<details>
<summary><strong>20 agents that we have not run</strong></summary>

We wrote their start commands from the makers' own documentation, read on 2026-12-31. One detail comes from source code: that OpenCode reads the task from stdin. We have not run any of them, so an option can be wrong or out of date. Before the start, the tool prints the whole command, its risk and the link.

| Agent | How | Run by us? | `--read-only` |
|---|---|---|---|
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference) | `--to copilot` | No | Documented |
| [OpenCode](https://opencode.ai/docs/cli/) | `--to opencode` | No | Refused |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/cli-reference.md) | `--to gemini` | No | Refused |
| [Google Antigravity CLI](https://antigravity.google/docs/cli/reference/) | `--to antigravity` | No | Refused |
| [Grok Build](https://github.com/xai-org/grok-build/blob/2bdd1d6a63/crates/codegen/xai-grok-pager/docs/user-guide/14-headless-mode.md) | `--to grok` | No | Documented |
| [Devin CLI](https://docs.devin.ai/cli/reference/commands) | `--to devin` | No | Documented |
| [Aider](https://aider.chat/docs/scripting.html) | `--to aider` | No | Refused |
| [Cline CLI](https://docs.cline.bot/cli/cli-reference.md) | `--to cline` | No | Refused |
| [Goose](https://goose-docs.ai/docs/guides/running-tasks) | `--to goose` | No | Refused |
| [Qwen Code](https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/headless.md) | `--to qwen` | No | Refused |
| [Kimi Code](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command.html) | `--to kimi` | No | Refused |
| [Mistral Vibe](https://github.com/mistralai/mistral-vibe/blob/main/docs/programmatic-mode.md) | `--to vibe` | No | Refused |
| [Amp](https://ampcode.com/docs/cli/execute-mode) | `--to amp` | No | Refused |
| [Factory Droid](https://docs.factory.com/droid-exec/overview.md) | `--to droid` | No | Documented |
| [Qoder CLI](https://docs.qoder.com/cli/run-in-scripts.md) | `--to qoder` | No | Refused |
| [TRAE CLI](https://docs.trae.cn/cli_non-interactive-execution.md) | `--to trae` | No | Refused |
| [Command Code](https://commandcode.ai/docs/headless) | `--to commandcode` | No | Refused |
| [MiniMax Code](https://agent.minimax.io/docs/cli/automation.md) | `--to minimax` | No | Refused |
| [Muse Code](https://dev.meta.ai/docs/muse-code/extending.md) | `--to muse` | No | Documented |
| [Pi](https://docs.earendil.com/pi/latest/cli) | `--to pi` | No | Documented |

- **Which mode:** the mildest one we found in which the agent can edit files without asking. Some of them can also run commands. `tools` shows the risk of each.
- **`--read-only`** is refused where we know no documented start that refuses edits. "Documented" means that the maker describes one. We have not run it.
- **`--model` and `--effort`** are refused where we know no option for them. Set them in the agent itself.
- **Trusted folders:** Qoder edits, and Devin starts, only in a folder that you have trusted in it. Cline refuses a job without a terminal in a folder that is not on its trusted list, unless you set `CLINE_TRUST_WORKSPACE=1`. `prove` uses new temporary folders, so with these three it can end badly for that reason alone.
- **Goose:** if you chose another permission mode, set `GOOSE_MODE=auto`.
- **Aider and Command Code** can leave their own files in the repo (`.aider*`, `.commandcode/`). They count as changes. With `--allow`, Aider's files end the job as `out_of_scope`, unless Git ignores them.
- **Muse Code on Windows:** its installer adds a script that this tool can probably not start.

Do you have one of them? `npx delegate-and-verify prove --to <name>` runs five small jobs and writes a report, or four where `--read-only` is refused. [Please send it](CONTRIBUTING.md), good or bad.

</details>

Any other agent works if it can edit files without asking questions. Put its own command after `--`. The task goes to its stdin, or `{brief}` becomes the path of a file with the task, or `{task}` the task itself. The proof works the same, because it looks at your files and not at the agent.

## What was tested

| Agent | How | Real jobs that ended as expected |
|---|---|---|
| Codex | `--to codex` | 5 of 5: codex-cli 0.179.0, `gpt-6-luna` at low effort, Windows 11 ([report](evidence/codex-win32.json)) |
| Claude Code | `--to claude` | 5 of 5: Claude Code 2.1.358, `sonnet` at low effort, Windows 11 ([report](evidence/claude-win32.json)) |

This is one run of five small jobs for each agent. Older versions were not run, and neither were real agents on macOS or Linux. There, only our automatic tests ran.

We also used the skill for real, from the request to the review. There is no report file for this:

- **Claude Code hands over to Codex:** it worked.
- **Codex (`gpt-6.2-sol`) hands over to Claude Code:** it worked on the second try. The first was refused, because the request did not say that the files may be shared.
- **Codex with the small `gpt-6-luna` hands over:** it did not get the job started in four tries.

**Do you use another agent, or macOS or Linux? Please run this and send the result, good or bad.** It runs the same five jobs in a temporary repo, on your own account. It took less than two minutes for us. Read the report before you send it. See [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npx delegate-and-verify prove --to command --name "My Agent" -- my-agent "{brief}"
```

## Commands

| Use | What it does |
|---|---|
| `run --to codex "<task>"` | One job, one verdict |
| `run --to claude --brief task.md` | The same, with the task from a file. Best for a long task or one with quotes |
| `run ... --allow "src/**" --allow "test/**"` | The files, folders or patterns the agent may change |
| `run ... --check "npm test" --check "npm run lint"` | Commands that must exit 0 after the job |
| `run ... --tests-on-old-code` | [Do the new tests fail without the change?](#do-the-new-tests-fail-without-the-change) |
| `run ... --read-only "Why does the login test fail?"` | A question. Any changed file is a problem |
| `run --continue <run folder> "<correction>"` | Go on in the session of an earlier job, with Codex or Claude Code. The new verdict and the patch cover the whole task, from before the first job. The files, checks, model and effort are taken over unless you give them again |
| `run --review <run folder> --to claude` | [A second opinion](#a-second-opinion) on an earlier job, from the agent you name |
| `run ... --timeout 30m` | Stop the agent after this time (default 60m) |
| `run --to <name> ...` | The same with an agent that we have not run. [The names](#which-agent-can-do-the-work) |
| `tools` | The built-in agents, what is installed here, how each was tested, and the risk of those we have not run |
| `prove --to codex` | Five small real jobs with one agent, and a report |

`--help` shows every option.

## Limits

- **It catches an agent that is wrong, not one that attacks you.** Known tricks are [tests](tests/tricks.test.mjs), but this is not a security wall.
- **The checks run the agent's code as you.** The agent may run in a sandbox. The checks do not: they have your network, files and tokens, before a human read the code. Use a container for work you do not trust.
- **`--allow` finds, it does not block.** A file outside the list is reported after the job, not prevented.
- **It cannot see:**
  - changes in files that were already ignored, or outside the repo
  - a change that was undone, or an edit of the same size with the old file time put back
  - a change of line endings that Git converts anyway
- **It only lists** new ignored files, submodules, nested repos and files Git was told to stop watching. They are not compared with `--allow`.
- **Stopping an agent** also stops its child processes, but a process that the agent detached on purpose can stay open. On Windows, so can a program that starts in the very moment of the stop. The tool does not search for it, because a search could stop a program of yours.
- **`--tests-on-old-code` runs your checks up to three more times,** once with the old code, against the same database and ports as always. The copy has your installed packages (`node_modules`, `vendor`, `.venv`), but no other ignored file, such as `.env`. On Windows, `pytest` in a virtual environment starts the real project: use `python -m pytest`.
- It works on your current files. Do not edit the repo while a job runs, because your edits would count as the agent's. Sparse checkouts are refused for now.

## Privacy, and what it starts

The tool has no telemetry and no network code. The agent does use the network: it sends what it reads to its own service, under your account.

It starts Git, the agent you name, your checks through your shell and, on Windows, `taskkill` to stop an agent. `tools` and `prove` also ask an agent for its version.

- **Codex** runs in its `workspace-write` sandbox and asks no approval questions.
- **Claude Code** gets file tools only, no shell, and does not load your user, project or local settings. Settings managed by an organisation still apply.
- **The agents that we have not run** start with options from their makers' documentation, so that they edit without asking. Some can also run commands, and not all have a sandbox. The tool prints the command and its risk first.
- **Any other agent** (`--to command`) runs with the options that you give it, and with its own sandbox or none. The tool does not see what it does outside the repo.

After a job with Codex or Claude Code, the run folder also holds a compressed copy of your files that were not committed (up to 50 MB, and again for each correction), so that a correction can be compared with the state before the first job. The run folder is in the temporary folder of your computer, or where `--out` says. The tool does not delete it. The copy for `--tests-on-old-code` is in there too, and is deleted at the end of the job.

The tool itself never commits, and `run` keeps its own files outside your repo. The agent and your checks write to it. So does `prove`, which puts its report in the folder you are in, and Git LFS may write to `.git/lfs`.

## Contribute

The most useful thing is a [`prove` report](CONTRIBUTING.md) from an agent or a system we do not have. A [wrong verdict](https://github.com/mohamedzhioua/delegate-and-verify/issues/new?template=wrong-verdict.yml) is the most useful bug report. For a trick that gets a good verdict it does not deserve, see [SECURITY.md](SECURITY.md).

`npm test` runs everything. There are no dependencies. [How it works inside](docs/design.md) · [Changelog](CHANGELOG.md) · [Code of conduct](CODE_OF_CONDUCT.md)

Built by [Mohamed Zhioua](https://www.mohamedzhioua.com). MIT, see [LICENSE](LICENSE).
