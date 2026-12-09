# Release notes: 0.2.1-beta

**Status:** eleventh public release, second beta. It closes the two code
scanning findings from `0.2.0-beta`, follows OpenCode `2.5.0` without an exact
pin, and keeps the runtime surface unchanged. Read
[limitations](limitations.md) before running it on work you cannot restore.

**Version:** `0.2.1-beta`.
**Date:** 2026-12-09.

## What changed

### Tag-Team list parsing is linear

The Tag-Team planner matched an agent list with a nested repetition that could
backtrack quadratically on an unterminated list. The pattern now uses a flat
character class and a comma separator, so each character is consumed once and an
unterminated list fails without backtracking; a valid list keeps its accepted
form. The change closes code scanning finding `#92` and ships with a regression
proof in `scripts/prove-tag-team.ts`.

### The default agent files are read once

`ensureDefaultAgentMds` checked a file and then read it in a separate step, so
a path could change between the check and the read. The read now carries the
decision: a missing file is created, and an existing file is read and written
without a second access test. The change closes code scanning finding `#107`
and is covered by `scripts/prove-seed-agents.ts`.

### OpenCode 2.5.0

The build follows `@opencode/plugin` `2.5.0`. The host floor stays `2.3.0` and
the audited host stays `2.4.6`; `2.5.x` is supported and not yet audited. The
SDK pin gate now accepts any compatible `2.x` release instead of an exact
version, so a patch-level host update no longer blocks the build. A future
`3.x` line still requires an explicit change to `^3.0.0`.

### Development dependency posture

`npm audit --omit=dev` reports zero vulnerabilities. The remaining advisories
are transitive beneath the SDK development dependency and never enter the
bundle; they are recorded in `docs/dependencies.md` rather than hidden by a
blind `npm audit fix`. No runtime code changed for them.

## Verification

| Check | Result at this release |
| --- | --- |
| Fast gate | 16 steps |
| Proofs | 196 steps, one child process each |
| Smoke | 6 steps, including the release artifacts, global boot, and independence boot |
| Proof files | 199, all catalogued across the stages |

- `npm run verify`: PASS.
- `npm run pack:release` and `npm run verify:release-artifact`: PASS.
- Tag-Team regression proof: 350 assertions on OpenCode `2.5.0`.

## Artifacts

| Artifact | Purpose |
|---|---|
| `tawassul-0.2.1-beta.global.js` | Self-contained bundle for the global install |
| `tawassul-runtime-0.2.1-beta.tar.gz` | Staging runtime: wasm grammars |
| `tawassul-db-maintenance-0.2.1-beta.tar.gz` | Database maintenance scripts |
| `tawassul-0.2.1-beta.index.js` | Project-build plugin entry |
| `tawassul-0.2.1-beta.tgz` | Package as npm sees it, for inspection |
