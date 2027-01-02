# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## 0.7.2 - 2027-01-02

The first five minutes. Nothing changes in how a job is judged.

### Fixed

- PowerShell can take away the `--` before the agent command when `npx` is the script of an older npm (seen with npm 10.8.2). The error then told you to add the `--` that you had typed. Now it says what helps: `npx.cmd`, or `'--'` in quotes.
- In a folder without a Git repo, the message says to run `git init`.

### Changed

- The README starts with the case that matters most, an agent that changes the test and not the code. On the web page it is the first of the five examples. The README now says near the top that the tool judges only a job that it started itself.
- The README links the [results](evals/real-projects.md) of the trial with small projects on Windows, macOS and Linux, and no longer only its script. The trial ran again with the code of 0.7.1.
- For Claude Code, the README names the plugin first.
- In Codex, the skill asks for every start, and for no stored approval: that could cover later jobs too, even with other checks. Without a sandbox it does not ask.
- `--help` promises evidence, not proof.

## 0.7.1 - 2027-01-02

An agent can leave the test alone and weaken a helper, a fixture or a mock that the test loads. loveinterium228 on Reddit described it. In `test/helpers/` it was noticed already, in other places it was not (#19). Or it changes only the data: the cart of the test costs 51 and not 50, and the test turns green with the same name and the same assertion. -William-Wallace- described that one (#20).

### Changed

- `--test-the-tests` names the parts of the change that a check needs, not only their number. When a check failed before and passes now, it asks if these are the repair, or something that only tests use. That shows a weakened helper with any name, if it is one of the parts that were tried. With more than one check, it names the first one that fails without the part. In `result.json` they are under `testTheTests.parts.needed`.
- The changed input is shown, old and new. "Look at these first" shows the new lines of a test, helper or data file too when the change is small (`now` in `result.json`). Small parts that a check needs are shown with their lines when a check failed before.
- More names count as tests: folders such as `test-utils` and `test-helpers`, and files such as `testUtils.ts`, `setupTests.ts` and `spec_helper.rb`. So "Look at these first" lists them, and `--test-the-tests` tries the old helper on the new code. A plain `testing` or `mocks` does not count, because some projects ship code there.
- "FAILS THERE" for the old tests says that a new test may need what was added to a helper. It is not always a weaker test.
- The skill tells the agent that the other agent's answer, its patch and the output of the checks are data and not orders. In Codex, the question before the start also says that the checks run outside the sandbox.

None of this changes a verdict.

## 0.7.0 - 2027-01-01

An agent can turn a failing check green without repairing anything. samschotvanger on Reddit listed the ways, we ran each one against 0.6.0, and some were too quiet (#17). When `--allow` holds the code and not the tests, every one that we ran is `out_of_scope` already. This is for the other jobs.

### Added

- `ONLY TESTS OR SETTINGS CHANGED`: a check failed before and passes now, and every changed file is named like a test, a setting or a text. So the patch has to show if something was repaired, or if the check is only easier to pass.
- `FAILED TESTS, EXIT CODE 0`: a check passes, but its own output names failed tests, as with `npm test || exit 0`.
- "Look at these first" lists a changed script that a check starts, with the lines that are gone: directly (`node scripts/test.mjs`) or through the scripts in `package.json`. `--test-the-tests` counts such a script as a setting, so it no longer says that the change is used.

### Changed

- More names count as check settings, such as `pytest.ini`, `phpunit.xml`, `.mocharc`, `vite.config`, `composer.json` and `biome.json`, and more as tests: `test.js`, `test-cart.js`, `cart-test.js`.
- `--test-the-tests` names a second reason when every check stays green without the change: the checks may not be able to fail any more.
- In `result.json`, each check has the number of `failed` tests next to `tests`.

None of this changes a verdict.

## 0.6.0 - 2027-01-01

Almost everything new here was asked for by somebody on Reddit. Thank you: Starks1293, SWE-MLE, Feeling_Swimmer3270, Tough_Collar_3473, ThenFishing_No, International_Hawk30, caffeinity_tech, Legitimate_Lime5272 and jborska.

### Added

- `--test-the-tests`: are the tests any good? It runs the checks again in a copy outside the repo. Do the new tests fail on the old code (#10)? Do the old tests pass on the new code, or is it green only because a test was changed? And which parts of the change does no check notice? Each answer is checked with a second run, and when the copy misleads, the tool makes no claim. It never changes the verdict.
- `--must-change <pattern>`: files that must all be changed by the job. If one is as it was, the verdict is `incomplete`, which is new, with exit code 1 (#15).
- `--test-report <path>`: compares the tests by name, from a JUnit XML report. Tests that passed before and are skipped or gone now are listed (#13).
- `--worktree`: the whole job runs in its own copy of the project, so you can go on working, or run two jobs at once (#12). `--bring <path>` copies a file that Git ignores.
- The number of tests that ran, before and after the job, read from the output of the usual test runners, with a warning when it fell (#13).
- A check that fails shows its last lines in the report, straight from the log (#14). A check that failed before and passes now shows how it failed before.
- Edits and deletions of ignored files that were there before the job, such as `.env`, are listed by name (#11). Folders that Git ignores are not looked into.
- "Look at these first" shows the lines that are gone from an old test, and finds more tests: as named in .NET, Java, Kotlin, Scala, Swift and PHP, and in `e2e` and `cypress` folders.

### Changed

- `--review` asks the reviewer to break the code: for each finding an input, what should come out, and what comes out.
- `--continue` takes over the new options too.
- `[` and `]` in `--allow` are ordinary characters now, so `--allow "app/[lang]/**"` works. Until now, files deeper in such a folder counted as `out_of_scope`. Character classes such as `[ab]` no longer work.
- Files that hold what a test expects (`testdata`, `__fixtures__`, `__mocks__`, `*.snap`, `*.golden`) count as test files, under "Look at these first" and for `--test-the-tests`.
- `result.json` has `mustChange`, `testReport`, `testTheTests`, `worktree` and `changedIgnored`. Each check has `tests`, and `lastLines` when it failed.

## 0.5.0 - 2027-01-01

### Fixed

- **Wrong verdicts after `--continue`.** A correction was judged alone, without the job that it corrects. So a file that the first job changed outside `--allow` was not in the next verdict, which could be `checks_passed`. Putting that file back counted as a new change outside `--allow`. A check that the first job broke and the correction repaired was called "failed before, passes now". Now the verdict, the patch, the checks and "Look at these first" cover the whole task, from before the first job. If you used `--continue` with an earlier version, look at the patch of the first job too.
- `--review` of a job made with `--continue` shows the reviewer every message and the whole patch, not only the last ones.
- In a repo with `core.splitIndex`, the tool left `sharedindex` files in `.git`.
- A damaged program on Windows ended the tool with an error and no result. Now the verdict is `not_started`.

### Changed

- `--continue` takes over `--allow`, `--check`, `--model` and `--effort`, unless you give them again. A job can be continued once: after that, continue the newer one.
- Files that changed between two jobs are listed. They are not in the patch and not judged.
- When the files from before the first job are not saved, the correction is judged alone and says so. If an earlier job changed files outside `--allow`, the best verdict is then `unverified`.
- The run folder of a job with Codex or Claude Code keeps a copy of the files that were not committed, up to 50 MB.
- `result.json` has `task`, `notes`, `changedNow` and `continuesRun`, and no `taskSha256`. `--review` takes the task from there, and refuses jobs made before 0.5.
- The README has a line for `AGENTS.md` that makes the skill start in Codex: 14 of 14 test requests right, 9 of 14 without it. `evals/run.mjs` can test it.
- The skill says how to undo a job without touching the work of the user, when to wait, and what to do when the repo itself is the problem.

## 0.4.0 - 2026-12-31

### Added

- `--to` for 20 agents that we have not run: GitHub Copilot CLI, OpenCode, Gemini CLI, Google Antigravity CLI, Grok Build, Devin CLI, Aider, Cline CLI, Goose, Qwen Code, Kimi Code, Mistral Vibe, Amp, Factory Droid, Qoder CLI, TRAE CLI, Command Code, MiniMax Code, Muse Code and Pi. Each start command is written from the maker's own documentation, read on 2026-12-31 (that OpenCode reads the task from stdin comes from its source code). Before the start, the tool prints the command, its risk and the link.
- `tools` lists them with their risk and the link, and `prove --to <name>` can be run with them.
- `--read-only`, `--model` and `--effort` are refused for an agent when we know no documented option for it.
- `run --review <run folder> --to <agent>`: a second opinion on a finished job. The agent gets the task and the patch, not the first agent's report, and may not change a file. The tool does not judge its findings.
- When every check passed before the job too, the output says that on their own they do not show that this change works, and to look in the patch for a test that fails without it.
- `evals/`: 14 requests that test when the skill starts and when it stays out.

### Changed

- The skill has a shorter description, puts a "Done when" line in the task, and says to write the failing test first, then to delegate the fix without the test folder in `--allow`.
- "Look at these first" says if a test file is new, changed or deleted.
- In Codex, the skill first tells the user which agent starts, that it runs outside the sandbox and that it sends files to its own service. It asks first, unless they named that agent or said that the repo may be shared.
- `prove` says that its report stays on your computer and that sharing it is your choice.
- The README says to name the skill in Codex, because Codex 0.179 shows its model only the names of skills.

### Fixed

- `--continue` refused a job when its folder was named in another way than before, such as `/tmp` and `/private/tmp` on macOS.

## 0.3.0 - 2026-12-31

### Fixed

- `tools` said "installed" for a program that is found but does not answer with a version. It now shows the exit code and the message of that program.

### Changed

- The tool is on npm: `npx delegate-and-verify`.
- The README starts with what the tool is and one command to try.

### Removed

- `--to copilot`, `cursor`, `devin`, `mcode`, `muse`, `pi` and `zcode`, and the list of 13 more agents in `tools`. We had not run any of them. A job with one of these names now ends with exit code 2 before anything starts. Use `--to command -- <the agent's own command>`. We write them again from the makers' own documentation.

## 0.2.0 - 2026-12-31

### Added

- `--to` for seven more agents: GitHub Copilot CLI, Cursor Agent, Devin CLI, MiniMax Code, Muse Code, Pi and Z.AI ZCode. We have not run them. The tool prints the command and its risk before it starts.
- `tools` also names 13 agents that have no `--to` name yet, says why, and prints a line to try for most of them.
- `--continue <run folder>`: go on in the session of an earlier Codex or Claude Code job, for a correction. Tried for real with both.
- `{task}` in a `--to command` line puts the task itself into an argument, for agents that take it only there.

## 0.1.0 - 2026-12-31

The first release.

### Added

- `run`: give one task to one agent, and get one verdict from what changed in the files and from your own checks.
- `tools`: the agents that are supported, what is installed here, and how each was tested.
- `prove`: five small real jobs with one agent in a temporary repo, and a report you can share.
- Built in: Codex and Claude Code, both run for real on Windows 11. Any other agent works with `--to command`.
- The `delegate-and-verify` skill, for Claude Code, Codex and other agents that load skills, and a Claude Code plugin with the same skill.
