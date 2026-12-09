import "./proof-log-isolate.ts";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkTagTeamCaller,
  derivedCandidates,
  extractRequestedNames,
  isExecutionVariant,
  parseTagTeamCommand,
  planHops,
} from "../src/services/tag-team/planner.ts";
import type { EffectivePool } from "../src/services/tag-team/planner.ts";
import {
  captureTagTeamRequest,
  recoverTagTeamAuthorisation,
  resetTagTeamAuth,
  tagTeamAuthorisationCount,
  takeTagTeamAuthorisation,
} from "../src/services/tag-team/auth.ts";
import { clearSessionBridge, installSessionBridge } from "../src/v2/session-bridge.ts";
import {
  buildTagTeamCommandMessage,
  poolModelsFor,
  registerTagTeamCommand,
} from "../src/services/tag-team/command.ts";
import {
  beginTagTeamBoot,
  bindChild,
  createChain,
  installSettler,
  isTagTeamQuarantined,
  markTagTeamBootReady,
  removeChain,
  resetTagTeamState,
  runningChainCount,
  tagTeamActivityPath,
  tagTeamBackgroundState,
} from "../src/services/tag-team/state.ts";
import {
  chainCompactionSummary,
  createTagTeamRuntime,
  type TagTeamBridge,
  type TagTeamBridgeInfo,
  type TagTeamRuntime,
  type TagTeamRuntimeDeps,
} from "../src/services/tag-team/runner.ts";
import {
  hopDirectiveBudget,
  lastAssistantText,
  messageRole,
  messageText,
  parseTagTeamCheckpoint,
  planTagTeamCompaction,
  renderChainMemory,
  renderFinalReport,
  renderHopDirective,
} from "../src/services/tag-team/summary.ts";
import type {
  PlannedHop,
  TagTeamCheckpointStatus,
  TagTeamHooks,
  TagTeamMeasurement,
  TagTeamModel,
  TagTeamRecordEvent,
  TagTeamTimelineEvent,
} from "../src/services/tag-team/types.ts";
import {
  TAG_TEAM_AUTH_MAX_AGE_MS,
  TAG_TEAM_BACKGROUND_TIMEOUT_MS,
  TAG_TEAM_MEMORY_BYTES,
} from "../src/services/tag-team/types.ts";
import { buildTagTeamTool } from "../src/tools/tag-team.ts";
import { buildEvaluationReportTool } from "../src/tools/evaluation-report.ts";
import { evalReportFeatureDirName } from "../src/services/evaluation-report-files.ts";
import { FeatureIndex } from "../src/services/feature-index.ts";
import { EvaluationTracker } from "../src/services/evaluation-tracker.ts";
import {
  isRegisteredDynamicRole,
  registerDynamicRoles,
  resetDynamicRoles,
  resolveRole,
} from "../src/utils/agent.ts";
import { TAWASSUL_TOOL_NAMES } from "../src/tool-names.ts";
import { TAWASSUL_TOOL_ROLES, getAllowedToolsForRole } from "../src/role-matrix.ts";
import SecurityPolicy from "../src/security-policy.ts";
import {
  isSessionOwned,
  resetSessionOwnership,
  takeSessionOwnership,
} from "../src/services/session-ownership.ts";
import { runRetryFailover } from "../src/v2/setup.ts";
import { TOOL_COUNT, TOOL_NAME_SET_HASH } from "../src/generated/tool-tripwire.ts";
import { toolNameSetHash } from "../src/services/tool-tripwire.ts";

let passed = 0;

function fail(message: string): never {
  console.error(`PROOF FAIL: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

function assert(condition: unknown, message: string): void {
  if (!condition) fail(message);
  passed++;
  console.log(`ok ${message}`);
}

async function rejects(work: () => Promise<unknown> | unknown, contains: string, name: string): Promise<void> {
  try {
    await work();
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    assert(text.includes(contains), `${name} (${text})`);
    return;
  }
  fail(`${name}: expected a refusal containing ${contains}`);
}

const repo = dirname(dirname(fileURLToPath(import.meta.url)));

function poolOf(
  names: string[],
  deleted: string[] = [],
  models: Record<string, string> = {},
): EffectivePool {
  return { agents: new Set(names), deleted: new Set(deleted), models, source: "proof" };
}

function modelsFor(names: string[]): Record<string, TagTeamModel> {
  const out: Record<string, TagTeamModel> = {};
  for (const name of names) out[name] = { providerID: "proof", modelID: `model-${name}` };
  return out;
}

async function main(): Promise<void> {
  const executionRoles = [
    "analyst",
    "architect",
    "designer",
    "dev",
    "doc",
    "reviewer",
    "tester",
  ];

  const basePool = poolOf([
    "analyst",
    "analyst-a",
    "analyst-deepseek",
    "architect",
    "dev",
    "dev-a",
    "dev-b",
    "dev-custom",
    "tester",
    "tester-a",
    "mimo",
  ]);
  const baseModels = modelsFor([...basePool.agents]);

  const derived = planHops(["dev"], basePool, baseModels);
  assert(derived.length === 1 && derived[0]?.agent === "dev-a", "a role resolves derived-first to a variant");
  assert(derived[0]?.role === "dev", "the resolved hop keeps the role for reporting");
  assert(derived[0]?.alternatives.some((entry) => entry.agent === "dev-b"), "the other derived variants stay listed as alternatives");

  const explicit = planHops(["dev-custom"], basePool, baseModels);
  assert(explicit[0]?.agent === "dev-custom" && resolveRole("dev-custom") === "dev", "an unknown-suffix variant counts as derived, not dynamic");
  assert(isExecutionVariant("analyst-deepseek"), "a provider-token variant counts as derived");
  assert(isExecutionVariant("dev-custom"), "an unknown-suffix role-prefixed name counts as derived");
  assert(!isExecutionVariant("dev"), "a base execution role is not itself a variant");

  const providerVariant = planHops(["analyst-deepseek"], basePool, baseModels);
  assert(providerVariant[0]?.agent === "analyst-deepseek", "a provider-token variant runs verbatim");

  const configuredPool = poolOf(["analyst-hy4-flash-free"], [], {
    "analyst-hy4-flash-free": "opencode/hy4-flash-free",
  });
  const configuredHop = planHops(
    ["analyst-hy4-flash-free"],
    configuredPool,
    poolModelsFor(
      [...configuredPool.agents],
      { "analyst-hy4-flash-free": "google/gemini-flash-lite-latest" },
      configuredPool.models,
    ),
  );
  assert(
    configuredHop[0]?.model.providerID === "opencode" && configuredHop[0]?.model.modelID === "hy4-flash-free",
    "the agent's configured model wins over a stale history entry",
  );
  const historyHop = planHops(
    ["analyst-hy4-flash-free"],
    configuredPool,
    poolModelsFor(
      [...configuredPool.agents],
      { "analyst-hy4-flash-free": "google/gemini-flash-lite-latest" },
    ),
  );
  assert(
    historyHop[0]?.model.modelID === "gemini-flash-lite-latest",
    "the history map is the fallback when the config carries no model",
  );

  const dynamic = planHops(["mimo"], basePool, baseModels);
  assert(dynamic[0]?.role === "dynamic" && dynamic[0]?.agent === "mimo", "a non-prefixed dynamic agent is accepted by exact name");
  assert(dynamic[0]?.alternatives.length === 0, "a dynamic hop has no role substitute");

  await rejects(
    () => planHops(["mimo"], poolOf(["dev", "dev-a"]), baseModels),
    "not in the effective pool",
    "a dynamic agent absent from the effective pool is refused",
  );
  await rejects(
    () => planHops(["dev"], poolOf(["dev"]), baseModels),
    "no derived variant",
    "a role with no derived variant is refused",
  );
  await rejects(
    () => planHops(["dev-gemini"], poolOf(["dev", "dev-a", "dev-b"]), baseModels),
    "Candidates for dev",
    "a named variant absent from the effective pool is refused with the candidates",
  );
  await rejects(
    () => planHops(["tawa"], basePool, baseModels),
    "not a Tag-Team hop target",
    "tawa is never a hop target",
  );
  await rejects(
    () => planHops(["addagent"], basePool, baseModels),
    "not a Tag-Team hop target",
    "addagent is never a hop target",
  );
  await rejects(
    () => planHops(Array.from({ length: 13 }, () => "analyst"), basePool, baseModels),
    "at most 12 hops",
    "a list over the ceiling is refused",
  );
  await rejects(
    () => planHops([], basePool, baseModels),
    "non-empty agent list",
    "an empty list is refused",
  );

  const homogeneous = planHops(Array.from({ length: 6 }, () => "analyst"), basePool, baseModels);
  assert(homogeneous.length === 6, "a homogeneous six-hop list is planned in full");
  assert(
    homogeneous.every((hop) => resolveRole(hop.agent) === "analyst"),
    "every homogeneous hop is a derived analyst variant",
  );

  const repeatPool = poolOf(["analyst", "analyst-a", "analyst-b"]);
  const repeated = planHops(["analyst", "analyst", "analyst"], repeatPool, modelsFor([...repeatPool.agents]));
  assert(
    repeated[0]?.agent === "analyst-a" && repeated[1]?.agent === "analyst-b" && repeated[2]?.agent === "analyst-a",
    "a list longer than the derived pool repeats candidates instead of reporting a shortage",
  );

  const derivedCandidatesForDev = derivedCandidates("dev", basePool);
  assert(
    derivedCandidatesForDev.includes("dev-a") && derivedCandidatesForDev.includes("dev-b"),
    "derived candidates are read from the effective pool",
  );
  const withDeleted = poolOf(["dev", "dev-a", "dev-b", "dev-custom"], ["dev-custom"]);
  assert(
    !derivedCandidates("dev", withDeleted).includes("dev-custom"),
    "a deleted variant is not a candidate",
  );
  assert(
    !derivedCandidates("dev", poolOf(["dev", "dev-a"])).includes("dev-b"),
    "an unlisted variant is not a candidate",
  );
  assert(derivedCandidates("architect", poolOf(["architect"])).length === 0, "a role with only its base has no candidates");

  for (const role of executionRoles) {
    const pool = poolOf([role, `${role}-a`]);
    const hops = planHops([role], pool, modelsFor([...pool.agents]));
    assert(hops[0]?.agent === `${role}-a`, `the role ${role} resolves to its derived variant`);
  }

  const command = parseTagTeamCommand("Please use Tag-Team --agents dev-gemini, tester-pickle -- fix dev and ship");
  assert(command !== null && command.agents.join(",") === "dev-gemini,tester-pickle", "the command parser reads the agent list");
  assert(command?.task === "fix dev and ship", "the command parser keeps the task, including an agent-shaped word");
  assert(parseTagTeamCommand("Tag-Team without a list") === null, "a command without --agents is not a command");
  assert(parseTagTeamCommand("deploy --agents dev,tester -- now") === null, "the feature mention is required");
  assert(
    parseTagTeamCommand("Tag-Team --agents <name,name> -- <task>") === null,
    "the usage placeholder is not an authorisation",
  );
  const adversarial = "Tag-Team --agents " + "a,".repeat(2000) + "a";
  const adversarialStarted = Date.now();
  assert(parseTagTeamCommand(adversarial) === null, "a long unterminated agent list is rejected");
  assert(
    Date.now() - adversarialStarted < 5000,
    "a long unterminated agent list is rejected without catastrophic backtracking",
  );

  const mentionPool = poolOf(["dev", "dev-a", "tester", "tester-a"]);
  const mentions = extractRequestedNames("Tag-Team @dev-a and @tester-a please", mentionPool);
  assert(mentions?.join(",") === "dev-a,tester-a", "an @ mention resolves against the effective pool");
  const prose = extractRequestedNames("Tag-Team dev and tester, then dev again", mentionPool);
  assert(prose?.join(",") === "dev,tester", "prose names are deduplicated so a repeated word does not change the list");
  assert(
    extractRequestedNames("Tag-Team please fix the dev server", mentionPool) === null,
    "a role word inside prose is not an explicit list",
  );
  assert(
    extractRequestedNames("use Tag-Team to fix dev and tester", mentionPool) === null,
    "a role word away from the mention is not an explicit list",
  );
  const repeatedCommand = extractRequestedNames("Tag-Team --agents dev,dev,tester -- work", mentionPool);
  assert(repeatedCommand?.join(",") === "dev,dev,tester", "the command form keeps explicit repeats");

  assert(
    buildTagTeamCommandMessage("--agents dev,tester -- fix the bug").includes("Tag-Team --agents dev,tester -- fix the bug"),
    "the command message keeps the request and gains the feature mention",
  );
  assert(
    buildTagTeamCommandMessage("--agents dev,tester -- fix the bug").includes("tag_team"),
    "the command message tells the model to call tag_team",
  );
  assert(
    buildTagTeamCommandMessage("Tag-Team --agents dev -- go").startsWith("Tag-Team --agents dev -- go"),
    "the command message does not duplicate an existing feature mention",
  );
  const mentionMessage = buildTagTeamCommandMessage("Tag-Team @dev-a and @tester-a please");
  assert(
    mentionMessage.startsWith("Tag-Team @dev-a and @tester-a please") && mentionMessage.includes("tag_team"),
    "the command message accepts an @ mention request",
  );

  const callerCases: Array<[string, boolean]> = [
    ["build", true],
    ["plan", true],
    ["tawa", true],
    ["", false],
    ["dev", false],
    ["dev-gemini", false],
    ["dev-custom", false],
    ["mimo", false],
    ["addagent", false],
    ["analyst", false],
  ];
  for (const [agent, allowed] of callerCases) {
    const gate = checkTagTeamCaller(agent, isRegisteredDynamicRole);
    assert(gate.ok === allowed, `the caller gate ${allowed ? "admits" : "refuses"} ${agent || "an empty identity"}`);
  }
  const devRefusal = checkTagTeamCaller("dev", isRegisteredDynamicRole);
  assert(
    !devRefusal.ok && devRefusal.error.includes("dev") && devRefusal.error.includes("model session"),
    "a refused caller names the role and points to a model session or tawa",
  );
  registerDynamicRoles(["build", "shadow"]);
  const shadowed = checkTagTeamCaller("build", isRegisteredDynamicRole);
  assert(!shadowed.ok && shadowed.error.includes("shadows"), "a dynamic agent named build is refused as a host shadow");
  resetDynamicRoles();

  assert(
    TAWASSUL_TOOL_ROLES.tawa instanceof Set && TAWASSUL_TOOL_ROLES.tawa.has("tag_team"),
    "tag_team is in tawa's role set",
  );
  for (const role of Object.keys(TAWASSUL_TOOL_ROLES)) {
    if (role === "tawa") continue;
    const tools = getAllowedToolsForRole(role);
    assert(!tools.includes("tag_team"), `the role ${role} does not carry tag_team`);
  }
  assert(
    SecurityPolicy.checkTawassulToolPermission("build", "tag_team").allowed,
    "the security guard admits a build host caller",
  );
  assert(
    SecurityPolicy.checkTawassulToolPermission("plan", "tag_team").allowed,
    "the security guard admits a plan host caller",
  );
  assert(
    !SecurityPolicy.checkTawassulToolPermission("dev", "tag_team").allowed,
    "the security guard refuses a dev caller",
  );
  registerDynamicRoles(["build"]);
  assert(
    !SecurityPolicy.checkTawassulToolPermission("build", "tag_team").allowed,
    "the security guard refuses a registered dynamic agent that shadows build",
  );
  resetDynamicRoles();

  assert(TOOL_COUNT === 45, "the generated tool count is 45");
  assert(TAWASSUL_TOOL_NAMES.includes("tag_team"), "the declared tool surface includes tag_team");
  const names = [...TAWASSUL_TOOL_NAMES].sort();
  assert(toolNameSetHash(names) === TOOL_NAME_SET_HASH, "the generated tool-name tripwire matches the declared surface");
  assert(names.length === TOOL_COUNT, "the declared surface size matches the tripwire count");

  resetTagTeamAuth();
  assert(
    TAG_TEAM_BACKGROUND_TIMEOUT_MS === 10 * 60_000,
    "the ten-minute bound belongs to each agent's background gate",
  );
  const authPool = poolOf(["dev", "dev-a", "dev-b", "tester", "tester-a"]);
  const captured = captureTagTeamRequest({
    sessionID: "ses-parent",
    messageID: "msg-1",
    text: "Tag-Team --agents dev-a, tester-a -- ship it",
    pool: authPool,
    now: 1_000,
  });
  assert(captured !== null && captured.agents.join(",") === "dev-a,tester-a", "a user message captures the authorised list");
  assert(tagTeamAuthorisationCount() === 1, "the capture ledger holds one record");
  const consumed = takeTagTeamAuthorisation("ses-parent", ["dev-a", "tester-a"]);
  assert(consumed.ok, "the matching list consumes the authorisation");
  const again = takeTagTeamAuthorisation("ses-parent", ["dev-a", "tester-a"]);
  assert(!again.ok && again.error.includes("explicit user request"), "one authorisation permits exactly one start");
  captureTagTeamRequest({
    sessionID: "ses-parent",
    messageID: "msg-2",
    text: "Tag-Team --agents dev-a -- go",
    pool: authPool,
    now: 2_000,
  });
  const changed = takeTagTeamAuthorisation("ses-parent", ["tester-a"]);
  assert(!changed.ok && changed.error.includes("does not match"), "a changed list is refused instead of silently substituted");
  assert(!changed.ok && changed.reason === "mismatch", "a changed list carries the mismatch reason");
  assert(!again.ok && again.reason === "consumed", "a spent authorisation carries the consumed reason");
  resetTagTeamAuth();
  const transcript = [
    { type: "assistant", text: "Tag-Team @dev-a @tester-a not a user directive" },
    { type: "user", id: "msg-user-1", text: "Tag-Team @dev-a @tester-a ship it" },
    { type: "user", id: "msg-user-2", text: "thanks" },
  ];
  const recovered = await recoverTagTeamAuthorisation({
    sessionID: "ses-parent",
    agents: ["dev-a", "tester-a"],
    pool: authPool,
    context: async () => transcript,
    now: 3_000,
  });
  assert(recovered.ok && recovered.record.messageID === "msg-user-1", "the first user directive authorises the chain after a reload");
  assert(recovered.ok && recovered.record.request.includes("ship it"), "the recovered directive is the recorded request");
  assert(tagTeamAuthorisationCount() === 1, "the recovered directive enters the consumed ledger");
  const afterRecovery = takeTagTeamAuthorisation("ses-parent", ["dev-a", "tester-a"]);
  assert(!afterRecovery.ok && afterRecovery.reason === "consumed", "the recovered directive cannot authorise a second start");
  const recoveredMismatch = await recoverTagTeamAuthorisation({
    sessionID: "ses-parent",
    agents: ["tester-a"],
    pool: authPool,
    context: async () => transcript,
  });
  assert(!recoveredMismatch.ok && recoveredMismatch.error.includes("does not match"), "the transcript refuses a changed list");
  resetTagTeamAuth();
  const staleNow = 20 * 60_000;
  const stale = await recoverTagTeamAuthorisation({
    sessionID: "ses-parent",
    agents: ["dev-a", "tester-a"],
    pool: authPool,
    context: async () => [
      {
        type: "user",
        id: "msg-stale",
        text: "Tag-Team @dev-a @tester-a ship it",
        time: { created: 0 },
      },
    ],
    now: staleNow,
  });
  assert(stale.ok && stale.record.messageID === "msg-stale", "recovery accepts a directive spoken 20 minutes ago, inside the 24-hour age bound");
  resetTagTeamAuth();
  const fresh = await recoverTagTeamAuthorisation({
    sessionID: "ses-parent",
    agents: ["dev-a", "tester-a"],
    pool: authPool,
    context: async () => [
      {
        type: "user",
        id: "msg-fresh",
        text: "Tag-Team @dev-a @tester-a ship it",
        time: { created: staleNow - 1_000 },
      },
    ],
    now: staleNow,
  });
  assert(fresh.ok, "recovery accepts a recent directive");
  resetTagTeamAuth();
  const expired = await recoverTagTeamAuthorisation({
    sessionID: "ses-parent",
    agents: ["dev-a", "tester-a"],
    pool: authPool,
    context: async () => [
      {
        type: "user",
        id: "msg-expired",
        text: "Tag-Team @dev-a @tester-a ship it",
        time: { created: 0 },
      },
    ],
    now: TAG_TEAM_AUTH_MAX_AGE_MS + 1,
  });
  assert(
    !expired.ok && expired.reason === "expired" && expired.error.includes("older than 24 hours"),
    "recovery refuses a directive older than the 24-hour age bound",
  );
  resetTagTeamAuth();
  const boundary = await recoverTagTeamAuthorisation({
    sessionID: "ses-parent",
    agents: ["dev-a", "tester-a"],
    pool: authPool,
    context: async () => [
      {
        type: "user",
        id: "msg-boundary",
        text: "Tag-Team @dev-a @tester-a ship it",
        time: { created: 0 },
      },
    ],
    now: TAG_TEAM_AUTH_MAX_AGE_MS,
  });
  assert(boundary.ok, "the 24-hour age bound is inclusive");
  resetTagTeamAuth();
  const assistantOnly = await recoverTagTeamAuthorisation({
    sessionID: "ses-parent",
    agents: ["dev-a", "tester-a"],
    pool: authPool,
    context: async () => [{ type: "assistant", text: "Tag-Team @dev-a @tester-a go" }],
  });
  assert(!assistantOnly.ok, "only a user message authorises a chain");
  resetTagTeamAuth();
  const noticeOnly = await recoverTagTeamAuthorisation({
    sessionID: "ses-parent",
    agents: ["dev-a", "tester-a"],
    pool: authPool,
    context: async () => [
      {
        type: "user",
        id: "msg-notice",
        text: "TT-001 awaiting-decision hop 1/4 child=ses-child\nTask: review Tag-Team plan\n  1. dev-a pending\n  2. tester-a pending",
      },
    ],
  });
  assert(!noticeOnly.ok && noticeOnly.reason === "empty", "a chain notice is not a user directive");
  resetTagTeamAuth();
  const storedMessages = () => [
    { type: "user", id: "msg-old", text: "Tag-Team @dev-a @tester-a start" },
    {
      type: "user",
      id: "msg-notice",
      text: "TT-001 awaiting-decision hop 1/4 child=ses-child\nTask: review Tag-Team plan\n  1. dev-a pending\n  2. tester-a pending",
    },
  ];
  const storedRecovery = await recoverTagTeamAuthorisation({
    sessionID: "ses-parent",
    agents: ["dev-a", "tester-a"],
    pool: authPool,
    context: async () => [{ type: "user", id: "msg-recent", text: "thanks" }],
    stored: storedMessages,
  });
  assert(
    storedRecovery.ok && storedRecovery.record.messageID === "msg-old",
    "the stored log recovers a directive outside the model context",
  );
  const storedAgain = await recoverTagTeamAuthorisation({
    sessionID: "ses-parent",
    agents: ["dev-a", "tester-a"],
    pool: authPool,
    context: async () => [],
    stored: storedMessages,
  });
  assert(!storedAgain.ok && storedAgain.reason === "consumed", "a stored directive is consumed once");
  resetTagTeamAuth();

  const toolStarts: Array<Record<string, unknown>> = [];
  const activeRuntime: TagTeamRuntime = {
    start: async (input) => {
      toolStarts.push(input as unknown as Record<string, unknown>);
      return { chainId: "TT-001", childSessionID: "ses-child-1" };
    },
    status: () => ({ ok: true, message: "status" }),
    steer: async () => ({ ok: true, message: "steer" }),
    stop: async () => ({ ok: true, message: "stop" }),
    noteLifecycleEvent: () => false,
    compactionSummary: () => false,
    scanOrphans: async () => ({ stopped: 0, quarantined: 0 }),
    stopAll: async () => undefined,
    getChainForParent: () => undefined,
  };
  const toolContext = {
    sessionID: "ses-parent",
    messageID: "msg-1",
    agent: "build",
    directory: repo,
    worktree: repo,
    abort: new AbortController().signal,
    metadata: () => undefined,
  };
  const toolPool = { pool: authPool, error: undefined };
  const hooks: TagTeamHooks = { record: () => undefined, timeline: () => undefined };
  const disabledTool = buildTagTeamTool({
    enabled: () => false,
    directory: repo,
    scope: "project",
    agentModelMap: {},
    hooks: () => hooks,
    runtime: () => activeRuntime,
    readPool: () => toolPool,
  });
  await rejects(
    () => disabledTool.execute({ action: "start", agents: "dev-a", task: "x" }, toolContext),
    "disabled",
    "an explicit false flag refuses before any child is created",
  );
  assert(toolStarts.length === 0, "the disabled tool created no chain");

  const tool = buildTagTeamTool({
    enabled: () => true,
    directory: repo,
    scope: "project",
    agentModelMap: { "dev-a": "proof/model-dev-a", "tester-a": "proof/model-tester-a" },
    hooks: () => hooks,
    runtime: () => activeRuntime,
    readPool: () => toolPool,
  });
  await rejects(
    () => tool.execute({ action: "start", agents: "", task: "x" }, toolContext),
    "explicit non-empty agent list",
    "start without an agent list is refused before any child is created",
  );
  await rejects(
    () => tool.execute({ action: "start", agents: "dev-a", task: "x" }, toolContext),
    "explicit user request",
    "a build caller without a captured user message is refused",
  );
  captureTagTeamRequest({
    sessionID: "ses-parent",
    messageID: "msg-3",
    text: "Tag-Team --agents dev-a -- ship it",
    pool: authPool,
  });
  const accepted = await tool.execute({ action: "start", agents: "dev-a", task: "ship it" }, toolContext);
  assert(String((accepted as { output: string }).output).includes("Chain TT-001"), "a build caller with a matching message starts the chain");
  assert(toolStarts.length === 1 && String(toolStarts[0]?.task) === "ship it", "the tool passes the task to the runtime");
  await rejects(
    () => tool.execute({ action: "start", agents: "dev-a", task: "ship it" }, toolContext),
    "explicit user request",
    "a reused authorisation is refused while the ledger is the only witness",
  );
  resetTagTeamAuth();
  const installed = installSessionBridge({
    session: {
      context: async () => [
        { type: "user", id: "msg-user-1", text: "Tag-Team --agents dev-a -- ship it" },
      ],
    },
  } as never);
  const recoveredStart = await tool.execute({ action: "start", agents: "dev-a", task: "ship it" }, toolContext);
  assert(
    String((recoveredStart as { output: string }).output).includes("Chain TT-001"),
    "the session's first directive starts the chain without a new user message",
  );
  clearSessionBridge(installed);
  captureTagTeamRequest({
    sessionID: "ses-parent",
    messageID: "msg-4",
    text: "Tag-Team --agents dev-a -- ship it",
    pool: authPool,
  });
  await rejects(
    () => tool.execute({ action: "start", agents: "tester-a", task: "ship it" }, toolContext),
    "does not match",
    "a build caller with a changed list is refused",
  );
  const tawaStarted = await tool.execute(
    { action: "start", agents: "tester-a", task: "self-initiated check" },
    { ...toolContext, agent: "tawa", messageID: "msg-5" },
  );
  assert(String((tawaStarted as { output: string }).output).includes("Chain TT-001"), "tawa may self-initiate without a user message");
  assert(
    String(toolStarts[toolStarts.length - 1]?.request).length > 0,
    "tawa records the request it acted on",
  );
  await rejects(
    () => tool.execute({ action: "start", agents: "dev-a", task: "x" }, { ...toolContext, agent: "dev" }),
    "may not start Tag-Team",
    "a Tawassul subagent is refused even with a captured message",
  );

  const sourceRunner = readFileSync(join(repo, "src", "services", "tag-team", "runner.ts"), "utf8");
  const sourceState = readFileSync(join(repo, "src", "services", "tag-team", "state.ts"), "utf8");
  const sourcePlanner = readFileSync(join(repo, "src", "services", "tag-team", "planner.ts"), "utf8");
  const sourceSetup = readFileSync(join(repo, "src", "v2", "setup.ts"), "utf8");
  const tawaTemplate = readFileSync(join(repo, "src", "core", "agent-data.ts"), "utf8");
  const tawaOnDisk = readFileSync(join(repo, ".opencode", "agents", "tawa.md"), "utf8");
  assert(
    tawaTemplate.includes("you judge the chain worth its cost") &&
      tawaTemplate.includes("start it yourself with \\`tag_team\\`") &&
      tawaTemplate.includes("You need no separate authorisation"),
    "the tawa template tells tawa to start a chain on its own judgement with no separate authorisation",
  );
  assert(
    tawaOnDisk.includes("start it yourself with `tag_team`") &&
      tawaOnDisk.includes("You need no separate authorisation") &&
      tawaOnDisk.includes("start a Tag-Team chain when the task merits it"),
    "the live tawa prompt carries the same Tag-Team judgement rule as the template",
  );
  assert(!sourceRunner.includes("experimental.idle") && !sourceRunner.includes("noteIdle"), "the runner never uses experimental.idle");
  assert(
    !sourceRunner.includes("readBackgroundSnapshot"),
    "the chain gate reads no idle snapshot",
  );
  assert(
    sourceRunner.includes("tagTeamBackgroundState") &&
      sourceState.includes("session.created") &&
      sourceState.includes("session.retry.scheduled"),
    "the chain gate follows session creation, execution, and retry events",
  );
  assert(!sourcePlanner.includes("free-limit") && !sourcePlanner.includes("classifyTerminalFailure"), "planning consults no health or quota signal");
  assert(
    sourceSetup.includes("tagTeamRuntime.noteLifecycleEvent(raw)"),
    "the lifecycle relay calls the chain branch beside the dispatch ledger",
  );
  assert(
    sourceSetup.includes("tagTeamRuntime.compactionSummary(compaction)"),
    "the compaction hook carries the chain branch independently of the v1 hook",
  );
  assert(
    !/if \(plugin\["experimental\.session\.compacting"\]\) \{[\s\S]{0,400}compactionSummary/.test(sourceSetup),
    "the chain compaction branch is not nested under the v1 hook condition",
  );

  const toolStatus = await tool.execute({ action: "status" }, toolContext);
  assert(
    String((toolStatus as { output: string }).output) === "status",
    "the tool routes status to the runtime",
  );
  const toolStop = await tool.execute({ action: "stop" }, toolContext);
  assert(
    String((toolStop as { output: string }).output) === "stop",
    "the tool routes stop to the runtime",
  );
  const toolSteer = await tool.execute({ action: "steer", text: "focus on the failing test" }, toolContext);
  assert(
    String((toolSteer as { output: string }).output) === "steer" &&
      (toolSteer as unknown as { metadata: { action: string } }).metadata.action === "steer",
    "the tool routes a steer message to the runtime",
  );
  const toolSkip = await tool.execute({ action: "steer", agent: "dev-a", skip: true }, toolContext);
  assert(
    String((toolSkip as { output: string }).output) === "steer",
    "the tool routes a steer skip to the runtime",
  );

  const commandPrompts: string[] = [];
  let addedCommand: { execute: (invocation: unknown) => Promise<void> } | null = null;
  const commandCtx = {
    command: {
      transform: async (fn: (editor: { add: (spec: never) => void }) => void) => {
        fn({ add: (spec: never) => { addedCommand = spec; } });
        return { dispose: () => undefined };
      },
    },
    session: {
      prompt: async (input: { text: string }) => {
        commandPrompts.push(input.text);
      },
    },
  } as never;
  await registerTagTeamCommand(commandCtx, { enabled: () => false });
  assert(addedCommand !== null, "the tag-team command registers even while disabled");
  await addedCommand!.execute({ sessionID: "ses-parent", prompt: { text: "--agents dev-a -- go" } });
  assert(commandPrompts[0]?.includes("disabled") === true, "the disabled command refuses cleanly");
  addedCommand = null;
  await registerTagTeamCommand(commandCtx, { enabled: () => true });
  await addedCommand!.execute({ sessionID: "ses-parent", prompt: { text: "--agents dev-a -- go" } });
  assert(
    commandPrompts[1]?.includes("Tag-Team --agents dev-a -- go") === true &&
      commandPrompts[1]?.includes("tag_team") === true,
    "the enabled command composes a message that names the tool",
  );
  assert(
    buildTagTeamCommandMessage("Tag-Team --agents dev-a -- go").startsWith("Tag-Team --agents dev-a -- go"),
    "a request that already carries the mention is not prefixed twice",
  );

  type Sink = {
    notices: Array<{ parent: string; text: string }>;
    records: TagTeamRecordEvent[];
    timeline: TagTeamTimelineEvent[];
  };

  function newSink(): Sink {
    return { notices: [], records: [], timeline: [] };
  }

  function hooksFor(sink: Sink): TagTeamHooks {
    return {
      notice: async (parent, text) => {
        sink.notices.push({ parent, text });
      },
      record: (event) => {
        sink.records.push(event);
      },
      timeline: (event) => {
        sink.timeline.push(event);
      },
    };
  }

  function proofModel(agent: string): TagTeamModel {
    return { providerID: "proof", modelID: `model-${agent}` };
  }

  function proofHop(agent: string, alternatives: string[] = []): PlannedHop {
    return {
      requested: agent,
      role: agent.split("-")[0] ?? agent,
      agent,
      model: proofModel(agent),
      alternatives: alternatives.map((name) => ({ agent: name, model: proofModel(name) })),
    };
  }

  function checkpointBlock(status: TagTeamCheckpointStatus = "done"): string {
    return [
      "Work is reported below.",
      "```json",
      JSON.stringify({ status, completed: ["work"], remaining: [], filesChanged: [], decisions: [] }),
      "```",
    ].join("\n");
  }

  {
    const hostAssistant = {
      type: "assistant",
      content: [
        { type: "reasoning", text: "REASONING-ONLY" },
        { type: "text", text: checkpointBlock() },
      ],
    };
    assert(messageRole(hostAssistant) === "assistant", "the v2 host message type is the role");
    assert(messageText(hostAssistant) === checkpointBlock(), "the v2 host text parts are the message text");
    assert(
      lastAssistantText([{ type: "user", text: "go" }, hostAssistant]) === checkpointBlock(),
      "the v2 host assistant message is read back as the last assistant text",
    );
    assert(
      parseTagTeamCheckpoint(lastAssistantText([hostAssistant]))?.status === "done",
      "the v2 host assistant message carries a parseable checkpoint",
    );
  }

  function terminalEvent(
    childSessionID: string,
    outcome: "succeeded" | "failed" | "interrupted",
    seq?: number,
    error?: unknown,
  ): Record<string, unknown> {
    return {
      type: `session.execution.${outcome}`,
      data: {
        sessionID: childSessionID,
        ...(error !== undefined ? { error } : {}),
        ...(seq !== undefined ? { durable: { aggregateID: childSessionID, seq } } : {}),
      },
    };
  }

  function createdEvent(sessionID: string, parentID: string): Record<string, unknown> {
    return { type: "session.created", data: { sessionID, parentID } };
  }

  function startedEvent(sessionID: string): Record<string, unknown> {
    return { type: "session.execution.started", data: { sessionID } };
  }

  function retryScheduledEvent(sessionID: string): Record<string, unknown> {
    return {
      type: "session.retry.scheduled",
      data: {
        sessionID,
        assistantMessageID: "msg-retry",
        attempt: 1,
        at: Date.now() + 1_000,
        error: { type: "quota", message: "quota exhausted", retryAfterMs: 1_000 },
      },
    };
  }

  function harness(childSessionID = "ses-child") {
    const order: string[] = [];
    const prompts: string[] = [];
    const creates: Array<Record<string, unknown>> = [];
    const agents: string[] = [];
    const models: string[] = [];
    const interrupts: string[] = [];
    const compacts: string[] = [];
    const deliveries: Array<string | undefined> = [];
    const waiters: Array<() => void> = [];
    const state: {
      onPrompt: (index: number) => void;
      onCompact: () => void;
      tokenInput: number;
      promptInput: number;
      cacheRead: number;
      cacheWrite: number;
      promptCacheRead: number;
      promptCacheWrite: number;
      interruptFailsFor: Set<string>;
      switchModelFailsFor: Set<string>;
      waitPending: boolean;
      archived: boolean;
      createFails: string | null;
      promptFails: string | null;
      compactFails: string | null;
      contextBlock: string | null;
      listPage: TagTeamBridgeInfo[];
    } = {
      onPrompt: () => undefined,
      onCompact: () => undefined,
      tokenInput: 0,
      promptInput: 0,
      cacheRead: 0,
      cacheWrite: 0,
      promptCacheRead: 0,
      promptCacheWrite: 0,
      interruptFailsFor: new Set<string>(),
      switchModelFailsFor: new Set<string>(),
      waitPending: false,
      archived: false,
      createFails: null,
      promptFails: null,
      compactFails: null,
      contextBlock: checkpointBlock(),
      listPage: [],
    };
    const bridge: TagTeamBridge = {
      create: async (input) => {
        if (state.createFails) throw new Error(state.createFails);
        order.push("create");
        creates.push(input as unknown as Record<string, unknown>);
        return { id: childSessionID };
      },
      get: async () => ({
        id: childSessionID,
        parentID: "ses-parent",
        tokens: {
          input: state.tokenInput,
          cache: { read: state.cacheRead, write: state.cacheWrite },
        },
        time: state.archived ? { archived: 1 } : null,
      }),
      list: async () => ({ data: state.listPage }),
      prompt: async (input) => {
        if (state.promptFails) throw new Error(state.promptFails);
        order.push("prompt");
        prompts.push(input.text);
        deliveries.push(input.delivery);
        state.tokenInput += state.promptInput;
        state.cacheRead += state.promptCacheRead;
        state.cacheWrite += state.promptCacheWrite;
        state.onPrompt(prompts.length - 1);
      },
      wait: async () => {
        order.push("wait");
        if (!state.waitPending) return;
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
        });
      },
      switchAgent: async (input) => {
        order.push("switchAgent");
        agents.push(input.agent);
      },
      switchModel: async (input) => {
        order.push("switchModel");
        const target = `${input.model.providerID}/${input.model.id}`;
        if (state.switchModelFailsFor.has(target)) throw new Error("model switch refused");
        models.push(target);
      },
      interrupt: async (input) => {
        order.push("interrupt");
        if (state.interruptFailsFor.has(input.sessionID)) throw new Error("interrupt refused");
        interrupts.push(input.sessionID);
      },
      compact: async () => {
        if (state.compactFails) throw new Error(state.compactFails);
        order.push("compact");
        compacts.push(childSessionID);
        state.onCompact();
      },
      context: async () =>
        state.contextBlock === null
          ? []
          : [{ type: "assistant", content: [{ type: "text", text: state.contextBlock }] }],
    };
    function releaseWaits(): void {
      for (const resolve of waiters.splice(0)) resolve();
    }
    return {
      childSessionID,
      prompts,
      creates,
      agents,
      models,
      interrupts,
      compacts,
      deliveries,
      order,
      state,
      bridge,
      releaseWaits,
      pendingWaits: () => waiters.length,
    };
  }

  type Harness = ReturnType<typeof harness>;

  function runtimeFor(h: Harness, extra: Partial<TagTeamRuntimeDeps> = {}): TagTeamRuntime {
    return createTagTeamRuntime({
      bridge: h.bridge,
      now: () => 1_000,
      wallClock: () => Date.now(),
      setTimer: (callback, ms) => {
        const handle = setTimeout(callback, ms);
        handle.unref?.();
        return handle;
      },
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      settleTimeoutMs: 20,
      backgroundPollMs: 5,
      backgroundGraceMs: 20,
      backgroundTimeoutMs: 2_000,
      backgroundFailureGraceMs: 10,
      ...extra,
    });
  }

  function startInput(parent: string, hops: PlannedHop[], hooks: TagTeamHooks) {
    return {
      parentSessionID: parent,
      request: `Tag-Team ${hops.map((hop) => hop.agent).join(",")}`,
      task: "do the work",
      messageID: "msg-proof",
      hops,
      hooks,
    };
  }

  async function until(check: () => boolean, name: string, ms = 3_000): Promise<void> {
    const started = Date.now();
    while (!check()) {
      if (Date.now() - started > ms) fail(`timed out waiting for ${name}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  resetTagTeamState();
  {
    const chain = createChain({
      parentSessionID: "ses-economy",
      request: "Tag-Team dev-a",
      task: "x".repeat(10_000),
      messageID: null,
      hops: [],
      hooks: hooksFor(newSink()),
      now: 1_000,
    });
    const decisions = Array.from({ length: 40 }, (_, index) => ({
      title: `decision-${index}`,
      detail: "d".repeat(240),
    }));
    chain.hops.push({
      index: 0,
      requested: "dev-a",
      role: "dev",
      agent: "dev-a",
      model: proofModel("dev-a"),
      alternatives: [],
      state: "done",
      generation: 1,
      checkpoint: {
        status: "done",
        completed: ["work"],
        remaining: [],
        filesChanged: [],
        decisions,
        unverified: [],
      },
    });
    const slice = renderChainMemory(chain);
    assert(slice.startsWith("Chain TT-001 memory"), "the memory slice is chain-scoped");
    assert(Buffer.byteLength(slice, "utf8") <= TAG_TEAM_MEMORY_BYTES, "the memory slice is capped at 4 KB");
    assert(slice.includes("hop_directive truncated"), "an oversized memory slice is truncated with a pointer");
    assert(hopDirectiveBudget(200_000) === 4_096, "the directive budget is capped at 4 KB on a large window");
    assert(hopDirectiveBudget(15_000) === 600, "the directive budget follows the model window on a small one");
    assert(hopDirectiveBudget(6_000) === 448, "the directive floor keeps the checkpoint contract on a small window");
    const directive = renderHopDirective(chain, chain.hops[0]!, undefined, 4_096);
    assert(Buffer.byteLength(directive, "utf8") <= 4_096, "the hop directive fits its byte budget");
    assert(directive.includes("hop_directive truncated"), "an oversized directive is fitted with a pointer");
    assert(directive.includes("Task: x"), "the task start survives the directive truncation");
    assert(
      directive.includes("End your reply with one fenced json block"),
      "the checkpoint contract survives a long task",
    );
    assert(
      directive.includes("Use done when the hop is complete"),
      "the checkpoint status vocabulary survives a long task",
    );
    assert(
      directive.includes("Record full findings with evaluationreport") &&
        directive.includes("evaluationreport(get: true, featureId)"),
      "the directive sends full findings to the recorded report and points the next hop at the read-back",
    );

    const base: TagTeamMeasurement = {
      hopIndex: 0,
      window: 200_000,
      projectedInput: 140_000,
      directiveBytes: 4_096,
      cacheRead: 0,
      cacheWrite: 0,
    };
    const soft = planTagTeamCompaction(base, 4_096, 200_000);
    assert(
      soft.trigger === "soft" && soft.savedTokens > soft.cacheLossTokens && soft.projectedInput >= soft.threshold,
      "the soft trigger compacts only above 70% when the saving exceeds the cache loss",
    );
    const deferred = planTagTeamCompaction({ ...base, cacheRead: 200_000 }, 4_096, 200_000);
    assert(
      deferred.trigger === "none" && deferred.reason.includes("cache benefit"),
      "a soft trigger defers while the cache benefit is higher",
    );
    const forced = planTagTeamCompaction({ ...base, projectedInput: 160_000 }, 4_096, 200_000);
    assert(forced.trigger === "hard" && forced.reason.includes("capacity floor"), "the capacity floor overrides the cache");
    const below = planTagTeamCompaction({ ...base, projectedInput: 80_000 }, 4_096, 200_000);
    assert(below.trigger === "none" && below.reason.includes("below the soft threshold"), "a low window requests no compaction");
    const overflow = planTagTeamCompaction(base, 10_000_000, 8_000);
    assert(overflow.overflow && overflow.trigger === "none", "an impossible directive is a capacity block, not a budget stop");

    const incomplete = createChain({
      parentSessionID: "ses-incomplete",
      request: "Tag-Team dev-a",
      task: "incomplete ledger",
      messageID: null,
      hops: [
        {
          index: 0,
          requested: "dev-a",
          role: "dev",
          agent: "dev-a",
          model: proofModel("dev-a"),
          alternatives: [],
          state: "done",
          generation: 1,
        },
      ],
      hooks: hooksFor(newSink()),
      now: 1_001,
    });
    bindChild(incomplete, "ses-incomplete-child");
    assert(
      !chainCompactionSummary({ sessionID: "ses-incomplete-child" }),
      "an incomplete ledger leaves the compaction result unset for the host summary",
    );

    const evalWorkspace = mkdtempSync(join(tmpdir(), "tawassul-tt-eval-"));
    try {
      const featureIndex = new FeatureIndex();
      const tracker = new EvaluationTracker(featureIndex);
      const feature = featureIndex.register({
        name: "Tag-Team hop findings",
        description: "read-back between hops of one chain",
      });
      const evalContext = {
        featureIndex,
        evaluationTracker: tracker,
        sessionId: "ses-chain-shared",
        projectRoot: evalWorkspace,
        saveState: async () => undefined,
        getSaveHealth: () => ({ stale: false, failureCount: 0 }),
      } as never;
      const evalTool = buildEvaluationReportTool(evalContext);
      const writer = { agent: "tester-a", directory: evalWorkspace, worktree: evalWorkspace } as never;
      const reader = { agent: "analyst-a", directory: evalWorkspace, worktree: evalWorkspace } as never;
      await evalTool.execute(
        {
          featureId: feature.id,
          issues: [
            {
              severity: "major",
              category: "correctness",
              dedupKey: "chain-hop-finding",
              description: "first hop finding",
              recommendation: "read it in the next hop",
            },
          ],
        },
        writer,
      );
      const readBack = (await evalTool.execute({ get: true, featureId: feature.id }, reader)) as {
        output: string;
      };
      const roundFile = join(
        evalWorkspace,
        ".opencode",
        "eval-reports",
        evalReportFeatureDirName(feature.id),
        "round-1.md",
      );
      assert(readBack.output.includes(roundFile), "the compact read points the next hop at the round file");
      assert(!readBack.output.includes("first hop finding"), "the compact read does not repeat the finding");
      assert(
        readFileSync(roundFile, "utf8").includes("first hop finding"),
        "a finding written by one hop is readable by the next hop in the shared session",
      );
    } finally {
      rmSync(evalWorkspace, { recursive: true, force: true });
    }
  }

  resetTagTeamState();
  assert(!existsSync(tagTeamActivityPath()), "no activity marker exists while no chain is active");
  {
    const marked = createChain({
      parentSessionID: "ses-marker",
      request: "Tag-Team dev-a",
      task: "activity marker",
      messageID: null,
      hops: [],
      hooks: hooksFor(newSink()),
      now: 1_002,
    });
    const marker = JSON.parse(readFileSync(tagTeamActivityPath(), "utf8")) as {
      pid?: number;
      chains?: string[];
    };
    assert(
      marker.pid === process.pid && marker.chains?.includes(marked.id) === true,
      "the activity marker lists the running chain and its owner",
    );
    removeChain(marked.id);
    assert(!existsSync(tagTeamActivityPath()), "the activity marker is removed when the last active chain stops");
  }
  const bootMarker = tagTeamActivityPath();
  writeFileSync(bootMarker, JSON.stringify({ pid: process.pid, chains: ["TT-001"] }));
  beginTagTeamBoot();
  assert(!existsSync(bootMarker), "boot clears a same-process activity marker left by a reload");
  writeFileSync(bootMarker, JSON.stringify({ pid: process.ppid, chains: ["TT-002"] }));
  beginTagTeamBoot();
  assert(existsSync(bootMarker), "boot keeps an activity marker owned by another live process");
  rmSync(bootMarker, { force: true });
  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness();
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    const started = await rt.start(
      startInput("ses-happy", [proofHop("dev-a", ["dev-b"]), proofHop("tester-a")], hooksFor(sink)),
    );
    assert(started.chainId === "TT-001" && started.childSessionID === h.childSessionID, "start binds the child session");
    assert(
      h.creates[0]?.metadata && (h.creates[0].metadata as Record<string, unknown>).tawassulChain === started.chainId,
      "the child carries the chain metadata tag",
    );
    assert(isSessionOwned(h.childSessionID), "start owns the child session");
    await until(() => rt.getChainForParent("ses-happy")?.state === "completed", "the happy chain to complete");
    const chain = rt.getChainForParent("ses-happy");
    assert(chain?.hops.every((hop) => hop.state === "done"), "both hops complete");
    assert(h.prompts.length === 2, "the happy chain prompts once per hop");
    assert(
      h.order.slice(0, 6).join(",") === "create,prompt,wait,switchAgent,switchModel,prompt",
      `the runner is create, prompt, wait, switchAgent, switchModel, prompt (${h.order.join(",")})`,
    );
    assert(h.agents.join(",") === "tester-a", "the second hop switches the agent");
    assert(h.models.join(",") === "proof/model-tester-a", "the second hop switches the model");
    assert(chain?.hops[1]?.checkpoint?.status === "done", "the parsed checkpoint is stored on the hop");
    assert(sink.notices.length === 1, "completion sends exactly one parent notice");
    assert(sink.notices[0]?.text.includes("Tag-Team TT-001 completed") === true, "the notice reports completion");
    assert((sink.notices[0]?.text.length ?? 0) <= 1_800, "the completion notice is bounded");
    assert(!isSessionOwned(h.childSessionID), "completion releases child ownership");
    assert(
      sink.timeline.filter((event) => event.type === "task_started").length === 2 &&
        sink.timeline.filter((event) => event.type === "task_completed").length === 1,
      "the timeline records each hop start and one chain completion",
    );
    assert(
      sink.records.some((event) => event.type === "note" && event.title.includes("completed")),
      "the record hook captures the completed chain",
    );
    assert(
      !rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded")),
      "a late event for a closed hop generation is ignored",
    );
    assert(
      rt.getChainForParent("ses-happy")?.state === "completed" && sink.notices.length === 1,
      "the late event changes no chain state and sends no second notice",
    );
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-live");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(createdEvent("ses-bg-child", h.childSessionID));
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-live", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink)));
    await until(() => h.prompts.length === 1, "the gated hop to prompt");
    await delay(40);
    assert(
      rt.getChainForParent("ses-live")?.state === "running",
      "a descendant created before its first execution holds the chain",
    );
    assert(
      h.prompts.length === 1 && h.agents.length === 0,
      "the next hop is not prompted while the descendant lives",
    );
    assert(sink.notices.length === 0, "no report is sent while the descendant lives");
    rt.noteLifecycleEvent(terminalEvent("ses-bg-child", "succeeded"));
    await until(() => rt.getChainForParent("ses-live")?.state === "completed", "the drained chain to complete");
    assert(h.prompts.length === 2, "the chain advances after the descendant settles");
    assert(sink.notices.length === 1, "the drained chain sends one final notice");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-wake");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(createdEvent("ses-bg-wake", h.childSessionID));
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-wake", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => h.prompts.length === 1, "the wake hop to prompt");
    rt.noteLifecycleEvent(terminalEvent("ses-bg-wake", "succeeded"));
    await delay(5);
    rt.noteLifecycleEvent(startedEvent(h.childSessionID));
    await delay(30);
    assert(sink.notices.length === 0, "the owner wake holds the report");
    assert(
      rt.getChainForParent("ses-wake")?.state === "running",
      "the chain stays open through the owner wake",
    );
    rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    await until(() => rt.getChainForParent("ses-wake")?.state === "completed", "the woken chain to complete");
    assert(sink.notices.length === 1, "the report follows the owner wake");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-failed-hold");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(createdEvent("ses-bg-failed", h.childSessionID));
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "failed", undefined, "the model refused"));
    };
    await rt.start(startInput("ses-failed-hold", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => h.prompts.length === 1, "the failed hold hop to prompt");
    await delay(40);
    assert(
      rt.getChainForParent("ses-failed-hold")?.state === "running",
      "a live descendant holds a failed last hop open",
    );
    assert(sink.notices.length === 0, "no report is sent while a failed hop's descendant lives");
    rt.noteLifecycleEvent(terminalEvent("ses-bg-failed", "succeeded"));
    await until(
      () => rt.getChainForParent("ses-failed-hold")?.state === "failed",
      "the drained failed chain to close",
    );
    assert(h.prompts.length === 1, "a failed last hop is not re-prompted");
    assert(
      sink.notices.length === 1 && sink.notices[0]?.text.includes("failed") === true,
      "the failed chain reports only after the descendant settles",
    );
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-retry");
    const sink = newSink();
    const rt = runtimeFor(h, { backgroundFailureGraceMs: 30 });
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(createdEvent("ses-bg-retry", h.childSessionID));
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-retry", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => h.prompts.length === 1, "the retry hop to prompt");
    rt.noteLifecycleEvent(terminalEvent("ses-bg-retry", "failed", undefined, "quota exhausted"));
    await delay(15);
    assert(
      rt.getChainForParent("ses-retry")?.state === "running",
      "a failed descendant stays live through the retry grace",
    );
    rt.noteLifecycleEvent(retryScheduledEvent("ses-bg-retry"));
    await delay(40);
    assert(
      rt.getChainForParent("ses-retry")?.state === "running",
      "a scheduled retry keeps the descendant live past the failure grace",
    );
    assert(sink.notices.length === 0, "no report is sent while the descendant retries");
    rt.noteLifecycleEvent(startedEvent("ses-bg-retry"));
    rt.noteLifecycleEvent(terminalEvent("ses-bg-retry", "succeeded"));
    await until(() => rt.getChainForParent("ses-retry")?.state === "completed", "the retried chain to complete");
    assert(sink.notices.length === 1, "the retried chain sends one final notice");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-grandchild");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(createdEvent("ses-bg-parent", h.childSessionID));
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-grandchild", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => h.prompts.length === 1, "the grandchild hop to prompt");
    rt.noteLifecycleEvent(startedEvent("ses-bg-parent"));
    rt.noteLifecycleEvent(createdEvent("ses-bg-grandchild", "ses-bg-parent"));
    rt.noteLifecycleEvent(terminalEvent("ses-bg-parent", "succeeded"));
    await delay(40);
    assert(
      rt.getChainForParent("ses-grandchild")?.state === "running",
      "a grandchild holds the chain after its parent settles",
    );
    assert(sink.notices.length === 0, "no report is sent while a grandchild lives");
    rt.noteLifecycleEvent(terminalEvent("ses-bg-grandchild", "succeeded"));
    await until(
      () => rt.getChainForParent("ses-grandchild")?.state === "completed",
      "the grandchild-owned chain to complete",
    );
    assert(sink.notices.length === 1, "the grandchild-owned chain sends one final notice");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-pause");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(createdEvent("ses-bg-pause", h.childSessionID));
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "interrupted"));
    };
    await rt.start(startInput("ses-pause", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => h.prompts.length === 1, "the pause hop to prompt");
    await delay(40);
    assert(
      rt.getChainForParent("ses-pause")?.state === "running",
      "the chain does not pause while a descendant lives",
    );
    assert(sink.notices.length === 0, "no pause notice is sent while a descendant lives");
    rt.noteLifecycleEvent(terminalEvent("ses-bg-pause", "succeeded"));
    await until(
      () => rt.getChainForParent("ses-pause")?.state === "awaiting-decision",
      "the drained pause to report",
    );
    assert(
      sink.notices.length === 1 && sink.notices[0]?.text.includes("interrupted") === true,
      "the pause reports after the descendant settles",
    );
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-replace-hold");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = (index) => {
      if (index === 0) {
        rt.noteLifecycleEvent(createdEvent("ses-bg-replace", h.childSessionID));
        rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "failed", undefined, "the model refused"));
      } else {
        rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
      }
    };
    await rt.start(startInput("ses-replace-hold", [proofHop("dev-a", ["dev-b"])], hooksFor(sink)));
    await until(() => h.prompts.length === 1, "the replacement hold hop to prompt");
    await delay(40);
    assert(
      h.interrupts.length === 0 && h.agents.length === 0,
      "the replacement does not interrupt or switch while a descendant lives",
    );
    assert(
      h.prompts.length === 1 && sink.notices.length === 0,
      "no replacement prompt or notice is sent while a descendant lives",
    );
    rt.noteLifecycleEvent(terminalEvent("ses-bg-replace", "succeeded"));
    await until(
      () => rt.getChainForParent("ses-replace-hold")?.state === "completed",
      "the drained replacement to complete",
    );
    assert(h.interrupts.length === 1 && h.agents.join(",") === "dev-b", "the replacement runs after the descendant settles");
    assert(h.prompts.length === 2 && sink.notices.length === 1, "the replacement prompts once and sends one final notice");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-cancel");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(createdEvent("ses-bg-cancel", h.childSessionID));
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-cancel", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => h.prompts.length === 1, "the cancellable hop to prompt");
    const stopped = await rt.stop("ses-cancel");
    assert(stopped.ok, "stop is accepted while a descendant lives");
    assert(rt.getChainForParent("ses-cancel")?.state === "stopped", "stop releases the gate immediately");
    assert(
      sink.notices.length === 1 && sink.notices[0]?.text.includes("stopped") === true,
      "the stop report is sent without waiting for the descendant",
    );
    assert(h.interrupts.includes(h.childSessionID), "stop interrupts the chain child");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-timeout");
    const sink = newSink();
    const rt = runtimeFor(h, { backgroundTimeoutMs: 40, backgroundGraceMs: 10, backgroundPollMs: 5 });
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(createdEvent("ses-bg-timeout", h.childSessionID));
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-timeout", [proofHop("dev-a")], hooksFor(sink)));
    await until(
      () => rt.getChainForParent("ses-timeout")?.state === "completed",
      "the timed-out gate to release",
      2_000,
    );
    assert(
      rt.getChainForParent("ses-timeout")?.backgroundTimedOut === true,
      "the gate records a hard timeout",
    );
    assert(sink.notices.length === 1, "the timed-out gate releases one final notice");
    assert(h.prompts.length === 1, "the timed-out hop is not re-prompted");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-timeout-chain");
    const sink = newSink();
    const rt = runtimeFor(h, { backgroundTimeoutMs: 200, backgroundGraceMs: 10, backgroundPollMs: 5 });
    h.state.onPrompt = (index) => {
      rt.noteLifecycleEvent(
        createdEvent(index === 0 ? "ses-bg-timeout-one" : "ses-bg-timeout-two", h.childSessionID),
      );
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(
      startInput("ses-timeout-chain", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink)),
    );
    await until(() => h.prompts.length === 2, "the timed-out first hop to advance", 3_000);
    await delay(50);
    assert(
      rt.getChainForParent("ses-timeout-chain")?.state === "running",
      "a new descendant re-arms the gate after a timeout",
    );
    assert(sink.notices.length === 0, "no report is sent while the new descendant lives");
    rt.noteLifecycleEvent(terminalEvent("ses-bg-timeout-two", "succeeded"));
    await until(
      () => rt.getChainForParent("ses-timeout-chain")?.state === "completed",
      "the re-armed chain to complete",
      3_000,
    );
    assert(sink.notices.length === 1, "the re-armed gate sends one final notice");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-stale-active");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = (index) => {
      if (index === 0) {
        rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "failed", undefined, "first failure"));
        return;
      }
      if (index === 1) {
        rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
      }
      if (index === 2) {
        rt.noteLifecycleEvent(startedEvent(h.childSessionID));
      }
    };
    await rt.start(
      startInput("ses-stale-active", [proofHop("dev-a", ["dev-b"]), proofHop("tester-a")], hooksFor(sink)),
    );
    await until(() => h.prompts.length === 3, "the third hop to run");
    const chain = rt.getChainForParent("ses-stale-active");
    assert(chain?.state === "running", "the later hop is running");
    rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "interrupted"));
    await delay(10);
    const state = chain ? tagTeamBackgroundState(chain) : undefined;
    assert(state?.ownerRunning === true, "a late interrupt from a closed hop leaves the active run live");
    assert(state?.ownerOutcome === undefined, "the late interrupt does not record a terminal outcome");
    assert(
      rt.getChainForParent("ses-stale-active")?.state === "running" && sink.notices.length === 0,
      "the ignored interrupt sends no report",
    );
    rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    await until(
      () => rt.getChainForParent("ses-stale-active")?.state === "completed",
      "the active run to complete",
    );
    assert(sink.notices.length === 1, "the completed chain sends one final notice");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-owner-only");
    const sink = newSink();
    const rt = runtimeFor(h, { backgroundGraceMs: 300, backgroundPollMs: 5, backgroundTimeoutMs: 3_000 });
    h.state.onPrompt = (index) => {
      if (index === 0) {
        rt.noteLifecycleEvent(createdEvent("ses-bg-owner-only", h.childSessionID));
      }
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(
      startInput("ses-owner-only", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink)),
    );
    await until(() => h.prompts.length === 1, "the descendant hop to prompt");
    rt.noteLifecycleEvent(terminalEvent("ses-bg-owner-only", "succeeded"));
    await until(() => h.prompts.length === 2, "the second hop to start after the grace", 3_000);
    const startedAt = Date.now();
    await until(
      () => rt.getChainForParent("ses-owner-only")?.state === "completed",
      "the owner-only hop to complete without the descendant grace",
      150,
    );
    assert(Date.now() - startedAt < 150, "the owner-only hop skips the descendant grace");
    assert(sink.notices.length === 1, "the owner-only chain sends one final notice");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-archived");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.archived = true;
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-archived", [proofHop("dev-a")], hooksFor(sink)));
    await until(
      () => rt.getChainForParent("ses-archived")?.state === "awaiting-decision",
      "the archived child to pause",
    );
    const chain = rt.getChainForParent("ses-archived");
    assert(h.prompts.length === 0, "an archived chain child is never prompted");
    assert(chain?.hops[0]?.error?.includes("archived") === true, "the pause names the archived child");
    assert(sink.notices[0]?.text.includes("archived") === true, "the pause notice names the archived child");
    h.state.archived = false;
    const resumed = await rt.steer("ses-archived", {
      action: "next",
      target: { agent: "dev-a", model: proofModel("dev-a") },
    });
    assert(resumed.ok, "the archived chain resumes after unarchive");
    await until(
      () => rt.getChainForParent("ses-archived")?.state === "completed",
      "the unarchived child to complete",
    );
    assert(h.prompts.length === 1, "the unarchived child is prompted once");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-indeterminate-steer");
    const sink = newSink();
    const rt = runtimeFor(h, { settleTimeoutMs: 40 });
    h.state.onPrompt = () => undefined;
    await rt.start(startInput("ses-indeterminate-steer", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => h.prompts.length === 1, "the silent hop to prompt");
    const steered = await rt.steer("ses-indeterminate-steer", {
      action: "next",
      target: { agent: "tester-a", model: proofModel("tester-a") },
    });
    assert(steered.ok, "steer next is accepted while the silent hop runs");
    await until(
      () => rt.getChainForParent("ses-indeterminate-steer")?.state === "awaiting-decision",
      "the indeterminate settlement to pause",
    );
    const chain = rt.getChainForParent("ses-indeterminate-steer");
    assert(chain?.hops[0]?.error?.includes("no terminal event") === true, "a silent hop stays indeterminate");
    assert(h.prompts.length === 1 && h.agents.length === 0, "a queued steer does not bypass the indeterminate pause");
    assert(chain?.steerTo == null, "the queued steer is discarded when the outcome is unknown");
    assert(
      sink.notices.length === 1 && sink.notices[0]?.text.includes("outcome unknown") === true,
      "the indeterminate pause sends one decision notice",
    );
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-runner-error");
    const sink = newSink();
    let explode = false;
    const rt = createTagTeamRuntime({
      bridge: h.bridge,
      now: () => 1_000,
      setTimer: (callback, ms) => {
        if (explode) throw new Error("timer exploded");
        const handle = setTimeout(callback, ms);
        handle.unref?.();
        return handle;
      },
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      settleTimeoutMs: 20,
    });
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(createdEvent("ses-bg-runner-error", h.childSessionID));
      explode = true;
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-runner-error", [proofHop("dev-a")], hooksFor(sink)));
    await until(
      () => rt.getChainForParent("ses-runner-error")?.state === "failed",
      "the runner error to fail closed",
    );
    const chain = rt.getChainForParent("ses-runner-error");
    assert(h.prompts.length === 1, "the runner error is raised after the hop prompt");
    assert(!chain?.running && runningChainCount() === 0, "the failed runner releases its running slot");
    assert(!isSessionOwned(h.childSessionID), "the failed runner releases child ownership");
    assert(
      sink.notices.length === 1 && sink.notices[0]?.text.includes("internal runner error") === true,
      "the runner error sends one bounded parent notice",
    );
    assert(sink.notices[0]?.text.includes("Tag-Team TT-001") === true, "the runner error notice names the chain");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness();
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = (index) => {
      rt.noteLifecycleEvent(
        terminalEvent(h.childSessionID, index === 0 ? "failed" : "succeeded", undefined, index === 0 ? "the model refused" : undefined),
      );
    };
    await rt.start(startInput("ses-fail", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink)));
    await until(() => rt.getChainForParent("ses-fail")?.state === "completed", "the failed hop to hand over");
    const chain = rt.getChainForParent("ses-fail");
    assert(chain?.hops[0]?.state === "skipped", "a failed hop with no substitute is skipped");
    assert(chain?.hops[0]?.error?.includes("the model refused") === true, "the failure reason is kept");
    assert(chain?.hops[1]?.state === "done", "the next agent in the chain runs after the failure");
    assert(h.prompts.length === 2, "a failed hop advances to the next hop without a manual steer");
    assert(!chain?.running && runningChainCount() === 0, "the finished chain releases its running slot");
    assert(!isSessionOwned(h.childSessionID), "the finished chain releases child ownership");
    assert(sink.notices.length === 1, "the automatic hand-over sends no pause notice");
    assert(sink.notices[0]?.text.includes("Tag-Team TT-001 completed") === true, "the final report closes the chain");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness();
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = (index) => {
      rt.noteLifecycleEvent(
        terminalEvent(h.childSessionID, index === 0 ? "failed" : "succeeded", undefined, index === 0 ? "terminal quota" : undefined),
      );
    };
    await rt.start(startInput("ses-replace", [proofHop("dev-a", ["dev-b"])], hooksFor(sink)));
    await until(() => rt.getChainForParent("ses-replace")?.state === "completed", "the replaced chain to complete");
    const chain = rt.getChainForParent("ses-replace");
    assert(chain?.replacements === 1, "one runtime replacement is counted");
    assert(chain?.hops[0]?.agent === "dev-b" && chain?.hops[0]?.replacedFrom === "dev-a", "the replacement keeps its origin");
    assert(h.interrupts.length === 1, "a replacement interrupts the failed hop first");
    assert(h.prompts.length === 2 && chain?.hops[0]?.state === "done", "the replacement re-prompts the same hop");
    assert(
      sink.records.some((event) => event.type === "fix" && event.title.includes("replaced at runtime")),
      "the replacement is recorded",
    );
    assert(sink.notices.length === 1, "a runtime replacement sends no extra notice");
    assert(
      (sink.notices[0]?.text.length ?? 0) <= 1_800,
      "the single notice stays bounded after a replacement",
    );
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness();
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = (index) => {
      if (index === 1) rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-steer", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => h.prompts.length === 1, "the first hop to prompt");
    const earlySkip = await rt.steer("ses-steer", { action: "skip", target: { agent: "dev-a" } });
    assert(!earlySkip.ok && earlySkip.error.includes("awaits a decision"), "steer skip is refused while the hop runs");
    const steered = await rt.steer("ses-steer", {
      action: "next",
      target: { agent: "tester-a", model: proofModel("tester-a") },
    });
    assert(steered.ok, "steer next is accepted while the hop runs");
    rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "interrupted"));
    await until(() => rt.getChainForParent("ses-steer")?.state === "completed", "the steered chain to complete");
    const chain = rt.getChainForParent("ses-steer");
    assert(h.interrupts.length === 1, "steer interrupts the running hop");
    assert(chain?.hops[0]?.agent === "tester-a" && chain?.hops[0]?.replacedFrom === "dev-a", "steer replaces the live hop identity");
    assert(h.prompts.length === 2, "steer re-prompts the hop under the new identity");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-deferred");
    const sink = newSink();
    const rt = runtimeFor(h, { settleTimeoutMs: 5_000 });
    h.state.waitPending = true;
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    const started = await rt.start(startInput("ses-deferred", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => h.order.includes("wait"), "the pending wait to begin");
    assert(
      started.childSessionID === h.childSessionID && h.pendingWaits() > 0,
      "start returns while the hop wait is still pending",
    );
    await until(() => rt.getChainForParent("ses-deferred")?.state === "completed", "the deferred-wait chain to complete");
    assert(h.prompts.length === 1, "the terminal event advances the pending hop");
    h.releaseWaits();
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-message");
    const sink = newSink();
    const rt = runtimeFor(h, { settleTimeoutMs: 5_000 });
    h.state.waitPending = true;
    h.state.onPrompt = () => undefined;
    await rt.start(startInput("ses-message", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => h.order.includes("wait"), "the running hop to wait");
    const message = await rt.steer("ses-message", { action: "message", text: "focus on the failing test" });
    assert(message.ok, "steer message is accepted while a hop runs");
    assert(
      h.prompts.length === 2 && h.deliveries[1] === "steer",
      "the message reaches the running session with steer delivery",
    );
    rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    await until(() => rt.getChainForParent("ses-message")?.state === "completed", "the messaged chain to complete");
    h.releaseWaits();
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-six");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(
      startInput(
        "ses-six",
        Array.from({ length: 6 }, () => proofHop("analyst-a")),
        hooksFor(sink),
      ),
    );
    await until(() => rt.getChainForParent("ses-six")?.state === "completed", "the six-hop chain to complete");
    const chain = rt.getChainForParent("ses-six");
    assert(h.prompts.length === 6, "a homogeneous six-hop chain prompts once per hop in order");
    assert(chain?.hops.every((hop) => hop.state === "done") && chain?.hopIndex === 6, "all six hops complete");
    assert(
      h.agents.length === 5 && h.agents.every((agent) => agent === "analyst-a"),
      "each following hop switches to its planned variant",
    );
    assert(
      sink.timeline.filter((event) => event.type === "task_started").length === 6,
      "the timeline records all six hop starts",
    );
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-switchfail");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.switchModelFailsFor.add("proof/model-tester-a");
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-switchfail", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink)));
    await until(
      () => rt.getChainForParent("ses-switchfail")?.state === "awaiting-decision",
      "the failed model switch to settle",
    );
    const chain = rt.getChainForParent("ses-switchfail");
    assert(h.prompts.length === 1, "a failed switchModel sends no next prompt");
    assert(chain?.hops[0]?.state === "done" && chain?.hops[1]?.state === "failed", "the switch failure fails the next hop");
    assert(chain?.hops[1]?.error?.includes("model switch") === true, "the switch failure reason is kept");
    assert(
      h.agents.join(",") === "tester-a,dev-a",
      "a failed switchModel rolls the child agent back",
    );
    assert(isSessionOwned(h.childSessionID), "a failed switch keeps ownership for steer");
    const stopped = await rt.stop("ses-switchfail");
    assert(stopped.ok && rt.getChainForParent("ses-switchfail")?.state === "stopped", "stop closes an awaiting chain");
    assert(!isSessionOwned(h.childSessionID), "a confirmed stop releases ownership");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-stop-race");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => undefined;
    await rt.start(startInput("ses-stop-race", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => h.prompts.length === 1, "the running hop to prompt");
    const stopped = await rt.stop("ses-stop-race");
    assert(stopped.ok, "stop is accepted while the hop runs");
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert(
      rt.getChainForParent("ses-stop-race")?.state === "stopped",
      "a late settlement timeout cannot reopen a stopped chain",
    );
    assert(sink.notices.length === 1, "a stopped chain sends only the stop notice");
    assert(!isSessionOwned(h.childSessionID), "a stopped chain releases ownership");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-stop-idle");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.contextBlock = checkpointBlock("blocked");
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    h.state.interruptFailsFor.add(h.childSessionID);
    await rt.start(startInput("ses-stop-idle", [proofHop("dev-a")], hooksFor(sink)));
    await until(
      () => rt.getChainForParent("ses-stop-idle")?.state === "awaiting-decision",
      "the idle chain to wait",
    );
    const stopped = await rt.stop("ses-stop-idle");
    assert(stopped.ok, "stop closes an idle chain even when the interrupt is refused");
    assert(rt.getChainForParent("ses-stop-idle")?.state === "stopped", "the idle chain is stopped");
    assert(h.interrupts.length === 0, "an idle stop does not call interrupt");
    assert(!isSessionOwned(h.childSessionID), "an idle stop releases ownership");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-blocked");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.contextBlock = checkpointBlock("blocked");
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-blocked", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink)));
    await until(
      () => rt.getChainForParent("ses-blocked")?.state === "awaiting-decision",
      "the blocked checkpoint to settle",
    );
    const chain = rt.getChainForParent("ses-blocked");
    assert(chain?.hops[0]?.error?.includes("reported blocked") === true, "a blocked checkpoint pauses the chain");
    assert(h.prompts.length === 1, "a blocked checkpoint sends no next prompt");
    assert(runningChainCount() === 0, "a blocked checkpoint releases its running slot");
    assert(isSessionOwned(h.childSessionID), "a blocked checkpoint keeps ownership");
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert(
      rt.getChainForParent("ses-blocked")?.state === "awaiting-decision" &&
        sink.notices.length === 1,
      "no decision timer moves an awaiting chain",
    );
    const wrong = await rt.steer("ses-blocked", { action: "skip", target: { agent: "tester-a" } });
    assert(!wrong.ok && wrong.error.includes("failed hop's variant"), "skip names the failed hop, never another");
    h.state.contextBlock = checkpointBlock();
    const skipped = await rt.steer("ses-blocked", { action: "skip", target: { agent: "dev-a" } });
    assert(skipped.ok, "skip is accepted while the chain awaits a decision");
    await until(() => rt.getChainForParent("ses-blocked")?.state === "completed", "the skipped chain to finish");
    assert(rt.getChainForParent("ses-blocked")?.hops[0]?.state === "skipped", "the blocked hop is marked skipped");
    assert(h.prompts.length === 2, "skip advances to the next hop");
    assert(!isSessionOwned(h.childSessionID), "completing after a skip releases ownership");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-nocheckpoint");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.contextBlock = null;
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-nocheckpoint", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink)));
    await until(() => rt.getChainForParent("ses-nocheckpoint")?.state === "failed", "the missing checkpoints to exhaust the chain");
    const chain = rt.getChainForParent("ses-nocheckpoint");
    assert(chain?.hops[0]?.error?.includes("no valid checkpoint") === true, "a missing checkpoint is a failed hop");
    assert(chain?.hops.every((hop) => hop.state === "skipped"), "every unreadable hop is skipped in order");
    assert(h.prompts.length === 2, "a missing checkpoint advances to the next hop");
    assert(h.creates.length === 1, "the hand-over reuses the one child session");
    assert(sink.notices[0]?.text.includes("Tag-Team TT-001 failed") === true, "the final report names the failed chain");
    assert(!isSessionOwned(h.childSessionID), "the failed chain releases child ownership");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-subfail");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.contextBlock = null;
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(
      startInput("ses-subfail", [proofHop("dev-a", ["dev-b"]), proofHop("tester-a")], hooksFor(sink)),
    );
    await until(() => rt.getChainForParent("ses-subfail")?.state === "failed", "the substitute and the tail to exhaust");
    const chain = rt.getChainForParent("ses-subfail");
    assert(chain?.replacements === 1, "one substitute is tried before the next agent");
    assert(chain?.hops[0]?.replacedFrom === "dev-a" && chain?.hops[0]?.agent === "dev-b", "the substitute takes the failed hop");
    assert(chain?.hops[0]?.state === "skipped" && chain?.hops[1]?.state === "skipped", "a failed substitute advances the chain");
    assert(h.prompts.length === 3, "the substitute is prompted once and the tail hop follows");
    assert(h.agents.join(",") === "dev-b,tester-a", "the chain order is substitute then next agent");
    assert(h.creates.length === 1, "the substitute keeps the same child session");
    assert(!isSessionOwned(h.childSessionID), "the final report releases the child session");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-interrupted");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "interrupted"));
    };
    await rt.start(startInput("ses-interrupted", [proofHop("dev-a", ["dev-b"])], hooksFor(sink)));
    await until(
      () => rt.getChainForParent("ses-interrupted")?.state === "awaiting-decision",
      "the interrupted hop to settle",
    );
    const chain = rt.getChainForParent("ses-interrupted");
    assert(chain?.replacements === 0 && h.agents.length === 0, "an interrupted hop is never replaced");
    assert(chain?.hops[0]?.agent === "dev-a" && h.prompts.length === 1, "the interrupted hop keeps its identity");
    assert(sink.notices[0]?.text.includes("interrupted") === true, "the pause notice names the interruption");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-late-interrupt");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = (index) => {
      if (index === 0) {
        rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "failed", undefined, "first failure"));
      }
      if (index === 2) {
        rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
      }
    };
    await rt.start(startInput("ses-late-interrupt", [proofHop("dev-a", ["dev-b"])], hooksFor(sink)));
    await until(() => h.prompts.length === 2, "the replacement hop to prompt");
    rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "interrupted"));
    await until(() => h.prompts.length === 3, "the late interrupt to retry the hop");
    await until(
      () => rt.getChainForParent("ses-late-interrupt")?.state === "completed",
      "the retried hop to finish",
    );
    const chain = rt.getChainForParent("ses-late-interrupt");
    assert(
      chain?.hops[0]?.state === "done" && chain?.hops[0]?.agent === "dev-b",
      "the replacement hop survives the late interrupt",
    );
    assert(h.interrupts.length === 1, "the replacement still interrupts the failed hop once");
    assert(
      sink.notices.length === 1 && sink.notices[0]?.text.includes("completed") === true,
      "the late interrupt sends no pause notice",
    );
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-long-report");
    const sink = newSink();
    const rt = runtimeFor(h);
    const longRequest = `Build the feature ${"x".repeat(6_000)}`;
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    const input = startInput("ses-long-report", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink));
    input.request = longRequest;
    input.task = longRequest;
    await rt.start(input);
    await until(
      () => rt.getChainForParent("ses-long-report")?.state === "completed",
      "the long-request chain to finish",
    );
    const notice = sink.notices[0]?.text ?? "";
    assert(notice.length <= 1801, "the final notice stays bounded");
    assert(notice.includes("[truncated"), "the long request is marked as truncated");
    assert(notice.includes("Executed plan: dev-a -> tester-a"), "the executed plan survives a long request");
    assert(notice.includes("Child session: ses-child-long-report"), "the child session survives a long request");
    assert(notice.includes("Context:"), "the usage summary survives a long request");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-stale");
    const rt = runtimeFor(h);
    const chain = createChain({
      parentSessionID: "ses-stale",
      request: "Tag-Team dev-a",
      task: "stale check",
      messageID: null,
      hops: [],
      hooks: hooksFor(newSink()),
      now: 1_000,
    });
    bindChild(chain, "ses-stale-child");
    chain.generation = 2;
    installSettler(chain, 1);
    assert(
      !rt.noteLifecycleEvent(terminalEvent("ses-stale-child", "succeeded")),
      "an event for a closed hop generation is ignored",
    );
    assert(chain.state === "running", "a closed-generation event changes no chain state");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness();
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.promptInput = 10_000_000;
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    h.state.onCompact = () => {
      rt.noteLifecycleEvent({ type: "session.compaction.ended", data: { sessionID: h.childSessionID } });
    };
    await rt.start(startInput("ses-compact", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink)));
    await until(() => rt.getChainForParent("ses-compact")?.state === "completed", "the compacted chain to complete");
    assert(h.compacts.length === 1, "the hard floor compacts before the next hop");
    assert(h.prompts.length === 2, "the chain continues after compaction");
    assert(
      sink.records.some((event) => event.title.includes("compacts (hard)")),
      "the mandatory compaction is recorded",
    );
    const compacted = rt.getChainForParent("ses-compact");
    assert(compacted?.measurements.length === 2, "each hop records its measured input and directive size");
    assert(compacted?.measurements[0]?.projectedInput === 10_000_000, "the cumulative counter is projected against its pre-hop baseline");
    assert(compacted?.compactions[0]?.trigger === "hard", "the capacity floor is recorded as a hard trigger");
    assert(
      renderFinalReport(compacted!).includes("Compactions: hop 2 hard") &&
        renderFinalReport(compacted!).includes("Context: input 10000000 tok"),
      "the final report prints the measured input and compaction events",
    );
    const compactAt = h.order.indexOf("compact");
    assert(
      h.order.slice(compactAt, compactAt + 4).join(",") === "compact,switchAgent,switchModel,prompt",
      "compaction re-asserts the agent and model before the next prompt",
    );
    const event: Record<string, unknown> = { sessionID: h.childSessionID };
    assert(chainCompactionSummary(event), "a chain child with done hops supplies a deterministic summary");
    const summary = (event.result as { summary?: string } | undefined)?.summary ?? "";
    assert(summary.includes("Tag-Team chain TT-001") && summary.includes("dev-a"), "the summary names the chain and its hops");
    assert(!chainCompactionSummary({ sessionID: "ses-unknown" }), "an unrelated session is not compacted by the chain");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-soft");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.promptInput = 140_000;
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    h.state.onCompact = () => {
      rt.noteLifecycleEvent({ type: "session.compaction.ended", data: { sessionID: h.childSessionID } });
    };
    await rt.start(startInput("ses-soft", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink)));
    await until(() => rt.getChainForParent("ses-soft")?.state === "completed", "the soft-triggered chain to complete");
    const chain = rt.getChainForParent("ses-soft");
    assert(h.compacts.length === 1 && chain?.compactions[0]?.trigger === "soft", "the soft trigger compacts above the threshold");
    assert(
      sink.records.some((event) => event.title.includes("compacts (soft)")),
      "the soft compaction is recorded",
    );
    assert(h.prompts.length === 2, "the chain continues after a soft compaction");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness("ses-child-defer");
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.promptInput = 145_000;
    h.state.promptCacheRead = 500_000;
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    await rt.start(startInput("ses-defer", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink)));
    await until(() => rt.getChainForParent("ses-defer")?.state === "completed", "the cache-deferred chain to complete");
    const chain = rt.getChainForParent("ses-defer");
    assert(h.compacts.length === 0 && chain?.compactions.length === 0, "the soft trigger defers while the cache benefit is higher");
    assert(
      sink.records.some((event) => event.title.includes("defers compaction")),
      "the deferral is recorded with the measured counters",
    );
    assert(h.prompts.length === 2, "a deferred compaction still runs the next hop");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness();
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    };
    h.state.promptInput = 10_000_000;
    h.state.compactFails = "compaction killed";
    await rt.start(startInput("ses-compact-fail", [proofHop("dev-a"), proofHop("tester-a")], hooksFor(sink)));
    await until(
      () => rt.getChainForParent("ses-compact-fail")?.state === "awaiting-decision",
      "the failed compaction to settle",
    );
    const chain = rt.getChainForParent("ses-compact-fail");
    assert(chain?.hops[1]?.error?.includes("compaction failed") === true, "a failed compaction pauses before the next hop");
    assert(h.prompts.length === 1, "no hop is prompted after a failed compaction");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness();
    const sink = newSink();
    const rt = runtimeFor(h, { settleTimeoutMs: 10 });
    h.state.onPrompt = () => undefined;
    await rt.start(startInput("ses-timeout", [proofHop("dev-a")], hooksFor(sink)));
    await until(
      () => rt.getChainForParent("ses-timeout")?.state === "awaiting-decision",
      "the settlement timeout to settle",
    );
    const chain = rt.getChainForParent("ses-timeout");
    assert(chain?.hops[0]?.error?.includes("no terminal event") === true, "a silent hop is indeterminate, never assumed done");
    assert(sink.notices.length === 1, "the indeterminate hop sends one decision notice");
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness();
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.onPrompt = () => {
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded", 10));
      rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "failed", 12, "late failure"));
    };
    await rt.start(startInput("ses-gap", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => rt.getChainForParent("ses-gap")?.state === "awaiting-decision", "the seq gap to settle");
    const chain = rt.getChainForParent("ses-gap");
    assert(chain?.hops[0]?.error?.includes("durable event gap") === true, "a durable seq gap marks the outcome unknown");
  }

  resetTagTeamState();
  resetSessionOwnership();
  {
    const h = harness();
    const sink = newSink();
    const rt = runtimeFor(h, { settleTimeoutMs: 5_000 });
    h.state.onPrompt = () => undefined;
    beginTagTeamBoot();
    await rejects(
      () => rt.start(startInput("ses-boot", [proofHop("dev-a")], hooksFor(sink))),
      "still scanning",
      "start is refused until the boot scan finishes",
    );
    markTagTeamBootReady();
    await rt.start(startInput("ses-cap-1", [proofHop("dev-a")], hooksFor(sink)));
    await until(() => rt.getChainForParent("ses-cap-1")?.state === "running", "the first cap chain to run");
    assert(isSessionOwned(h.childSessionID), "a running chain owns its child session");
    await rejects(
      () => rt.start(startInput("ses-cap-1", [proofHop("tester-a")], hooksFor(sink))),
      "already owns chain",
      "a second start in the same session is refused",
    );
    for (let index = 2; index <= 4; index += 1) {
      await rt.start(startInput(`ses-cap-${index}`, [proofHop(`dev-${index}`)], hooksFor(sink)));
    }
    await rejects(
      () => rt.start(startInput("ses-cap-5", [proofHop("dev-5")], hooksFor(sink))),
      "already runs 4 chains",
      "the running cap is four chains",
    );
    const stopped = await rt.stop("ses-cap-1");
    assert(stopped.ok && rt.getChainForParent("ses-cap-1")?.state === "stopped", "stop interrupts and confirms a running chain");
    await rt.stopAll();
    assert(
      [2, 3, 4].every((index) => rt.getChainForParent(`ses-cap-${index}`)?.state === "stopped"),
      "teardown stops every running chain",
    );
  }

  resetTagTeamState();
  resetSessionOwnership();
  {
    const h = harness();
    const sink = newSink();
    const rt = runtimeFor(h);
    h.state.contextBlock = checkpointBlock("blocked");
    h.state.onPrompt = () => rt.noteLifecycleEvent(terminalEvent(h.childSessionID, "succeeded"));
    for (let index = 1; index <= 8; index += 1) {
      markTagTeamBootReady();
      await rt.start(startInput(`ses-active-${index}`, [proofHop(`dev-${index}`)], hooksFor(sink)));
      await until(
        () => rt.getChainForParent(`ses-active-${index}`)?.state === "awaiting-decision",
        `active chain ${index} to await a decision`,
      );
    }
    await rejects(
      () => rt.start(startInput("ses-active-9", [proofHop("dev-9")], hooksFor(sink))),
      "holds 8 active chains",
      "the active cap counts running and awaiting chains",
    );
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness();
    const rt = runtimeFor(h);
    h.state.listPage = [
      { id: "ses-orphan-1", metadata: { tawassulChain: "TT-100" } },
      { id: "ses-orphan-2", metadata: { tawassulChain: "TT-101" } },
      { id: "ses-orphan-3", metadata: { tawassulChain: "TT-102" } },
      { id: "ses-plain", metadata: {} },
    ];
    h.state.interruptFailsFor.add("ses-orphan-2");
    takeSessionOwnership("ses-orphan-3");
    const scan = await rt.scanOrphans();
    assert(scan.stopped === 1 && scan.quarantined === 1, "the boot scan stops reachable orphans and quarantines the rest");
    assert(!h.interrupts.includes("ses-plain"), "the boot scan skips untagged sessions");
    assert(!h.interrupts.includes("ses-orphan-3"), "the boot scan skips sessions the plugin already owns");
    assert(isTagTeamQuarantined("ses-orphan-2"), "an interrupted-failure orphan stays quarantined");
    resetSessionOwnership();
  }

  resetTagTeamState();
  resetSessionOwnership();
  markTagTeamBootReady();
  {
    const h = harness();
    const rt = runtimeFor(h);
    const seen: Array<string | undefined> = [];
    h.bridge.list = async (input) => {
      seen.push(input?.cursor);
      if (input?.cursor === "page-2") {
        return { data: [{ id: "ses-page-2", metadata: { tawassulChain: "TT-201" } }], cursor: { next: null } };
      }
      return { data: [{ id: "ses-page-1", metadata: { tawassulChain: "TT-200" } }], cursor: { next: "page-2" } };
    };
    const scan = await rt.scanOrphans();
    assert(scan.stopped === 2, "the boot scan reaches every page of orphans");
    assert(
      h.interrupts.includes("ses-page-1") && h.interrupts.includes("ses-page-2"),
      "both page orphans are interrupted",
    );
    assert(seen.join(",") === ",page-2", "the boot scan passes the cursor to the next page");
    resetSessionOwnership();
  }

  resetTagTeamState();
  resetSessionOwnership();
  {
    const failover = harness();
    const rt = runtimeFor(failover);
    takeSessionOwnership("ses-chain-owned");
    const switches: string[] = [];
    await runRetryFailover(
      {
        error: { message: "Free usage limit reached" },
        sessionID: "ses-chain-owned",
        agent: "dev",
        model: { providerID: "proof", modelID: "one" },
      },
      {
        switchModel: async (input) => {
          switches.push(`${input.model.providerID}/${input.model.id}`);
        },
        fallback: { chains: { dev: ["proof/one", "proof/two"] } },
      },
    );
    assert(switches.length === 0, "model failover never moves a chain-owned session");
    assert(!rt.status("ses-none").ok, "status refuses a session with no chain");
    resetSessionOwnership();
    resetTagTeamState();
  }

  console.log(`\nPROOF PASS: Tag-Team planning, authorisation, caller gate, tool boundary and chain runner (${passed} assertions)`);
}

await main();
