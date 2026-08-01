# Contributing to superclean

Thanks for your interest! superclean is a solo-maintained macOS CLI, but issues and pull requests are welcome.

## Before you open a PR

- Run the test suite: `npm test` (builds, then runs the `node:test` suite).
- Sanity-check the CLI against your own machine with `superclean --dry-run` — it must never delete outside the declared targets.
- Follow [Conventional Commits](https://www.conventionalcommits.org/) for commit messages.
- Keep changes focused, and update `CHANGELOG.md` under `[Unreleased]` when behavior changes.

## Reporting bugs or ideas

Open a GitHub issue describing what you ran, expected vs. actual behavior, your macOS version, and your Node version. superclean is macOS-only — bug reports from other platforms will be closed.
