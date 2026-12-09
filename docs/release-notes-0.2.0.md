# Release notes: 0.2.0-beta

**Status:** tenth public release, first beta. It moves the project out of the
experimental series, keeps the 2.4 host surface, and names Tag-Team as a beta
feature in the README, the commands reference, and the demo site. Read
[limitations](limitations.md) before running it on work you cannot restore.

**Version:** `0.2.0-beta`.
**Date:** 2026-12-09.

## What changed

### The project moves to beta

The release label changes from `-experimental` to `-beta`. The package version,
the installer banner, the changelog, the README, the documentation index, and
the demo site now name `0.2.0-beta`. The runtime behaviour and the host floor
are unchanged, and the fast, proof, and smoke stages keep their step counts.

### Tag-Team is named as a beta feature

Tag-Team runs derived agent variants in sequence inside one child session. Each
hop receives the previous checkpoint and a bounded memory slice, so a chain can
move from implementation to test to audit without resending the whole
transcript. The `/tawassul-tag-team` command composes the request; the
`tag_team` tool enforces the caller, the agent list, steering, and the 12-hop
ceiling. The feature is on by default, and `innovations.tagTeam.enabled: false`
disables it. An unconsumed user directive is recovered after a reload for up to
24 hours.

The README now carries a Tag-Team capability row and a short usage section, and
the demo site has a dedicated Tag-Team section in English and Arabic.

### Documentation fixes

- `docs/architecture.md` and `docs/README.md` now describe two slash commands,
  not one.
- `docs/features.md` defines the Beta status and marks Tag-Team as Beta.
- `docs/security-model.md` documents the `task_control` rescue scope and the
  `TAWASSUL_CONSENT_GATE=auto` exception.
- `scripts/check-docs.mjs` skips internal status documents only in a prepared
  public tree, so the release worktree check no longer fails on a missing
  internal status document.
- The demo site uses the neon palette on every English and Arabic page. Its
  version pill follows the package version, and the Tag-Team card shows the full
  five-hop chain and the recorded task.
- `SECURITY.md` and `SUPPORT.md` name the `0.2.x` beta line as the supported
  series.

## Verification

| Check | Result at this release |
| --- | --- |
| Fast gate | 16 steps |
| Proofs | 196 steps, one child process each |
| Smoke | 6 steps, including the release artifacts, global boot, and independence boot |
| Proof files | 199, all catalogued across the stages |

- `npm run verify`: PASS.

## Artifacts

| Artifact | Purpose |
|---|---|
| `tawassul-0.2.0-beta.global.js` | Self-contained bundle for the global install |
| `tawassul-runtime-0.2.0-beta.tar.gz` | Staging runtime: wasm grammars |
| `tawassul-db-maintenance-0.2.0-beta.tar.gz` | Database maintenance scripts |
| `tawassul-0.2.0-beta.index.js` | Project-build plugin entry |
| `tawassul-0.2.0-beta.tgz` | Package as npm sees it, for inspection |
