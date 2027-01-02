# The trial with small projects and real tools

Does `--test-the-tests` tell a good test from a weak one, in more than JavaScript? [`real-projects.mjs`](real-projects.mjs) makes a small project for each tool, with a bug that its tests do not see. A script, not a coding agent, repairs the bug twice:

- once with a **good** test. "As expected" means: the new test fails on the old code, and a check notices when the change is taken back.
- once with a **weak** test, in its own `--worktree`. "As expected" means: the new test passes on the old code too, and no check notices when the change is taken back.

31 of 31 runs ended as expected, on 2027-01-02, with the code of 0.7.1 and Node 24 on GitHub's machines. The seconds are about what `--test-the-tests` added, in the slower of the two jobs.

| Project | Windows | macOS | Linux |
|---|---|---|---|
| npm, TypeScript, Vitest | as expected, 16 s | as expected, 12 s | as expected, 13 s |
| npm, Jest | as expected, 31 s | as expected, 21 s | as expected, 6 s |
| pnpm workspace | as expected, 8 s | as expected, 7 s | as expected, 10 s |
| Python, pip, virtual environment | as expected, 14 s | as expected, 5 s | as expected, 13 s |
| Python, pip, editable install | as expected, 19 s | as expected, 7 s | as expected, 2 s |
| Python, uv | as expected, 40 s | as expected, 28 s | as expected, 23 s |
| Go | as expected, 15 s | not run, not installed | as expected, 1 s |
| Rust | as expected, 4 s | as expected, 2 s | as expected, 22 s |
| .NET | as expected, 15 s | as expected, 15 s | as expected, 11 s |
| Java, Maven | as expected, 13 s | as expected, 11 s | as expected, 7 s |
| PHP, Composer | as expected, 5 s | not run, not installed | as expected, 2 s |

The [log of this run](https://github.com/mohamedzhioua/delegate-and-verify/actions/runs/53298653438) is on GitHub, which deletes old logs after some time. Each project ran once on each system that had its tools. The projects are small, so this says nothing about a big project.

Try it: `node evals/real-projects.mjs`. It installs test programs in a temporary folder and skips what is not installed.
