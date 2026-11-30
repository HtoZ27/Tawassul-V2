# Tawassul V2 — Audit Remediation Register

- Date: 2026-11-30
- Endpoint: `e97dd20`
- Verdict at the endpoint: **NOT SAFE / NOT APPROVED**
- Provenance (not required to act): the two audit documents outside this tree and the post-audit commits `94ff3bf`, `585fce3`, `b269beb`, `e5778c3`, `f7020f6`, `e97dd20`.
- Scope: every confirmed finding, qualified risk, supplementary item, remediation task, acceptance gate, post-audit defect, overlap, dependency and non-regression verdict.

This is the single action file. Everything needed to understand, prioritize
and verify a fix is in this document: finding, evidence anchor, current status,
required fix, acceptance criterion, overlap, ordering and regression risk. Do
not open another audit or verification file to act on an item. `ISSUES.md` is
the historical long-form record and is not the current status; `STABILITY.md`
and `REMAINING-WORK.md` are stale snapshots. No further report files should be
created for this work.

## Status legend

| Status | Meaning |
| --- | --- |
| OPEN | Reproduced or source-confirmed at `e97dd20`; no fix landed |
| PARTIAL | Part of the finding is fixed; the acceptance criterion is not met |
| CLOSED | Met the acceptance criterion at `e97dd20` |
| QUALIFIED | Source fact confirmed; live impact not reproduced, or host-bound |
| REFUTED | The claim was tested and is not a defect |
| FIXED-AFTER-AUDIT | Not a finding in the audit; fixed in a later commit |

## 1. Counts and release gate

### Part I findings

| Bucket | Count | IDs |
| --- | ---: | --- |
| Open | 14 | F-01, F-03, F-04, F-05, F-06, F-07, F-08, F-09, F-12, F-13, F-14, F-15, F-16, F-17 |
| Partial | 2 | F-02, F-11 |
| Closed | 1 | F-10 |

P0 backlog at `e97dd20`:

| Item | Finding | Status |
| --- | --- | --- |
| R-01 disabled-mode ordering | F-02 | PARTIAL: leak fixed, ordering not moved |
| R-02 recursive shell substitution | F-01 | OPEN |
| R-03 aggregate teardown deadline | F-03 | OPEN |
| R-04 malformed HMAC containment | F-04 | OPEN |
| R-05 privacy inventory | F-05 | OPEN |
| R-14 host 2.4.2 assessment | F-10 | CLOSED |

The audit verdict stands: four P0 items are open, one is partial, and one is
closed. Do not treat any green gate as release acceptance while this table is
unchanged.

### Part II supplementary items

| ID | Severity | Status at `e97dd20` | Action |
| --- | --- | --- | --- |
| C-1 | Medium, qualified | OPEN | Document the 2026-10-28T05:31:17 batch as annotation-only replay; add a replay-detection proof |
| C-2 | Refuted | REFUTED | No action; `goals.jsonl` is a distinct-line journal (188/188) |
| C-3 | Minor | OPEN at the last check | Remove the 38 non-English literals from goal detail or record a disposition |
| C-4 | Medium | DUPLICATE of F-08 | Close with R-09/R-16 |
| C-5 | Blocked verification | CLOSED | Memory was freed; full verification ran |
| C-6 | Minor, qualified | QUALIFIED | Reconcile the reviewer error flag with evidence or mark it historical |
| C-7 | Moderate, qualified | QUALIFIED | Ten isolated runs if treated as a release gate; otherwise document the flake |

### Qualified risks

Q-01..Q-05 are open qualified risks. Q-06..Q-12 are accepted or informational.
Q-13 is host-bound and not a plugin defect.

## 2. Summary of Part I findings

| ID | Severity | Area | Status at `e97dd20` | Required fix | Acceptance |
| --- | --- | --- | --- | --- | --- |
| F-01 | Major | Shell consent | OPEN | Parse `$()`, backticks, quoted and nested substitutions recursively, including shell `-c` payloads | Every destructive substitution requires consent; benign commands stay allowed |
| F-02 | Major | Disabled-mode lifecycle | PARTIAL | Move the env check to the top; run `passiveSelfCheck` and DB arming only after both checks; keep `releaseEarly` and `releaseClaimEarly` | Env path: zero listeners, zero maintenance, no writes, no claim. Config path: net-zero listeners after release, no timer, no DB arm, no prewarm, released claim |
| F-03 | Major | Teardown | OPEN | One aggregate deadline below 10 s with per-step budgets or bounded concurrency | Four hanging steps finish before 10 s; late work is cancelled or detached |
| F-04 | Major | Read-only HMAC | OPEN | Validate lowercase hex before buffer conversion and contain comparison errors | A malformed 64-character signature returns `false`; no exception escapes |
| F-05 | Major | Privacy | OPEN | Add usage-ledger and tool-run-log fields, locations, retention and deletion controls | A mechanical inventory check covers every active persisted field |
| F-06 | Minor | Dependency map | OPEN | Exclude pure type-only imports; keep mixed imports; raise or report the 300-file cap | Pure type-only cycles absent; mixed-import fixture keeps its runtime edge; complete scan or explicit truncation notice |
| F-07 | Minor | Gate cleanup | OPEN | Clean the proof directory on watchdog exit | A forced watchdog leaves no `tawassul-gate-proofs-*` directory |
| F-08 | Minor | Documentation | OPEN | Refresh proof count, skill count, hosted-site wording, host versions and closure ledgers | Generated markers and current-status files reject stale counts and false zero-open claims; historical registers are exempt |
| F-09 | Minor | Purge contract | OPEN | Keep `--purge`; make help, consent and dry-run enumerate every path by class | No archive/keep contradiction; dry-run lists all five paths without splitting the flag |
| F-10 | Major | Upstream compatibility | CLOSED | Assess 2.4.2 item by item and raise `auditedThrough` only after it | Live `check:upstream` exits 0 with no unaudited release |
| F-11 | Minor | Permanent CI evidence | PARTIAL | Regenerate the transcript from a full `ci` run at the release endpoint | The transcript identifies HEAD and matches the current proof set |
| F-12 | Minor | Recovery documentation | OPEN | Replace the dead `npm run prove:state-namespace` command with the current state-path proof or mark it historical | Every command in the recovery guide executes or is explicitly labelled historical |
| F-13 | Minor | Ownership documentation | OPEN | Remove the legacy v1 state-import clause from the `AGENTS.md` ownership boundary | `AGENTS.md` names only the HMAC key read; historical plans may retain the term; independence proof passes |
| F-14 | Minor | Register accuracy | OPEN | Correct E-63 wording or implement the backfill | The register matches executable behavior; an upgrade proof covers it |
| F-15 | Minor | Register accuracy | OPEN | Re-measure E-66 and label the old figures as pre-remediation | The entry states date, mitigation commit, method and current slope |
| F-16 | Minor | Proof coverage | OPEN | Add an executed proof for the `addagent` permission default | A mutation of `agent-add-helpers.ts` to `allow` fails the proof stage |
| F-17 | Minor | Agent files | OPEN | Normalize the four variant files to the tracked permission template | Every agent file carries the template keys; the host reports browser deny |

## 3. P0 detail

### R-01 / F-02 — Disabled mode still runs work before the check

Evidence at `e97dd20`:

- `src/bootstrap/plugin-init.ts:507` starts `passiveSelfCheck` before the
  disabled check.
- `:532-542` installs the uncaught and unhandled-rejection handlers and
  increments `errorHandlerRefCount` before the env check.
- `:545` performs the env-disabled check.
- `:631` performs the config-disabled check after context construction.
- `94ff3bf` fixed the resource leak: `releaseEarly` clears the DB timer and
  disposes the handlers, and `releaseClaimEarly` also releases the coexistence
  claim. The remaining defect is ordering, not leakage.

Required fix: move the env check to the top of initialization; keep the error
handlers before context construction so constructor faults are still logged;
move `passiveSelfCheck`, DB arming and roster prewarm after both checks. The
config flag is read through `ConfigFacade` from `ctx.configManager`
(`context-class.ts:495`, `config-facade.ts:14`), and the manager is built inside
the constructor (`context-class.ts:448`), so the config check cannot precede the
context without a new reader. Keep `releaseEarly` and `releaseClaimEarly`.

Acceptance: env path — zero new listeners, zero maintenance invocation, no
state writes, no claim. Config path — net-zero listeners after release, no
timer, no DB arm, no prewarm, released claim, and no writes after the check. A
pre-context config reader is out of scope unless the owner authorises it.

### R-02 / F-01 — Command substitution bypasses consent

Reproduced at `e97dd20`:

```text
rm -rf /                 -> true
cat $(rm -rf /)          -> false
cat `rm -rf /`           -> false
cat "$(rm -rf /)"        -> false
sh -c "rm -rf /"         -> true
```

`src/hooks/guards/shared/limits.ts:164-225` splits on `&&`, `||`, `;`, `|`,
`&` and newlines, then analyzes the head of each segment. It does not extract
substitutions. The only nested analysis is the `sh -c` payload path.

Required fix: extract substitutions before segment analysis, recurse with a
depth limit, and handle quoted and nested forms. Extract only in unquoted and
double-quoted regions; skip single-quoted literals, backslash escapes and
`$((...))` arithmetic.

Acceptance: a regression matrix proves every destructive substitution requires
consent while benign commands remain allowed, including `echo '$(rm -rf /)'`,
`echo $((1+2))`, `${var}` and nested `$(...)` forms.

### R-03 / F-03 — Teardown has no aggregate deadline

Evidence at `e97dd20`:

- `src/v2/setup.ts:67` sets `TEARDOWN_STEP_TIMEOUT_MS = 5000`.
- `:1095-1130` runs `runCleanup` as sequential `await boundCleanupStep(...)`
  calls over the registered steps.
- Each step receives the full 5 s budget; there is no aggregate deadline.

Four hanging steps therefore consume 20 s, which is the audit reproduction.
The registered surface is larger than four steps.

Required fix: enforce one deadline below the host's 10 s cap and give each
step `min(5000, deadline - now)` instead of a fixed share; late work is
detached. Do not divide the budget evenly, because a legitimate step can take
up to about 1.5 s.

Acceptance: a harness with four hanging steps completes before 10 s, the
normal path keeps its full per-step budget, and all late work is cancelled or
safely detached.

### R-04 / F-04 — Malformed HMAC signature throws

Evidence at `e97dd20`:

- `src/utils/crypto.ts:383-389` checks only that the expected digest and the
  supplied signature have the same length.
- A 64-character non-hex signature passes the length check; `Buffer.from(value,
  "hex")` produces a shorter buffer and `timingSafeEqual` throws
  `ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH`.

Required fix: validate `/^[0-9a-f]{64}$/` before buffer conversion and contain
any comparison error as `false`, mirroring the existing `hmacVerify`
(`crypto.ts:350-354`).

Acceptance: malformed 64-character signatures return `false`; no exception
escapes the isolation or resume path; generated lowercase signatures still verify.

### R-05 / F-05 — Privacy inventory omits two datasets

Evidence at `e97dd20`:

- `docs/privacy.md` lists records, handoffs, goals, boards, discussions, agent
  roster, context packs, errors, ratings and paths.
- It does not list the usage ledger (`src/services/usage-ledger.ts`) or the
  tool-run log (`src/services/tool-run-log.ts`), both of which persist locally.

Required fix: add both datasets with fields, location, retention and deletion
controls, include the transcript-retention policy from R-20, and add a
mechanical check against the persisted-field declarations.

Acceptance: the privacy inventory covers every active persisted field and the
check fails when a new field is added without an entry.

### R-14 / F-10 — Host compatibility (closed)

Evidence at `e97dd20`:

- `src/upstream/registry.json` has `auditedThrough: "2.4.3"`.
- `src/core/host-floor.ts` has `HOST_AUDITED = "2.4.3"`.
- Live `npm run check:upstream` exits 0:
  `aligned: no release newer than v2.4.3`.
- The live run reports 13 audited releases and 166 tracked changes, with
  verdicts `adopted 6, aligned 41, candidate 22, guarded 5, tracked 5,
  ignored 87`.

Residual: the live check still warns that audited releases `v2.2.0..v2.2.7`
are absent from live sources. That is a known registry-history warning, not a
compatibility failure.

## 4. P1 and P2 detail

| ID | Evidence at `e97dd20` | Required fix | Acceptance |
| --- | --- | --- | --- |
| F-06 | `MAX_FILES = 300` in `src/tools/dependency-map.ts:15` and `DEPMAP_MAX_FILES` in `src/services/read-cache/policy.ts:12`; the source tree is larger | Exclude pure type-only imports (`isTypeOnly`), keep mixed imports, and change both caps together | Pure type-only cycles absent; mixed fixture keeps its runtime edge; full scan or explicit omitted-file notice |
| F-07 | `scripts/gate.ts:497` exits inside the watchdog; cleanup is in `finally` at `:510-515` | Run cleanup before exit or install an exit hook | No `tawassul-gate-proofs-*` directory survives a forced watchdog |
| F-08 | `docs/features.md:93` says 186 proofs (current 193); `docs/features.md:99` and `docs/limitations.md:45` say no hosted site (the site is live); `docs/architecture.md:45` says four skills (manifest has 16); `STABILITY.md` says 87 entries, 0 open, 102 proofs, host 2.3.0; `REMAINING-WORK.md` says 110 proof steps and zero open; `ISSUES.md:3` says 103/100/4 | Refresh from generated facts and make the docs gate reject stale generated markers and current-status counts | Every current-status count and claim matches the endpoint; historical registers are exempt |
| F-09 | `install-global --help` says the purge "archives ... the roster" and, on the next line, "keeps the global agent roster"; the no-`--yes` refusal prints five paths but labels all five "state path(s)"; the five are `tawassul-v2`, `tawassul-v2-state`, `tawassul.jsonc`, `tawassul.json`, and `tawassul-pins.json`; the normal uninstall dry-run returns before the purge plan | Make help, consent and dry-run enumerate state, data, roster/config and the kept agent roster by class, keeping the existing flag | No archive/keep contradiction; a dry-run lists every purge path even when no plugin target exists |
| F-11 | The transcript was dated 2026-11-16, recorded 186 proof steps, and was 34 commits and six proof steps behind the endpoint; at `e97dd20` it is dated 2026-11-29T16:57, records 193 steps, and has no HEAD field; `e97dd20` changed six proof scripts after it | Run the full `ci` flow at the release endpoint and record the commit | The transcript identifies HEAD and matches the proof set |
| F-12 | `RECOVERY-20261025.md:149-158` runs `npm run prove:state-namespace`; the script was removed by `7574a22`; the replacement is `scripts/prove-state-paths.ts`, wired through the gate manifest as `state-paths` | Replace the dead command with `bun scripts/prove-state-paths.ts` or mark it historical | Every command in the guide executes or is explicitly labelled historical |
| F-13 | `AGENTS.md:65-69` still permits a legacy v1 state import behind `TAWASSUL_V2_LEGACY_READS=1`; `scripts/prove-v2-independence.ts:52` asserts no legacy lane; the only surviving v1-era read is the HMAC key file | Remove the clause or reintroduce a gated, proven lane | The `AGENTS.md` ownership boundary contains no legacy-import clause; historical plans may retain the term; independence proof passes |
| F-14 | `ISSUES.md:3170-3182` implies a boot repair backfills `experimental.part_rows`; `applyBootRepairs` (`src/utils/opencode-config.ts:408`) does not, and the only write is the fresh seed at `:527`; the live shared database holds 6,405 `session_part` rows, 5,814 from an unpinned workspace, 591 from the pinned one, with zero orphans | Correct the wording or implement the backfill | The register matches code; an upgrade proof starts from an existing config |
| F-15 | `ISSUES.md:3217` still carries the 2026-11-24 figures (26 MB, 4975.1 ms, 5082.1 ms); the endpoint normal path measured 18/18 cleanup steps done, zero abandoned, zero failed, slowest step 776-1,562 ms against the 5,000 ms bound, and roughly +8 MB per reload for one workspace; the host-side tool-transform retention is upstream family #54140 | Re-measure on the endpoint and label the old figures as pre-remediation | The entry states date, mitigation commit, method and current slope |
| F-16 | No proof imports `addSingleAgent`; `prove-gen-merge-guards` covers `buildMergedAgents`, and `prove-first-boot-seed` covers the template; a seeded mutation of `src/tools/agent-add-helpers.ts:70` to `allow` survived all 192 proof steps while five other seeded mutations were caught | Add an executed proof for the dynamic write path, including the browser fallback | A mutation of the helper default to `allow` fails the stage |
| F-17 | Four of 12 workspace files omit `browser: deny`: `analyst-beam-free`, `analyst-hy4-flash-free`, `analyst-longcat-2.5-free`, `analyst-nemotron-3.5-super-vl-free`; the eight base files carry it; the host reports 43 of 43 agents with an effective browser deny | Normalize them to the tracked template and document the key contract | All files carry the template keys; the host reports browser deny for every agent |

### 4.1 Remediation backlog R-06..R-25

R-01..R-05 and R-14 are detailed in sections 3 and 4. The remaining audit
remediation IDs are listed here so no backlog item is lost.

| ID | Priority | Action | Acceptance |
| --- | --- | --- | --- |
| R-06 | P1 | Exclude pure type-only imports from runtime edges using `isTypeOnly`; keep mixed imports as runtime | Pure type-only cycles do not appear; a mixed `import { type X, Y }` fixture keeps its edge |
| R-07 | P1 | Remove or raise the 300-file cap and report truncation explicitly | Complete scan is reported, or omitted files are identified |
| R-08 | P1 | Run proof-directory cleanup on watchdog termination | Forced watchdog leaves zero `tawassul-gate-proofs-*` directories |
| R-09 | P1 | Refresh proof counts, skill counts, hosted-site wording, host versions and closure ledgers from generated facts | Generated markers and current-status files reject stale counts and false zero-open claims; historical registers are exempt |
| R-10 | P2 | Block `localhost` and every `*.localhost` variant; consider DNS/IP resolution for local hostnames | SSRF proof covers `foo.localhost`, trailing-dot forms, IPv4/IPv6 loopback and redirects |
| R-11 | P2 | After paired host storage validation, backfill `experimental.part_rows: false` into existing project configs with a splice-based edit that preserves JSONC comments | Upgrade proof starts from an existing config with comments, verifies the repaired flag and unchanged unrelated content |
| R-12 | P2 | Make direct proof runs override an inherited `TAWASSUL_LOG_FILE` | Direct proof invocation always receives a fresh task-specific log path |
| R-13 | P2 | Add regression tests for nested state-lock ownership and a bounded save-completion policy | Same-owner nesting does not release the outer lock early; a stalled save cannot wait indefinitely without a defined outcome |
| R-15 | P1 | Keep `--purge`; make help, consent and dry-run enumerate every affected path by class, and print the purge plan before the "nothing installed" early return | Help and dry-run name every class and file; the dry-run lists purge paths even when no plugin target exists; the CLI surface is unchanged |
| R-16 | P1 | Emit HEAD from the `ci` generator, regenerate the transcript at the release endpoint, and refresh the `ISSUES.md` status header from generated facts | The transcript identifies HEAD and records the current proof and smoke counts (193 steps at `e97dd20`, not the stale 192); no ledger claims zero open work while tracked entries remain |
| R-17 | P1 | Replace the removed `prove:state-namespace` command with the current state-path proof and mark historical occurrences as historical | Every command in the recovery guide executes or is explicitly labelled historical |
| R-18 | P2 | Record the test-architecture decision: add a minimal `tests/` layer or accept the proof-only architecture | The owner decision is recorded, the chosen surface is executable in the standard gate, and no document claims a directory that does not exist |
| R-19 | P2 | Publish a proof taxonomy and add behavior-focused regression proof for persistence/atomicity, consent, cron ownership, teardown and upstream compatibility | The taxonomy reports static, hybrid and runtime counts reproducibly; each high-risk path has an executed assertion that fails on the corresponding defect |
| R-20 | P2 | Define an evaluation-transcript retention policy with a durable disposition when raw text is not kept | Reviewers can identify which claims have raw evidence and why; no sensitive raw text is retained |
| R-21 | P1 | Remove the legacy v1 state-import clause from the `AGENTS.md` ownership boundary, or reintroduce a gated, proven lane | The `AGENTS.md` boundary names only the HMAC key read; historical plans may retain the term; the independence proof passes |
| R-22 | P1 | Correct the E-63 wording or implement the `part_rows` backfill | The register matches executable behavior; an upgrade proof starts from an existing configuration |
| R-23 | P1 | Re-measure E-66 after R-03, mark the 2026-11-24 figures as pre-remediation, and record the method | The entry states its measurement date, mitigation commit, current slope and method; the live multi-workspace measurement is recorded |
| R-24 | P1 | Add an executed proof for the `addagent` dynamic-agent permission default, including the browser fallback | A mutation of `agent-add-helpers.ts:70` to `allow` fails the proof stage |
| R-25 | P1 | Add the missing permission keys to the workspace-local variant files and record the key contract; preserve each file's model and existing grants | Every agent file carries the template keys; `opencode debug agents --standalone` shows an effective browser deny for every agent; no existing bash grant changes |

## 5. Qualified risks Q-01..Q-13

| ID | Status | Evidence at `e97dd20` | Action |
| --- | --- | --- | --- |
| Q-01 | OPEN | `http://localhost:3000/x` is blocked; `http://foo.localhost:3000/x` and `http://foo.localhost.:3000/x` return `null` from `isBlockedUrl` (`src/tools/web.ts:231-285`) | Block every `*.localhost` form and cover redirects and loopback variants |
| Q-02 | OPEN | `applyBootRepairs` has no `part_rows` write; only the fresh seed sets it; the live DB holds both shapes with zero orphans | Paired storage validation, then backfill existing configs |
| Q-03 | OPEN | `scripts/proof-log-isolate.ts` preserves an inherited `TAWASSUL_LOG_FILE`; the gate override is separate at `scripts/gate.ts:302` | Always give a direct proof run a fresh task-specific log path |
| Q-04 | OPEN, qualified | Outer lock in `state-persistence.ts` and inner `acquireStateLock()` in `StateManager.ts`; the inner call returns false while the outer lock remains held; no harm reproduced | Prove same-owner nesting does not release the outer lock early |
| Q-05 | OPEN, qualified | `await inFlight` has no wall-clock timeout; bounded by `MAX_AWAITED_SAVES`; a hang requires `doSave` itself to stall | Define a bounded save-completion policy |
| Q-06 | ACCEPTED, qualified | 195 proof files, 192 proof-stage steps, three fast/smoke auxiliary proofs; census: 166 runtime imports from `src`, 37 process-spawning proofs, 11 local helper imports, 10 conservative static-only proofs; the exact "85/195 text-only" ratio is refuted | Publish the taxonomy under R-19 |
| Q-07 | ACCEPTED, qualified | `tests/` does not exist; the proofs are the test surface; `AGENTS.md` only says a future `tests/` would be scanned and does not claim it exists, so no correction is required | Record the proof-only architecture under R-18 |
| Q-08 | ACCEPTED | Consent, cron ownership and derived-agent edges received late fixes (matrix items 49, 52, 85, 86, 88, 90, 94); those fixes are green at the endpoint; F-01 is the surviving consent edge | No new finding; use the history as regression-risk input |
| Q-09 | ACCEPTED | `src/utils/agent.ts:60-72` warns and returns `false`; unmanaged actors enter `runPipeline` and selected operations are refused; no bypass reproduced | Keep the guard and document it |
| Q-10 | ACCEPTED, informational | Raw per-agent transcripts were not persisted; only dispositions survive | Define the retention policy under R-20 |
| Q-11 | ACCEPTED, informational | `src/i18n/en.json` has 26 modifying commits (28 with rename following), 679 additions and 36 deletions; no missing key or locale failure reproduced | No action; watch the table |
| Q-12 | ACCEPTED, informational | `SHARED.md` has 57 frozen entries; `scripts/shared-parity.json` has 57 entries, 72 requirements, 59 current v2 anchors and 69 proof references; no anchor points into a v1 path | No action; the frozen source is by design |
| Q-13 | HOST-BOUND, accepted | The production host log records `Model unavailable: nvidia/deepseek-ai/deepseek-v4.1-flash` for one session (latest 2026-11-26T16:13:36Z); E-65 removed that model from every curated fallback; the session predates the fix and its model selection is frozen at session level | A new session or restart clears it; no plugin change |

## 6. Part II supplementary register C-1..C-7

| ID | Evidence | Status | Required action |
| --- | --- | --- | --- |
| C-1 | A 2026-10-28T05:31:17 batch of records shares a millisecond stamp and cycles through about 35 titles; it is a subset, not all 5000 records; `prove-record-digest-dedupe` asserts annotation-only dedupe and that the store keeps every entry | QUALIFIED, OPEN | Document the batch as annotation-only replay and add a replay-detection proof that fails on a duplicated fixture (T1/G1) |
| C-2 | `goals.jsonl` has 188 distinct lines for 7 IDs; each line is a distinct event; the 0-open board matches the final events | REFUTED | No repair; the former "one line per ID" gate is withdrawn |
| C-3 | `goals/goals.jsonl` detail starts with a non-English literal (`源自`); 38 occurrences confirmed; the file is gitignored (`.gitignore:4`) and is live state, not a shipped artifact | OPEN (live state) | Owner data cleanup or an explicit disposition; no source gate can cover it (T2/G2) |
| C-4 | `STABILITY.md` says 2026-10-29, 87 entries, 0 open, 102 proofs; live `ISSUES.md` has 106 headings with tracked entries and 192/195 proof counts at the audit | DUPLICATE of F-08 | Close with R-09/R-16; T3 is superseded |
| C-5 | Verification was blocked on 2026-11-26 by low memory and a QEMU process; the owner freed it on 2026-11-27, available memory reached 5040 MB, and full verification ran | CLOSED | No action |
| C-6 | `status` logs one `reviewer` error while `dashboard` reports `@reviewer` healthy; no timeline data was retained | QUALIFIED | Reconcile with evidence or mark the error historical (T6/G6) |
| C-7 | `prove-boot-budget` measured 2103 ms (fail) then 1785 ms (pass) against a 2000 ms bound on identical code; the fail-fast worker masked 88 of 192 proofs; the cleanup race is in `StateManager.ts:467` and `src/infra/disk-utils.ts:27` | QUALIFIED | Ten consecutive isolated runs if treated as a release gate; otherwise document the flake (T8) |

### Part II tasks T1..T8

| Task | Action | Disposition |
| --- | --- | --- |
| T1 | Rebuild or compact the record ledger; add a replay-detection proof | Open under C-1/G1 |
| T2 | Withdrawn as a repair (C-2 refuted); only strip the non-English literal | Open under C-3/G2 |
| T3 | Refresh `STABILITY.md` counts and list tracked entries | Superseded by R-09/R-16 |
| T4 | Record E-66 as a host-side boundary with #54140 and state the 5 s step cap | Covered by F-15/R-23 |
| T5 | Free memory, unpause, run the reproduction plan | Closed on 2026-11-27 |
| T6 | Reconcile the reviewer error flag | Open under C-6/G6 |
| T7 | Move the evaluation report into the repository tree | This register is the in-tree action record; the source audit remains outside the tree |
| T8 | Ten isolated `prove-boot-budget` runs | Optional; not a release gate unless C-7 is treated as one |

### Part II gates G1..G6

| Gate | Criterion |
| --- | --- |
| G1 | The bulk batch is documented as annotation-only replay with all distinct IDs retained; a proof asserts annotation-only dedupe and no new unexplained batch appears |
| G2 | `goals.jsonl` stays a distinct-line journal (188/188) and has zero non-English literals in goal detail |
| G3 | `STABILITY.md` headline counts equal live `ISSUES.md` and the generated proof marker, with tracked entries listed |
| G4 | Every fix cluster has a captured isolated proof output; at least one mutation per cluster fails as expected |
| G5 | Available memory is at least 1500 MB, the host is unpaused, and `npm run gate:fast` is green |
| G6 | The reviewer error is resolved with evidence or documented as historical |

## 7. Withdrawn and refuted claims

These claims were tested in Part II and must not be reopened without new
evidence:

| Claim | Verdict |
| --- | --- |
| "85 of 195 proofs are text-only" | Exact ratio refuted; the conservative static-only set is 10; the narrower assurance limitation remains Q-06 |
| "All 5000 records share one timestamp" | Refuted; the 2026-10-28T05:31:17 batch is a subset |
| "450 vs 451 commits" | Refuted; the difference is a missing final newline; the count is 451 |
| "`StateManager.ts` is missing" | Refuted; the file exists |
| "DB isolation mismatch" | Refuted as a defect; E-46 says the comparison is by design |
| "`AGENTS.md` claims a `tests/` directory exists" | Refuted; it only says a future `tests/` would be scanned |
| "SHARED parity is calibrated against the retired tree" | Refuted; 59 requirements have current v2 anchors and no anchor points into a v1 path |
| "Seventy commits after the last CI transcript" | Corrected to 34 commits after the transcript timestamp, or 37 after the calendar date |
| "`--purge` scope mismatch is major" | Severity reduced to minor; `--yes`, the exact-path refusal, and rename-not-delete bound the impact |
| "C-2 is a duplication defect" | Refuted; `goals.jsonl` is a journal with 188/188 distinct lines |

## 8. Fixed after the audit

| Change | Commit | Evidence |
| --- | --- | --- |
| Disabled-mode timer, listener and claim leak | `94ff3bf` | `releaseEarly` and `releaseClaimEarly` clean every early return; `prove-reload-live` has 54 assertions |
| Host 2.4.2 / 2.4.3 assessment | `e97dd20` | `auditedThrough` and `HOST_AUDITED` are 2.4.3; live `check:upstream` exits 0 |
| CI transcript refresh | `585fce3`, `94ff3bf` | 193 steps, dated 2026-11-29; no HEAD field yet (F-11 remains partial) |
| DB maintenance poll and stamp | `b269beb`, `e5778c3`, `f7020f6` | Poll is 24 h (two wakeups per day), stamps are keyed per canonical database, gap tolerance is 900 s, and the gap is anchored to the run start |
| Early-init cleanup | `94ff3bf` | Red probe measured `created=1, cleared=0` and `uncaught 0 -> 1`; the fixed build clears both |

The DB maintenance work is a **coverage gap in the audit**, not an audit
finding. At `6197584` the code used a 6-hour poll, one global
`last-run.stamp`, a gap measured from completion time, and no tolerance.

## 9. Coverage gaps and audit exclusions

### Coverage gaps in the audit

1. **DB maintenance scheduling.** The audit described the database lane as
   working and did not examine the poll cadence, the per-database stamp
   collision, the completion-time drift, or the missing tolerance. Fixed in
   `b269beb`, `e5778c3`, `f7020f6`.
2. **Live site version.** The site at
   `https://htoz27.github.io/Tawassul-V2/` serves `v0.1.7-experimental` while
   `origin/main` carries package version `0.1.8-experimental`. F-08 did not
   list this.
3. **2.4.3 and the `name` frontmatter.** Both postdate the audit. `e97dd20`
   audited 2.4.3; every live agent file has `name` equal to its filename, so the
   new host field cannot rename a live agent. This remains a candidate, not an
   adopted behavior.
4. **Reload memory.** The audit referenced E-66 only as context for teardown and
   did not confirm the per-workspace reload slope. Later work on timers,
   listeners and claims addressed part of it.
5. **Method caveats.** The verification marked F-02 "by source" without
   re-running the listener harness, did not fetch the hosted site for F-08, and
   did not recheck C-6.

### Owner decisions carried from the sources

| Decision | Source | Disposition in this register |
| --- | --- | --- |
| Free memory and unpause the host | Part II section 9 | Closed on 2026-11-27; full verification ran (C-5) |
| Leave Plan mode so the write tasks can land | Part II section 9 | Satisfied by this in-tree register and the P1 batch order |
| Confirm the report path | Part II section 9 | This register is the in-tree action record; the source audits remain outside the tree (T7) |
| Choose between a `tests/` layer and the proof-only architecture | R-18 | Open; owner decision, recorded as a P2 item |
| Decide whether to treat C-7 as a release gate | C-7/T8 | Open; optional unless the owner promotes it |
| Decide the `part_rows` backfill | R-11/Q-02 | Open; owner-gated after paired storage validation |

### Deliberately excluded operations

The audit did not perform these, so no claim in this register should be read as
evidence about them:

| Excluded operation | Consequence |
| --- | --- |
| Live supported-host restart or `host:refresh` | Reload behavior is covered only by isolated measurements |
| Real global installation and uninstallation | The global installer is covered by isolated trials, not a live install |
| Production database mutation | The live DB was read only |
| v1 tree execution | No v1 runtime evidence exists in this audit |
| Production state and credential stores | Only the permitted HMAC key read and local state paths were examined |
| End-to-end Firecrawl SSRF testing | Q-01 has no service-side exploit test |
| Native Windows and macOS execution | Only repository and historical receipt evidence was used |

## 10. Host-owned follow-ups

| Item | Status | Action |
| --- | --- | --- |
| E-59: `opencode run` waits for background jobs | Reproduced on 2.4.2; isolated `sleep 120` returned after 142 s with no cap | Keep D15 open; the release-smoke prompt starts no job, so its 60 s cap holds only while that stays true |
| E-60: host compaction beats the transfer gate | Confirmed structurally; the plugin cannot read the host buffer | Track as a host constraint; no plugin change |
| E-63 / Q-02: `part_rows` backfill | Live evidence exists; zero orphans | Owner-gated backfill under R-11; wording under R-22 |
| E-66: host tool-transform retention | Normal path bounded; roughly +8 MB per reload for one workspace; upstream #54140 | Track separately from F-03; do not attribute the host slope to the plugin teardown |
| Retired model in a live session (Q-13) | Host session state | New session or restart clears it; no plugin change |

## 11. Release gate and order

Do not accept a release until all of the following hold:

- R-01..R-05 are closed with isolated reproductions; R-14 stays closed.
- F-01..F-17 are rechecked at the release endpoint with proof anchors.
- C-1, C-3, C-6 and C-7 are closed or explicitly accepted with evidence;
  C-2 and C-5 stay closed/refuted.
- G1..G6 are satisfied.
- Full `npm run ci` is green at the endpoint in an isolated tree.
- `docs/CI-TRANSCRIPT.md` is regenerated, not hand-edited, and identifies HEAD.
- Live `npm run check:upstream` exits 0 with no unaudited release.
- The docs and ledgers match generated facts, including the live site version.
- The 95-commit coverage matrix in the audit has no unclassified open item.

Recommended order:

| Batch | Items | Reason |
| --- | --- | --- |
| 1 | F-13, F-09, F-12, F-14, F-15, F-17, F-08, site version | Small, low-risk, removes documentation contradictions |
| 2 | F-01, F-04 | Security boundary and exception containment |
| 3 | F-05, F-16, F-03, F-06, F-07, F-11 | Structural fixes and evidence |
| 4 | Q-01..Q-05, C-1, C-3, C-6, C-7 | Qualified risks and Part II closure |
| Final | Full `ci`, transcript, `check:upstream`, recheck F-01..F-17 and G1..G6 | Release gate |

## Appendix A — Evidence anchors

```text
F-01 probe at e97dd20
  rm -rf /                 true
  cat $(rm -rf /)          false
  cat `rm -rf /`           false
  cat "$(rm -rf /)"        false

F-04 mechanism
  timingSafeEqual(Buffer.from("a"*64, "hex"), Buffer.from("z"*64, "hex"))
  -> THREW ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH

F-10 live check
  npm run check:upstream -> exit 0
  aligned: no release newer than v2.4.3

F-12 dead command
  npm run prove:state-namespace -> Missing script
  replacement: scripts/prove-state-paths.ts (gate step "state-paths")

F-17 file audit
  8 of 12 files carry "browser: deny"; 4 omit it
  opencode debug agents --standalone -> 43 agents, 43 effective browser deny

Q-01 probe at e97dd20
  http://localhost:3000/x          blocked
  http://foo.localhost:3000/x      null
  http://foo.localhost.:3000/x     null

C-7 boot budget
  run A: 2103 ms -> FAIL against 2000 ms
  run B: 1785 ms -> PASS
```

## Appendix B — Finding to remediation map

| Finding | Remediation |
| --- | --- |
| F-01 | R-02 |
| F-02 | R-01 |
| F-03 | R-03 |
| F-04 | R-04 |
| F-05 | R-05 |
| F-06 | R-06, R-07 |
| F-07 | R-08 |
| F-08 | R-09, R-16 |
| F-09 | R-15 |
| F-10 | R-14 |
| F-11 | R-16 |
| F-12 | R-17 |
| F-13 | R-21 |
| F-14 | R-22, R-11 |
| F-15 | R-23 |
| F-16 | R-24, R-19 |
| F-17 | R-25 |
| Q-01 | R-10 |
| Q-02 | R-11 |
| Q-03 | R-12 |
| Q-04, Q-05 | R-13 |
| Q-06 | R-19 |
| Q-07 | R-18 |
| Q-10 | R-20 |
| C-1 | T1, G1 |
| C-2 | Withdrawn |
| C-3 | T2, G2 |
| C-4 | R-09, R-16 |
| C-5 | Closed |
| C-6 | T6, G6 |
| C-7 | T8 |

## Appendix C — Source coverage checklist

This register accounts for every item in the two source documents:

| Source section | Coverage |
| --- | --- |
| Part I confirmed findings `F-01..F-17` | Sections 2-4 |
| Part I qualified risks `Q-01..Q-13` | Section 5 |
| Part I remediation backlog `R-01..R-25` | R-01..R-05 and R-14 in sections 3-4; R-06..R-25 in section 4.1; mapping in Appendix B |
| Part I clean audit lanes | Not re-listed; the audit found no defect in the installer, DB ownership/retention, cron removal, ordinary state durability, host bridge, v1 independence, runtime browser deny, or normal-path teardown |
| Part I 95-fix coverage matrix | Not duplicated; the audit's section 7 is the record. No open item from it is omitted from this register |
| Part I host-owned follow-ups E-59, E-60, E-63, E-66 | Section 10 |
| Part II section 2 evidence inventory | Sections 6-7 (records, goals, issue register, proofs, handoffs, errors) |
| Part II section 3 `C-1..C-7` | Section 6 |
| Part II section 4 qualified/by-design/refuted items | Sections 6-7 and Q-02/E-58..E-60 under section 10 |
| Part II section 5 fix clusters | Sections 7-8; the clusters are claims, not reproductions, and are treated as such |
| Part II section 6 reproduction plan and mutations | Section 6 (C-1, C-7) and section 8 (mutation coverage) |
| Part II section 7 `G1..G6` | Section 6 and the release gate |
| Part II section 8 tasks `T1..T8` | Section 6 |
| Part II section 9 owner decisions | Section 9, "Owner decisions carried from the sources" |
| Part II withdrawn/refuted claims | Section 7 |
| Verification document `F-01..F-17`, `Q-01..Q-13`, `C-1/C-3/C-4/C-7` | Sections 2-7 |
| Overlap, dependency and non-regression analysis | Appendix D |

## Appendix D — Overlap, dependency and non-regression analysis

This appendix tests the backlog against the code at `e97dd20`. Its purpose is
to stop a fix in one item from silently breaking another feature, and to name
the items whose acceptance text cannot be met as written.

### D.1 Overlap groups

| Group | Items | Relationship | Consequence |
| --- | --- | --- | --- |
| G1 documentation truth | F-08, C-4, F-11, F-12 | C-4 is exactly F-08; F-11 and F-12 are the same evidence lane | One owner for the batch; C-4 is not tracked separately |
| G2 `part_rows` | F-14, Q-02, R-11, R-22 | One root: code has no backfill, the register implies one | R-11's decision gates the final R-22 wording |
| G3 teardown and memory | F-03, F-15, R-03, R-23 | R-03 changes the cleanup numbers R-23 measures | R-03 must land before R-23 |
| G4 dependency map | F-06, R-06, R-07 | One file, one output; the cap and the edge filter interact | Land together; change `MAX_FILES` and `DEPMAP_MAX_FILES` together |
| G5 agent permissions | F-16, F-17, R-24, R-25 | One surface; normalizing files can hide the helper default | R-24 proof must target the helper, then R-25 normalizes files |
| G6 purge contract | F-09, R-15 | One CLI contract | Text and dry-run only; do not split `--purge` |
| G7 disabled mode | F-02, R-01 | Env check is movable; the config check needs the context | Split the acceptance by path |
| G8 proof infrastructure | F-07, Q-03, R-08, R-12 | Watchdog cleanup and per-proof log path touch different files | Independent, but test in one run |
| G9 state durability | Q-04, Q-05, R-13 | Same lock and save subsystem | Tests first; no behavior change without a policy decision |
| G10 security parsers | F-01, Q-01, R-02, R-10 | Different parsers, no shared code | Share the regression harness, not the implementation |
| G11 generated counts | R-09, R-16, R-19, R-24 | New proofs change every count | R-19 and R-24 must land before R-09 and R-16 |
| G12 test architecture | Q-06, Q-07, R-18, R-19 | R-19's taxonomy depends on R-18's decision | R-18 first |

No pair of items requires contradictory code changes. The overlaps are
duplicates, shared root causes, or sequencing constraints.

### D.2 Hard and soft ordering

| First | Then | Why |
| --- | --- | --- |
| R-18 | R-19 | The taxonomy depends on whether a `tests/` wing exists |
| R-19, R-24 | R-09, R-16 | Every new proof changes the counts and the transcript |
| R-03 | R-23 | E-66 must be measured after the teardown budget changes |
| R-11 | R-22 (final wording) | The register wording depends on the backfill decision |
| R-24 | R-25 | A file-only proof can pass while the helper default is wrong |
| R-06 | R-07 (or same commit) | The cap hides the files whose edges R-06 filters |
| R-20 | R-05 | The privacy inventory must state the transcript retention policy |
| R-01 | R-03 (soft) | Early exits added by R-01 must use whatever cleanup budget R-03 defines |

### D.3 Non-regression assessment

| Item | Verdict | Concrete risk at `e97dd20` | Required mitigation |
| --- | --- | --- | --- |
| R-01 | **Resolved by scoping** | `isConfigDisabled` reads `ctx.configManager.config` through `ConfigFacade` (`context-class.ts:495`, `config-facade.ts:14`); the manager is built inside the constructor (`context-class.ts:448`). The constructor also prepares project state and locks (`plugin-init.ts:618`). The original "zero state writes on both paths" was impossible without a new pre-context reader | Keep the env check first; keep handlers before the constructor for crash logging; on the config path accept net-zero listeners, no timer, no DB arm, no prewarm, and released claim. Add a pre-context reader only with owner approval |
| R-02 | Safe with care | `TOKEN_PATTERN` strips quote context (`limits.ts:67-77`); a naive `$()` regex would treat single-quoted literals and `$((1+2))` as substitutions | Extract only in unquoted and double-quoted regions, skip single quotes and escapes, balance nesting, depth-limit; test `echo '$(rm -rf /)'`, `$((1+2))`, `${x}` and nested forms |
| R-03 | Safe with care | Each step gets the full 5 s (`setup.ts:629-658`) and the cleanup has about 12 steps; dividing the budget evenly would abort a legitimate 1.5 s step | Use one deadline and `min(5000, deadline - now)` per step; detach late work; measure the normal total first |
| R-04 | **Safe** | `hmacVerify` already validates `/^[0-9a-f]{64}$/` and catches comparison errors (`crypto.ts:346-355`); `hmacVerifyReadOnly` is a copy that omits both (`:383-389`) | Mirror the existing writable implementation; no behavior change for generated lowercase signatures |
| R-05 | Safe | A mechanical field check can churn on every schema addition | Drive it from the declared persisted schema and allowlist; coordinate with R-20 |
| R-06 | **Risky** | `IMPORT_REGEX` already matches `import type` and discards the marker (`dependency-map.ts:12`); `buildDepGraph` drops `isTypeOnly` (`:147`; `ast-service.ts:140,469`). A naive exclusion also hides mixed `import { type X, Y }`, which is a runtime edge | Use `isTypeOnly` in AST mode; exclude pure `import type`/`export type` only; keep mixed imports; add a mixed-import fixture |
| R-07 | Safe with care | `MAX_FILES` (`dependency-map.ts:15`) and `DEPMAP_MAX_FILES` (`read-cache/policy.ts:12`) are two separate 300 caps | Raise or remove both; report truncation explicitly |
| R-08 | Safe | `process.exit(1)` in the watchdog skips the `finally` cleanup (`gate.ts:497`, `:510-515`) | Run the synchronous directory removal before exit |
| R-09 | **Risky** | Historical entries in `ISSUES.md`, `RECOVERY-20261025.md`, `dev/` and this register carry old counts; a global stale-count gate would fail forever | Scope the check to generated markers and current-status files (`features`, `architecture`, `limitations`, `STABILITY`, `REMAINING-WORK`, the `ISSUES.md` header) |
| R-10 | Safe | Blocking every `*.localhost` must not overmatch `foo.localhost.evil.com` | Match the exact hostname suffix after normalization |
| R-11 | **Risky** | `applyBootRepairs` splices the agent section to preserve formatting (`opencode-config.ts:408-429`); a parse/stringify backfill would strip JSONC comments | Use the existing splice approach for `experimental.part_rows`; prove an upgrade with comments and unrelated keys unchanged |
| R-12 | Safe with care | `proof-log-isolate.ts:4-6` only sets the variable when it is undefined; always overriding removes a developer's explicit target | Override in the proof entry; keep the gate's explicit path; document the direct command |
| R-13 | Safe if test-only | A bounded save policy can drop a pending write | Prove nesting first; any production change needs an owner decision and a defined outcome |
| R-15 | Safe if text-only | Splitting `--purge` into three flags breaks the documented CLI | Keep `--purge`, enumerate the three classes and five paths, and remove the early return at `install-global.ts:1556` so the dry-run prints them |
| R-16 | Safe with care | The backlog text says 192 proof steps; the endpoint has 193. The generator has no HEAD field | Update the acceptance to the current set; emit HEAD from the generator, never hand-edit |
| R-17 | Safe | `prove-state-paths.ts` is directly runnable | Point the guide at `bun scripts/prove-state-paths.ts` |
| R-18, R-19 | Safe | Process and proof additions only | R-18 then R-19 |
| R-20 | Safe | Policy only | Land before R-05 |
| R-21 | **Resolved by scoping** | `git grep LEGACY_READS` matches `AGENTS.md:68`, `dev/RELEASE-0.1.0-PLAN.md:285,308` and this register; a literal empty-grep gate can never pass | Scope the acceptance to the `AGENTS.md` ownership boundary and keep historical mentions labelled |
| R-22 | Safe | Text only | Sequence after R-11, or state explicitly that no backfill exists |
| R-23 | Safe with care | Figures change after R-03 | Measure last and name the method |
| R-24 | Safe | Proof-only | Mutate `agent-add-helpers.ts:70` (`?? "deny"`) and require a failure |
| R-25 | Safe with care | The variants differ from the base by more than the missing key: `analyst-beam-free.md` also omits `"git remote -v": allow` (`analyst.md:40`) | Add only the missing permission keys; never copy the whole template |
| C-1 | Safe | Rewriting the record ledger would mutate live state without evidence of duplication | Document the batch and add a fixture proof; do not compact |
| C-3 | **Not a repository defect** | `goals/goals.jsonl` is gitignored (`.gitignore:4`); the 38 literals are live state | Owner data cleanup or an explicit disposition; no source gate can cover it |
| C-7 | Safe | Raising the 2000 ms bound would hide the flake | Ten isolated runs; no code change without a measured cause |

### D.4 Acceptance corrections applied

The main tables in sections 2-4 already carry the applied criterion. This table
is the change record; if it ever disagrees with a main table, the main table wins.

| Item | Original wording | Applied criterion |
| --- | --- | --- |
| R-01 | Zero new listeners and no state writes on both disabled paths | Env path: zero listeners, zero maintenance, no state writes, no claim. Config path: net-zero listeners after release, no timer, no DB arm, no prewarm, released claim, no writes after the check |
| R-06 | No type-only cycles | Pure type-only edges excluded; mixed imports stay runtime; a mixed fixture proves no real cycle is hidden |
| R-09 | The docs gate rejects stale counts everywhere | The gate rejects stale generated markers and current-status counts; historical registers are exempt |
| R-16 | The transcript records 192 proof steps | The transcript records the current proof set and identifies HEAD |
| R-21 | `git grep LEGACY_READS` is empty | The `AGENTS.md` ownership boundary contains no legacy-import clause; historical plans may retain the term |
| R-25 | Normalize the four files to the template | Add the missing permission keys only; preserve each file's model and existing bash grants |

### D.5 Revised execution order

| Batch | Items | Property |
| --- | --- | --- |
| 0 | R-04, R-08, R-15 (text and dry-run), R-17, R-21 (scoped), R-22 (text), R-25 (key only) | No runtime behavior change |
| 1 | R-24 (proof), R-01 (env-first and net-zero), R-02, R-10 | Security boundary and kill switch |
| 2 | R-03, R-06 with R-07, R-12, R-05 with R-20 | Structural fixes with measured budgets |
| 3 | R-18, R-19, R-09, R-16, R-11 (owner), R-23 (last) | Counts, evidence, register truth |
| 4 | R-13 tests, C-1, C-3, C-6, C-7 | Qualified risk closure |
| Final | Full `ci`, transcript, `check:upstream`, recheck `F-01..F-17` and `G1..G6` | Release gate |

The batch order deliberately puts every documentation-only change before the
runtime changes, so a regression in behavior cannot be confused with a
documentation drift.

## Appendix E — Integration engineering evaluation

This appendix applies the integration-engineer method to the register and to
the proposed solutions. It separates what is written from what has been
executed. No remediation code is implemented at this endpoint.

### E.1 Evidence levels reached

| Level | State at `e97dd20` |
| --- | --- |
| Implemented | The register and its manifest classification only; no remediation code |
| Connected | The register links finding, evidence anchor, fix, acceptance, dependency and risk in one file |
| Executed | `check-docs`, `check-public-tree`, `gate:fast`, `npm run verify` and `npm run check:upstream` ran with exit 0 |
| Tested | The gate checks above passed; no fix-specific regression test exists because no fix is implemented |
| Verified | The document and its classification: VERIFIED. The proposed solutions: NOT VERIFIED |

### E.2 Invariants and preserved contracts

| Area | Invariant that must stay true | Solution as written | Contract status |
| --- | --- | --- | --- |
| Disabled mode | No observer installed when disabled; constructor faults still logged | Env check first, handlers kept before constructor, net-zero on config path | Preserved with scoped acceptance |
| Consent | Benign commands stay allowed; single-quoted literals are data | Quote-aware recursive extraction with depth limit | Preserved if the stated constraints are implemented |
| Teardown | Normal steps keep the 5 s budget; host cap is not exceeded | One deadline with `min(5000, remaining)` and detached late work | Preserved |
| HMAC | Generated lowercase signatures verify; malformed input returns `false` | Mirror the existing `hmacVerify` regex and catch | Preserved |
| Dependency map | Mixed imports are runtime edges; all files are reported | `isTypeOnly` plus both 300 caps | Preserved if implemented as stated |
| Purge | `--purge` and the kept agent roster survive | Text and dry-run only | Preserved |
| Agent permissions | Browser deny for every agent | Add missing keys only; keep model and bash grants | Preserved; the host fallback already denies browser |
| Boot repair | JSONC comments and unrelated keys survive | Splice-based edit | Preserved if implemented as stated |
| Proof gate | Watchdog leaves no temporary proof directory | Synchronous removal before exit | Preserved |
| Privacy | Every active persisted field is listed | Schema-driven inventory plus transcript policy | Preserved |
| DB maintenance | 24 h poll, 900 s tolerance, per-database stamp | Explicitly out of scope for every proposed fix | Preserved |

### E.3 Functional integration paths today

Classification follows the executed path, not the existence of a source file.

| Fix | Path | Observed gap | Classification |
| --- | --- | --- | --- |
| R-01 | Host init → `initPlugin` → passive check and handlers → env check → context → config check → DB arm | The env kill switch is reached after three side effects | CONFIRMED DISCONNECTED |
| R-02 | Shell tool → `requiresConsent` → `isDangerousCommand` → `splitSegments` → `analyzeSegment` | Substitution payload never reaches segment analysis | CONFIRMED DISCONNECTED |
| R-03 | Host dispose → returned cleanup → `runCleanup` → `boundCleanupStep` | No aggregate link from the step loop to the host deadline | INCOMPLETE |
| R-04 | State load → `hmacVerifyReadOnly` → length check → `timingSafeEqual` | The regex and catch path in `hmacVerify` is not used here | INCOMPLETE |
| R-05 | Persisted fields → `docs/privacy.md` | Two services persist without an inventory entry | INCOMPLETE |
| R-08 | Gate watchdog → `process.exit` → `finally` | Cleanup is not on the timeout path | CONFIRMED DISCONNECTED |
| R-24 | Dynamic agent add → `agentConfigFor` → permission default | Helper is connected; no proof imports it | SUSPECTED UNUSED coverage |
| R-25 | Agent files → host roster → effective permissions | Host denial comes from two defaults, not from four files | INCOMPLETE |

### E.4 Feature conflicts on shared resources

| Shared resource | Items | Interaction after the corrected acceptance |
| --- | --- | --- |
| Generation counter and quiet-mode module state | R-01 | The current env return already precedes instance supersede; moving the env check earlier does not change that |
| `cleanupCompletion` and `disposed` flags | R-03, R-01 | Keep both guards; no second cleanup may start |
| Coexistence claim | R-01 | `releaseClaimEarly` stays on the config path |
| JSONC formatting | R-11 | Splice edit only; no parse/stringify |
| Proof log directory and gate override | R-08, R-12 | Distinct files, shared temporary resource; test in one run |
| Generated counts and proof manifest | R-09, R-16, R-19, R-24 | Order: R-18 → R-19/R-24 → R-09 → R-16 |
| Live project configs | R-11, R-22 | Owner decision first, wording second |

No unresolved conflict remains after the acceptance corrections in D.4. Three
items stay owner-gated: R-11, R-13 behavior change and R-18 architecture.

### E.5 Approval gates before implementation

| Action | Reason |
| --- | --- |
| R-11 backfill | Writes existing project configuration files |
| R-13 policy change | A bounded save policy can drop a pending write |
| R-18 architecture | Adds or formally accepts a `tests/` wing |
| R-15 flag split | Rejected; would break the documented CLI |
| C-1 ledger rewrite | Rejected; would mutate live records without evidence |
| C-3 literal removal | Edits gitignored live state |
| Live site version | Requires credentials; the push is blocked by 401 |

### E.6 Engineering status

- STATUS: **PARTIALLY VERIFIED**. The single register and its classification are
  verified; the remediation solutions are designs, not implemented or tested
  paths.
- CHANGES: one document plus one manifest classification line; no source code.
- INTEGRATION: paths above traced from interface to observable result. Nothing
  is claimed as connected after a fix that has not been written.
- TESTS: `check-docs` OK, `check-public-tree` OK (874 public / 45 internal / 0
  unclassified), `gate:fast` PASS 16/16, `npm run verify` exit 0,
  `check:upstream` exit 0. Independent verification handoff H-2547 is open.
- REGRESSION: no source behavior changed, so no source regression was possible;
  the DB-maintenance cadence, HMAC writable path, host permission defaults and
  the 193-step proof set were checked as baselines and remain intact.
- REMAINING ISSUES: 14 open findings, 2 partial, R-11/R-13/R-18 need owner
  decisions, and every proposed fix still needs execution evidence.
- TRIAL: Appendix F records the isolated remediation trial. Its evidence does
  not change this endpoint verdict or the owner gates in E.5. Appendix G
  records the safe subset that landed afterwards.

## Appendix F — Isolated remediation trial (2026-11-30)

This appendix records the isolated trial. Nothing here is committed to the main
tree or installed in a host, and the endpoint verdict at the top of this
register does not change.

Evidence levels used below:

- **Verified** — the acceptance criterion was met by executed evidence in the
  trial tree.
- **Tested, not verified** — behavior was executed, but at least one acceptance
  clause was not observed.
- **Implemented only** — the change exists and the documentation gate is green;
  no behavior evidence was collected.
- **Not implemented** — owner-gated or deliberately excluded.

### F.1 Isolation and resume

- Trial tree: `/tmp/opencode/tawassul-trial-r2` — a fresh full copy of the
  working tree at `e97dd20`, including the staged register and manifest. This
  round replayed every fix from scratch to test reproducibility.
- Replay: `/tmp/opencode/replay-fixes.py` applies the set and stops at the known
  two-site AST import replacement; `/tmp/opencode/replay-fixes-2.py` completes
  it. Shared-parity anchors and generated proof counts are regenerated
  afterwards.
- `gate:fast` environment:
  `XDG_CONFIG_HOME=/tmp/opencode/r2-config`,
  `XDG_DATA_HOME=/tmp/opencode/r2-data`,
  `OPENCODE_DB=/tmp/opencode/r2-data/opencode.db`,
  `TAWASSUL_V2_STATE_DIR=/tmp/opencode/r2-state`.
- `npm run ci` environment: unset `XDG_DATA_HOME`, `TAWASSUL_V2_STATE_DIR` and
  `OPENCODE_DB`; set `HOME=/tmp/opencode/r2-home`,
  `XDG_CONFIG_HOME=/tmp/opencode/r2-config`,
  `XDG_STATE_HOME=/tmp/opencode/r2-state-home`,
  `XDG_CACHE_HOME=/tmp/opencode/r2-cache`, and
  `TAWASSUL_OPENCODE_BIN=/home/htoz/.config/ai.opencode.desktop/cli/2.4.3-x64/opencode-cli`.
- If `/tmp` is cleared, recreate the copy and replay F.4 from the main tree; the
  main tree still holds only the register and the manifest classification.

### F.2 Fixes applied and evidence level

| Item | Surface | Executed evidence | Level |
| --- | --- | --- | --- |
| R-01 | `src/bootstrap/plugin-init.ts` | Env check moved before the passive check and before the handler refcount increment; `prove-reload-live` 54 assertions; two-instance probe shows a disabled init leaves the active instance's handlers intact | Verified |
| R-02 | `src/hooks/guards/shared/limits.ts` | 16-case consent matrix, zero mismatches (wrappers, quotes, substitutions, segments) | Verified |
| R-03 | `src/v2/setup.ts` | `prove-cleanup-bound` 13 assertions; 11 of 11 steps, 246.8 ms total, no abandoned or failed step | Verified |
| R-04 | `src/utils/crypto.ts` | 5-case HMAC probe: valid, non-hex, uppercase, short and empty signatures all return `false` without throwing | Verified |
| R-05 | `docs/privacy.md` | Usage ledger, tool-run log and evaluation transcripts added to the field and retention tables; docs gate green | Implemented only; no mechanical field check |
| R-06 | `src/tools/dependency-map.ts` | Pure type-only import hidden; mixed and dual type+runtime imports keep the edge in both regex and AST modes; real cycle detected | Verified |
| R-07 | `src/tools/dependency-map.ts` | 801-file scan reports the 800-file cap and the truncation notice | Verified |
| R-08 | `scripts/gate.ts` | Forced-budget stage fails and leaves zero `tawassul-gate-proofs-*` directories; the exact watchdog `process.exit` branch was not reached | Tested, not verified |
| R-09 | `docs/features.md`, `docs/architecture.md`, `docs/limitations.md`, `STABILITY.md`, `REMAINING-WORK.md`, `ISSUES.md` | Generated marker drift is rejected and the restored marker is accepted; current-status counts refreshed to 197 files / 194 steps | Tested for generated markers; current-status counts are manual |
| R-10 | `src/tools/web.ts` | 8-case SSRF probe plus `prove-web-ssrf` 39 assertions (localhost variants, loopback, redirects) | Verified |
| R-11 | `src/utils/opencode-config.ts` | Splice backfill applied once, comment and unrelated key preserved, respects an existing `true`, idempotent, no duplicate key | Verified in trial; landing stays owner-gated by the paired storage check |
| R-12 | `scripts/proof-log-isolate.ts`, `scripts/gate.ts` | Inherited `TAWASSUL_LOG_FILE` replaced with a fresh proof path; `KEEP=1` preserves the gate path | Verified |
| R-13 | none | Not implemented; the bounded save policy needs an owner decision | Not implemented |
| R-14 | none | Closed at the endpoint | Closed |
| R-15 | `scripts/install-global.ts` | Help names config, state and data classes and states that the roster is kept; dry-run lists 5 archive paths; old wording absent; roster keep line present | Verified |
| R-16 | `scripts/gate.ts` | Final transcript records `- head: e97dd20` and the current proof and smoke counts | Verified |
| R-17 | `RECOVERY-20261025.md` | Replacement `prove-state-paths` command executed and passed | Verified |
| R-18 | `docs/architecture.md` | Proof-only architecture recorded as the chosen surface; the standard gate executes it | Implemented only; explicit owner sign-off is not recorded |
| R-19 | `docs/architecture.md` | Taxonomy published; class counts are not reproduced by a script, and only R-24 carries a seeded-failure assertion | Partial |
| R-20 | `docs/privacy.md` | Transcript disposition policy and conditional raw-text retention stated | Implemented only; no runtime retention check |
| R-21 | `AGENTS.md` | Legacy state-import clause removed from the ownership boundary only; independence proof passed in the smoke stage | Verified |
| R-22 | `ISSUES.md` | E-63 wording corrected to match the splice backfill; upgrade probe starts from an existing config with comments and unrelated keys | Verified after the correction below |
| R-23 | `ISSUES.md` | E-66 marked pre-remediation with date and method; no live multi-workspace re-measurement | Partial |
| R-24 | `scripts/prove-agent-add-default.ts`, manifest, catalog, shards | `PROOF PASS` across 7 templates; a `deny` to `allow` mutation of the helper now fails the proof; helper restored byte-identically | Verified |
| R-25 | four workspace agent files | Each file adds exactly `browser: deny` and keeps its model; `opencode debug agents --standalone` reports 43 agents and an effective browser deny for all four variants | Verified |

### F.3 Verification results

- `npm run gate:fast`: PASS, 16 of 16 steps, 197 proof files and 194 proof
  steps. This was re-run after the final documentation correction in F.5.
- `npm run ci`: exit 0 — fast 16/16 (23,979 ms), proofs 194 steps across 197
  files (467,949 ms), smoke 6/6 (51,767 ms). The transcript identifies HEAD
  `e97dd20`; the embedded content SHA is `80bb9dd4993c`.
- The final `ci` ran before the one-sentence E-63 correction in F.5; that
  correction is documentation-only and `gate:fast` was re-run after it.
- Targeted probes:
  - two-instance disabled-init probe: PASS;
  - combined probe: 43 assertions, 0 mismatches (16 consent, 8 SSRF, 5 HMAC,
    6 boot-repair backfill, 8 dependency-map);
  - 801-file truncation probe: PASS;
  - phase 3 targeted checks: 0 failures (R-17, R-15, R-12, R-08, R-24
    mutation, R-25 file diff, R-09 stale marker);
  - host inspection: `opencode debug agents --standalone` under an isolated
    HOME and XDG set returned 43 agents; the four variants each report
    `browser` `deny`.
- Two earlier `ci` attempts failed for environment reasons, not code: an
  inherited `XDG_DATA_HOME` broke `prove-d05`, and a scratch HOME hid the host
  binary from `prove-model-failover-e2e`. Both are corrected in F.1.

### F.4 Changed files in the trial tree

```text
AGENTS.md, ISSUES.md, RECOVERY-20261025.md, REMAINING-WORK.md, STABILITY.md,
TRIAGE.md, docs/CI-TRANSCRIPT.md, docs/SHARED-PARITY.md, docs/architecture.md,
docs/features.md, docs/limitations.md, docs/portable-context-handoff.md,
docs/privacy.md, docs/release-notes-0.1.8.md, docs/validation.md,
scripts/gate-manifest.json, scripts/gate.ts, scripts/install-global.ts,
scripts/proof-log-isolate.ts, scripts/proof-shards.json,
scripts/prove-proof-catalog.ts, scripts/shared-parity.json,
scripts/prove-agent-add-default.ts (new),
src/bootstrap/plugin-init.ts, src/hooks/guards/shared/limits.ts,
src/services/read-cache/policy.ts, src/tools/dependency-map.ts,
src/tools/web.ts, src/utils/crypto.ts, src/utils/opencode-config.ts,
src/v2/setup.ts
```

The staged register and manifest classification were copied from the main tree
and are not trial fixes.

### F.5 Defects found by integration testing

1. The first substitution extractor missed `cat "$(rm -rf $(echo /))"` because
   the protected target was itself a substitution. Fixed by treating `$(` and
   backticks inside a destructive command's arguments as protected; the matrix
   then passed.
2. Inserting helpers into `opencode-config.ts` shifted two shared-parity
   anchors; refreshed with `bun scripts/check-shared-parity.ts --write`.
3. Adding the R-24 proof required updating the proof catalog pin, proof shards,
   release counts and generated markers.
4. **R-01 regression.** The first version called `releaseEarly()` on the
   disabled path before `errorHandlerRefCount += 1` ran. A disabled init then
   decremented the count owned by an active instance and removed its global
   handlers. A two-instance probe reproduced it (`after-disabled=0/0`); the fix
   returns before `releaseEarly`, and the probe now reports `1/1` and passes.
5. **R-06 regression.** Filtering type-only imports by collecting specifiers and
   deleting them removed a genuine runtime edge when the same module also had a
   mixed import. The combined probe reproduced it; the fix adds `(?!type\b)` to
   the runtime import regex and removes the type-only set. Both regex and AST
   modes now keep the edge.
6. **R-24 proof weakness.** Every template already defines `browser: "deny"`,
   so mutating the helper default to `allow` changed no observable result. The
   proof now deletes the key from one template, asserts the fallback returns
   `deny`, and restores it; the mutation then fails the proof.
7. **R-22 wording contradiction.** The trial implemented the R-11 backfill but
   E-63 still said the backfill "is not part of the current boot repairs". The
   sentence now states that the boot repair performs the splice backfill and
   that landing it requires the paired storage check.
8. `prove-d05` inherits `XDG_DATA_HOME`; the `ci` environment must leave it
   unset.
9. `prove-model-failover-e2e` needs `TAWASSUL_OPENCODE_BIN` when HOME is a
   scratch directory.
10. Adding the R-24 proof made the current-status counts stale (196/193 in four
    files); they were refreshed to 197/194.

### F.6 Acceptance gaps

- **R-05** has documentation coverage only; no mechanical check drives the
  privacy inventory from the declared persisted schema.
- **R-08** did not reach the watchdog `process.exit` branch; the step timeout
  fires first in the forced-budget probe.
- **R-09** enforces generated markers, but the current-status counts in
  `ISSUES.md`, `REMAINING-WORK.md`, `STABILITY.md` and `docs/features.md` are
  still updated by hand.
- **R-12** documents `TAWASSUL_LOG_FILE_KEEP` only in the register and the gate
  scripts; user documentation does not name it.
- **R-18** records the proof-only architecture but not an explicit owner
  decision; the register still lists it as owner-gated.
- **R-19** has no reproducible class counts and only one seeded-failure
  assertion (R-24); persistence, consent, cron ownership, teardown and upstream
  compatibility still lack seeded-failure assertions.
- **R-20** is a policy statement without a runtime retention check.
- **R-23** has no live multi-workspace measurement after the teardown change.
- **R-11** is implemented in the trial but may not land before the owner's
  paired storage validation.
- **R-13** remains owner-gated.
- Independent verification is unavailable: `H-2547` is still pending to
  `@tester`, which is unhealthy, and `self_heal` returned an unknown class. All
  results above are self-verified gate evidence.

### F.7 Trial verdict

- STATUS: **IMPLEMENTED AND GREEN IN ISOLATION; NOT VERIFIED FOR LANDING.**
  Sixteen remediations have executed evidence, three are implemented only
  (R-05, R-18, R-20), four are partial (R-08, R-09, R-19, R-23), R-14 is closed
  at the endpoint, and R-13 is not implemented. The endpoint remains
  **NOT SAFE / NOT APPROVED** because no fix has landed in the main tree.
- CHANGES: 30 modified files and one new proof in the trial copy; the main tree
  still holds only the register and the manifest classification.
- INTEGRATION: every fix was traced from its caller to its observable result;
  the two regressions in F.5 were found on those paths and fixed before the
  final `ci`.
- TESTS: final `ci` exit 0 (fast 16/16, proofs 194 steps, smoke 6/6), targeted
  probes 0 mismatches, host roster inspection passed. `gate:fast` was re-run
  after the last documentation sentence.
- REGRESSION: no main-tree behavior changed. In the trial, the R-01 and R-06
  regressions were caught and fixed; the DB-maintenance 24 h poll and 900 s
  tolerance, the HMAC writable path, the host permission defaults and the
  193-step endpoint baseline were checked as invariants and remain intact.
- REMAINING: the acceptance gaps in F.6, the owner gates in E.5, and the open
  findings at the endpoint.

## Appendix G — Safe subset landed in the main tree (2026-11-30)

This appendix records the landing that followed the isolated trial. The base
commit is `e97dd20`; the landing is in a new commit on top of it and is not
installed in a host.

### G.1 Landing policy

Only items with executed evidence and no owner gate were applied. The excluded
items are:

- **R-11** — writes existing project configuration files; it still needs the
  owner's paired storage check.
- **R-13** — a bounded save policy can drop a pending write; owner decision.
- **R-18** — choosing the proof-only architecture is an owner decision.
- **R-22** — no text change was needed, because R-11 did not land and the
  endpoint wording already matches the code.

R-19 landed as a descriptive taxonomy only. It does not claim the R-18
decision, and its acceptance remains partial: there are no reproducible class
counts and only R-24 has a seeded-failure assertion.

R-09 landed as refreshed current-status counts only. It does not add the
mechanical stale-count gate.

R-23 landed as a pre-remediation label and an honest trial note. The live
multi-workspace re-measurement is still pending.

### G.2 Landed items

| Item | Surface | Evidence carried into the landing |
| --- | --- | --- |
| R-01 | `src/bootstrap/plugin-init.ts` | Env check first; two-instance disabled-init probe in the main tree; `prove-reload-live` in the gate |
| R-02 | `src/hooks/guards/shared/limits.ts` | 16-case consent matrix in the main probe, zero mismatches |
| R-03 | `src/v2/setup.ts` | `prove-cleanup-bound` 13 assertions; aggregate deadline |
| R-04 | `src/utils/crypto.ts` | 5-case HMAC probe in the main probe, zero mismatches |
| R-05 | `docs/privacy.md` | Three persisted datasets added to the inventory and retention tables |
| R-06, R-07 | `src/tools/dependency-map.ts`, `src/services/read-cache/policy.ts` | 8-case depmap probe; type-only filtering in regex and AST modes; 800-file cap with a truncation notice |
| R-08 | `scripts/gate.ts` | Synchronous proof-directory cleanup installed; the trial's forced-budget probe left zero `tawassul-gate-proofs-*` directories |
| R-09 | Current-status documents | Counts refreshed to 197 proof files and 194 steps |
| R-10 | `src/tools/web.ts` | `.localhost` suffix blocked; `prove-web-ssrf` in the gate; 8-case SSRF probe |
| R-12 | `scripts/proof-log-isolate.ts`, `scripts/gate.ts` | Inherited log path overridden; the gate keeps its explicit path via `KEEP=1` |
| R-15 | `scripts/install-global.ts` | Help, consent and dry-run name the config, state and data classes and keep the roster |
| R-16 | `scripts/gate.ts`, `docs/CI-TRANSCRIPT.md` | Transcript records HEAD `e97dd20` and the current proof and smoke counts |
| R-17 | `RECOVERY-20261025.md` | Dead command replaced with `bun scripts/prove-state-paths.ts` |
| R-19 | `docs/architecture.md` | Proof taxonomy published; partial acceptance |
| R-20 | `docs/privacy.md` | Transcript disposition and conditional raw-text retention |
| R-21 | `AGENTS.md` | Legacy state-import clause removed from the ownership boundary |
| R-23 | `ISSUES.md` | E-66 marked pre-remediation; trial note states the pending live measurement |
| R-24 | `scripts/prove-agent-add-default.ts`, manifest, catalog, shards | Executed proof across 7 templates; the `deny` to `allow` mutation fails |
| R-25 | Four workspace agent files | Initial landing added `browser: deny`; G.6 withdraws it and sets `browser: allow` for every agent |

### G.3 Verification

- `npm run gate:fast`: PASS, 16 of 16 steps, 197 proof files and 194 proof
  steps.
- `npm run ci`: exit 0 — fast 16/16, proofs 194 steps, smoke 6/6. The generated
  transcript identifies `e97dd20`.
- Main-tree targeted probes: R-01 disabled-init probe PASS (handlers before
  0/0, after first 1/1, after disabled 1/1); R-07 801-file truncation PASS;
  combined probe 37 assertions with zero mismatches (16 consent, 8 SSRF,
  5 HMAC, 8 depmap).
- `npm run prove:independence`: PASS. `npm run check:parity`: PASS, 57
  entries and 72 requirements.
- Trial-only evidence not re-executed in the main tree: phase-3 targeted
  checks and the host roster inspection (43 agents with an effective browser
  deny; historical, because G.6 replaces the deny contract).
- The four workspace agent files are gitignored, so R-25 is a live workspace
  change rather than tracked commit content.

### G.4 Remaining gates

- R-11, R-13 and R-18 need owner decisions before landing.
- R-08 did not reach the watchdog `process.exit` branch; the step timeout fires
  first in the forced-budget probe.
- R-09 still lacks a mechanical check for the current-status counts.
- R-19 still lacks reproducible class counts and seeded-failure assertions for
  persistence, consent, cron ownership, teardown and upstream compatibility.
- R-23 still lacks a live multi-workspace measurement.
- The R-25 deny contract is withdrawn by G.6; the host reload and the live
  allow verification are pending.
- Independent verification remains unavailable: `H-2547` is pending to
  `@tester`, which is unhealthy.

### G.5 Status

The endpoint verdict remains **NOT SAFE / NOT APPROVED at `e97dd20`**. The safe
subset is applied in the landing commit on top of it and is green in the main
tree; a fresh audit at that commit is required before the verdict can change.

### G.6 Owner correction — browser access for every agent (2026-11-30)

The owner rejected the browser-deny contract after the safe subset landed:
depriving every agent of the browser is a defect, not a hardening measure,
because evaluation and research tasks need the browser. This section withdraws
the F-17/R-25 deny acceptance and replaces it with an allow contract.

The correction is global:

- `src/core/agent-data.ts` renders `browser: allow` for every base role.
- `src/scripts/gen-opencode-config.ts` fills a missing browser key with
  `allow` on base, model-overridden and role-prefixed agents; `tawa` and
  `addagent` carry `allow`.
- `src/tools/agent-add-helpers.ts` uses `allow` as the fallback for a template
  without a browser key.
- The generated `.opencode/agents/*.md` files and `opencode.json` carry
  `browser: allow` for all 36 configured agents.
- `prove-first-boot-seed`, `prove-agent-add-default` and
  `prove-gen-merge-guards` now assert the allow default and the allow fallback.

This supersedes R-25's acceptance line "the host reports browser deny for every
agent". The key contract is now: every base role, `tawa`, `addagent` and every
derived variant allow the browser; a template without the key falls back to
allow.

Evidence: `check:config` OK, `check:agents` OK (8 bases, 0 drifted), the three
agent proofs pass, and the full `ci` on the correction tree is green. The
workspace `*.md` files and `opencode.json` are gitignored; the host must be
reloaded before the allow takes effect in a live session.
