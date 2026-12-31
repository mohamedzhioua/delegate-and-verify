# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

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
