# Design: delegate-and-verify

Status: built as described, 2027-01-01.

**Promise:** give a coding task to any coding agent and get back evidence, not a claim.

## What a user does

```bash
npx delegate-and-verify run --to codex --brief task.md \
  --allow "src/billing/**" --check "npm test" --timeout 30m
```

The tool starts the agent, waits, looks at what really changed, runs the checks itself and prints one verdict.
The same thing works from inside Claude Code or Codex through one Agent Skill.

## Commands

- `run`: one delegated job, one verdict.
- `tools`: which agents are supported, installed here, and how each was tested.
- `prove --to <tool>`: runs a fixed set of small real jobs in a temporary repo and writes a report a contributor can
  put in a pull request. We use the same command for our own live evidence.

## Which agents

- `--to codex` and `--to claude`: built-in adapters, run for real by us.
- `--to <name>` for 20 more: start commands from the makers' own documentation, which we have not run. They are data in one
  file, `adapters/documented.mjs`, with no code per agent. The answer is the text the agent prints and the end is its exit code.
  Each uses the mildest documented mode that can edit without a person. The agent needs no shell, because we run the checks.
  The tool prints the command, its risk and the link before the start. An option that we do not know is refused, not guessed.
- `--to command -- <any command>`: any other tool. The brief goes to stdin, or to a file whose path replaces
  `{brief}`. The proof works the same, because it looks at the files and not at the tool. This
  covers every agent, without claiming we tested it.

## The verdict

One verdict, plus a list of every problem found. Worst first. `checks_passed` is not called "verified" on purpose: the
tool knows that the checks exit 0, not that the change is correct.

| Verdict | Meaning | Exit code |
|---|---|---|
| `not_started` | The agent is missing or could not start | 1 |
| `stopped` | The user interrupted the job | 1 |
| `timed_out` / `stalled` | Over the time limit / no output for too long; the whole process tree was stopped | 1 |
| `agent_failed` | It ended with an error, without its final message, or without an answer to a question | 1 |
| `out_of_scope` | A changed file is outside `--allow`, or any file changed in a `--read-only` job | 1 |
| `git_state_changed` | It staged, committed, switched branch, or changed local refs, Git settings, ignore rules or hooks | 1 |
| `no_change` | An edit job ended and no file changed | 1 |
| `checks_failed` | A check exited with a code other than 0 | 1 |
| `unverified` | Files changed, but no `--check` was given, so nothing is proven | 3 |
| `checks_passed` | Files changed, all in scope, every check exited 0 | 0 |
| `answered` | A `--read-only` job ended with an answer and no file changed | 0 |

A usage error exits 2, and the agent is not started.

## How we know what changed

Two Git tree snapshots, one before and one after, compared with `git diff`.

- A snapshot is: copy `.git/index` to a temp file, `git add -A` into that copy, `git write-tree`. New objects go to a
  temp object folder (`GIT_OBJECT_DIRECTORY`, with the real one as an alternate), so the user's repo gets nothing.
- This handles files that were already modified before the run, new files, deletions, spaces and non-English names, and
  work the agent committed. It gives an exact patch of this run only.
- Scope is checked by Git itself, with `:(exclude,glob)` pathspecs. We write no pattern matcher.
- The index copy keeps the time of the original. A newer copy would hide an edit made in the same second.
- We also compare HEAD, the branch, local refs, the staged files, the Git settings, `.git/info` and the hooks.
  Remote-tracking refs are left out, because editors fetch in the background.
- This comparison comes before the second snapshot. A Git setting can name a program that `git add` starts, so if the
  settings changed, we stop there and do not compare the files.
- Git and `taskkill` are started by their full path. By name, Windows would start a `git.exe` that lies in the repo.
- After the checks we look once more, because they ran the agent's code. Changed files are listed; a changed Git state
  fails the job.
- Refused before anything starts: no repo, a sparse checkout, merge conflicts, a second job in the same working tree, or a
  repo that cannot be recorded in 2 minutes. If the second snapshot fails, the verdict is `unverified`.
- Named as "not inspected": submodules, nested repos, and files Git was told to stop watching.
- In a repo with Git LFS, Git's own filter may write to `.git/lfs`.
- Not seen, and said so in the README: changes inside ignored folders, files outside the repo, changes that were
  undone, a same-size edit with the old file time put back, and line endings that Git normalises. New ignored files are
  listed by name. Single ignored files that were there before the job, such as `.env`, are compared by a hash, or by size and time above 1 MB, and listed too.

## Checks

- Each `--check` runs before the agent (baseline) and after it. "Failed before, passes now" is the strongest proof;
  "passed before, fails now" is a regression. `--no-baseline` skips the first run.
- Checks run in the repo, through the shell, as the user, with their own time limit. They execute code the agent just
  wrote: this is the same risk as running the tests yourself, and the docs say so.
- The order is: checks, snapshot, agent, stop the process tree, snapshot, compare, checks. If anything went wrong before the
  second round of checks, they are not run.
- Changed test files, check settings (`package.json` scripts, CI files) and scripts that a check starts are listed under "Look at these first", because a
  green check means less when the check itself was edited. The line says if a test file is new, changed or deleted, and old lines that are gone from a test
  are shown. A line that only moved is not gone. With at most three old and three new lines, the new ones are shown as well: 50 that became 51 in the data of
  a test says nothing with only one half.
- A check that fails shows its last 20 lines from the log, without stack lines and codes for the terminal. A mark in front shows that the tool did not
  write them.

## Testing the tests

`--test-the-tests` asks what "passed before, passes now" leaves open. It runs last, when the verdict is settled and only if it is good, and changes neither
the verdict nor the exit code. Most of it came from users on Reddit.

- **New tests on the old code:** the tree from before the task, with the new, changed and deleted test files from after the job.
- **Old tests on the new code:** the tree from after the job, with every changed or deleted test file as before the task. What only tests load counts as a
  test by its folder or name. A plain `testing` or `mocks` does not: RxJS and
  Hono ship code in such folders, and a repair there would be called a weaker test. A helper with such a name is not put back here, but the next question
  names it as a part that a check needs, if it is one of the parts that were tried.
- **Parts of the change:** the tree from after the job without one block of the patch, or without one new file. At most 10, one of each file first, and no
  new one after 15 minutes. We do not flip operators or numbers: without a parser for each language, a flip in a comment or a string gives a false alarm,
  and many others only fail to compile. A part that is taken back is always code that the job really wrote.
- **Two control runs,** because the copy can mislead in both directions:
  - A check that fails counts only if it passes in a copy with the whole change. Otherwise the copy may lack something.
  - A check that passes counts only if it fails without the changed files. Otherwise it may read the real project. It must also have run as many tests as in
    the folder, when the number is known: a test can be skipped in the copy.
- "Passes" needs every check, because one that could not be tried may be the one with the tests. If the job also changed settings or packages, the old ones may
  not have started the new tests, so passing there says nothing.
- Git writes each tree from its objects into the run folder. No filter program is started. The same tree runs once.
- Installed packages (`node_modules`, `.venv`, `venv`, `vendor`) are copied when Git ignores them, and then move from one trial to the next. They are never
  linked: a check may write there. A link to a package of the same repo leads to the copy of that package, and so do the files in which Python writes the
  path of an install in place, and the paths in the environment.
- No single file is deleted in a copy, because a check could have put a link to the real project there.
- The words are careful: "no check notices this part", never "the test is bad". A part can be a comment.

## Tests by number and by name

- A check that failed and is green now, while only tests, settings and texts changed, gets a loud note and no other verdict: a test can be wrong, and a
  setting can hold the repair. The note speaks of names only. A script that the check starts does not count here, because `node src/cli.js --selftest` starts
  the product itself.
- Which files a check starts is read from the words of the check and from the scripts in `package.json`, before and after the job. Brackets, `cd`, options
  before the file and scripts of other packages leave a doubt, so nothing is said there. What a script loads is not followed, and a `package.json` over 1 MB or more than 200 scripts are not read to the end.
- A check with exit code 0 whose summary names failed tests gets a note, unless it was so before the job. The exit code decides the verdict: a number read
  from text can be wrong.
- The number of tests is read from the summary lines of the usual runners. Skipped tests do not count. An unknown output gives no number.
- `--test-report` reads JUnit XML. A test is found again by its class and name. Node calls every class "test", so there the names of its suites are used.
- Only files whose size or time changed during that round of checks are read: an old report would say that nothing was lost. A file that is cut off is not read.
- Tests from a file that was not written again are listed apart as not seen: a build tool skips modules in which nothing changed, but the file of a deleted
  test class stays behind too. The tool cannot tell the two apart, so it says so.
- The tool sets no option or variable to get a report. It would change what your check does, and a second runner in the same check would overwrite the file.
- It is a warning and not a verdict. Removing a test can be the task, and not every runner keeps its names the same.

## Work that is only partly done

`--must-change` takes the same patterns as `--allow`, and Git matches them. Every file that fits, before the task or after the job, must be in the changed files
of the whole task. Otherwise the verdict is `incomplete`. The checks still run, because "7 of 10, and the tests pass" is what a correction needs. It is never
taken from `--allow`, which names files that may change.

## A copy for the whole job

`--worktree` makes the copy before the first check, and then the job runs in it as if it were the repo.

- It is no `git worktree`, which writes into `.git` of the user. It is a new Git repo in the run folder that reads the objects of the user's repo
  (`objects/info/alternates`) and writes its own. Branches, tags and remote branches are copied as names. There is no remote, so nothing can be pushed.
- Only the settings that decide what a file looks like are taken over, such as `core.autocrlf`. Others could start a program.
- The files are a snapshot, so uncommitted and new files are there too. Staged files are there, but not staged.
- Ignored files stay behind, and the report names them. Copying `.env` without being asked would leave secrets in the temporary folder. `--bring` refuses
  `.git` and links.
- It is not a wall. An agent that writes to the full path of the user's folder still reaches it, so the report says where the job was started, and not that
  the folder is unchanged.
- A repo inside the repo that is not a submodule, such as a `git worktree` of the user, is empty in the copy and named in the report.
- Refused: submodules, and files with a Git filter such as LFS. In the copy they would be different files.
- Refused too: on Windows, a check that starts a program of a virtual environment, such as `.venv\Scripts\pytest.exe`. It holds the path of the user's folder
  and would test the files there, so it could be green for the wrong reason. `python -m pytest` stays in the copy.
- The tool never applies the change itself. When no check fails, it prints the command and tries `git apply --check`.
- The copy stays, because `--continue` and `--review` need it. Git objects that the user's repo throws away later (`git gc` after a rewritten history) are
  then missing there too.

## A second opinion

`run --review <run folder> --to <agent>` starts a read-only job that reviews a finished one, in the same folder of the repo.

- Why: a [fresh reviewer](https://code.claude.com/docs/en/best-practices) has not seen the reasoning behind the change, and at
  [Meesho](https://openai.com/business/customer-stories/meesho-code-review-codex) a separate agent checks each finding and leaves out what no code supports.
- The tool builds the task from `result.json` and `patch.diff`: the old task without the rules that the tool added, the patch as
  data, and four questions. The first one is to break the code: an input, what should come out, and what comes out.
- The reviewer is not shown the report, the last lines of the writer, the verdict or the check results.
- It is a job like any other, with its own run folder and verdict. `reviews` in its `result.json` names the first folder, where nothing is written.
- The tool does not read or grade the findings, start a correction or run the checks. So `answered` exits 0, also with findings.
- Refused before the start: a job without a patch, a patch over 200 KB, a job from another folder, and an agent that has no known read-only mode.
- The task comes from `result.json`, which is written after the writer ended. `brief.md` was there before it, so the writer could have changed it.
- For a job made with `--continue`, it gets every message and the patch of the whole task. If that job was judged alone, the task text says that the patch is only a part.

## A correction

`run --continue <run folder>` sends one more message to the same agent session. It is judged together with the jobs before it:

- The comparison starts at the files from before the first job. Until 0.4 it started at the files before the correction, and that gave wrong verdicts:
  a file that the first job changed outside `--allow` was gone from the next verdict, and putting it back counted as a new change.
- The result of a check before the task is taken from the first job too, or a check that the first job broke would count as "failed before, passes now".
- `--allow`, `--must-change`, `--check`, `--test-report`, `--test-the-tests`, `--model` and `--effort` are taken over and printed before the start. What is given again replaces the old. They are read from
  `result.json`, so a program that an agent left behind could change them there. On macOS and Linux a file of another user is refused.
- So the run folder keeps its Git objects, if the agent can be continued and they have at most 50 MB. A correction copies them into its own folder, so each
  run folder is complete without the others.
- Files that changed between two jobs, and not by the agent in its job, are put into the start of the task (a Git tree, nothing in the repo). They are
  listed, but they are not in the patch and not judged. The tool does not know who changed them. Files that an earlier job's checks changed have their own list.
  A file that the agent changed and that changed again between the jobs is in the patch, and is listed too.
- A job can be continued once, or the one in between would go unseen: the second try is refused and names the newer job. If that one left no result, or
  the agent changed a Git setting, nobody knows what it changed. Then everything since counts as the agent's, and a note says so.
- If the start cannot be read, the correction is judged alone, and a note says so. If it is known that an earlier job changed a file outside `--allow`, the
  best verdict is then `unverified`.
- A question in between changes nothing about the start, the files or the checks. After a question as the first job, the next job is the start.
- A changed Git state (a commit, a hook, a setting) in an earlier job is not judged again, only named: taking it back would be a change of the Git state too.

## Running the agent

- No shell. On Windows we read the npm `.cmd` shim to find the real `.js` or `.exe` and start that.
- The brief goes to stdin. The tool adds a short footer from its own flags: allowed files, checks that will be run,
  "do not commit". So the agent is told exactly what it will be judged on.
- Time limit (default 60 minutes) and silence limit (default 10 minutes; on only for Codex and Claude Code; paused while Codex runs a
  command). Stop means the whole tree:
  `taskkill /T /F` on Windows, the process group elsewhere.
- If the agent reported its last event but the process stays open for 30 seconds, we stop it and go on.
- Codex: `codex exec --json --sandbox workspace-write`, approvals off. Claude: `claude -p --restricted`, `acceptEdits`,
  and only the tools Read, Glob, Grep, Edit and Write. It gets no shell, because we run the checks, and no user hooks.
- A delegated agent that calls the tool again is refused (an environment marker).

## What is saved

A folder outside the repo: `brief.md`, `events.jsonl`, `stderr.txt`, `report.md` (the agent's own words), `patch.diff`,
one log per check, and `result.json` (schema `delegate-and-verify/1`), written last and in one step. For a job that can be continued also
`objects/`, and after a correction `continued.json`, which names the newer run folder. See [A correction](#a-correction).
The tool never commits. You, or your agent, review the patch and commit.

## Shape of the code

- Node 20 or later, no dependencies, MIT. One engine, one adapter file each for Codex and Claude Code, and one
  data file for the agents that we have not run.
- `npx skills add` copies only the skill folder, so the engine lives in `skills/delegate-and-verify/scripts/` and the
  npm package points to the same files. One copy.
- Tests use a fake agent that behaves badly on purpose: writes nothing, writes outside the scope, hangs, goes silent,
  commits, leaves a child process, edits a file that was already modified. CI on Windows, macOS and Linux.
- `prove` runs its five jobs side by side, each in its own repo. It leaves the question out for an agent that has no known read-only mode. Its report holds the name, version, model and effort of the agent, the system, the date, times and verdicts.

## Not built

`prove` with a job that looks for files written outside the repo, a queue for parallel runs, saved lanes.
