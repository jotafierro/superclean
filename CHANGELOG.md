# Changelog

All notable changes to this project are documented here.

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.0.1] - 2026-08-01

### Changed

- License is now MIT (was ISC); added a `LICENSE` file and filled in `package.json` `author`.
- Sharpened the README hook: badges, a one-line "free CleanMyMac replacement" tagline, and a "What problem does it solve?" section.

### Added

- `.github/CONTRIBUTING.md` and `.github/SECURITY.md` (security policy notes that superclean deletes files — report anything that could delete outside declared targets).
- GitHub Actions workflow that publishes to npm on `v*` tags, gated on a tag/`package.json` version match and a passing test run.

## [1.0.0] - 2026-07-14

### Added

- CLI cleanup tool for macOS (`superclean`), replacement for CleanMyMac's cache cleaning.
- Cleans user caches (`~/Library/Caches`), user logs (`~/Library/Logs`), Trash, and Downloads older than 30 days. A single undeletable entry (e.g. a macOS-protected folder like `Caches/CloudKit`) is skipped without aborting the rest of the directory, and permission errors (`EPERM`/`EACCES`) include a hint to grant Full Disk Access to the terminal in System Settings.
- Cleans Xcode DerivedData when present.
- Cleans Safari's sandboxed cache (`~/Library/Containers/com.apple.Safari/Data/Library/Caches`) — Chrome and Arc caches live directly under `~/Library/Caches` and are already covered by the user caches wipe, no separate step needed.
- Cleans npm, yarn and Homebrew caches via their native commands (`npm cache clean --force`, `yarn cache clean`, `brew cleanup -s`). On failure the real stderr (e.g. "Docker daemon not running") is shown instead of a generic "Command failed" message.
- Cleans Docker via `docker system prune -f`, with opt-in `dockerPruneAll` for `-a --volumes`.
- `--dry-run` flag: prints what would be deleted/run without touching anything.
- Confirmation prompt before a real run (skipped for `--dry-run`); `-y`/`--yes` bypasses it for cron/CI use.
- Optional config file at `~/.superclean.json` to toggle each cleanup target and set `downloadsMaxAgeDays`.
- Packaged as a global npm bin (`superclean`) and usable via `npx @jotafierro/superclean`.
- README documenting install, usage, config, and pointing to `npx npkill` for `node_modules` cleanup (out of scope for this tool).
- `--big-files [path]` flag: lists files over 100MB (default: `$HOME`), sorted by size, top 30. Read-only, does not delete — the user decides what to remove.
- `--min-size` and `--limit` flags to adjust the `--big-files` threshold (MB) and result count.
- `.gitignore` for `node_modules/`, `dist/`, logs, and `.DS_Store`.
- Test suite (`test/cleaner.test.ts`) using Node's built-in `node:test`, covering config merging/loading, CLI flag parsing, directory/downloads cleanup, and the big-files scan. Core functions are exported and script execution is guarded behind `require.main === module` so the module can be imported by tests without triggering real cleanup.

[Unreleased]: https://github.com/jotafierro/superclean/compare/v1.0.1...HEAD
[1.0.1]: https://github.com/jotafierro/superclean/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/jotafierro/superclean/releases/tag/v1.0.0
