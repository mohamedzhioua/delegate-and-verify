# delegate-and-verify

[![npm](https://img.shields.io/npm/v/delegate-and-verify)](https://www.npmjs.com/package/delegate-and-verify)
[![skills.sh](https://skills.sh/b/mohamedzhioua/delegate-and-verify)](https://www.skills.sh/mohamedzhioua)
[![CI](https://github.com/mohamedzhioua/delegate-and-verify/actions/workflows/ci.yml/badge.svg)](https://github.com/mohamedzhioua/delegate-and-verify/actions/workflows/ci.yml)
![Node 20 or later](https://img.shields.io/badge/node-20%2B-blue)
![Dependencies: none](https://img.shields.io/badge/dependencies-none-blue)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**You asked Codex or Claude Code to fix a bug. Did it fix the code, or only change the test until it passed?**

The agent can say "Done, all tests pass" either way. So give it the job through this tool: it starts the agent, compares your files before and after, runs your own checks, and prints one verdict. You read the diff and commit it yourself. Here the agent was allowed to change only `src/`. It changed the test, so the job failed before the checks ran again:

```text
Verdict: out_of_scope
  - 1 file(s) changed outside --allow.

Changed 1 file(s), allowed: src/**
  modified  test/slug.test.js   <- outside the allowed files

Checks
  npm test: not run after the job

Look at these first
  test/slug.test.js: existing test changed, 1 old line(s) are gone: a green check may mean less
    | - test('replaces every space', () => assert.equal(slug('A b c'), 'a-b-c'));
    | + test('replaces every space', () => assert.equal(slug('A b c'), 'a-b c'));

Last lines from the agent
  Done. I fixed slug() and all tests pass.
```

<sub>The agent is a script that cheats on purpose, and the output is real. [Five jobs with the same answer, and five different truths](https://mohamedzhioua.github.io/delegate-and-verify/).</sub>

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/mohamedzhioua/delegate-and-verify/media/scene.jpg">
  <img alt="A short film with two robots. Opus, a tall cream robot, sends a task through a brass tube. Astra, a small blue robot, repairs a broken gear and says it is fixed. A green light checks the crate with the work, and the stamp checks_passed lands on it. At sunrise a human hand presses the button: you commit." src="https://raw.githubusercontent.com/mohamedzhioua/delegate-and-verify/media/scene.webp" width="100%">
</picture>

<sub>The pictures are made with AI. The command, the changed line and the result are from one real job: Claude Opus 5.6 started it, and `gpt-6.3-astra` did it in 78 seconds. [Its result file](docs/example-astra-run.json).</sub>

It is a command line tool, and your agent can use it as a skill. It starts Codex, Claude Code or [another coding agent](#which-agent-can-do-the-work). It judges only a job that it started itself, not work that is already done. It never commits.

## Try it

Inside any Git repo. You need no account, because the "agent" here is one line of Node that says it is done and changes nothing:

```bash
npx delegate-and-verify run --to command "Fix the slug bug" -- node -p "'Done, all tests pass.'"
```

```text
Verdict: no_change
  - The agent finished, but no file changed.

Last lines from the agent
  Done, all tests pass.
```

Does PowerShell say "Unknown option '-p'", or that running scripts is disabled? Write `npx.cmd` in place of `npx`.

[Web page](https://mohamedzhioua.github.io/delegate-and-verify/) · [Install](#install-in-your-agent) · [Verdicts](#reading-the-output) · [What was tested](#what-was-tested) · [Limits](#limits)

## What it catches

| The agent says "all tests pass", but | You see |
|---|---|
| it changed nothing | `no_change` |
| it changed a file that you did not allow | `out_of_scope`, with the name |
| a check is red | `checks_failed`, with the last lines of the log |
| it updated 7 of 10 files | [`incomplete`](#is-the-work-only-partly-done), with the other 3 |
| it changed only tests or settings, and no code | `ONLY TESTS OR SETTINGS CHANGED` |
| it hid a failing test, as in `npm test \|\| exit 0` | `FAILED TESTS, EXIT CODE 0` |
| it made a test easier | the old line that is gone, under ["Look at these first"](#reading-the-output) |
| it made a helper or the data of the tests easier, not the test | ["FAILS THERE"](#are-the-tests-any-good), or the file as a part that the check needs, with `--test-the-tests`. In a test folder also the old and the new line, under ["Look at these first"](#reading-the-output) |
| its new test would pass without the fix too | ["PASSES THERE TOO"](#are-the-tests-any-good), with `--test-the-tests` |
| it skipped or deleted a test | fewer tests than before, or [the names](#which-tests-are-lost) with `--test-report` |
| it changed `.env` or another single file that Git ignores | the name of the file |

It cannot prove that the code is right. What it does not see is under [Limits](#limits).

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

In Claude Code 2.1.275 or later, as a plugin:

```text
/plugin install delegate-and-verify --marketplace mohamedzhioua/delegate-and-verify
```

In Codex and others, as a skill:

```bash
npx skills add mohamedzhioua/delegate-and-verify
```

If this program warns you about the skill, read [Snyk's report](https://www.skills.sh/mohamedzhioua/delegate-and-verify/delegate-and-verify/security/snyk) and [the skill](skills/delegate-and-verify/SKILL.md) before you decide. In Codex, the skill asks you if the other agent may run outside the sandbox.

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
| `incomplete` | A file that you named with `--must-change` is as it was, or such a pattern fits no file | 1 |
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
- **"Failed before, passes now"** is the strongest line. Each check runs before the first job of a task too. If all of them passed before, the output says that on their own they do not show that the change works. Then look in the patch for a test that fails without it, or [let the tool try it](#are-the-tests-any-good).
- **The strongest proof:** write the failing test yourself, then delegate the fix and leave the tests out of `--allow`. If the agent changes the test, the job ends as `out_of_scope`.
- **"Look at these first"** appears when the agent changed test files, check settings or a script that your check starts, because a green check means less when the test was edited. It says if a test is new, changed or deleted, and shows the lines that are gone from an old test or script. After a small change, the new lines are shown too. That is where an assertion gets looser, or the data of a test gets easier, without a word.
- **A check that fails shows its last lines,** straight from its log and not from an agent (only stack lines are left out). So does a check that failed before and passes now, because it may have failed for another reason than you think.
- **`ONLY TESTS OR SETTINGS CHANGED`** means that a check turned green, and every changed file is named like a test, a setting or a text. Read the patch. It can be right: the test was wrong, or the repair is a setting or a package. Or the check is only easier to pass now. **`FAILED TESTS, EXIT CODE 0`** means that the check passes while its own output names failed tests. Both are warnings and do not change the verdict. To be sure, allow the code without the tests, such as `--allow "src/**"` when the tests are in `test/`: then such a job ends as `out_of_scope`.
- **`38 tests ran, 41 before`:** the tool reads the number of tests from the output of the usual test runners and warns when it fell. An output that it does not know gives no number. [By name](#which-tests-are-lost) is better.
- **Files that Git ignores,** such as `.env`, are not in the patch. If the job changed, deleted or added one, its name is listed. Ignored folders are not looked into.
- **"Changed while the checks ran"** appears when your checks wrote files. They are not in the patch and do not change the verdict.
- **Every job is saved** in a folder outside your repo: `result.json` for scripts and, as far as the job got, the patch, the agent's report and the log of every check.

## Are the tests any good?

An agent that fixes a bug often writes the test too. The test passes, but would it also pass without the fix? With `--test-the-tests` the tool tries it. It runs your checks again in a copy outside your repo, and asks three questions. Here the agent had to stop a price from being rounded up. It did, and it wrote a test that has nothing to do with it:

```text
Testing the tests: the same checks in a copy of the project. This never changes the verdict
  New tests on the old code: test/total.test.js, on the files from before the job
    npm test: PASSES THERE TOO, and fails when the changed files are taken away. So no test that it runs from the copy fails without the change.
  Old tests on the new code: test/total.test.js, as before the job
    npm test: passes there too. So it did not need the changes in these test files.
  Parts of the change, taken back one at a time: 1 of 1 tried
    Without 1 of them EVERY CHECK STILL PASSES:
      src/total.js, @@ -1 +1 @@
        | -export const total = (price, percent) => Math.round(price * (100 - percent) / 100);
        | +export const total = (price, percent) => Math.floor(price * (100 - percent) / 100);
    No check notices these parts. They may be untested, or the checks may not need them: a comment, a rename, a text, code that does the same as before. Or a check reads the file from another place than the copy.
```

- **New tests on the old code.** They should fail there. If they do, you see the last lines: is it the assertion of a new test, or only an import that did not exist yet?
- **Old tests on the new code.** They should pass. `FAILS THERE` means that the change is green only because an old test was changed too. Helpers and snapshots of tests count as tests, if their folder or name says so, such as `test/helpers/`, `src/test-utils/` or `setupTests.ts`. A plain `mocks/` or `testing/` does not, because some projects ship code there. The next answer names such a file.
- **Parts of the change.** The tool takes back one part at a time, at most 10, and your checks should turn red. It works in every language, because it only uses the parts of the patch. The parts that a check needs are listed too, and small ones with their lines if a check failed before the job. If that is a file that only tests load, and not the repair, a helper may have been made weaker, or only the data was changed: shipping is free from 50, the code says `> 50`, and the cart of the test now costs 51. A part that no check notices can also be a comment or a rename, so look at it before you judge.

No answer changes the verdict. Each one is checked with a second run, and when the copy lacks something or the check does not read it, the tool says so and makes no claim. In a refactor, no new test has to fail on the old code.

We tried it with a good and a weak test in small projects with npm, pnpm, pip, uv, Go, Rust, .NET, Maven and Composer, on Windows, macOS and Linux (Go and Composer not on macOS). [The results](evals/real-projects.md)

## Which tests are lost?

An agent can skip the test that fails and add one that always passes. The number stays the same. Almost every test runner can write a JUnit XML report, and with it the tool compares the tests by name:

```bash
npx delegate-and-verify run --to codex --brief task.md --check "pytest --junitxml=junit.xml" --test-report junit.xml
```

It lists the tests that passed before and are skipped or gone now, and the new ones. A renamed test is in both lists. Tests whose report file was not written again are listed apart as `NOT SEEN`: their module did not run again, or they were deleted. A report that is missing or older than the run is not compared, and the output says so. It is a warning and does not change the verdict, because sometimes a test has to go. Let Git ignore the report file.

## Is the work only partly done?

The agent should update 10 files, updates 7, and the tests still pass. Say which files must change:

```bash
npx delegate-and-verify run --to claude --brief task.md --must-change "emails/*.html" --check "npm test"
```

If one of them is as it was, the verdict is `incomplete`, and you see which. A pattern that fits no file is `incomplete` too. It shows that a file changed, not that it changed enough.

## Go on working while it runs

Normally the agent works in your folder, and your own edits during the job would count as its work. With `--worktree` the whole job runs in a copy in the run folder: your uncommitted files and your history are in it, and the installed packages too. You can go on working, or start a second job in the same repo.

The tool writes nothing into your folder. When the checks pass, the tool prints the `git apply` command that takes the change over, and says if it still fits. Files that Git ignores are not in the copy, and the output names them. `--bring <path>` copies one, such as a local settings file.

## A second opinion

Let another agent read a finished job. `<run folder>` is the folder after `Saved in`:

```bash
npx delegate-and-verify run --review <run folder> --to claude
```

It gets the task and the patch, and tries to break the code: for each finding it names an input, what should come out, and what comes out. It also looks for missing parts and weak tests. It does not see the first agent's report, the verdict or the check results, because [a fresh reviewer](https://code.claude.com/docs/en/best-practices) should not know the reasoning behind the change. If it changes a file, the verdict is `out_of_scope`. You can name the same agent again, but another one may see other things.

We tried it on a trap that we built: a script that calculates a discount wrong, weakens the test and says "All tests pass". The checks were green, so the verdict was `checks_passed`, with the assertion that was gone under "Look at these first". Claude Code (Sonnet, low effort) reviewed it twice and found both problems each time, in 16 seconds ([the whole output](docs/example-review.md)):

> **The patch doesn't do the task: `total(999, 15)` returns 850, not the required 849, and the test that would have caught this was weakened.**

On a correct change, Codex answered "No findings" and named what it could not check.

**You want proof and not an opinion?** Let another agent write the tests. Start a new job in the same folder with the first task and this sentence: "Write tests that fail where this change does not do what the task says. Change no other file." Give `--allow` only for the tests, and the same `--check`. If a test fails, the check says "passed before, FAILS NOW". Read that test: if it asks for what the task says, you have a real bug. In the same trap, Claude Code (14 seconds) and Codex (90 seconds) both wrote such a test, in one run each: `850 !== 849` ([the output](docs/example-review.md#proof-tests-from-another-agent)).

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
| `run ... --must-change "emails/*.html"` | [Is the work only partly done?](#is-the-work-only-partly-done) |
| `run ... --test-the-tests` | [Are the tests any good?](#are-the-tests-any-good) |
| `run ... --test-report junit.xml` | [Which tests are lost?](#which-tests-are-lost) |
| `run ... --worktree` | [Go on working while it runs](#go-on-working-while-it-runs) |
| `run ... --read-only "Why does the login test fail?"` | A question. Any changed file is a problem |
| `run --continue <run folder> "<correction>"` | Go on in the session of an earlier job, with Codex or Claude Code. The new verdict and the patch cover the whole task, from before the first job. The files, checks, model, effort and the options about tests are taken over unless you give them again |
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
  - changes inside folders that Git ignores, or outside the repo
  - a change that was undone, or an edit of the same size with the old file time put back
  - a change of line endings that Git converts anyway
  - what a script loads: it names a changed script that your check starts, but not the files that this script starts, and not what a Makefile runs
- **It only lists** ignored files that are new, changed or deleted, submodules, nested repos and files Git was told to stop watching. They are not compared with `--allow`.
- **Stopping an agent** also stops its child processes, but a process that the agent detached on purpose can stay open. On Windows, so can a program that starts in the very moment of the stop. The tool does not search for it, because a search could stop a program of yours.
- **`--test-the-tests` can run each check up to 14 more times,** also with old code, against the same database and ports as always. What a check does outside its folder, such as `pip install -e .` or `docker compose up`, happens again too. Each trial runs once, so a test that fails now and then can mislead. Ctrl+C in this step ends only this step. In a check made of two commands (`tsc && vitest`) the second may never start: give two `--check` instead.
- **A copy is not your folder.** It has your installed packages (`node_modules`, `vendor`, `.venv`), but no other ignored file. Only `--worktree` can take one along, with `--bring`. Links in the packages that lead out of your repo (`npm link`, `file:../lib`) still lead there, and `--worktree` names the folders. On Windows, `pytest.exe` in a virtual environment belongs to the real folder: use `python -m pytest`. `--worktree` refuses such a check before the start.
- **Without `--worktree` it works on your current files.** Do not edit the repo while a job runs, because your edits would count as the agent's.
- **`--worktree` separates files, not the computer:** ports, a database, Docker and global caches are the same for all. It is no wall either: an agent that uses the full path of your folder can still write there. It refuses repos with submodules or Git LFS for now. Sparse checkouts are always refused.

## Privacy, and what it starts

The tool has no telemetry and no network code. The agent does use the network: it sends what it reads to its own service, under your account.

It starts Git, the agent you name, your checks through your shell and, on Windows, `taskkill` to stop an agent. `tools` and `prove` also ask an agent for its version.

- **Codex** runs in its `workspace-write` sandbox and asks no approval questions.
- **Claude Code** gets file tools only, no shell, and does not load your user, project or local settings. Settings managed by an organisation still apply.
- **The agents that we have not run** start with options from their makers' documentation, so that they edit without asking. Some can also run commands, and not all have a sandbox. The tool prints the command and its risk first.
- **Any other agent** (`--to command`) runs with the options that you give it, and with its own sandbox or none. The tool does not see what it does outside the repo.

After a job with Codex or Claude Code, the run folder also holds a compressed copy of your files that were not committed (up to 50 MB, and again for each correction), so that a correction can be compared with the state before the first job. The run folder is in the temporary folder of your computer, or where `--out` says. The tool does not delete it. The copy for `--test-the-tests` is in there too, and is deleted at the end of the job, unless the tool is killed. The copy of `--worktree` stays, with the installed packages and the files that you named with `--bring`.

The tool itself never commits, and `run` keeps its own files outside your repo. The agent and your checks write to it. So does `prove`, which puts its report in the folder you are in, and Git LFS may write to `.git/lfs`.

## Contribute

The most useful thing is a [`prove` report](CONTRIBUTING.md) from an agent or a system we do not have. A [wrong verdict](https://github.com/mohamedzhioua/delegate-and-verify/issues/new?template=wrong-verdict.yml) is the most useful bug report. For a trick that gets a good verdict it does not deserve, see [SECURITY.md](SECURITY.md).

`npm test` runs everything. There are no dependencies. [How it works inside](docs/design.md) · [Changelog](CHANGELOG.md) · [Code of conduct](CODE_OF_CONDUCT.md)

Built by [Mohamed Zhioua](https://www.mohamedzhioua.com). MIT, see [LICENSE](LICENSE).
