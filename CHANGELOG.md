# Changelog

All notable changes to Tawassul are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
semantic versioning with an explicit pre-release suffix while the project is
pre-stable.

## [Unreleased]

### Changed

- The development tree pins `glob` to `15.0.3` and `minimatch` to `11.0.12`
  through `overrides`; `cross-spawn` and `tar` stay on the SDK's versions
  because the fixed majors break the SDK toolchain. `docs/dependencies.md`
  records the evidence.

## [0.2.1-beta]

### Fixed

- Tag-Team rejects an unterminated agent list without backtracking, closing
  code scanning finding `#92`; the regression proof is in
  `scripts/prove-tag-team.ts`.
- Default agent markdown seeding reads each file once instead of testing access
  and then reading, closing code scanning finding `#107`.

### Changed

- The build follows OpenCode `2.5.0`; the host floor stays `2.3.0` and the
  audited host stays `2.4.6`. The SDK gate accepts a compatible `2.x` release
  instead of an exact pin.
- `docs/dependencies.md` records the development-only advisory posture: the
  production tree audits clean and the advisories never enter the bundle.

[0.2.1-beta]: docs/release-notes-0.2.1.md

## [0.2.0-beta]

### Added

- A Tag-Team capability row and usage section in the README, a dedicated
  Tag-Team section on the English and Arabic demo sites, and a Beta status in
  `docs/features.md`.

### Changed

- The project moves from the experimental series to beta. The package version,
  installer banner, changelog, README, documentation index, and site now name
  `0.2.0-beta`; the runtime behaviour and host floor are unchanged.
- `docs/architecture.md` and `docs/README.md` now describe two slash commands,
  not one.
- `docs/commands.md` names Tag-Team as beta and on by default.
- `docs/security-model.md` documents the `task_control` rescue scope and the
  `TAWASSUL_CONSENT_GATE=auto` exception.

### Fixed

- `scripts/check-docs.mjs` skips internal status documents only in a prepared
  public tree, so the release worktree check no longer fails on a missing
  internal status document.
- The demo site uses the neon palette across the English and Arabic pages, and
  its version pill stays on the package version instead of the latest GitHub
  release tag.
- `SECURITY.md` and `SUPPORT.md` name the `0.2.x` beta line as the supported
  series, so the published policy matches the release.

[0.2.0-beta]: docs/release-notes-0.2.0.md

## [0.1.8-experimental]

### Changed

- Tool schemas are cached per plugin copy, keyed by the install URL and tool
  surface with a 64-entry cap, so repeated reloads do less schema work.
- Memory-retention records were corrected after heap snapshots and an A/B
  slope measurement. No leak fix was proven in this tree and no cleanup-timeout
  change is included.

[0.1.8-experimental]: docs/release-notes-0.1.8.md

## [0.1.7-experimental]

### Added

- A recorded demo site under `site/`: three scenarios captured in an isolated
  demo workspace, published to GitHub Pages on `main` with pinned actions.
- A public demo now links the current release notes from the site footer.

### Changed

- Matching prefers an available configured variant of a base role, so a
  development assignment goes to `dev-beam` while `dev` is the fallback. A
  paused, stuck, or saturated variant does not hide the base role, and an
  explicit target is still honoured.
- The candidate list follows the live roster: an added variant is selectable on
  the next dispatch, and a removed one is gone even if it still has a health
  record.
- A handoff or MoA record resolves the configured roster model for a variant
  that has no `.md` file, and the MoA result lists the agents that ran.

### Fixed

- `read` is never deduplicated across sessions, so parallel specialists reading
  the same file all receive it.
- A removed variant stays removed in the live process: the deleted set keeps a
  smaller roster from reading as truncated. Approval and rejection words are
  accepted across the 21 language tables with rejection winning, and the safety
  warning no longer fires on a bare `token` or `api`.

## [0.1.6-experimental]

### Fixed

- `doctor` prints the tag-only cleanup command
  `crontab -l | grep -vF '# tawassul-db-maintenance' | crontab -` for an
  unstamped legacy cron line, instead of an `owner=unknown` pattern that
  matched no line.
- The `tawassul-runtime-0.1.4-experimental.tar.gz` row in the 0.1.4 notes now
  says the archive held the four wasm grammars, which is what was published.

### Security

- `install-global` refuses a resolved `OPENCODE_DB` that carries a control
  character or one of `"`, `'`, a backtick, `$`, `%`, or a backslash, before it
  writes the bundle, marker, systemd unit, or cron line. The rule matches the
  one `install.sh` applies to its database lane.

## [0.1.5-experimental]

### Added

- `install.sh --db-maintenance` installs the standalone database maintenance
  lane: the five scripts, the marker-backed gap window, and a systemd user timer
  or a tagged cron line it owns. A schedule owned by another installer is never
  overwritten silently; a foreign `--prefix` registers `manual`, and a forced
  `systemd` or `cron` there is refused with the manual run command.
- `install-global` coexists with the lane: it installs the bundle and the
  grammars, skips the lane's scripts and schedule while `MAINTENANCE` exists,
  and preserves them on uninstall. `doctor` reports both markers and prints one
  cleanup command matched to the mechanism.

### Fixed

- `install.sh --db-maintenance --uninstall` beside a repository `VERSION.db`
  now prints the owner-matched cleanup command for the schedule it keeps.
- `addagent` accepts a model-derived variant suffix when the provider cache is
  absent, while an explicitly typed unknown suffix is still rejected with
  guidance to use the derived form. Provider cache slugs also gain a joined form
  so a nested model id derives a governed suffix. A variant added this way
  registers its base role so routing and fallback keep working, and `kick`
  derives the same tag for the same `with model` request, including multi-spec
  and `all` removals.
- A bare base can no longer smuggle an explicitly typed unknown suffix for the
  same model past the governance gate.

### Security

- `resolveDbPath` in `scripts/install-global.ts` resolves the database path with
  the same environment rules as `db-env.sh`, without starting a shell.

## [0.1.4-experimental]

### Added

- `check-release` rejects a README that does not link
  `docs/release-notes-<version>.md`, the check that would have caught the
  mismatch in the previous release.

### Fixed

- The README header, the documentation table, and the docs index pointed at the
  `0.1.2-experimental` notes while the status line named `0.1.3-experimental`.

### Security

- The OpenCode config lock name is derived with SHA-256 instead of SHA-1.
- `resolveDbPath` in `scripts/install-global.ts` passes the computed path as a
  shell argument instead of interpolating it into a `bash -c` command line.
- `check-release.ts` and `check-shared-parity.ts` parse committed documents
  instead of relying on single-pass regular-expression sanitization.
- The transitive `minimatch` alert in the `@opencode/plugin` development tree is
  dismissed as tolerable risk; the SDK is external in the bundle.

## [0.1.3-experimental]

### Added

- Shared memory and per-agent permissions as rows in the README capability
  table; both shipped without a name on the front page.
- "Cost and burn limits" in `docs/configuration.md`: the weighted token unit,
  the root and child caps, the yellow, orange, and red zones, and the fact that
  only `task` dispatch is refused.
- A "Restore" section in `docs/state.md`, and a documentation-index link at the
  end of every documentation page.
- An asset table in the release body, naming what each uploaded file is for.

### Changed

- `docs/features.md` reports native Windows as ready for the bundle and wasm
  lane, with the 2026-11-02 native receipt, and quotes 186 proofs.
- `docs/validation.md` lists all sixteen fast steps, including `notices` and
  `schema`, and states the host floor as `2.3.0`.
- `docs/dependencies.md` states the host floor as `2.3.0`.
- The README documentation table lists the agent, tool, skill, monitoring,
  known-issues, and limitations pages, and points at the complete index.
- Release bodies are published with links rewritten to `docs/`, carry an asset
  table, are marked as pre-releases, and drop the duplicated "(experimental)"
  from the title.

### Fixed

- Release-note links in the README, the docs index, and the documentation table
  pointed at `0.1.1-experimental`.
- The published release body linked `limitations.md` at the repository root,
  which GitHub resolved to a 404 under the tag.
- `docs/state.md` repeated a paragraph verbatim.
- The OpenCode badge used a fill that disappeared against the dark theme.

## [0.1.2-experimental]

### Added

- `Settings → General → Show agent` documented in the README, `GUIDE.md`, the
  Arabic end-user guide, and `docs/installation.md`, with the label, the app's
  own sentence, and what happens without it: the session stays on the Build
  agent.
- "How a skill is evaluated" in `docs/skills.md`, with the manifest fields that
  carry the eval id, the load-rate threshold, and the kill criterion.
- The multi-mention note in both guides: the host runs every mentioned agent,
  while the routing record keeps the first.

### Changed

- The README "Why it exists" section names both reasons to run a team —
  structure and parallel work across models — and the token cost of a wide
  roster, with the free model variants named.
- The README capability table lists model variants, parallel agents, skills,
  guardrails, and diagnostics.
- The README skills table is two columns: the skill id and the sentence the
  model reads before it loads the procedure. Scope jargon, eval ids, and the
  repeated load threshold moved out of the front page.

### Fixed

- The generated skills table rendered as literal pipes on GitHub because the
  generation marker shared the header line. The marker now sits on its own line,
  and the table renders as a table.

## [0.1.1-experimental]

### Added

- A repository front page built for the repository interface: a full-width
  project banner, a centred title and summary line, CI, release, licence, and
  host badges, and quick links to the quick start, both guides, the
  documentation index, and these notes.
- `assets/tawassul-social-preview.png`: a 1280×640 banner rendered from the
  project logo, used at the top of the README and as the social-preview image.
- A project-scope recommendation in the README and in `docs/installation.md`: a
  local project keeps its plugin entry inside the workspace instead of the
  global configuration directory.
- The roster rule in the `help` description and output: a foreign-project model
  now learns that `addagent` and `kick` change the roster and that the generated
  agent files are not hand-edited. Funded by description trims; the steady-state
  description total falls from 16,145 to 15,857 bytes. The provisional
  `tawassul-orientation` skill was retired by its probe: it loaded in one of eight
  foreign-project sessions, below its 0.5 kill threshold.
- A seeded `@addagent` agent description that presents the agent as the roster
  dispatcher: main sessions delegate with `subagent(agent: "addagent")` and pass
  the request unchanged. Only new projects receive it; existing `opencode.json`
  descriptions are preserved.
- A native Windows receipt for the bundle and wasm lane: install, verify,
  in-place upgrade, uninstall, purge, `icacls` ACL, a profile path with a space,
  a 275-character path, `C:`/`D:`/`F:` drives, host discovery, a live host load,
  and file locking. A current-lane receipt re-ran the flat layout on 2026-11-03:
  rebuild, install, in-place upgrade, 278-character path, and the security check.
- `scripts/windows-security-check.ps1`: an unattended Defender and SmartScreen
  receipt. It tags the bundle and `scripts/install-global.ts` with
  Mark-of-the-Web, runs install and verify, compares the detection count, and
  removes every tag; `-ProbeShellLaunch` adds the opt-in SmartScreen probe, which
  waits for a person by design.
- `scripts/windows-bounded.ps1`: one bounded process runner shared by both Windows
  scripts. It always returns the exit code, stdout, stderr, and elapsed seconds,
  and a timeout kills the child instead of waiting forever.
- `scripts/windows-ci.ps1`: a four-mode Windows gate (`cycle`, `pwsh7`,
  `longpath`, `ast`) that plants guard files in the real state, drives
  `scripts/install-global.ts` directly in an isolated home, and asserts exit
  codes, idempotence, in-place upgrade, purge, the three-ACE key ACL, and a
  278-character install path. `cycle` rebuilds the bundle and lowers the marker
  version to exercise the upgrade path; `-Log` writes the transcript. The `ast`
  mode runs `AstService` against the wasm assets the installer staged and parses
  TypeScript, TSX, and JavaScript, then imports the installed bundle and runs
  the real `astquery` queries. Each mode prints `verdict=PASS` or exits 1.
- `scripts/check-ast-runtime.ts`: loads `AstService` against a staged runtime,
  parses TypeScript, TSX, and JavaScript, and asserts the symbols and imports. It
  runs on any platform and is what the `ast` gate mode calls.
- `scripts/check-ast-bundle.ts`: imports the installed `plugins/tawassul.js` with
  an isolated home, waits for `initReady`, and runs the real `astquery`
  structure, symbol, and kind queries. The `ast` gate mode calls it after the
  engine check, so tool registration is proven from the artifact.
- `scripts/prove-no-git-init.ts`: boots the plugin with an empty `PATH` and
  asserts init succeeds, the tool registry and `astquery` register, and
  `codestate` degrades with a clear message instead of aborting the registry.
- `.github/workflows/windows.yml`: a `windows-latest` matrix that installs Bun,
  builds the bundle, and runs all four gate modes on every push and pull
  request, uploading each receipt as an artifact.

### Fixed

- `model-failover-e2e` failed on a fresh clone because it symlinked
  `.opencode/node_modules`, which only exists after a project-lane install. It
  now uses the root install when the project lane is absent.
- `usage-shadow` read the development plan `docs/plan-token-burn-control.md`,
  which the public tree excludes by design. The status line is asserted when the
  plan is present and announced as skipped when it is not.
- An explicit `@addagent` request now reaches the model as delegation guidance:
  the main session calls the `subagent` tool with `agent: "addagent"` and passes
  the request unchanged instead of calling `addagent` or `kick` itself. The
  guidance is limited to a leading `@addagent` mention and is not sent to the
  addagent agent, so a quoted mention or the child session cannot trigger a
  self-delegation loop.
- Consent-gate messages now tell the model to wait for the user's reply before
  retrying; the gate itself is unchanged and still blocks high-impact tools.
- The release smoke and the global-boot proof now recognize the rewritten `help`
  overview, which no longer contains the old "Available tools" phrase. The smoke
  canary asserts the overview's identity line instead; the help bytes are
  unchanged.
- `install-global` no longer refuses on a retired v1 tree. The v1 folder is a
  reference archive, not a conflict: the installer proceeds beside it.
- The native Windows build failed with a zod locale cycle because the locale
  guard split `args.path` on `/` only; it now accepts `\` as well.
- Host discovery missed
  `%LOCALAPPDATA%\Programs\ai.opencode.desktop\resources\opencode-cli.exe` and the
  machine-wide `%ProgramFiles%` sidecar, so the installer fell back to `2.2.1`
  instead of recording the real host.
- A key directory beyond `MAX_PATH` skipped the `icacls` restriction; long paths
  now use the `\\?\` (and `\\?\UNC\`) form.
- `--uninstall --purge --yes` archived nothing when the plugin was already gone;
  it now purges the remaining state namespaces.
- Uninstall and purge on a locked file printed a raw `EBUSY`/`EPERM` stack; they
  now exit 2 with an instruction to stop the host and retry.
- `install` and `--verify` reported success while `TAWASSUL_HMAC_KEY_DIR` pointed
  at a directory without a key, which the runtime rejects at first signature;
  both now exit 2 before writing anything.
- `-Action cycle` archived the operator's real `~/.config/tawassul-v2` and
  `~/.local/share/tawassul-v2`, because `-GlobalDir` moved only the install root;
  a cycle now runs in an isolated home, leaves the real state untouched, and
  removes its own directory at the end.
- A Windows child process had no upper bound and reported nothing until it
  finished, which made the slow first run look frozen. Every installer step now
  prints its exit code and duration, and a step that exceeds the bound fails by
  name while its child is killed.
- A machine without `git` failed plugin init: `buildCodeStateTool` constructed
  `CodeStateService` during registry assembly, the constructor ran `git init`,
  and the resulting `Executable not found in $PATH` aborted the whole registry,
  leaving `astquery` and every other tool unregistered. The tool now builds the
  service lazily and returns a clear message while the remaining tools load.
- `scripts/windows-security-check.ps1` reported PASS on install and verify alone
  even when purge failed; the verdict now requires a zero purge exit.
- `git grep -O` and `git grep --open-files-in-pager` are denied after the
  `git grep*` allow rule, so the pager cannot execute an arbitrary command.
- The local build staged the database scripts but not the four wasm files, so a
  project install ran the AST tools in the degraded mode; `build-v2.mjs` now
  stages them under `.opencode/tawassul-runtime/wasm`.
- `scripts/release-smoke.sh` failed on native Windows before it reached the host:
  it used a bash here-string, symlinked `node_modules` and `auth.json`, and
  looked only for POSIX host paths. It now uses a portable field split, copies on
  MSYS, finds the Desktop sidecar, and falls back to a Bun timeout when
  `timeout` is absent.
- `scripts/gate.ts` looked for `bash` on Windows, where Git ships only `sh`, and
  passed a Windows PATH to the shell. It now resolves `sh.exe`, converts PATH to
  the POSIX form, and exports `TAWASSUL_BUN` so smoke steps find Bun.

### Changed

- `GUIDE.md` and `WORKFLOW.md` moved from `docs/` to the repository root. They
  are complementary: the workflow is the short working rhythm, the guide is the
  complete team reference.
- The README summary line names the user-selected model variants instead of a
  fixed roster: eight base agents, the variants you choose, 44 tools, and a
  ledger that remembers what was decided.
- The release gate runs on a fresh clone: both CI checkouts fetch the full
  history, and the proofs seed `.opencode/agents` and the canonical
  `opencode.json` they read.
- The host floor is `2.2.1`; the audited version is `2.3.0`. The installer, the
  isolated launcher, the release smoke, and the doctor refuse `2.2.0`, and the
  plugin refuses a reported version below `2.2.1` at both entry paths.

### Removed

- `scripts/windows-install.ps1` and `scripts/windows-install.cmd` and their
  `-StateRoot`/`-KeepState` knobs. `scripts/install-global.ts` is the only
  installer; `scripts/windows-ci.ps1` and `scripts/windows-security-check.ps1`
  drive it directly.

## [0.1.0-experimental]

The first public release. Experimental: the Linux lane is verified, and a
platform or host row without a receipt is not a support claim.

### Added

- A plugin runtime that adds eight agents, 44 tools, four skills, and
  one slash command to an OpenCode workspace.
- A goal ledger with items, definition-of-done criteria, evidence rules, and a
  mechanical close.
- Handoffs, mission boards, activity timelines, records, checkpoints,
  discussions with proposals and votes, and structured evaluation reports.
- Context packs that summarise a session and continue it in a successor,
  keyed per workspace.
- A global installer that writes the bundle durably, stages four wasm grammars,
  records a marker, verifies the artifact, and removes exactly what it wrote.
- A release pipeline: `pack.sh` writes a package tarball, a runtime archive, the
  self-contained bundle, an SBOM, notices, and `SHA256SUMS`; `install.sh`
  verifies the hashes and installs without Node or Bun.
- Per-project SQLite isolation keyed by an HMAC of the workspace path, with a
  maintenance ladder, verified backups, pruning, and a generation guard.
- A full public documentation set, enforced by `npm run check:docs` for links,
  language, allow-list, and tool/agent/skill coverage.
- A validation suite: a 14-step fast gate, 151 isolated proofs, and a 6-step
  smoke stage, with the counts generated from one manifest.

### Changed

- State lives under a v2 namespace with explicit precedence for
  `TAWASSUL_STATE_DIR`, `TAWASSUL_GLOBAL_DIR`, and the XDG bases.
- The installer refuses a target that carries no Tawassul marker instead of
  overwriting it, and reports the file it kept.
- A host newer than the audited `2.3.0` runs in untested mode behind a capability
  probe rather than being refused.

### Fixed

- The durable write now writes and fsyncs a single writable descriptor, because
  a Windows `FlushFileBuffers` call rejects a read-only handle. This was the
  installer defect that blocked the Windows cycle.
- The purge archives the global configuration files as well as the state and
  data namespaces, and the documentation now says so.
- Documentation claims about the WSL key path and the database scheduler match
  what the code does.

### Security

- State is signed with an HMAC to detect tampering. It is **not encrypted**;
  confidentiality at rest is the filesystem's job.
- The HMAC key directory is `0700` and the key file `0600` on POSIX. Native
  Windows uses an `icacls` ACL instead and does not claim POSIX modes.
- `TAWASSUL_HMAC_KEY_DIR` is read-only by contract: if it is set and the key is
  absent, the plugin refuses instead of creating one there.
- The web tool refuses private, loopback, link-local, and unique-local targets
  before a request leaves the machine, and re-checks the final URL.

### Known limitations

- Native Windows has no database maintenance lane; the bundle and wasm lane has
  a native receipt.
- macOS has no automatic maintenance scheduler.
- No hosted documentation site, no npm package, no stable API promise.
- The evals stage is a pilot, not a benchmark.

[0.1.7-experimental]: docs/release-notes-0.1.7.md
[0.1.6-experimental]: docs/release-notes-0.1.6.md
[0.1.5-experimental]: docs/release-notes-0.1.5.md
[0.1.4-experimental]: docs/release-notes-0.1.4.md
[0.1.3-experimental]: docs/release-notes-0.1.3.md
[0.1.2-experimental]: docs/release-notes-0.1.2.md
[0.1.1-experimental]: docs/release-notes-0.1.1.md
[0.1.0-experimental]: docs/release-notes-0.1.0.md
