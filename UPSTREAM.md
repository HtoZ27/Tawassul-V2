# Upstream Watch — OpenCode Compatibility

Status: 2026-12-09 · audited through v2.4.6 · build dependency 2.5.0

Purpose: one standing section that answers, for every OpenCode release, four
questions — what changed, does it touch Tawassul, what did we do about it, and
where is the evidence. The goal is that a host upgrade never arrives as a
surprise: compatibility work is planned, conflicts are caught before a live
session, and host improvements become tracked candidates instead of folklore.

Sources: <https://github.com/anomalyco/opencode/releases> (live feed) and
<https://opencode.ai/changelog> (published page). The GitHub feed is the
earlier signal; the page sometimes lags by a release.

## Three layers

1. **Registry** — `src/upstream/registry.json` holds every audited release and
   one item per change that constrains this plugin. Each item carries a pull
   request number, a lowercase topic, a verdict, an optional issue id, and one
   line of reasoning.
2. **Offline gate** — `bun scripts/check-upstream.ts --offline`, wired as the
   `upstream-registry` step of `gate:fast`. It validates the registry without
   network access: semantic versions, descending order, real calendar days,
   an audit date not before the release, unique pull requests and topics, known
   verdicts, an issue id on every adopted/guarded/tracked change, and an
   `auditedThrough` that equals the newest audited release.
3. **Live check** — `bun scripts/check-upstream.ts` reads both live sources,
   merges their versions, and compares the union with the registry. It exits 1
   when a release above the audited ceiling appears in either source, 0 when
   the tree is aligned, and 2 when neither source is reachable. A source whose
   newest release is below `auditedThrough` is reported as lagging instead of
   hiding the newer release. It is read-only: it never upgrades a dependency,
   edits a permission entry, or changes state.

`scripts/prove-upstream-sync.ts` proves both parsers, the merge, the
validator, and the drift report, including nineteen deliberate registry
corruptions that must each fail. The live check is not part of `ci` because it
needs the network; the offline gate is.

## Routine when a new release appears

1. Run `npm run check:upstream`.
2. Read the release notes and mark every breaking change and every
   security-relevant change first.
3. Add the release to the registry, one item per change that matters. Use an
   existing issue id when the change maps to a known defect; register a new
   entry in `ISSUES.md` when it does not.
4. Do the work one fix per commit, each with an isolated proof.
5. Raise `auditedThrough` only when the release is fully assessed, and update
   `hostContract` only when the built dependency actually moves.
6. Record the outcome in `ISSUES.md` and in the ledger below.

## Host compatibility policy

Frequent OpenCode releases must not block end users. The plugin entry has no
host-version gate: any host that loads it runs it, and an unknown host keeps
the legacy rate-limit path (`E-44`). The launcher, the global installer,
`doctor-v2.sh`, and the release smoke enforce the shared **floor** instead of
an exact pin:

- accepted: any host at or above `2.3.0`; the code has no upper gate;
- a host newer than the audited `2.4.6` runs with a warning and the audited
  ceiling stays visible;
- a host of a newer major runs in untested mode with a warning, because a
  major release can change the plugin API and the database contract; the
  entry still loads it;
- a host below `2.3.0` is refused (owner decision, 2026-11-15: the 2.2.x line
  is out of scope; the floor stays `2.3.0`);
- `TAWASSUL_OPENCODE_VERSION` is an optional exact pin for reproducible runs
  and wins over the floor.

`auditedThrough` is the newest *assessed* release, not the installed one, so a
patch release on a user machine never turns into a hard failure. The build
dependency uses a caret range (`^2.5.0`), never an exact pin; the lockfile
supplies reproducibility and `check-sdk-pins` requires the lock and the
installed package to satisfy the range, while the audited baseline may lag the
locked SDK. A newer 2.x release therefore builds and tests without a pin or
registry change.

Never: auto-bump dependencies, auto-edit a permission entry, or adopt an
experimental API without a proof. The owner's bash-permission rule applies to
everything here.

## Verdicts

| Verdict | Meaning |
| --- | --- |
| `adopted` | We rely on the new host behavior or API now. |
| `aligned` | Host behavior already matches ours; no code change. |
| `candidate` | Worth adopting later; no current defect depends on it. |
| `guarded` | We added or extended a defence because of the change. |
| `tracked` | Needs follow-up work or live verification; an issue is open. |
| `ignored` | Not applicable to this plugin; the note gives the reason. |

Release status is `aligned` (nothing open), `partial` (assessment or fixes
still running), or `blocked` (a host defect prevents the work).

## Version ledger

| Release | Date | Audited | Host contract | Status | Summary |
| --- | --- | --- | --- | --- | --- |
| v2.4.6 | 2026-12-08 | 2026-12-08 | 2.4.6 | aligned | 10 recorded changes: four aligned, six ignored |
| v2.4.5 | 2026-12-04 | 2026-12-08 | 2.4.6 | aligned | 8 recorded changes: three aligned, five ignored |
| v2.4.4 | 2026-12-03 | 2026-12-03 | 2.4.4 | aligned | 13 recorded changes: one guarded (`E-67` archived-session send), seven aligned, five ignored |
| v2.4.3 | 2026-11-29 | 2026-11-30 | 2.4.3 | aligned | 13 recorded changes: two candidates, five aligned, six ignored |
| v2.4.2 | 2026-11-26 | 2026-11-30 | 2.4.3 | aligned | 9 recorded changes: one candidate, six aligned, two ignored |
| v2.4.1 | 2026-11-23 | 2026-11-24 | 2.4.1 | aligned | 5 recorded changes: three aligned, one candidate, one ignored |
| v2.4.0 | 2026-11-23 | 2026-11-24 | 2.4.1 | partial | 8 recorded changes: three guarded (`E-62` browser permission, `E-63` storage path, `E-58` background load), one adoption (`E-64` background kinds), four ignored |
| v2.3.0 | 2026-11-13 | 2026-11-13 | 2.3.0 | partial | 23 recorded changes: two adoptions (background subagents and the still-running idle, `E-57`), two aligned, nineteen ignored |
| v2.2.7 | 2026-11-10 | 2026-11-13 | 2.2.1 | partial | 16 recorded changes: one guard (`E-58`, endpoints skip the plugin wait), one aligned, fourteen ignored |
| v2.2.6 | 2026-11-06 | 2026-11-13 | 2.2.1 | partial | 15 recorded changes: one tracked (`E-59`, `opencode run` waits for background jobs), one candidate, two aligned, eleven ignored |
| v2.2.5 | 2026-10-30 | 2026-10-31 | 2.2.1 | partial | 6 recorded changes: one tracked (`E-60`, percentage compaction buffer), one aligned, four ignored |
| v2.2.4 | 2026-10-30 | 2026-10-31 | 2.2.1 | partial | 5 recorded changes: two adoptions (DeepSeek windows, provider limit overrides), one candidate, two ignored |
| v2.2.3 | 2026-10-30 | 2026-10-31 | 2.2.1 | partial | 6 recorded changes: one aligned, one candidate, four ignored |
| v2.2.2 | 2026-10-29 | 2026-11-13 | 2.2.1 | partial | 6 recorded changes: one aligned, five ignored |
| v2.2.1 | 2026-10-29 | 2026-10-29 | 2.2.1 | partial | 24 tracked changes: two follow-ups (`E-44`, `E-55`), seven candidates, six aligned, nine ignored |
| v2.2.0 | 2026-10-27 | 2026-10-27 | 2.2.0 | partial | 30 tracked changes: one guard (`E-43`, fixed), one adoption (`E-42`, fixed), one follow-up (`E-44`), thirteen aligned (`E-45`, `E-46`), eight candidates, six ignored |

## v2.2.0 — what changed for us

### Security and truthfulness

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #59315 | Code Mode exposes MCP tools when `execute` is denied | guarded | `E-43` | Tawa refuses `execute` by name; normal agents keep it |
| #59459 | Server returns a reference id when a response cannot be encoded | adopted | `E-42` | Localized the missing handoff result; fixed with JSON-safe tool metadata |

### Reliability we already match

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #51133 | Host waits for plugin reloads before steps and tool calls | aligned | `E-38` | Fingerprint skip stays; no unbounded reload |
| #58798 | Tool schemas convert once | aligned | `B-01` | Placeholder and reload contract unchanged |
| #59082 | Agent and provider lists wait for plugins | aligned | `E-17` | Empty-catalog window narrows; fail-closed check stays |
| #58851 | Streamed text survives a finish reason | aligned | `E-15` | Truncation window closes on the host side |
| #58864 | Event type filter | aligned | — | Whole-stream mapping is unchanged; filtering is available if profiling asks for it |
| #58847 | `@opencode/ai` promise root | aligned | — | The plugin does not import `@opencode/ai` directly; the external list is unchanged |
| #58448 | Tool-call memory release | aligned | — | The host releases tool-call memory; RSS is remeasured after the next restart |
| #59441 | Compaction token sizing | aligned | — | Compaction uses the provider token count; our context hook is unaffected |
| #58997 | Deleted project sessions | aligned | — | Sessions and instruction entries survive a deleted project directory |
| #58815 | Service state out of shells | aligned | — | The background service state directory stays out of tool shells |
| #59089 | External-directory project filesystem | aligned | `E-39` | External-directory checks use the project filesystem; the pre-flight URL check stays |
| #58331 | Dev builds use a separate server, database, and port | aligned | `E-46` | `health` names the desktop sidecar DB lane instead of calling it a mismatch |
| #58817 | Shutdown exits after ten seconds | aligned | `E-45` | Dispose is bounded at 7.5 s with a 2.5 s margin under the host cap |

### Follow-ups that need a host restart or a measurement

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #58866 | Throttled requests retry instead of reporting context overflow | tracked | `E-44` | Defer transient limits to the 2.2.0 host retry; keep the legacy path below it |

### Candidates

| PR | Change | Why it is not adopted yet |
| --- | --- | --- |
| #55246 | Desktop plugin manager shares plugins | Experimental; install follow-ups stay frozen until it settles |
| --- | --- | --- |
| #56550 | Keyed session instruction entries | Replaces synthetic notices, but needs a 2.2.0 host build first |
| #59469 | GUI plugin APIs (toasts, dialogs, tabs) | Experimental; text notices stay until the API settles |
| #59190 | Host image generation | The Codex imagegen transport still works |
| #59380 | Decision provider endpoints | Routing stays in the plugin for now |
| #59020 | History starts at the latest completed compaction | Recheck the context payload after the upgrade |
| #58865 | Rewind and fork from any message | Plugin state has no message anchor yet |
| #58562 | Provider-reported session costs | Compare with our estimate after the upgrade |

### Ignored

| PR | Change | Reason |
| --- | --- | --- |
| #59157 | Prompt-cache TTL | Host configuration; no plugin cache policy |
| #59295 | OpenTUI 0.7 peers | TUI-only; this plugin ships no TUI |
| #59032 | GitHub Action removed | No workflows in this tree |
| #59101 | SDK discards inline tool images | Our results carry no inline file payloads |
| #59090 | Machine hostname in `/api/info` | Informational; the plugin does not identify the machine |
| #59207 | Kimi tool-schema fix | No Kimi model is pinned here |

## v2.2.1 — what changed for us

Audited 2026-10-29 against
<https://github.com/anomalyco/opencode/releases/tag/v2.2.1>. The
`@opencode/plugin` 2.2.1 type surface changes one line (`generate` returns
`ExperimentalGenerateApi`) and adds `experimental.idle`; no import in this
tree breaks. `SessionDomain` still has no `export`/`import`, so the portable
handoff plan cannot use them.

### Follow-up

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #59649 | Throttling retries instead of a false context overflow | tracked | `E-44` | Host 2.2.1 keeps the defer path; `prove-e44` runs the 2.2.0/2.2.1 boundary |
| #59437 | `/goal` plus the `experimental.idle` session hook | tracked | `E-55` | The host `/goal` is mirrored read-only by `goal(host: true)` and `goal(board)`; `experimental.idle` is registered once to snapshot background work, note idle for continuity detection, and finalize a dispatched task when its child idles (`E-57`), so the host keeps sole ownership of continuation |

### Candidates

| PR | Change | Why it is not adopted yet |
| --- | --- | --- |
| #59939 | Opt-in `image_generate` tool | Experimental; the Codex imagegen transport still works |
| #60096 | Configurable default image model | Depends on the `image_generate` decision |
| #59401 | Opt-in scheduled prompts | Our scheduler only runs database maintenance |
| #60085 | GPT Image 2 after Codex sign-in | Host image models may replace the external transport |
| #59963 | Responses API freeform tools | Tool-schema travel changes; verify against our JSON schemas |
| #59934 | Tool output keeps more context headroom | Remeasure large tool results on 2.2.1 |
| #59887 | Desktop `/reload` | Must be proven against the plugin reload fingerprint |

### Aligned

| PR | Change | Action |
| --- | --- | --- |
| #60057 | Credential and cache keys stay out of model variants | Our generated config adds none |
| #59500 | Prompt-cache settings stay host configuration | Matches the no-cache-policy stance |
| #59417 | Git snapshots handle a split index | Our worktree commands do not touch the index |
| #59834 | Code Mode parse/await diagnostics | The tawa `execute` guard is unchanged |
| #60087 | Desktop follows each plugin server endpoint | Our event stream uses the resolved URL |
| #59736 | The timeline tolerates malformed tool metadata | Reinforces the JSON-safe metadata fix in `E-42` |

### Ignored

| PR | Change | Reason |
| --- | --- | --- |
| #59977 | `@opencode/ai` provider removals | The plugin imports only `@opencode/plugin` |
| #59506 | Legacy `@opencode/ai` entry points removed | No such import in this tree |
| #59765 | `@opencode/ai` configure types renamed | Provider types live outside the plugin |
| #59457 | Schedule client methods | The plugin never manages host schedules |
| #59419 | Snapshot capture coalescing | Host-side; no plugin surface |
| #59592 | Console web search gating | Web search stays opt-in and unused |
| #59072 | Experimental client method grouping | No generated client calls |
| #59987 | Compaction through the Promise AI client | Requires `@opencode/ai`, which is not imported |
| #59948 | Code Mode extension globals | The plugin declares none |

## v2.4.5 – v2.4.6 — what changed for us

Audited 2026-12-08 against the GitHub release feed. 2.4.5 is an MCP, Desktop,
provider, and session reliability release; 2.4.6 adds media reading, automatic
payload recovery, the host classify tool, and a resume-cleanup fix. The build
dependency moves from 2.4.4 to 2.4.6. The Promise type surface is unchanged from
2.4.4, `SessionDomain` adds `form`, and hook messages keep `providerMetadata`
compatibility. The breaking artifact-provider API is not used by this plugin.
Typecheck passes on 2.4.6.

### v2.4.6

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #68384 | The read tool accepts audio and video on Gemini native routes | ignored | | The plugin registers no read tool; its file readers stay text-only |
| #68911 | Sessions trim attachments and oversized bodies after a provider rejection | aligned | | Host transport only; the plugin's prompts are unchanged |
| #68644 | The host adds the classify tool, the decision model list, and `session.interrupt` | ignored | | Code Mode surface only; the plugin keeps its 45 tools and reads availability from the provider list |
| #68568 | A resume during cleanup starts a fresh drain | aligned | | Covers the Tag-Team steer race without a plugin change |
| #68836 | Compaction-hook windows use the session model | aligned | | The plugin's compacting hook writes the swarm prompt and reads no agent model |
| #68766 | The `model_speeds` flag and speed commands are removed | ignored | | The plugin never sets the flag and resolves roles from the provider list |
| #68503 | Prompt automations can target a model and report running status | ignored | | The plugin dispatches its own subagents and creates no host automations |
| #68531 | Hook messages keep `providerMetadata` alongside `native` | aligned | | The plugin's hook readers depend on neither field |
| #68827 | Rejected plugin OAuth errors keep their Promise error | ignored | | The plugin registers no OAuth handler |
| #68919 | Managed policy can deny `experimental.server.pair` | ignored | | The plugin never pairs, serves a tunnel, or writes that key |

### v2.4.5

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #67863 | Server plugins can manage session forms through `session.form` | ignored | | The ask flow renders its own channel and registers no form handler |
| #68182 | Anthropic-compatible streams keep unsigned thinking across turns | aligned | | The host owns model transport; the plugin never parses thinking blocks |
| #68086 | The Code Mode catalog lists namespaces and pinned tools | ignored | | The plugin exports ordinary tools; discovery still works through search |
| #68174 | An OpenAI-compatible provider without `baseURL` fails instead of leaking the key | aligned | | The plugin reads availability from the provider list and writes no transport settings |
| #68145 | The automation scheduler survives storage failures | ignored | | The plugin's background coordinator keeps its own state and retry path |
| #68342 | A nested `.opencode` folder inside the global config loads | ignored | | The plugin installs under `plugins/` and needs no nested discovery |
| #67897 | MCP reconnect and token-refresh failures are fixed | ignored | | The plugin registers no MCP client or server |
| #68079 | A declined permission ends the turn cleanly and a failed tool call stops its siblings | aligned | | The plugin writes its own permission rules and handles each tool failure |

## v2.4.4 — what changed for us

Audited 2026-12-03 against the GitHub release feed. 2.4.4 is a plugin-API,
Desktop, model-provider, and MCP reliability release. The build dependency
moves from 2.4.3 to 2.4.4. The Promise type surface adds
`ctx.experimental.push` and `SessionHttpRequestEvent.response`; neither is
used by this plugin. The one behavior change that touches the plugin is the
end of auto-unarchive on send (#67365): `reviveSubagent` now reads the child,
clears `time.archived` with `session.update`, and then prompts (`E-67`).
Typecheck passes on 2.4.4.

### v2.4.4

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #67365 | Sending to an archived session no longer unarchives it | guarded | `E-67` | `reviveSubagent` reads the child, unarchives it with `session.update`, then prompts |
| #63416 | A subagent report recovers the parent wake | aligned | | Task finalize keys off session ids and tolerates the extra wake |
| #67635 | `session.http.request` can answer model HTTP requests | ignored | | The plugin registers no such hook and uses its own web transport |
| #67250 | The host applies each model's recommended API and drops `recommended_api` | ignored | | The plugin never reads the flag; availability comes from the provider list |
| #67159 | Saved shell output is `fullOutputPath` | ignored | | Task control reads the command and id, never the saved-output field |
| #67687 | Managed policy actions and required prompts for unparseable shell commands | aligned | | The plugin writes ordinary allow/deny bash rules and never sets `metadata.required` |
| #67243 | Gemini and DeepSeek header timeout is 10 minutes | aligned | | Host transport only; the plugin's request budgets are unchanged |
| #67833 | Token counts stay context-accurate across fallback and compaction | aligned | | The context nudge reads the host-reported usage and accepts the corrected counts |
| #67852 | MCP calls retry after a session-expiry reconnect | ignored | | The plugin registers no MCP client or server |
| #67091 | Whole-file writes serialize with concurrent edits | aligned | | The plugin's config writers already hold their own lock |
| #67420 | Loopback URL detection covers trailing dots and all `127.*` | aligned | | The SSRF preflight already strips a trailing dot and blocks `127.0.0.0/8` and `::1` |
| #66845, #66847–#66850 | The Desktop model picker adds a Free section and hidden-model filtering | aligned | | Availability still comes from the provider list; the free roles are unaffected |
| #62756 | `mcp_resilience` and Code Mode durability stay behind flags | ignored | | The plugin enables neither flag |

## v2.4.2 – v2.4.3 — what changed for us

Audited 2026-11-30 against the GitHub release feed. The 2.4.2 release is a
prompt, approval, automation, and session-transport batch; 2.4.3 is the Desktop
automations view, a theme and font pass, and a set of host, MCP, CLI, and
extension fixes.

The build dependency moves from 2.4.1 to 2.4.3. The Promise type surface
changes in two places: `EventType` excludes `experimental.space.*` events, and
API calls honor `signal`. Neither changes a call this plugin makes; typecheck
passes on 2.4.3. No plugin code change was required.

### v2.4.2

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #65899 | A blanket deny followed by narrower denies no longer leaves tools visible | aligned | | The role tables already use a blanket deny with an allow-list |
| #66000 | "Always allow" for a web fetch covers that site only | aligned | | Roles grant `webfetch` explicitly; no broad saved approval is assumed |
| #66422, #65626 | A failed automation keeps its schedule; a shell timeout stops the call | aligned | | The plugin creates no host automations |
| #66348 | Sending to an archived session unarchives it | ignored | | The plugin never sends to archived sessions and makes no `session.update` calls |
| #66215 | Moving a session also moves its subagents | aligned | | The location handler reads the move target and is idempotent |
| #65980 | Promise plugin API calls honor `signal` | aligned | | The plugin passes no signal to plugin API calls |
| #63669 | Agent `instructions` apply without busting the prompt cache | candidate | | The roster still configures prompts; adoption needs a separate design |
| #66465 | `generate_image` and `generate_video` move inside Code Mode | ignored | | The plugin defines neither tool |

### v2.4.3

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #66919 | `context.tool.call(name, input)` invokes another registered tool | candidate | | The direct implementations stay until a proof shows a gain |
| #61036 | `session.update` honors `archived` | ignored | | The plugin makes no `session.update` calls |
| #66332 | Watched status bursts no longer wake a session several times | aligned | | Host-side; the plugin has no watched-status path |
| #66471 | Plugin watchers ignore `node_modules` and `.git` | aligned | | Fewer reloads for the flat global install and the project copy |
| #67051 | Agent files accept an optional `name` that can differ from the filename | candidate | | The roster assumes filename equals id; the field is not emitted |
| #67047 | `opencode run` and `mini` use `process.cwd()` instead of `PWD` | aligned | | The launcher and smoke invoke the host from the intended directory |
| #67144 | An invalid `service.json` is protected | aligned | | The plugin keeps its own state and never writes the host file |
| #61288 | An empty `XDG_STATE_HOME` is treated as unset | aligned | | State and database paths already use the same fallback |
| #66393 | Desktop can pause, resume, and delete host automations | ignored | | The plugin creates none |
| #66927, #67060 | Built-in `read`, `grep`, and `edit` reliability changes | ignored | | The AST, batch-read, and smart-search tools use their own readers |
| #67053 | Host endpoints gzip request bodies | ignored | | The plugin talks to the host over the local HTTP API |
| #66278 | `agent()` and `llm()` in Code Mode stay behind a flag | ignored | | The plugin does not enable `codemode_agents` |

## v2.4.0 – v2.4.1 — what changed for us

Audited 2026-11-24 against the GitHub release feed. The 2.4.0 release adds a
desktop browser, host automations, video generation, and a new part storage
path; 2.4.1 is the macOS 12 save fix and a small set of host-side fixes.

The build dependency moves from 2.3.0 to 2.4.1. The Promise type surface adds
`SessionIdleBackground` kinds `codemode` and `video`; both are handled by the
background snapshot sanitizer. Typecheck passes on 2.4.1.

### v2.4.0

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #63002 | Built-in desktop browser with a `browser` permission key | guarded | `E-62` | Every base role, `tawa`, and `addagent` allow `browser`; the generator accepts the key |
| #65039 | Assistant parts are stored as their own rows | guarded | `E-63` | The live config and both seeds pin `experimental.part_rows: false` to keep the whole-message path |
| #63666 | Background video jobs and the `video` idle kind | adopted | `E-64` | Background snapshots sanitize `codemode` and `video`; `task-control` lists them and clips by kind |
| #63814 | Plugins load in the background again; endpoints may start empty | guarded | `E-58` | The health line can report `applied=0`, or `tools=0` before registration, and the host-goal mirror degrades and recovers |
| #64764 | Version-following plugins update every 24 hours | ignored | | The plugin is installed as a flat file, not a version-following package |
| #65296 | Host automations | ignored | | The coordinator schedules database maintenance only |
| #65682 | `experimental_image_generate` renamed to `generate_image` | ignored | | The plugin's image transport is its own tool |
| #65466 | OpenCode Go through OpenCode | ignored | | Provider configuration only |

### v2.4.1

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #65771 | macOS 12 assistant save fix | aligned | | Host SQLite fix; no plugin surface |
| #65747 | Effect and Promise plugins can manage host automations | candidate | | The plugin does not create host automations |
| #65768 | Compaction keeps at most `keep.tokens` | aligned | | The transfer gate is unchanged |
| #65788 | Cache cost after compaction | aligned | | Host provider accounting only |
| #65819 | OpenTUI 0.8 floor restored for plugins | ignored | | The plugin ships no TUI renderer |

## v2.2.2 – v2.3.0 — what changed for us

Audited 2026-11-13 against the GitHub release feed. The per-pull-request
records are in `src/upstream/registry.json`; this section keeps the changes
that constrain the plugin. The 2.2.3–2.2.5 surface, the isolated 2.2.5 smoke,
and the two accounting follow-ups are in
`docs/UPSTREAM-EVAL-2.2.3-2.2.5.md`.

The build dependency moves from 2.2.1 to 2.3.0. The Promise type surface
between the two versions is additive: an `artifact` domain,
`integration.submit`, `SessionRequestMessage`, `SessionModelResolve`,
`session.fork`, and `ToolContext.signal` in place of `cancel`. `signal` is
what `src/v2/adapters.ts` already forwards as `abort`, so no import breaks
and `npm run typecheck` passes on 2.3.0.

### v2.3.0

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #63382 | Subagents always run in the background and return their session ID immediately | adopted | `E-57` | The dispatch ledger records the child; the terminal arrives at its final idle |
| #63675 | A child idle whose own background work is running is not terminal | adopted | `E-57` | The ledger skips that idle and finalizes on the next one |
| #63698 | The effect entry point exports `Tool` for `execute.before` rejections | aligned | | The plugin rejects through its own result shape |
| #59816 | An exhausted request rate limit is no longer treated as terminal on retry | aligned | | The plugin already treats a daily limit as terminal and defers only transient throttles (`E-44`) |

The remaining 2.3.0 items are host-side or behind flags: MCP events
(`mcp_events`), a timed-out shell moved to the background
(`shell_timeout_background`), Code Mode result shapes, transcript verbosity,
the Desktop command palette, fork notices, provider mTLS, and local model
discovery. Every Tawassul tool opts out of Code Mode, and the plugin runs no
MCP server.

### v2.2.6 and v2.2.7

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #60699 | `opencode run` waits for the background jobs its prompt started, with no time limit | tracked | `E-59` | The smoke prompt starts none; the 60 s cap is unmeasured if that changes |
| #61911 | SIGTERM cancels the session and its background jobs, exit 143 | aligned | | The smoke reads the process exit |
| #60698 | `client.experimental.job.list` | candidate | | The idle hook already delivers the snapshot |
| #62796 | `rpc.call` and `agent.list` no longer wait for plugins to load | guarded | `E-58` | The host-goal mirror tolerates a missing RPC and refreshes on `changed` |
| #62141 | Shell results end with an exit-code line | aligned | | The bash output handling tolerates appended lines |
| #63011 | `@opencode/ai` removes `ImageResponse.image` | ignored | | The plugin imports no `@opencode/ai` symbol |

### v2.2.2 – v2.2.5

| PR | Change | Verdict | Issue | Action |
| --- | --- | --- | --- | --- |
| #60647 | Percentage `compaction.buffer` | tracked | `E-60` | The plugin keeps its own reserve; there is no host config channel |
| #60625 | DeepSeek limits | adopted | | The catalog carries the DeepSeek V4.1 Flash windows |
| #60597 | Provider limit overrides | adopted | | Overrides are trusted at or above the sanity floor |
| #60258 | Host image generation on by default | aligned | | The plugin's imagegen transport is separate |
| #60097 | Plugin model variants | candidate | | A dispatch carries provider and model only |

## Open follow-ups

### From v2.4.0

1. `E-62`: confirm on the live host that `browser: allow` reaches every agent
   and that no role falls back to an ask prompt.
2. `E-63`: confirm the live database keeps the whole-message assistant row
   while `experimental.part_rows: false` is set, then remove the flag only
   with a paired storage check.
3. `E-64`: confirm a real `generate_video` job appears as one `video` item in
   the idle snapshot and that `task-control status` lists it.
4. `E-58`: confirm a one-shot client that starts before plugin load sees an
   empty agent list and recovers on the matching update event.

### From v2.3.0

1. `E-57`: confirm on the live 2.3.0 host that a dispatched subagent emits one
   terminal at its final idle, none at dispatch, and none on a user cancel.
2. `E-59` / `D15`: measure `opencode run` with a prompt that starts a
   background task before changing the 60 s smoke cap.
3. `E-58`: confirm the host-goal mirror recovers from a boot-time `changed`
   event when the initial RPC missed the plugin load.

### From v2.2.1

1. `E-44`: confirm on the live 2.3.0 host that throttling is retried by the
   host and the plugin schedules no second retry.
2. `E-55`: the host `/goal` mirror is attached; verify it on the live 2.3.0
   host and confirm our ledger stays the only writer. The idle hook snapshots
   background work, notes idle for continuity detection, and finalizes a
   dispatched task when its child idles; it never continues a session.
3. Prove Desktop `/reload` against the plugin reload fingerprint (`E-38`).
4. `E-54`: recoverable quota probes are implemented; verify a real quota
   notice, the 5/10/20-minute probe sequence, and the final notice after three
   probes.

### From v2.2.0

1. `E-43`: verify on a live 2.2.0 host that tawa cannot start Code Mode.
2. `E-42`: done 2026-10-27. The encode failure was undefined keys in a fresh
   handoff entry; result metadata is now JSON-safe, and live create and cancel
   both returned their results. Keep the reference id in mind for future
   encode failures.
3. Retry dedupe (`E-44`, fixed), the ten-second shutdown budget (`E-45`,
   fixed), and the dev/sidecar DB lane (`E-46`, fixed).
4. Fork/revert behavior for goals and handoffs on the running 2.3.0 host.
5. Compaction payload check after the host starts history at the latest
   completed compaction.
6. Adopt `session.instructions.entry` to replace synthetic notices.
7. Decide whether a host-level `execute: "deny"` entry is accepted by the
   config schema on 2.3.0; until then the name guard is the only layer.

## Boundaries

- The registry records only changes that constrain this plugin. It is not a
  copy of the changelog.
- `auditedThrough` means "assessed", not "installed". The running host can lag
  and `health` is the place to read the live version.
- `ISSUES.md` remains the defect register. This file records upstream context
  and the verdict per change.
- Boot config repair is project-scoped (`V-13`): `repairProjectConfigBoot`
  never rewrites the user-global config, the runtime `execute.before` deny
  covers a stale global file, and the only global write is the opt-out roster
  seed.
- A green offline gate proves the registry is well formed. It does not prove
  compatibility; only a live boot and the proofs do that.
