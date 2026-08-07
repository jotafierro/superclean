# Changelog

All notable changes to this project are documented here.

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.1.0] - 2026-08-07

### Security

- `--big-files [path]` no longer goes through a shell. The path was interpolated into a
  `find … | sort | head` command string, so a directory name containing `$(…)`, backticks, or a
  quote could execute arbitrary commands — silently, while reporting "no files found". It now uses
  `execFileSync` with an argv array, so the path is always treated as a path.
- Config values from `~/.superclean.json` are validated instead of trusted. `downloadsMaxAgeDays`
  of `0`, `-1`, or `null` made every file in `~/Downloads` count as old and be deleted
  permanently; the string `"false"` is truthy in JavaScript, so writing `{"dockerPruneAll": "false"}`
  to *disable* the flag enabled `docker system prune -a --volumes -f` instead.
- A symlinked target directory is now skipped instead of followed. `existsSync`/`readdirSync`
  resolve symlinks, so relocating `~/Library/Caches` (or `~/Downloads`, `~/.Trash`) to another
  volume via a symlink meant the link target's contents were deleted while the link itself
  survived — and the run reported "Limpiado con éxito".
- Refuses to run on non-macOS platforms, and requires a plausible `HOME`. The macOS-only paths
  no-op elsewhere, but `~/Downloads` pruning and `docker system prune` do not; and `HOME=/`
  resolved the targets to `/Library/Caches` and `/Library/Logs`.
- Publish workflow: `--provenance` for a signed link between the tarball and the tagged build,
  `--ignore-scripts` so `prepare`/`tsc` can't run while the npm token is in the environment, and
  actions pinned to commit SHAs instead of movable `v4` tags.

### Fixed

- Old `~/Downloads` files are aged by `max(mtime, ctime)` instead of `mtime` alone. `wget`,
  `curl -R`, `unzip` and `cp -p` all set the local mtime from the source, so a 2021 tarball
  downloaded today looked 4 years old and was deleted the same day. (`birthtime` is not usable
  here: on APFS `utimes` drags it backwards too.) Symlinks are aged by the link, not the target.

- `--dry-run` no longer reports deletions it did not perform ("Se eliminaron N archivos",
  "Limpiado con éxito"). Nothing was ever deleted; only the wording was wrong.
- The Full Disk Access hint now also fires on `ENOTEMPTY`. A recursive `rmSync` reports the
  ancestor's `ENOTEMPTY` rather than the blocked child's `EPERM`, so the hint never appeared for
  the protected-cache case it exists for.
- `--big-files` reports a real error (and exits non-zero) instead of printing "no files found" when
  the scan fails — a nonexistent path or a fractional `--min-size` previously looked like an empty
  result.

### Changed

- `--big-files` prunes `node_modules` and `.git` instead of walking and discarding them, and stats
  matches in-process instead of spawning `stat` per file. Measured ~11x faster on a 180k-inode tree.
- Declared `engines.node: ">=18"` (the bin needs `readline/promises`, Node 17+), and filled in
  `repository`, `bugs` and `homepage` so the npm page links back to the source.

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
