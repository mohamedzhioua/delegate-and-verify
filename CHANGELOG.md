# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## 0.1.0 - 2026-12-31

The first release.

### Added

- `run`: give one task to one agent, and get one verdict from what changed in the files and from your own checks.
- `tools`: the agents that are supported, what is installed here, and how each was tested.
- `prove`: five small real jobs with one agent in a temporary repo, and a report you can share.
- Built in: Codex and Claude Code, both run for real on Windows 11. Any other agent works with `--to command`.
- The `delegate-and-verify` skill, for Claude Code, Codex and other agents that load skills, and a Claude Code plugin with the same skill.
