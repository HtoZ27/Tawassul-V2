import { tool } from "../tool.ts";
import type { BackgroundControl, BackgroundItem } from "../services/background-tasks.ts";
import {
  BACKGROUND_SNAPSHOT_TTL_MS,
  backgroundControl,
  readBackgroundSnapshot,
} from "../services/background-tasks.ts";
import type { V2SessionInfo } from "../v2/types.ts";
import { normalizeName } from "../utils/name-utils.ts";
import { resolveRole } from "../utils/agent.ts";
import { SPECIALIZATIONS } from "./agent-add-helpers.ts";
import { resolveAgentModelRef } from "../services/model-refs.ts";
import {
  formatTarget,
  getFailoverOrigin,
  parseModelTarget,
  recordFailoverOrigin,
  type FailoverTarget,
} from "../services/model-failover.ts";
import { hostPermissionWidening, readHostPermissionMap } from "../services/host-permissions.ts";
import { isSessionOwned } from "../services/session-ownership.ts";

const MAX_FIELD_CHARS = 160;
const EXECUTION_BASES: ReadonlySet<string> = new Set(SPECIALIZATIONS);

export type TaskControlRuntime = {
  modelManager: { agentModelMap: Record<string, string> };
};

function clip(value: string): string {
  const single = value.replace(/\s+/g, " ").trim();
  if (single.length <= MAX_FIELD_CHARS) return single;
  return `${single.slice(0, MAX_FIELD_CHARS - 3)}...`;
}

function itemID(item: BackgroundItem): string {
  if (item.kind === "subagent") return item.childSessionID;
  if (item.kind === "shell") return item.shellID;
  if (item.kind === "codemode") return item.jobID;
  return item.path;
}

function describeItem(item: BackgroundItem): string {
  if (item.kind === "subagent") {
    return `- subagent ${item.childSessionID} | agent=${item.agent} | ${clip(item.description)}`;
  }
  if (item.kind === "shell") {
    return `- shell ${item.shellID} | ${clip(item.command)}`;
  }
  if (item.kind === "codemode") {
    return `- codemode ${clip(item.jobID)}`;
  }
  if (item.kind === "image") {
    return `- image ${clip(item.path)} | model=${item.model}`;
  }
  return `- video ${clip(item.path)}`;
}

function ttlMinutes(): number {
  return Math.round(BACKGROUND_SNAPSHOT_TTL_MS / 60_000);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function renderStatus(
  sessionID: string,
  now: number,
): { output: string; metadata: Record<string, unknown> } {
  const snapshot = readBackgroundSnapshot(sessionID, now);
  if (!snapshot.found) {
    return {
      output: [
        `Background status for session ${sessionID}: UNKNOWN.`,
        "No idle snapshot was recorded for this session, so running work cannot be listed and no child can be cancelled or revived from it.",
        "The host may not emit experimental.idle, or the session has not gone idle since Tawassul loaded.",
      ].join("\n"),
      metadata: { action: "status", sessionID, found: false, stale: false, items: 0 },
    };
  }
  const ageSeconds = Math.round(snapshot.ageMs / 1000);
  if (snapshot.stale) {
    return {
      output: [
        `Background status for session ${sessionID}: STALE.`,
        `The snapshot is ${ageSeconds}s old (TTL ${ttlMinutes()}m), so this is history rather than live work.`,
        ...snapshot.items.map(describeItem),
      ].join("\n"),
      metadata: {
        action: "status",
        sessionID,
        found: true,
        stale: true,
        items: snapshot.items.length,
        ageMs: snapshot.ageMs,
      },
    };
  }
  if (snapshot.items.length === 0) {
    return {
      output: `Background status for session ${sessionID}: EMPTY. The latest snapshot (${ageSeconds}s ago) lists no running codemode, shell, subagent, image, or video work.`,
      metadata: {
        action: "status",
        sessionID,
        found: true,
        stale: false,
        items: 0,
        ageMs: snapshot.ageMs,
      },
    };
  }
  return {
    output: [
      `Background status for session ${sessionID}: ${snapshot.items.length} item(s), snapshot ${ageSeconds}s old.`,
      ...snapshot.items.map(describeItem),
    ].join("\n"),
    metadata: {
      action: "status",
      sessionID,
      found: true,
      stale: false,
      items: snapshot.items.length,
      ageMs: snapshot.ageMs,
    },
  };
}

function resolveSubagent(
  sessionID: string,
  childSessionID: string,
  now: number,
): Extract<BackgroundItem, { kind: "subagent" }> {
  const snapshot = readBackgroundSnapshot(sessionID, now);
  if (!snapshot.found) {
    throw new Error(
      `No background snapshot exists for session ${sessionID}; ${childSessionID} is unknown, so the action failed closed.`,
    );
  }
  if (snapshot.stale) {
    throw new Error(
      `The background snapshot for session ${sessionID} is stale (${Math.round(snapshot.ageMs / 1000)}s old, TTL ${ttlMinutes()}m); wait for the host to report the session idle again.`,
    );
  }
  const item = snapshot.items.find((entry) => itemID(entry) === childSessionID);
  if (!item) {
    throw new Error(
      `${childSessionID} is not in the latest background snapshot for session ${sessionID}; the action failed closed instead of inventing a session id.`,
    );
  }
  if (item.kind !== "subagent") {
    throw new Error(
      `${childSessionID} is ${item.kind} work, not a subagent; only subagent children can be cancelled or revived.`,
    );
  }
  return item;
}

function rescueCaller(agent: string): { caller: string; base?: string } {
  const caller = normalizeName(agent);
  if (caller === "tawa") return { caller };
  const base = resolveRole(caller);
  if (!base || base === caller || !EXECUTION_BASES.has(base)) {
    throw new Error(
      `switchAgent and restore are reserved for tawa and derived variants; caller "${agent || "unknown"}" is a base role, a management name, or an unknown name. Ask tawa or a variant to perform the rescue.`,
    );
  }
  return { caller, base };
}

function rescueTarget(agent: string): { target: string; base?: string } {
  const target = normalizeName(agent);
  if (!target) {
    throw new Error("switchAgent requires a non-empty agent target; no rescue was attempted.");
  }
  if (target === "tawa" || target === "addagent") {
    throw new Error(
      `Target "${target}" is not a valid rescue target; tawa and addagent are routing and management identities, never implementation targets.`,
    );
  }
  if (target.startsWith("tawa-") || target.startsWith("addagent-")) {
    throw new Error(
      `Target "${target}" is not a derived execution variant; a tawa- or addagent- name is refused.`,
    );
  }
  const base = resolveRole(target);
  if (base && !EXECUTION_BASES.has(base)) {
    throw new Error(
      `Target "${target}" resolves to "${base}", which is not one of the seven execution roles.`,
    );
  }
  return { target, base: base ?? undefined };
}

function liveMap(directory: string, agent: string): Record<string, string | Record<string, string>> {
  const read = readHostPermissionMap(directory, agent);
  if (!read.ok) {
    throw new Error(`Target "${agent}" is not usable: ${read.reason}`);
  }
  return read.map;
}

function assertNoWidening(directory: string, referenceAgent: string, targetAgent: string): void {
  if (!referenceAgent) {
    throw new Error(`The child has no readable current agent, so the rescue failed closed.`);
  }
  const reference = liveMap(directory, referenceAgent);
  const target = liveMap(directory, targetAgent);
  const diffs = hostPermissionWidening(reference, target);
  if (diffs.length === 0) return;
  const detail = diffs
    .map((diff) => `${diff.key}[${diff.pattern}] ${diff.reference} -> ${diff.target}`)
    .join(", ");
  throw new Error(
    `Target "${targetAgent}" widens host permissions over "${referenceAgent}": ${detail}. A rescue never widens the child; request the wider identity through a normal dispatch instead.`,
  );
}

function assertChild(info: V2SessionInfo, childSessionID: string, parentSessionID: string): void {
  if (!info || info.id !== childSessionID) {
    throw new Error(`The host did not return child ${childSessionID}; the rescue failed closed.`);
  }
  if (!info.parentID || info.parentID !== parentSessionID) {
    throw new Error(
      `${childSessionID} is not a child of ${parentSessionID}; the rescue failed closed instead of touching a foreign session.`,
    );
  }
}

function assertNotOwned(info: V2SessionInfo, childSessionID: string): void {
  const tagged = info.metadata ? info.metadata.tawassulChain : undefined;
  if (isSessionOwned(childSessionID) || tagged) {
    throw new Error(
      `${childSessionID} is owned by an active tag_team chain; use tag_team steer or stop instead of an external switch.`,
    );
  }
}

function assertNotArchived(info: V2SessionInfo, childSessionID: string, text: string): void {
  if (!text) return;
  const archived = info.time?.archived;
  if (typeof archived === "number" && archived > 0) {
    throw new Error(
      `Child ${childSessionID} is archived; unarchive it before resuming. No switch or prompt was sent.`,
    );
  }
}

function resolveTargetModel(
  explicit: string | undefined,
  agent: string,
  runtime: TaskControlRuntime | undefined,
): FailoverTarget {
  const value = explicit?.trim() ?? "";
  if (value) {
    const parsed = parseModelTarget(value);
    if (!parsed) {
      throw new Error(`model must be provider/model, got "${explicit}"; no rescue was attempted.`);
    }
    return parsed;
  }
  if (!runtime) {
    throw new Error(
      "Agent model resolution is unavailable on this host; pass an explicit provider/model or install the plugin runtime.",
    );
  }
  const resolved = resolveAgentModelRef(agent, runtime.modelManager.agentModelMap);
  return { providerID: resolved.providerID, modelID: resolved.modelID };
}

async function safeInfo(
  control: BackgroundControl,
  childSessionID: string,
): Promise<V2SessionInfo | undefined> {
  try {
    return await control.getSessionInfo(childSessionID);
  } catch {
    return undefined;
  }
}

function infoModel(info: V2SessionInfo | undefined): string {
  const model = info ? parseModelTarget(info.model) : undefined;
  return model ? formatTarget(model) : "unknown";
}

async function rollbackAgent(
  control: BackgroundControl,
  parentSessionID: string,
  childSessionID: string,
  agent: string,
): Promise<V2SessionInfo | undefined> {
  try {
    await control.switchAgentChild({ parentSessionID, childSessionID, agent });
  } catch {
    return safeInfo(control, childSessionID);
  }
  return safeInfo(control, childSessionID);
}

async function runSwitchAgent(
  args: { childSessionID?: string; agent?: string; model?: string; text?: string },
  cctx: { sessionID: string; agent: string; directory: string },
  sessionID: string,
  runtime: TaskControlRuntime | undefined,
  control: BackgroundControl,
): Promise<{ title: string; output: string; metadata: Record<string, unknown> }> {
  const caller = rescueCaller(cctx.agent);
  const childSessionID = args.childSessionID?.trim() ?? "";
  if (!childSessionID) {
    throw new Error("switchAgent requires childSessionID; no rescue was attempted.");
  }
  const target = rescueTarget(args.agent ?? "");
  const text = args.text?.trim() ?? "";
  const info = await control.getSessionInfo(childSessionID);
  assertChild(info, childSessionID, sessionID);
  assertNotOwned(info, childSessionID);
  assertNotArchived(info, childSessionID, text);
  const currentModel = info ? parseModelTarget(info.model) : undefined;
  if (!info.agent || !currentModel) {
    throw new Error(
      `Cannot read the current agent/model for child ${childSessionID}; the rescue failed closed.`,
    );
  }
  const resolved = resolveTargetModel(args.model, target.target, runtime);
  assertNoWidening(cctx.directory, info.agent, target.target);
  if (caller.base) assertNoWidening(cctx.directory, caller.base, target.target);
  const sameModel =
    currentModel.providerID === resolved.providerID && currentModel.modelID === resolved.modelID;
  try {
    await control.interruptChild(childSessionID);
  } catch (e) {
    throw new Error(
      `Interrupt failed for child ${childSessionID}: ${errorText(e)}. No switch was attempted.`,
    );
  }
  recordFailoverOrigin(childSessionID, { agent: info.agent, model: currentModel });
  try {
    await control.switchAgentChild({
      parentSessionID: sessionID,
      childSessionID,
      agent: target.target,
    });
  } catch (e) {
    throw new Error(
      `switchAgent failed for child ${childSessionID}: ${errorText(e)}. No model switch or resume was attempted.`,
    );
  }
  try {
    await control.switchModelChild({
      childSessionID,
      model: { providerID: resolved.providerID, id: resolved.modelID },
    });
  } catch (e) {
    const rolledBack = await rollbackAgent(control, sessionID, childSessionID, info.agent);
    throw new Error(
      `switchAgent changed ${childSessionID} to ${target.target}, but switchModel failed: ${errorText(e)}. No resume was sent; rollback attempted, resulting agent=${rolledBack?.agent ?? "unknown"} model=${infoModel(rolledBack)}.`,
    );
  }
  const after = await safeInfo(control, childSessionID);
  let resumed = false;
  if (text) {
    try {
      await control.resumeChild(childSessionID, text);
      resumed = true;
    } catch (e) {
      return {
        title: "⚠️ Rescue switched but the resume failed",
        output: `Child ${childSessionID} is now agent=${target.target} model=${formatTarget(resolved)}, but the resumed prompt failed: ${errorText(e)}. The identity switch stands; inspect the child before retrying.`,
        metadata: {
          action: "switchAgent",
          ok: false,
          sessionID,
          childSessionID,
          fromAgent: info.agent,
          toAgent: target.target,
          fromModel: formatTarget(currentModel),
          toModel: formatTarget(resolved),
          sameModel,
          resumed: false,
          resultingAgent: after?.agent ?? null,
          permissions: info.permissions ?? null,
        },
      };
    }
  }
  const warning = sameModel
    ? " The target model equals the current model, so the same failing model may fail again."
    : "";
  const resumeText = text
    ? ` The child was resumed with ${text.length} character(s) of instructions.`
    : " No resume was sent; pass text to resume the child.";
  return {
    title: sameModel ? "⚠️ Child rescued onto the same model" : "🛟 Child rescued",
    output: `Rescued child ${childSessionID} from agent=${info.agent} model=${formatTarget(currentModel)} to agent=${target.target} model=${formatTarget(resolved)}.${warning}${resumeText}`,
    metadata: {
      action: "switchAgent",
      ok: true,
      sessionID,
      childSessionID,
      fromAgent: info.agent,
      toAgent: target.target,
      fromModel: formatTarget(currentModel),
      toModel: formatTarget(resolved),
      sameModel,
      resumed,
      resultingAgent: after?.agent ?? null,
      permissions: info.permissions ?? null,
    },
  };
}

async function runRestore(
  args: { childSessionID?: string; text?: string },
  cctx: { sessionID: string; agent: string; directory: string },
  sessionID: string,
  control: BackgroundControl,
): Promise<{ title: string; output: string; metadata: Record<string, unknown> }> {
  const caller = rescueCaller(cctx.agent);
  const childSessionID = args.childSessionID?.trim() ?? "";
  if (!childSessionID) {
    throw new Error("restore requires childSessionID; no restore was attempted.");
  }
  const origin = getFailoverOrigin(childSessionID);
  if (!origin) {
    throw new Error(
      `No recorded origin exists for child ${childSessionID}; restore failed closed. A reload drops the origin, and only a plugin-initiated switch records one.`,
    );
  }
  const text = args.text?.trim() ?? "";
  const info = await control.getSessionInfo(childSessionID);
  assertChild(info, childSessionID, sessionID);
  assertNotOwned(info, childSessionID);
  assertNotArchived(info, childSessionID, text);
  const originRead = readHostPermissionMap(cctx.directory, origin.agent);
  if (!originRead.ok) {
    throw new Error(
      `The recorded origin agent "${origin.agent}" is not usable: ${originRead.reason}`,
    );
  }
  if (caller.base) assertNoWidening(cctx.directory, caller.base, origin.agent);
  const fromAgent = info.agent ?? "unknown";
  const fromModel = infoModel(info);
  try {
    await control.interruptChild(childSessionID);
  } catch (e) {
    throw new Error(
      `Interrupt failed for child ${childSessionID}: ${errorText(e)}. No restore was attempted.`,
    );
  }
  if (info.agent !== origin.agent) {
    try {
      await control.switchAgentChild({
        parentSessionID: sessionID,
        childSessionID,
        agent: origin.agent,
      });
    } catch (e) {
      throw new Error(
        `restore could not switch child ${childSessionID} to agent ${origin.agent}: ${errorText(e)}. No model switch or resume was attempted.`,
      );
    }
  }
  try {
    await control.switchModelChild({
      childSessionID,
      model: { providerID: origin.model.providerID, id: origin.model.modelID },
    });
  } catch (e) {
    const after = await safeInfo(control, childSessionID);
    throw new Error(
      `restore changed ${childSessionID} toward agent ${origin.agent}, but switchModel failed: ${errorText(e)}. No resume was sent; resulting agent=${after?.agent ?? "unknown"} model=${infoModel(after)}.`,
    );
  }
  const after = await safeInfo(control, childSessionID);
  let resumed = false;
  if (text) {
    try {
      await control.resumeChild(childSessionID, text);
      resumed = true;
    } catch (e) {
      return {
        title: "⚠️ Restore switched but the resume failed",
        output: `Child ${childSessionID} was restored to agent=${origin.agent} model=${formatTarget(origin.model)}, but the resumed prompt failed: ${errorText(e)}. The restore stands; inspect the child before retrying.`,
        metadata: {
          action: "restore",
          ok: false,
          sessionID,
          childSessionID,
          fromAgent,
          toAgent: origin.agent,
          fromModel,
          toModel: formatTarget(origin.model),
          resumed: false,
          resultingAgent: after?.agent ?? null,
          permissions: info.permissions ?? null,
        },
      };
    }
  }
  const resumeText = text
    ? ` The child was resumed with ${text.length} character(s) of instructions.`
    : " No resume was sent; pass text to resume the child.";
  return {
    title: "↩️ Child restored to its recorded origin",
    output: `Restored child ${childSessionID} from agent=${fromAgent} model=${fromModel} to agent=${origin.agent} model=${formatTarget(origin.model)}.${resumeText}`,
    metadata: {
      action: "restore",
      ok: true,
      sessionID,
      childSessionID,
      fromAgent,
      toAgent: origin.agent,
      fromModel,
      toModel: formatTarget(origin.model),
      resumed,
      resultingAgent: after?.agent ?? null,
      permissions: info.permissions ?? null,
    },
  };
}

export function buildTaskControlTool(runtime?: TaskControlRuntime) {
  return tool({
    description: [
      "Control background work and rescue a stranded child.",
      "",
      "ACTIONS",
      "  status: UNKNOWN, EMPTY, and STALE snapshots are reported.",
      "  cancel: interrupt a listed subagent child.",
      "  revive: resume a listed subagent with new text.",
      "  switchAgent: rescue a child onto a live agent and model.",
      "  restore: revert a child to its recorded pre-switch identity.",
      "",
      "switchAgent/restore are reserved for tawa and derived variants; own child only, never",
      "wider, and never a tag_team child. No snapshot is needed.",
      "Unknown ids are refused; it never guesses a session id and fails closed.",
    ].join("\n"),
    args: {
      action: tool.schema
        .enum(["status", "cancel", "revive", "switchAgent", "restore"])
        .describe("status, cancel, revive, switchAgent, or restore"),
      sessionID: tool.schema
        .string()
        .optional()
        .describe("Session to inspect"),
      childSessionID: tool.schema
        .string()
        .optional()
        .describe("Child session for cancel/revive/switchAgent/restore"),
      agent: tool.schema
        .string()
        .optional()
        .describe("Target agent for switchAgent"),
      model: tool.schema
        .string()
        .optional()
        .describe("Optional provider/model for switchAgent"),
      text: tool.schema
        .string()
        .optional()
        .describe("Revive or resume instructions"),
    },
    async execute(args, cctx) {
      const sessionID = args.sessionID?.trim() || cctx.sessionID;
      const now = Date.now();
      if (args.action === "status") {
        const rendered = renderStatus(sessionID, now);
        return { title: "🧭 Background status", ...rendered };
      }

      const control = backgroundControl();
      if (!control) {
        throw new Error(
          `Background control is not installed on this host, so ${args.action} failed closed and no child session was touched.`,
        );
      }

      if (args.action === "switchAgent") {
        return runSwitchAgent(args, cctx, sessionID, runtime, control);
      }
      if (args.action === "restore") {
        return runRestore(args, cctx, sessionID, control);
      }

      const childSessionID = args.childSessionID?.trim() ?? "";
      if (!childSessionID) {
        throw new Error(`${args.action} requires childSessionID; no control action was attempted.`);
      }
      const item = resolveSubagent(sessionID, childSessionID, now);

      if (args.action === "cancel") {
        try {
          await control.cancelSubagent(childSessionID);
        } catch (e) {
          throw new Error(
            `Cancel failed for child ${childSessionID}: ${errorText(e)}`,
          );
        }
        return {
          title: "🛑 Background child cancelled",
          output: `Cancelled subagent ${childSessionID} (agent=${item.agent}). The idle snapshot is historical until the host reports again.`,
          metadata: { action: "cancel", sessionID, childSessionID, kind: item.kind },
        };
      }

      const text = args.text?.trim() ?? "";
      if (!text) {
        throw new Error(`revive requires non-empty text; child ${childSessionID} was not resumed.`);
      }
      try {
        await control.reviveSubagent(childSessionID, text);
      } catch (e) {
        throw new Error(
          `Revive failed for child ${childSessionID}: ${errorText(e)}`,
        );
      }
      return {
        title: "🔁 Background child revived",
        output: `Revived subagent ${childSessionID} (agent=${item.agent}) with ${text.length} character(s) of new instructions.`,
        metadata: { action: "revive", sessionID, childSessionID, kind: item.kind, textLength: text.length },
      };
    },
  });
}
