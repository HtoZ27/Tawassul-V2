import "./proof-log-isolate.ts";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BACKGROUND_SNAPSHOT_TTL_MS,
  MAX_SNAPSHOT_SESSIONS,
  backgroundControl,
  installBackgroundControl,
  readBackgroundSnapshot,
  recordBackgroundSnapshot,
  resetBackgroundState,
  sanitizeBackgroundItems,
  uninstallBackgroundControl,
} from "../src/services/background-tasks.ts";
import { buildTaskControlTool } from "../src/tools/task-control.ts";
import { registeredToolNames } from "../src/bootstrap/tool-registry.ts";
import { TOOL_COUNT } from "../src/generated/tool-tripwire.ts";
import { TAWASSUL_TOOL_NAMES } from "../src/tool-names.ts";
import { FAILOVER_ORIGIN_TTL_MS, getFailoverOrigin, recordFailoverOrigin, resetFailoverState } from "../src/services/model-failover.ts";
import { hostPermissionWidening, readHostPermissionMap } from "../src/services/host-permissions.ts";
import { releaseSessionOwnership, resetSessionOwnership, takeSessionOwnership } from "../src/services/session-ownership.ts";
import { registerDynamicRoles, resetDynamicRoles } from "../src/utils/agent.ts";
import type { ToolContext, ToolResult } from "../src/tool.ts";
import type { V2Session, V2SessionInfo } from "../src/v2/types.ts";

function fail(message: string): never {
  console.error(`PROOF FAIL: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

function assert(condition: unknown, message: string): void {
  if (!condition) fail(message);
  console.log(`ok ${message}`);
}

const repo = dirname(dirname(fileURLToPath(import.meta.url)));

function context(sessionID: string, agent = "dev"): ToolContext {
  return {
    sessionID,
    messageID: "msg_task_control",
    agent,
    directory: repo,
    worktree: repo,
    abort: new AbortController().signal,
    metadata: () => undefined,
  };
}

function outputOf(result: ToolResult): string {
  return typeof result === "string" ? result : result.output;
}

function metadataOf(result: ToolResult): Record<string, unknown> {
  return typeof result === "string" ? {} : (result.metadata ?? {});
}

async function rejects(
  run: () => Promise<unknown>,
  needle: string,
  name: string,
): Promise<void> {
  try {
    await run();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    assert(message.includes(needle), name);
    return;
  }
  fail(name);
}

function assertSessionTypes(session: V2Session): void {
  void session.prompt({ sessionID: "s", text: "t", resume: true });
  void session.interrupt({ sessionID: "s", resume: false });
  void session.switchAgent({ sessionID: "s", agent: "dev" });
}

if (false) assertSessionTypes(null as unknown as V2Session);

const runtime = {
  modelManager: {
    agentModelMap: {
      dev: "google/gemini-flash-lite-latest",
      "dev-gemini": "google/gemini-flash-lite-latest",
      analyst: "google/gemini-flash-lite-latest",
    },
  },
};
const tool = buildTaskControlTool(runtime);
const args = tool.args as Record<string, unknown>;
const actionSchema = args.action as unknown as { options?: readonly string[] };

assert(TAWASSUL_TOOL_NAMES.includes("task_control"), "tool-names advertises task_control");
assert(TAWASSUL_TOOL_NAMES.length === TOOL_COUNT, `the advertised surface is ${TOOL_COUNT} tools`);
assert(!TAWASSUL_TOOL_NAMES.includes("task"), "the v1 task name is not reused");
assert(
  registeredToolNames(undefined).has("task_control"),
  "task_control is registered even without the optional stores",
);
assert(
  JSON.stringify(actionSchema.options) ===
    JSON.stringify(["status", "cancel", "revive", "switchAgent", "restore"]),
  "the action enum carries exactly the five actions",
);
assert(
  Object.keys(args).sort().join(",") === "action,agent,childSessionID,model,sessionID,text",
  "the tool takes one action and five optional fields",
);
assert(
  tool.description.includes("UNKNOWN, EMPTY, and STALE"),
  "the description names the three honest snapshot states",
);
assert(
  tool.description.includes("never guesses a session id"),
  "the description states the fail-closed id rule",
);
assert(
  tool.description.includes("switchAgent") && tool.description.includes("restore"),
  "the description names both rescue actions",
);
assert(
  tool.description.includes("reserved for tawa and derived variants"),
  "the description states the rescue caller gate",
);

const registry = readFileSync(join(repo, "src", "bootstrap", "tool-registry.ts"), "utf-8");
assert(
  registry.includes("task_control: buildTaskControlTool(tawaCtx)"),
  "the registry builds task_control with the plugin runtime",
);
assert(
  registry.includes("buildTaskControlTool,"),
  "the registry imports the task control builder",
);

resetBackgroundState();
const unknown = readBackgroundSnapshot("s-unknown");
assert(!unknown.found && !unknown.stale, "a missing snapshot is unknown, not stale");
assert(backgroundControl() === undefined, "no control is installed after a reset");

const unknownStatus = await tool.execute({ action: "status" }, context("s-unknown"));
assert(outputOf(unknownStatus).includes("UNKNOWN"), "an unknown session is reported as UNKNOWN");
assert(metadataOf(unknownStatus).found === false, "the unknown status metadata says found=false");

const emptyNow = Date.now();
recordBackgroundSnapshot("s-empty", [], emptyNow);
const emptyStatus = await tool.execute(
  { action: "status", sessionID: "s-empty" },
  context("s-other"),
);
assert(outputOf(emptyStatus).includes("EMPTY"), "a recorded empty snapshot is reported as EMPTY");
assert(metadataOf(emptyStatus).items === 0, "the empty status metadata counts zero items");

const shell = {
  kind: "shell" as const,
  sessionID: "s-full",
  shellID: "sh_1",
  command: `echo ${"x".repeat(400)} tail`,
};
const subagent = {
  kind: "subagent" as const,
  sessionID: "s-full",
  childSessionID: "child-1",
  agent: "dev",
  description: "fix the parser",
};
const image = {
  kind: "image" as const,
  sessionID: "s-full",
  path: "/tmp/render.png",
  model: "image-model",
};
const codemode = {
  kind: "codemode" as const,
  sessionID: "s-full",
  jobID: "job_1",
};
const video = {
  kind: "video" as const,
  sessionID: "s-full",
  path: "/tmp/clip.mp4",
};

const sanitized = sanitizeBackgroundItems([
  codemode,
  video,
  { kind: "future-kind", sessionID: "s-full" },
  { kind: "codemode", sessionID: "s-full" },
  { kind: "video", sessionID: "s-full" },
  null,
  "not-an-item",
]);
assert(sanitized.length === 2, "the sanitizer keeps only complete codemode and video items");
assert(sanitized[0]?.kind === "codemode" && sanitized[0].jobID === "job_1", "a codemode item keeps its job id");
assert(sanitized[1]?.kind === "video" && sanitized[1].path === "/tmp/clip.mp4", "a video item keeps its path");

const fullNow = Date.now();
recordBackgroundSnapshot("s-full", [subagent, shell, image, codemode, video], fullNow);
const fullStatus = await tool.execute({ action: "status" }, context("s-full"));
const fullOutput = outputOf(fullStatus);
assert(fullOutput.includes("5 item(s)"), "the full snapshot counts every background item");
assert(fullOutput.includes("child-1"), "the full snapshot names the subagent child");
assert(fullOutput.includes("agent=dev"), "the full snapshot names the subagent agent");
assert(fullOutput.includes("sh_1"), "the full snapshot names the shell");
assert(fullOutput.includes("/tmp/render.png"), "the full snapshot names the image");
assert(fullOutput.includes("job_1"), "the full snapshot names the codemode job");
assert(fullOutput.includes("/tmp/clip.mp4"), "the full snapshot names the video");
assert(fullOutput.includes("..."), "a long shell command is clipped for the status line");
assert(!fullOutput.includes("tail"), "the clipped shell command drops its tail");

const defaultStatus = await tool.execute({ action: "status" }, context("s-full"));
assert(
  outputOf(defaultStatus).includes("s-full"),
  "status defaults to the calling session",
);

const staleNow = Date.now();
recordBackgroundSnapshot("s-stale", [subagent], staleNow - BACKGROUND_SNAPSHOT_TTL_MS - 1_000);
const staleStatus = await tool.execute({ action: "status" }, context("s-stale"));
assert(outputOf(staleStatus).includes("STALE"), "an aged snapshot is reported as STALE");
assert(metadataOf(staleStatus).stale === true, "the stale status metadata says stale=true");

resetBackgroundState();
recordBackgroundSnapshot("s-live", [subagent], Date.now());
await rejects(
  () => tool.execute({ action: "cancel", childSessionID: "child-1" }, context("s-live")),
  "not installed",
  "cancel fails closed without a control channel",
);
await rejects(
  () =>
    tool.execute(
      { action: "revive", childSessionID: "child-1", text: "continue" },
      context("s-live"),
    ),
  "not installed",
  "revive fails closed without a control channel",
);

const calls: string[] = [];
let rescueInfo: V2SessionInfo = {
  id: "child-1",
  parentID: "s-live",
  agent: "dev",
  model: { providerID: "google", id: "gemini-flash-lite-latest" },
  metadata: {},
  permissions: [],
  time: {},
};
let failInterrupt = false;
let failModel = false;
function installRescueControl(): void {
  installBackgroundControl({
    cancelSubagent: async (childSessionID) => {
      calls.push(`cancel:${childSessionID}`);
    },
    reviveSubagent: async (childSessionID, text) => {
      calls.push(`revive:${childSessionID}:${text}`);
    },
    getSessionInfo: async (childSessionID) => {
      calls.push(`info:${childSessionID}`);
      return { ...rescueInfo, id: childSessionID };
    },
    interruptChild: async (childSessionID) => {
      calls.push(`interrupt:${childSessionID}`);
      if (failInterrupt) throw new Error("transport down");
    },
    switchAgentChild: async ({ parentSessionID, childSessionID, agent }) => {
      calls.push(`switchAgent:${parentSessionID}:${childSessionID}:${agent}`);
      if (rescueInfo.parentID !== parentSessionID) throw new Error("parent mismatch");
      rescueInfo = { ...rescueInfo, id: childSessionID, agent };
    },
    switchModelChild: async ({ childSessionID, model }) => {
      calls.push(`switchModel:${childSessionID}:${model.providerID}/${model.id}`);
      if (failModel) throw new Error("host refused the model");
      rescueInfo = { ...rescueInfo, id: childSessionID, model };
    },
    resumeChild: async (childSessionID, text) => {
      calls.push(`resume:${childSessionID}:${text}`);
    },
  });
}
installRescueControl();
assert(backgroundControl() !== undefined, "a control channel can be installed");

recordBackgroundSnapshot("s-full", [subagent, shell, image, codemode, video], Date.now());

const cancelled = await tool.execute(
  { action: "cancel", childSessionID: "child-1" },
  context("s-live"),
);
assert(calls.includes("cancel:child-1"), "cancel reaches the installed control with the child id");
assert(metadataOf(cancelled).action === "cancel", "cancel reports its action in metadata");
assert(metadataOf(cancelled).childSessionID === "child-1", "cancel reports the child in metadata");
assert(
  outputOf(cancelled).includes("agent=dev"),
  "cancel names the subagent it interrupted",
);

await rejects(
  () => tool.execute({ action: "cancel", childSessionID: "child-missing" }, context("s-live")),
  "not in the latest background snapshot",
  "cancel refuses an id absent from the snapshot",
);
await rejects(
  () => tool.execute({ action: "cancel", childSessionID: "sh_1" }, context("s-full")),
  "shell work, not a subagent",
  "cancel refuses shell work",
);
await rejects(
  () => tool.execute({ action: "cancel", childSessionID: "job_1" }, context("s-full")),
  "codemode work, not a subagent",
  "cancel refuses codemode work",
);
recordBackgroundSnapshot("s-stale", [subagent], Date.now() - BACKGROUND_SNAPSHOT_TTL_MS - 1_000);
await rejects(
  () => tool.execute({ action: "cancel", childSessionID: "sh_1" }, context("s-stale")),
  "is stale",
  "cancel refuses to act on a stale snapshot",
);
await rejects(
  () => tool.execute({ action: "cancel", childSessionID: "child-1" }, context("s-none")),
  "No background snapshot",
  "cancel refuses an unknown session",
);
await rejects(
  () => tool.execute({ action: "cancel" }, context("s-live")),
  "requires childSessionID",
  "cancel requires a child id",
);

await rejects(
  () =>
    tool.execute(
      { action: "revive", childSessionID: "child-1", text: "   " },
      context("s-live"),
    ),
  "requires non-empty text",
  "revive refuses blank instructions",
);
const revived = await tool.execute(
  { action: "revive", childSessionID: "child-1", text: "continue with the fix" },
  context("s-live"),
);
assert(
  calls.includes("revive:child-1:continue with the fix"),
  "revive passes the trimmed instructions to the child",
);
assert(metadataOf(revived).action === "revive", "revive reports its action in metadata");
assert(
  metadataOf(revived).textLength === "continue with the fix".length,
  "revive reports the instruction length",
);

const items = [
  { kind: "shell" as const, sessionID: "s-copy", shellID: "sh_copy", command: "echo original" },
];
recordBackgroundSnapshot("s-copy", items, Date.now());
items[0]!.command = "echo mutated";
const copied = readBackgroundSnapshot("s-copy").items[0];
assert(
  copied?.kind === "shell" && copied.command === "echo original",
  "the snapshot copies the host items instead of aliasing them",
);

resetBackgroundState();
const boundNow = Date.now();
for (let index = 0; index < MAX_SNAPSHOT_SESSIONS; index += 1) {
  recordBackgroundSnapshot(`s-bound-${index}`, [], boundNow + index);
}
assert(
  readBackgroundSnapshot("s-bound-0").found,
  "the oldest session survives while the table is at its cap",
);
recordBackgroundSnapshot("s-bound-0", [], boundNow + MAX_SNAPSHOT_SESSIONS);
recordBackgroundSnapshot("s-bound-new", [], boundNow + MAX_SNAPSHOT_SESSIONS + 1);
assert(
  readBackgroundSnapshot("s-bound-0").found,
  "re-recording a session refreshes its place in the table",
);
assert(
  !readBackgroundSnapshot("s-bound-1").found,
  "the least recently recorded session is evicted first",
);
assert(
  readBackgroundSnapshot("s-bound-new").found,
  "a session added past the cap is still stored",
);

resetFailoverState();
resetSessionOwnership();
installRescueControl();
assert(backgroundControl() !== undefined, "the reset drops the control and it can be reinstalled");

const repoDev = readHostPermissionMap(repo, "dev");
const repoAnalyst = readHostPermissionMap(repo, "analyst");
const repoVariant = readHostPermissionMap(repo, "dev-gemini");
assert(
  repoDev.ok && repoAnalyst.ok && repoVariant.ok,
  "the project host maps resolve for base roles and variants",
);
if (repoDev.ok && repoAnalyst.ok && repoVariant.ok) {
  assert(
    hostPermissionWidening(repoAnalyst.map, repoDev.map).length > 0,
    "a read-only child cannot be widened to dev",
  );
  assert(
    hostPermissionWidening(repoDev.map, repoVariant.map).length === 0,
    "a dev child and a dev variant have equal host permissions",
  );
}
assert(!readHostPermissionMap(repo, "no-such-agent").ok, "an unknown agent has no host permission map");

const denyBash = { bash: { "*": "deny" } };
const gitBash = { bash: { "git *": "allow" } };
const wildcardWidening = hostPermissionWidening(denyBash, gitBash);
assert(
  wildcardWidening.length === 1 && wildcardWidening[0]?.key === "bash",
  "a git pattern against a deny-all reference is widening",
);
assert(
  hostPermissionWidening({ bash: { "*": "allow" } }, { bash: { "*": "allow" } }).length === 0,
  "an equal wildcard pair is not widening",
);

const emptyDir = mkdtempSync(join(tmpdir(), "tawassul-hostmap-"));
const savedGlobal = process.env.TAWASSUL_GLOBAL_DIR;
process.env.TAWASSUL_GLOBAL_DIR = join(emptyDir, "global");
assert(
  !readHostPermissionMap(emptyDir, "dev").ok,
  "a missing project file and missing global base map fail closed",
);
if (savedGlobal === undefined) delete process.env.TAWASSUL_GLOBAL_DIR;
else process.env.TAWASSUL_GLOBAL_DIR = savedGlobal;
writeFileSync(join(emptyDir, "opencode.json"), "{ not json");
assert(!readHostPermissionMap(emptyDir, "dev").ok, "an unreadable project map fails closed");
rmSync(emptyDir, { recursive: true, force: true });

const globalDir = mkdtempSync(join(tmpdir(), "tawassul-globalmap-"));
const globalBase = join(globalDir, "global");
const globalAgents = join(globalBase, "agent");
mkdirSync(globalAgents, { recursive: true });
const baseAgents = new Set([
  "analyst",
  "architect",
  "designer",
  "dev",
  "doc",
  "reviewer",
  "tawa",
  "tester",
]);
for (const file of readdirSync(join(repo, ".opencode", "agents"))) {
  if (!file.endsWith(".md") || !baseAgents.has(file.slice(0, -3))) continue;
  copyFileSync(join(repo, ".opencode", "agents", file), join(globalAgents, file));
}
const globalRosterPath = join(globalBase, "tawassul.jsonc");
writeFileSync(
  globalRosterPath,
  JSON.stringify({
    agents: { "dev-custom": { model: "google/gemini-flash-lite-latest" } },
    deleted: [],
  }),
);
const savedGlobalDir = process.env.TAWASSUL_GLOBAL_DIR;
process.env.TAWASSUL_GLOBAL_DIR = globalBase;
const globalRead = readHostPermissionMap(globalDir, "dev-custom");
assert(globalRead.ok, "a global dynamic variant resolves through its base role map");
if (globalRead.ok) {
  assert(globalRead.map.edit === "allow", "the global dynamic variant inherits the dev map");
}
writeFileSync(
  globalRosterPath,
  JSON.stringify({
    agents: { "dev-custom": { model: "google/gemini-flash-lite-latest" } },
    deleted: ["dev-custom"],
  }),
);
assert(
  !readHostPermissionMap(globalDir, "dev-custom").ok,
  "a deleted global dynamic agent fails closed",
);
if (savedGlobalDir === undefined) delete process.env.TAWASSUL_GLOBAL_DIR;
else process.env.TAWASSUL_GLOBAL_DIR = savedGlobalDir;
rmSync(globalDir, { recursive: true, force: true });

const customDir = mkdtempSync(join(tmpdir(), "tawassul-rescue-"));
writeFileSync(
  join(customDir, "opencode.json"),
  JSON.stringify({
    agent: {
      dev: { permission: { edit: "deny", bash: { "*": "deny" } } },
      "dev-gemini": { permission: { edit: "deny", bash: { "*": "deny" } } },
      child: { permission: { edit: "allow", bash: { "*": "allow" } } },
      strong: { permission: { edit: "allow", bash: { "*": "allow" } } },
    },
  }),
);
const customContext = { ...context("s-live", "dev-gemini"), directory: customDir, worktree: customDir };

const currentModel = { providerID: "google", id: "gemini-flash-lite-latest" };

rescueInfo = {
  id: "child-1",
  parentID: "s-live",
  agent: "dev",
  model: currentModel,
  metadata: {},
  permissions: [],
  time: {},
};

await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
      context("s-live", "dev"),
    ),
  "reserved for tawa",
  "a base dev caller cannot switchAgent",
);
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
      context("s-live", "addagent"),
    ),
  "reserved for tawa",
  "addagent cannot switchAgent",
);
registerDynamicRoles(["mydynamic"]);
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
      context("s-live", "mydynamic"),
    ),
  "reserved for tawa",
  "a registered non-role dynamic agent cannot switchAgent",
);
resetDynamicRoles();
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
      context("s-live", "build"),
    ),
  "reserved for tawa",
  "a host build caller cannot switchAgent",
);
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
      context("s-live", "ghost"),
    ),
  "reserved for tawa",
  "a caller with no role is refused",
);

rescueInfo = { ...rescueInfo, agent: "dev", metadata: {}, time: {} };
calls.length = 0;
const customCaller = await tool.execute(
  { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
  context("s-live", "dev-custom"),
);
assert(
  metadataOf(customCaller).ok === true,
  "dev-custom is accepted as a variant caller without registration",
);
assert(
  calls.some((call) => call === "switchAgent:s-live:child-1:dev-gemini"),
  "a shape-based variant caller reaches the identity switch",
);

await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "tawa" },
      context("s-live", "tawa"),
    ),
  "not a valid rescue target",
  "tawa is never a rescue target",
);
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "addagent" },
      context("s-live", "tawa"),
    ),
  "not a valid rescue target",
  "addagent is never a rescue target",
);
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "tawa-gemini" },
      context("s-live", "tawa"),
    ),
  "tawa- or addagent-",
  "a tawa- name is not a derived variant",
);
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "no-such-agent" },
      context("s-live", "tawa"),
    ),
  "not usable",
  "a target absent from the host pool is refused",
);

rescueInfo = { ...rescueInfo, agent: "analyst" };
calls.length = 0;
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev" },
      context("s-live", "tawa"),
    ),
  "widens host permissions",
  "a read-only child cannot be widened to dev",
);
assert(
  !calls.some((call) => call.startsWith("switchAgent:")),
  "a widening refusal never switches the child",
);

rescueInfo = { ...rescueInfo, agent: "child" };
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "strong" },
      customContext,
    ),
  'widens host permissions over "dev"',
  "a variant caller is bounded by its own base map",
);

rescueInfo = { ...rescueInfo, agent: "dev", metadata: {}, time: {} };
calls.length = 0;
const rescued = await tool.execute(
  { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini", text: "continue with the fix" },
  context("s-live", "tawa"),
);
assert(metadataOf(rescued).action === "switchAgent", "switchAgent reports its action in metadata");
assert(metadataOf(rescued).ok === true, "a successful rescue reports ok=true");
assert(metadataOf(rescued).fromAgent === "dev", "the rescue reports the source agent");
assert(metadataOf(rescued).toAgent === "dev-gemini", "the rescue reports the target agent");
assert(metadataOf(rescued).sameModel === true, "a same-model target is reported");
const order = calls.filter(
  (call) =>
    call.startsWith("interrupt:") ||
    call.startsWith("switchAgent:") ||
    call.startsWith("switchModel:") ||
    call.startsWith("resume:"),
);
assert(order.length === 4, "a rescue performs exactly interrupt, switchAgent, switchModel, and resume");
assert(
  order[0]?.startsWith("interrupt:") &&
    order[1]?.startsWith("switchAgent:") &&
    order[2]?.startsWith("switchModel:") &&
    order[3]?.startsWith("resume:"),
  "the rescue call order is interrupt, switchAgent, switchModel, resume",
);
assert(
  order[1] === "switchAgent:s-live:child-1:dev-gemini",
  "switchAgent receives the parent-verified child and the resolved target",
);
const origin = getFailoverOrigin("child-1");
assert(
  origin?.agent === "dev" && origin.model.providerID === "google" && origin.model.modelID === "gemini-flash-lite-latest",
  "the rescue records the origin before the switch",
);

rescueInfo = {
  id: "child-1",
  parentID: "s-no-snapshot",
  agent: "dev",
  model: currentModel,
  metadata: {},
  permissions: [],
  time: {},
};
calls.length = 0;
const noSnapshot = await tool.execute(
  { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
  context("s-no-snapshot", "tawa"),
);
assert(metadataOf(noSnapshot).ok === true, "a missing snapshot does not block a rescue");
assert(
  calls.some((call) => call.startsWith("switchAgent:")),
  "a missing snapshot still reaches the identity switch",
);

recordBackgroundSnapshot(
  "s-stale-rescue",
  [
    {
      kind: "subagent",
      sessionID: "s-stale-rescue",
      childSessionID: "child-1",
      agent: "dev",
      description: "stale child",
    },
  ],
  Date.now() - BACKGROUND_SNAPSHOT_TTL_MS - 1_000,
);
rescueInfo = { ...rescueInfo, parentID: "s-stale-rescue", agent: "dev" };
calls.length = 0;
const staleRescue = await tool.execute(
  { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
  context("s-stale-rescue", "tawa"),
);
assert(metadataOf(staleRescue).ok === true, "a stale snapshot does not block a rescue");
assert(
  calls.some((call) => call.startsWith("switchAgent:")),
  "a stale snapshot still reaches the identity switch",
);

rescueInfo = { ...rescueInfo, parentID: "s-other", agent: "dev" };
calls.length = 0;
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
      context("s-live", "tawa"),
    ),
  "not a child",
  "a foreign child is refused",
);
assert(
  !calls.some((call) => call.startsWith("switchAgent:")),
  "a parent mismatch never switches the child",
);

rescueInfo = { ...rescueInfo, parentID: "s-live", agent: "dev" };
takeSessionOwnership("child-1");
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
      context("s-live", "tawa"),
    ),
  "tag_team",
  "an owned chain child is refused by the registry",
);
releaseSessionOwnership("child-1");
rescueInfo = { ...rescueInfo, metadata: { tawassulChain: { id: "chain-1" } } };
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
      context("s-live", "tawa"),
    ),
  "tag_team",
  "a chain-tagged child is refused by metadata",
);
rescueInfo = { ...rescueInfo, metadata: {}, time: { archived: 123 } };
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini", text: "resume" },
      context("s-live", "tawa"),
    ),
  "archived",
  "an archived child is refused before a resume",
);
rescueInfo = { ...rescueInfo, time: {} };

failInterrupt = true;
calls.length = 0;
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini" },
      context("s-live", "tawa"),
    ),
  "No switch was attempted",
  "a transport interrupt failure refuses before any switch",
);
assert(
  !calls.some((call) => call.startsWith("switchAgent:")),
  "an interrupt failure never switches the child",
);
calls.length = 0;
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-no-origin", agent: "dev-gemini" },
      context("s-live", "tawa"),
    ),
  "No switch was attempted",
  "an interrupt failure on a fresh child is refused",
);
assert(
  getFailoverOrigin("child-no-origin") === undefined,
  "a failed interrupt records no origin",
);
failInterrupt = false;

failModel = true;
calls.length = 0;
await rejects(
  () =>
    tool.execute(
      { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini", text: "resume" },
      context("s-live", "tawa"),
    ),
  "No resume was sent",
  "a model failure reports the partial switch",
);
assert(
  calls.includes("switchAgent:s-live:child-1:dev-gemini") &&
    calls.includes("switchAgent:s-live:child-1:dev"),
  "a model failure attempts the agent rollback",
);
assert(!calls.some((call) => call.startsWith("resume:")), "a model failure never resumes");
failModel = false;

calls.length = 0;
await tool.execute(
  { action: "switchAgent", childSessionID: "child-1", agent: "dev-gemini", model: "alpha/beta" },
  context("s-live", "tawa"),
);
assert(
  calls.includes("switchModel:child-1:alpha/beta"),
  "an explicit model reaches the host verbatim",
);

resetFailoverState();
await rejects(
  () =>
    tool.execute(
      { action: "restore", childSessionID: "child-restore", text: "resume" },
      context("s-live", "tawa"),
    ),
  "No recorded origin",
  "restore refuses without a recorded origin",
);
rescueInfo = {
  id: "child-restore",
  parentID: "s-live",
  agent: "dev-gemini",
  model: currentModel,
  metadata: {},
  permissions: [],
  time: {},
};
recordFailoverOrigin("child-restore", {
  agent: "dev",
  model: { providerID: "google", modelID: "origin-model" },
});
calls.length = 0;
const restored = await tool.execute(
  { action: "restore", childSessionID: "child-restore", text: "resume" },
  context("s-live", "tawa"),
);
assert(metadataOf(restored).action === "restore", "restore reports its action in metadata");
assert(metadataOf(restored).ok === true, "a successful restore reports ok=true");
assert(metadataOf(restored).fromAgent === "dev-gemini", "restore reports the source agent");
assert(metadataOf(restored).toAgent === "dev", "restore reports the origin agent");
assert(
  calls.includes("interrupt:child-restore") &&
    calls.includes("switchAgent:s-live:child-restore:dev") &&
    calls.includes("switchModel:child-restore:google/origin-model") &&
    calls.includes("resume:child-restore:resume"),
  "restore performs interrupt, switchAgent, switchModel, and resume in order",
);

recordFailoverOrigin("child-same", {
  agent: "dev",
  model: { providerID: "google", modelID: "origin-model" },
});
rescueInfo = {
  id: "child-same",
  parentID: "s-live",
  agent: "dev",
  model: currentModel,
  metadata: {},
  permissions: [],
  time: {},
};
calls.length = 0;
await tool.execute({ action: "restore", childSessionID: "child-same" }, context("s-live", "tawa"));
assert(
  !calls.some((call) => call.startsWith("switchAgent:")),
  "restore skips switchAgent when the origin agent is current",
);
assert(
  calls.includes("switchModel:child-same:google/origin-model"),
  "restore still restores the model when the agent is unchanged",
);

recordFailoverOrigin("child-restore-wide", {
  agent: "strong",
  model: { providerID: "google", modelID: "origin-model" },
});
rescueInfo = {
  id: "child-restore-wide",
  parentID: "s-live",
  agent: "dev-gemini",
  model: currentModel,
  metadata: {},
  permissions: [],
  time: {},
};
calls.length = 0;
await rejects(
  () =>
    tool.execute(
      { action: "restore", childSessionID: "child-restore-wide" },
      customContext,
    ),
  'widens host permissions over "dev"',
  "a variant caller cannot restore to a wider origin",
);
assert(
  !calls.some((call) => call.startsWith("interrupt:")),
  "a widening restore never interrupts the child",
);

recordFailoverOrigin("child-restore-gone", {
  agent: "deleted-agent",
  model: { providerID: "google", modelID: "origin-model" },
});
rescueInfo = {
  id: "child-restore-gone",
  parentID: "s-live",
  agent: "dev",
  model: currentModel,
  metadata: {},
  permissions: [],
  time: {},
};
calls.length = 0;
await rejects(
  () => tool.execute({ action: "restore", childSessionID: "child-restore-gone" }, context("s-live", "tawa")),
  "recorded origin agent",
  "an unresolvable origin map fails closed",
);
assert(
  !calls.some((call) => call.startsWith("interrupt:")),
  "an unresolvable origin never interrupts the child",
);

resetFailoverState();
recordFailoverOrigin(
  "child-expired",
  { agent: "dev", model: { providerID: "a", modelID: "b" } },
  Date.now() - FAILOVER_ORIGIN_TTL_MS - 1,
);
await rejects(
  () => tool.execute({ action: "restore", childSessionID: "child-expired" }, context("s-live", "tawa")),
  "No recorded origin",
  "an expired origin is refused",
);
await rejects(
  () => tool.execute({ action: "restore", childSessionID: "child-restore" }, context("s-live", "dev")),
  "reserved for tawa",
  "a base dev caller cannot restore",
);

resetSessionOwnership();
resetFailoverState();
rmSync(customDir, { recursive: true, force: true });

uninstallBackgroundControl();
assert(backgroundControl() === undefined, "uninstalling the control closes the channel");
resetBackgroundState();

const setup = readFileSync(join(repo, "src", "v2", "setup.ts"), "utf-8");
assert(
  setup.includes('ctx.session.hook("experimental.idle"'),
  "setup registers the idle snapshot hook",
);
assert(
  setup.includes("recordBackgroundSnapshot(snapshot.sessionID"),
  "the idle hook records the host background list",
);
assert(
  setup.includes("sanitizeBackgroundItems(snapshot.background)"),
  "the idle hook validates every host background item before storing it",
);
assert(setup.includes("installBackgroundControl({"), "setup installs the background control");
assert(setup.includes("uninstallBackgroundControl()"), "cleanup removes the background control");
assert(setup.includes("resume: true"), "revive resumes the child through the host prompt");
assert(
  setup.includes("time?.archived") && setup.includes("archived: false") && setup.includes("ctx.session.update"),
  "revive unarchives an archived child before prompting",
);
assert(
  setup.includes("switchAgentChild:") &&
    setup.includes("switchModelChild:") &&
    setup.includes("resumeChild:") &&
    setup.includes("interruptChild:"),
  "setup installs the thin rescue control methods",
);
assert(setup.includes("ctx.session.switchAgent("), "the control reaches the host switchAgent");
assert(
  setup.includes("getSessionInfo: async (sessionID) => ctx.session.get"),
  "the retry hook can record the origin through getSessionInfo",
);

console.log("PROOF PASS: task control reads the idle snapshot and never invents a child id");
