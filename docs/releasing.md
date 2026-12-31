# Releasing

For the maintainer.

1. Write the entry in `CHANGELOG.md`, headed `## X.Y.Z - YYYY-MM-DD`, and put the version in `package.json`, `skills/delegate-and-verify/scripts/version.json` and `.claude-plugin/plugin.json`. A test fails when they differ.
2. If the code that starts an agent or judges a job changed, run `prove` again for Codex and Claude Code and replace the files in `evidence/`.
3. Run `node scripts/docs.mjs` and `npm test`, and commit.
4. When CI is green on `main`: `git tag -a vX.Y.Z -m "delegate-and-verify X.Y.Z"`, push the tag, then `gh release create vX.Y.Z --verify-tag`.
5. From a clean checkout of the tag: `npm publish`. npm never accepts the same version twice.

After the first npm version, once: change `npx github:mohamedzhioua/delegate-and-verify` to `npx delegate-and-verify` in the docs, the page and the issue forms, and remove the test that forbids the short form. npm then also accepts a trusted publisher, so a GitHub workflow can do step 5 without a stored token.
