# Security

## Report a problem

Please use [GitHub private vulnerability reporting](https://github.com/mohamedzhioua/delegate-and-verify/security/advisories/new), not a public issue. Do not paste a secret or private code.

These are the reports that matter most:

- A job gets a good verdict (`checks_passed` or `answered`) that it does not deserve.
- The tool starts a program that the agent planted in the repo.
- The tool writes to your repo, or a `prove` report holds a prompt, a path or account data.

## What this tool is, and is not

It catches an agent that is wrong. It is not a security wall against an agent that attacks you.

- `--allow` finds a change outside the list after the job. It does not prevent it.
- Your `--check` commands run the code the agent just wrote, as you, with your network, files and tokens. Use a container for work you do not trust.
- `--continue` takes the checks over from `result.json` of the earlier job and prints them before it starts. A program that an agent left behind could change that file. Give `--check` again if you do not trust the agent.
- The agent you name sends what it reads to its own service, under your account with that service.

The known tricks are tests in [`tests/tricks.test.mjs`](tests/tricks.test.mjs). What the tool cannot see is listed in the [README](README.md#limits).

## Supported versions

Only the latest release gets fixes.
