import { logger } from "../../utils/logger.ts";
import { byteLength, resolveModelWindow } from "../context-pack/accounting.ts";
import { isSessionOwned, releaseSessionOwnership, takeSessionOwnership } from "../session-ownership.ts";
import {
  activeChainCount,
  bindChild,
  clearSettler,
  createChain,
  getChainForSession,
  getChainByChild,
  installSettler,
  listChains,
  noteTagTeamLifecycleEvent,
  quarantineTagTeamChild,
  releaseTagTeamQuarantine,
  removeChain,
  runningChainCount,
  syncTagTeamActivity,
  tagTeamBackgroundState,
  tagTeamBootReady,
  tagTeamHasDescendants,
  waitForCompaction,
} from "./state.ts";
import {
  boundedText,
  hopDirectiveBudget,
  lastAssistantText,
  parseTagTeamCheckpoint,
  planTagTeamCompaction,
  renderChainSummary,
  renderFinalReport,
  renderHopDirective,
  renderStatus,
} from "./summary.ts";
import type {
  PlannedHop,
  TagTeamChain,
  TagTeamHooks,
  TagTeamModel,
  TagTeamTerminalEvent,
} from "./types.ts";
import {
  TAG_TEAM_BACKGROUND_FAILURE_GRACE_MS,
  TAG_TEAM_BACKGROUND_GRACE_MS,
  TAG_TEAM_BACKGROUND_POLL_MS,
  TAG_TEAM_BACKGROUND_TIMEOUT_MS,
  TAG_TEAM_MAX_CHAINS,
  TAG_TEAM_MAX_HOPS,
  TAG_TEAM_MAX_RUNNING,
  TAG_TEAM_METADATA_KEY,
  TAG_TEAM_SETTLE_TIMEOUT_MS,
} from "./types.ts";

export type TagTeamBridgeInfo = {
  id: string;
  parentID?: string | null;
  agent?: string | null;
  model?: { providerID?: string; id?: string } | null;
  metadata?: Record<string, unknown> | null;
  tokens?: { input?: number; cache?: { read?: number; write?: number } | null } | null;
  time?: { archived?: number } | null;
};

export type TagTeamBridge = {
  create: (input: {
    parentID: string;
    agent: string;
    model: { providerID: string; id: string };
    metadata: Record<string, unknown>;
  }) => Promise<{ id: string }>;
  get: (input: { sessionID: string }) => Promise<TagTeamBridgeInfo>;
  list: (input?: { limit?: number; order?: "asc" | "desc"; cursor?: string }) => Promise<{
    data: TagTeamBridgeInfo[];
    cursor?: { next?: string | null } | null;
  }>;
  prompt: (input: {
    sessionID: string;
    text: string;
    delivery?: "steer" | "queue";
    resume?: boolean;
  }) => Promise<unknown>;
  wait: (input: { sessionID: string }) => Promise<unknown>;
  switchAgent: (input: { sessionID: string; agent: string }) => Promise<unknown>;
  switchModel: (input: { sessionID: string; model: { id: string; providerID: string } }) => Promise<unknown>;
  interrupt: (input: { sessionID: string }) => Promise<unknown>;
  compact: (input: { sessionID: string }) => Promise<unknown>;
  context: (input: { sessionID: string }) => Promise<Array<Record<string, unknown>>>;
};

export type TagTeamRuntimeDeps = {
  bridge: TagTeamBridge;
  now?: () => number;
  wallClock?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  settleTimeoutMs?: number;
  backgroundPollMs?: number;
  backgroundGraceMs?: number;
  backgroundTimeoutMs?: number;
  backgroundFailureGraceMs?: number;
  notice?: (parentSessionID: string, text: string) => Promise<void>;
};

export type TagTeamStartInput = {
  parentSessionID: string;
  request: string;
  task: string;
  messageID: string | null;
  hops: PlannedHop[];
  hooks: TagTeamHooks;
};

export type TagTeamStartResult = { chainId: string; childSessionID: string };

export type TagTeamCommandResult = { ok: true; message: string } | { ok: false; error: string };

export type TagTeamSteer =
  | { action: "next"; target: { agent: string; model: TagTeamModel } }
  | { action: "skip"; target: { agent: string } }
  | { action: "message"; text: string };

export type TagTeamRuntime = {
  start: (input: TagTeamStartInput) => Promise<TagTeamStartResult>;
  status: (parentSessionID: string) => TagTeamCommandResult;
  steer: (parentSessionID: string, command: TagTeamSteer) => Promise<TagTeamCommandResult>;
  stop: (parentSessionID: string) => Promise<TagTeamCommandResult>;
  noteLifecycleEvent: (event: unknown) => boolean;
  compactionSummary: (event: unknown) => boolean;
  scanOrphans: () => Promise<{ stopped: number; quarantined: number }>;
  stopAll: () => Promise<void>;
  getChainForParent: (parentSessionID: string) => TagTeamChain | undefined;
};

function toHostModel(model: TagTeamModel): { providerID: string; id: string } {
  return { providerID: model.providerID, id: model.modelID };
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function terminalChainState(state: TagTeamChain["state"]): boolean {
  return state === "stopped" || state === "failed";
}

export function createTagTeamRuntime(deps: TagTeamRuntimeDeps): TagTeamRuntime {
  const now = deps.now ?? (() => Date.now());
  const setTimer =
    deps.setTimer ??
    ((callback: () => void, ms: number) => {
      const handle = setTimeout(callback, ms);
      handle.unref?.();
      return handle;
    });
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const settleTimeoutMs = deps.settleTimeoutMs ?? TAG_TEAM_SETTLE_TIMEOUT_MS;
  const wall = deps.wallClock ?? (() => Date.now());
  const backgroundPollMs = deps.backgroundPollMs ?? TAG_TEAM_BACKGROUND_POLL_MS;
  const backgroundGraceMs = deps.backgroundGraceMs ?? TAG_TEAM_BACKGROUND_GRACE_MS;
  const backgroundTimeoutMs = deps.backgroundTimeoutMs ?? TAG_TEAM_BACKGROUND_TIMEOUT_MS;
  const backgroundFailureGraceMs =
    deps.backgroundFailureGraceMs ?? TAG_TEAM_BACKGROUND_FAILURE_GRACE_MS;
  const active = new Set<string>();

  function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    return new Promise((resolve) => {
      let settled = false;
      const handle = setTimer(() => {
        if (settled) return;
        settled = true;
        resolve(null);
      }, ms);
      promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimer(handle);
          resolve(value);
        },
        () => {
          if (settled) return;
          settled = true;
          clearTimer(handle);
          resolve(null);
        },
      );
    });
  }

  function record(
    chain: TagTeamChain,
    type: "decision" | "fix" | "incident" | "note",
    title: string,
    detail: string,
    agent: string,
    severity?: "critical" | "severe" | "moderate" | "minor",
  ): void {
    try {
      chain.hooks?.record({ type, title, detail, agent, severity });
    } catch (e) {
      logger.debug("[tawassul] tag-team record hook failed:", e);
    }
  }

  function timeline(
    chain: TagTeamChain,
    type: "task_started" | "task_completed" | "task_failed" | "checkpoint",
    summary: string,
    agent?: string,
    extra?: { durationMs?: number; success?: boolean; metadata?: Record<string, unknown> },
  ): void {
    try {
      chain.hooks?.timeline({ type, summary, agent, ...extra });
    } catch (e) {
      logger.debug("[tawassul] tag-team timeline hook failed:", e);
    }
  }

  async function notify(chain: TagTeamChain, text: string): Promise<void> {
    if (chain.noticeSent) return;
    chain.noticeSent = true;
    const bounded = boundedText(text, 1800);
    try {
      if (chain.hooks?.notice) await chain.hooks.notice(chain.parentSessionID, bounded);
      else if (deps.notice) await deps.notice(chain.parentSessionID, bounded);
    } catch (e) {
      logger.warn(`[tawassul] tag-team parent notice failed for ${chain.id}:`, errorText(e));
    }
  }

  async function pause(
    chain: TagTeamChain,
    hop: TagTeamChain["hops"][number] | undefined,
    state: "failed",
    reason: string,
  ): Promise<void> {
    if (chain.state === "stopped" || chain.state === "completed" || chain.state === "failed") return;
    await drainBackground(chain);
    if (chain.state !== "running" && chain.state !== "awaiting-decision") return;
    if (chain.stopRequested) return;
    chain.state = "awaiting-decision";
    chain.running = false;
    chain.updatedAt = now();
    if (hop) {
      hop.state = state;
      hop.error = boundedText(reason, 600);
      hop.endedAt = now();
      timeline(chain, "task_failed", `${hop.agent} failed: ${boundedText(reason, 240)}`, hop.agent, {
        success: false,
        metadata: { chainId: chain.id, hop: hop.index + 1 },
      });
      record(
        chain,
        "incident",
        `Tag-Team hop ${hop.index + 1} failed`,
        `${hop.agent} (${hop.model.providerID}/${hop.model.modelID}): ${boundedText(reason, 900)}`,
        "tawa",
        "moderate",
      );
    }
    await notify(
      chain,
      `${renderStatus(chain)}\n\n${reason}\n\nUse steer next, steer skip or stop.`,
    );
  }

  async function complete(chain: TagTeamChain): Promise<void> {
    if (terminalChainState(chain.state)) return;
    const wasAwaiting = chain.state === "awaiting-decision";
    await drainBackground(chain);
    if (terminalChainState(chain.state) || chain.stopRequested) return;
    if (wasAwaiting && chain.state !== "awaiting-decision") return;
    const produced = chain.hops.some((hop) => hop.state === "done" && hop.checkpoint);
    chain.state = produced ? "completed" : "failed";
    chain.running = false;
    chain.updatedAt = now();
    syncTagTeamActivity();
    releaseSessionOwnership(chain.childSessionID);
    timeline(chain, "task_completed", `Tag-Team ${chain.id} ${chain.state}`, "tawa", {
      success: produced,
      metadata: { chainId: chain.id },
    });
    record(
      chain,
      produced ? "note" : "incident",
      `Tag-Team ${chain.id} ${chain.state}`,
      renderFinalReport(chain),
      "tawa",
    );
    await notify(chain, renderFinalReport(chain));
  }

  async function stopConfirmed(chain: TagTeamChain): Promise<void> {
    if (chain.state === "stopped") return;
    chain.state = "stopped";
    chain.running = false;
    chain.updatedAt = now();
    syncTagTeamActivity();
    releaseSessionOwnership(chain.childSessionID);
    record(chain, "note", `Tag-Team ${chain.id} stopped`, renderFinalReport(chain), "tawa");
    await notify(chain, renderFinalReport(chain));
  }

  async function applyIdentity(
    chain: TagTeamChain,
    hop: TagTeamChain["hops"][number],
    target: { agent: string; model: TagTeamModel },
    replacement: boolean,
    interruptFirst: boolean,
    rollbackTo?: string,
  ): Promise<boolean> {
    const previousAgent = hop.agent;
    const rollbackAgent = rollbackTo ?? previousAgent;
    if (interruptFirst) {
      chain.staleInterrupt = {
        count: (chain.staleInterrupt?.count ?? 0) + 1,
        at: now(),
        hopIndex: hop.index,
      };
      try {
        await deps.bridge.interrupt({ sessionID: chain.childSessionID });
      } catch (e) {
        chain.staleInterrupt = undefined;
        await pause(chain, hop, "failed", `the interrupt before the identity switch failed: ${errorText(e)}`);
        return false;
      }
    }
    try {
      await deps.bridge.switchAgent({ sessionID: chain.childSessionID, agent: target.agent });
    } catch (e) {
      await pause(chain, hop, "failed", `the agent switch to ${target.agent} failed: ${errorText(e)}`);
      return false;
    }
    try {
      await deps.bridge.switchModel({ sessionID: chain.childSessionID, model: toHostModel(target.model) });
    } catch (e) {
      try {
        await deps.bridge.switchAgent({ sessionID: chain.childSessionID, agent: rollbackAgent });
      } catch (rollbackError) {
        logger.warn(
          `[tawassul] tag-team rollback to ${rollbackAgent} failed for ${chain.childSessionID}:`,
          errorText(rollbackError),
        );
      }
      await pause(
        chain,
        hop,
        "failed",
        `the model switch to ${target.model.providerID}/${target.model.modelID} failed; the agent was rolled back to ${rollbackAgent} and no prompt was sent: ${errorText(e)}`,
      );
      return false;
    }
    if (replacement) hop.replacedFrom = hop.replacedFrom ?? previousAgent;
    hop.agent = target.agent;
    hop.model = target.model;
    hop.state = "pending";
    return true;
  }

  async function enterHop(chain: TagTeamChain): Promise<boolean> {
    const hop = chain.hops[chain.hopIndex];
    if (!hop) return true;
    return applyIdentity(chain, hop, { agent: hop.agent, model: hop.model }, false, false);
  }

  async function replaceOrAdvance(
    chain: TagTeamChain,
    hop: TagTeamChain["hops"][number],
    reason: string,
  ): Promise<boolean> {
    await drainBackground(chain);
    if (chain.stopRequested || terminalChainState(chain.state) || chain.state === "completed") return false;
    const substitute = hop.replacedFrom
      ? undefined
      : hop.alternatives.find((candidate) => candidate.agent !== hop.agent);
    if (substitute) {
      const switched = await applyIdentity(chain, hop, substitute, true, true);
      if (!switched) return false;
      chain.replacements += 1;
      record(
        chain,
        "fix",
        `Tag-Team hop ${hop.index + 1} replaced at runtime`,
        `${hop.replacedFrom ?? "previous"} -> ${hop.agent} after a hop failure: ${boundedText(reason, 500)}`,
        "tawa",
        "moderate",
      );
      return true;
    }
    hop.state = "skipped";
    hop.error = boundedText(reason, 600);
    hop.endedAt = now();
    timeline(chain, "task_failed", `${hop.agent} skipped: ${boundedText(reason, 240)}`, hop.agent, {
      success: false,
      metadata: { chainId: chain.id, hop: hop.index + 1 },
    });
    record(
      chain,
      "incident",
      `Tag-Team hop ${hop.index + 1} skipped`,
      `${hop.agent} (${hop.model.providerID}/${hop.model.modelID}): ${boundedText(reason, 900)}`,
      "tawa",
      "moderate",
    );
    chain.hopIndex += 1;
    chain.updatedAt = now();
    return enterHop(chain);
  }

  async function settle(
    chain: TagTeamChain,
    settlement: Promise<TagTeamTerminalEvent>,
  ): Promise<TagTeamTerminalEvent> {
    const wait = deps.bridge.wait({ sessionID: chain.childSessionID }).catch(() => undefined);
    const first = await Promise.race([
      settlement.then((event) => ({ kind: "event" as const, event })),
      wait.then(() => ({ kind: "wait" as const })),
    ]);
    if (first.kind === "event") return first.event;
    const bounded = await withTimeout(settlement, settleTimeoutMs);
    if (bounded) return bounded;
    return { kind: "indeterminate" };
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      setTimer(resolve, ms);
    });
  }

  function backgroundState(chain: TagTeamChain) {
    return tagTeamBackgroundState(chain, {
      now: wall(),
      failureGraceMs: backgroundFailureGraceMs,
    });
  }

  async function drainBackground(chain: TagTeamChain): Promise<TagTeamTerminalEvent | null> {
    if (chain.backgroundTimedOut) {
      const abandoned = backgroundState(chain);
      if (!abandoned.ownerRunning && abandoned.version === chain.backgroundTimedOutVersion) return null;
      chain.backgroundTimedOut = false;
      chain.backgroundTimedOutVersion = undefined;
    }
    const startedAt = wall();
    const initialRuns = backgroundState(chain).ownerRuns;
    for (;;) {
      if (chain.stopRequested) return null;
      if (chain.state !== "running" && chain.state !== "awaiting-decision") return null;
      const current = wall();
      const view = backgroundState(chain);
      if (view.ownerRuns > initialRuns && view.ownerOutcome && !view.ownerRunning && view.liveDescendants === 0) {
        if (view.ownerOutcome.kind === "interrupted") {
          chain.backgroundQuietVersion = view.version;
          chain.backgroundQuietAt = current;
          return { kind: "interrupted" };
        }
        if (view.ownerOutcome.kind === "failed" && current - view.ownerUpdatedAt >= backgroundFailureGraceMs) {
          chain.backgroundQuietVersion = view.version;
          chain.backgroundQuietAt = current;
          return { kind: "failed", error: view.ownerError };
        }
      }
      const failedOwnerFresh =
        view.ownerOutcome?.kind === "failed" &&
        !view.ownerRunning &&
        current - view.ownerUpdatedAt < backgroundFailureGraceMs;
      if (!view.ownerRunning && !failedOwnerFresh && view.liveDescendants === 0) {
        if (!tagTeamHasDescendants(chain)) {
          chain.backgroundQuietVersion = view.version;
          chain.backgroundQuietAt = current;
          return null;
        }
        if (chain.backgroundQuietVersion === view.version) return null;
        const descendantSinceQuiet = view.lastDescendantAt > (chain.backgroundQuietAt ?? 0);
        if (!descendantSinceQuiet || current - view.lastEventAt >= backgroundGraceMs) {
          chain.backgroundQuietVersion = view.version;
          chain.backgroundQuietAt = current;
          return null;
        }
      }
      if (current - startedAt >= backgroundTimeoutMs) {
        chain.backgroundTimedOut = true;
        chain.backgroundTimedOutVersion = view.version;
        logger.warn(
          `[tawassul] tag-team ${chain.id} released the background gate after ${backgroundTimeoutMs} ms with ${view.liveDescendants} descendant session(s) live.`,
        );
        return null;
      }
      const remaining = backgroundTimeoutMs - (current - startedAt);
      await sleep(Math.max(1, Math.min(backgroundPollMs, remaining)));
    }
  }

  async function readUsage(
    chain: TagTeamChain,
  ): Promise<{ input: number; cacheRead: number; cacheWrite: number } | null> {
    try {
      const info = await deps.bridge.get({ sessionID: chain.childSessionID });
      const tokens = info.tokens;
      return {
        input: typeof tokens?.input === "number" ? tokens.input : 0,
        cacheRead: typeof tokens?.cache?.read === "number" ? tokens.cache.read : 0,
        cacheWrite: typeof tokens?.cache?.write === "number" ? tokens.cache.write : 0,
      };
    } catch (e) {
      logger.debug("[tawassul] tag-team token read failed:", e);
      return null;
    }
  }

  function recordMeasurement(
    chain: TagTeamChain,
    hopIndex: number,
    window: number,
    directiveBytes: number,
    after: { input: number; cacheRead: number; cacheWrite: number },
  ): void {
    const baseline = chain.baseline;
    if (!baseline) return;
    chain.measurements.push({
      hopIndex,
      window,
      projectedInput: Math.max(0, after.input - baseline.input),
      directiveBytes,
      cacheRead: Math.max(0, after.cacheRead - baseline.cacheRead),
      cacheWrite: Math.max(0, after.cacheWrite - baseline.cacheWrite),
    });
    if (chain.measurements.length > TAG_TEAM_MAX_HOPS) chain.measurements.shift();
  }

  async function maybeCompact(
    chain: TagTeamChain,
    hop: TagTeamChain["hops"][number],
    directiveBytes: number,
  ): Promise<boolean> {
    const measurement = chain.measurements[chain.measurements.length - 1];
    if (!measurement) return true;
    const window = resolveModelWindow({ providerID: hop.model.providerID, modelID: hop.model.modelID });
    const plan = planTagTeamCompaction(measurement, directiveBytes, window);
    if (plan.overflow) {
      await pause(
        chain,
        hop,
        "failed",
        `capacity is exhausted: the hop directive needs ${directiveBytes} B but the compacted window leaves ${plan.room} tokens.`,
      );
      return false;
    }
    if (plan.trigger === "none") {
      if (plan.projectedInput >= plan.threshold) {
        record(
          chain,
          "decision",
          `Tag-Team ${chain.id} defers compaction`,
          `${plan.reason}; projected input ${plan.projectedInput}, threshold ${plan.threshold}, window ${plan.window}, saving ${plan.savedTokens}, cache loss ${plan.cacheLossTokens}.`,
          "tawa",
        );
      }
      return true;
    }
    record(
      chain,
      "decision",
      `Tag-Team ${chain.id} compacts (${plan.trigger})`,
      `projected input ${plan.projectedInput}, window ${plan.window}, room ${plan.room}, saving ${plan.savedTokens}, cache loss ${plan.cacheLossTokens}; ${plan.reason}.`,
      "tawa",
    );
    const waited = waitForCompaction(chain);
    try {
      await deps.bridge.compact({ sessionID: chain.childSessionID });
    } catch (e) {
      await pause(chain, hop, "failed", `compaction failed: ${errorText(e)}`);
      return false;
    }
    const ok = await withTimeout(waited, settleTimeoutMs);
    if (ok === null) {
      await pause(chain, hop, "failed", "compaction did not report an ended event; the hop is indeterminate.");
      return false;
    }
    if (!ok) {
      await pause(chain, hop, "failed", "compaction reported a failure; the next hop was not prompted.");
      return false;
    }
    chain.compactions.push({
      hopIndex: hop.index,
      trigger: plan.trigger,
      projectedInput: plan.projectedInput,
      window: plan.window,
      savedTokens: plan.savedTokens,
      cacheLossTokens: plan.cacheLossTokens,
    });
    return applyIdentity(chain, hop, { agent: hop.agent, model: hop.model }, false, false);
  }

  async function runChain(chain: TagTeamChain): Promise<void> {
    while (chain.state === "running") {
      if (chain.stopRequested) {
        await stopConfirmed(chain);
        return;
      }
      await drainBackground(chain);
      if (chain.stopRequested) {
        await stopConfirmed(chain);
        return;
      }
      if (chain.state !== "running") return;
      const hop = chain.hops[chain.hopIndex];
      if (!hop) {
        await complete(chain);
        return;
      }
      if (hop.state === "skipped") {
        chain.hopIndex += 1;
        continue;
      }
      if (chain.steerTo) {
        const target = chain.steerTo;
        chain.steerTo = null;
        const switched = await applyIdentity(chain, hop, target, true, false);
        if (!switched) return;
      }
      let archived = false;
      try {
        const info = await deps.bridge.get({ sessionID: chain.childSessionID });
        archived = typeof info.time?.archived === "number" && info.time.archived > 0;
      } catch (e) {
        logger.debug("[tawassul] tag-team archived check failed:", e);
      }
      if (archived) {
        await pause(
          chain,
          hop,
          "failed",
          "the chain child is archived; unarchive it before the next prompt. The hop was not prompted.",
        );
        return;
      }
      chain.generation += 1;
      chain.seqGap = false;
      chain.lastSeq = undefined;
      hop.generation = chain.generation;
      hop.state = "running";
      hop.startedAt = now();
      hop.error = undefined;
      chain.updatedAt = now();
      timeline(chain, "task_started", `${hop.agent} starts hop ${hop.index + 1}`, hop.agent, {
        metadata: { chainId: chain.id, hop: hop.index + 1, model: `${hop.model.providerID}/${hop.model.modelID}` },
      });
      const hopWindow = resolveModelWindow({
        providerID: hop.model.providerID,
        modelID: hop.model.modelID,
      });
      const directive = renderHopDirective(
        chain,
        hop,
        chain.hops[chain.hopIndex - 1],
        hopDirectiveBudget(hopWindow),
      );
      const directiveBytes = byteLength(directive);
      const settlement = installSettler(chain, chain.generation);
      chain.baseline = (await readUsage(chain)) ?? undefined;
      try {
        await deps.bridge.prompt({
          sessionID: chain.childSessionID,
          text: directive,
        });
      } catch (e) {
        clearSettler(chain);
        await pause(chain, hop, "failed", `the hop prompt failed: ${errorText(e)}`);
        return;
      }
      let outcome = await settle(chain, settlement);
      if (outcome.kind === "succeeded") {
        const resumed = await drainBackground(chain);
        if (resumed) outcome = resumed;
      }
      chain.noticeSent = false;
      if (chain.stopRequested) {
        await stopConfirmed(chain);
        return;
      }
      if (outcome.kind === "indeterminate") {
        chain.steerTo = null;
        await pause(chain, hop, "failed", "outcome unknown: no terminal event arrived within the settlement bound.");
        return;
      }
      if (chain.steerTo) continue;
      if (outcome.kind === "interrupted") {
        if (chain.retryInterruptedHop) {
          chain.retryInterruptedHop = false;
          continue;
        }
        await pause(chain, hop, "failed", "the hop was interrupted; use steer next, steer skip or stop.");
        return;
      }
      if (outcome.kind === "failed") {
        const reason = errorText(outcome.error);
        if (chain.seqGap) {
          await pause(chain, hop, "failed", `outcome unknown: a durable event gap was observed (${reason}).`);
          return;
        }
        if (await replaceOrAdvance(chain, hop, reason)) continue;
        return;
      }
      if (chain.seqGap) {
        await pause(chain, hop, "failed", "outcome unknown: a durable event gap was observed.");
        return;
      }
      const after = await readUsage(chain);
      if (after) recordMeasurement(chain, hop.index, hopWindow, directiveBytes, after);
      let text = "";
      try {
        text = lastAssistantText(await deps.bridge.context({ sessionID: chain.childSessionID }));
      } catch (e) {
        logger.debug("[tawassul] tag-team transcript read failed:", e);
      }
      const checkpoint = parseTagTeamCheckpoint(text);
      if (!checkpoint) {
        hop.fallback = boundedText(text, 900);
        if (
          await replaceOrAdvance(
            chain,
            hop,
            "the hop returned no valid checkpoint block; a missing or invalid checkpoint is a failed hop.",
          )
        ) {
          continue;
        }
        return;
      }
      hop.checkpoint = checkpoint;
      hop.endedAt = now();
      timeline(chain, "checkpoint", `${hop.agent} checkpoint ${checkpoint.status}`, hop.agent, {
        metadata: { chainId: chain.id, hop: hop.index + 1 },
      });
      if (checkpoint.status !== "done") {
        await pause(
          chain,
          hop,
          "failed",
          `the hop reported ${checkpoint.status}; the chain waits for steer next, steer skip or stop.`,
        );
        return;
      }
      hop.state = "done";
      chain.hopIndex += 1;
      if (chain.hopIndex >= chain.hops.length) {
        await complete(chain);
        return;
      }
      const nextHop = chain.hops[chain.hopIndex];
      if (!nextHop) {
        await complete(chain);
        return;
      }
      const nextWindow = resolveModelWindow({
        providerID: nextHop.model.providerID,
        modelID: nextHop.model.modelID,
      });
      const nextDirectiveBytes = byteLength(
        renderHopDirective(
          chain,
          nextHop,
          chain.hops[chain.hopIndex - 1],
          hopDirectiveBudget(nextWindow),
        ),
      );
      const previousAgent = chain.hops[chain.hopIndex - 1]?.agent;
      const switched = await applyIdentity(
        chain,
        nextHop,
        { agent: nextHop.agent, model: nextHop.model },
        false,
        false,
        previousAgent,
      );
      if (!switched) return;
      if (!(await maybeCompact(chain, nextHop, nextDirectiveBytes))) return;
    }
  }

  function schedule(chain: TagTeamChain): void {
    if (active.has(chain.id)) return;
    active.add(chain.id);
    void runChain(chain)
      .catch(async (e) => {
        logger.error(`[tawassul] tag-team runner failed for ${chain.id}:`, e);
        if (chain.state !== "running" && chain.state !== "awaiting-decision") return;
        try {
          await drainBackground(chain);
        } catch (drainError) {
          logger.debug("[tawassul] tag-team background drain skipped after a runner error:", drainError);
        }
        if (chain.state !== "running" && chain.state !== "awaiting-decision") return;
        chain.state = "failed";
        chain.running = false;
        chain.updatedAt = now();
        syncTagTeamActivity();
        releaseSessionOwnership(chain.childSessionID);
        record(
          chain,
          "incident",
          `Tag-Team ${chain.id} runner failed`,
          boundedText(errorText(e), 900),
          "tawa",
          "moderate",
        );
        chain.noticeSent = false;
        await notify(
          chain,
          `Tag-Team ${chain.id} stopped on an internal runner error: ${boundedText(errorText(e), 500)}\n${renderStatus(chain)}`,
        );
      })
      .finally(() => {
        active.delete(chain.id);
        if (chain.state === "running" && !chain.stopRequested) schedule(chain);
      });
  }

  async function start(input: TagTeamStartInput): Promise<TagTeamStartResult> {
    if (!tagTeamBootReady()) {
      throw new Error(
        "Tag-Team is still scanning recovered chain sessions after a reload; retry once the scan completes.",
      );
    }
    if (runningChainCount() >= TAG_TEAM_MAX_RUNNING) {
      throw new Error(`Tag-Team already runs ${TAG_TEAM_MAX_RUNNING} chains; wait for one to finish.`);
    }
    const existing = getChainForSession(input.parentSessionID);
    if (existing && (existing.state === "running" || existing.state === "awaiting-decision")) {
      throw new Error(
        `This session already owns chain ${existing.id} (${existing.state}); use status, steer or stop before starting another.`,
      );
    }
    if (activeChainCount() >= TAG_TEAM_MAX_CHAINS) {
      throw new Error(
        `Tag-Team holds ${TAG_TEAM_MAX_CHAINS} active chains; stop one before starting another.`,
      );
    }
    const first = input.hops[0];
    if (!first) throw new Error("Tag-Team needs at least one hop.");
    const chain = createChain({
      parentSessionID: input.parentSessionID,
      request: input.request,
      task: input.task,
      messageID: input.messageID,
      hops: input.hops.map((hop, index) => ({
        index,
        requested: hop.requested,
        role: hop.role,
        agent: hop.agent,
        model: hop.model,
        alternatives: hop.alternatives,
        state: "pending" as const,
        generation: 0,
      })),
      hooks: input.hooks,
      now: now(),
    });
    let child: { id: string };
    try {
      child = await deps.bridge.create({
        parentID: input.parentSessionID,
        agent: first.agent,
        model: toHostModel(first.model),
        metadata: { [TAG_TEAM_METADATA_KEY]: chain.id },
      });
    } catch (e) {
      removeChain(chain.id);
      throw new Error(`Tag-Team could not create the chain session: ${errorText(e)}`);
    }
    bindChild(chain, child.id);
    takeSessionOwnership(child.id);
    schedule(chain);
    return { chainId: chain.id, childSessionID: child.id };
  }

  function status(parentSessionID: string): TagTeamCommandResult {
    const chain = getChainForSession(parentSessionID);
    if (!chain) return { ok: false, error: "No Tag-Team chain is bound to this session." };
    return { ok: true, message: renderStatus(chain) };
  }

  async function steer(parentSessionID: string, command: TagTeamSteer): Promise<TagTeamCommandResult> {
    const chain = getChainForSession(parentSessionID);
    if (!chain) return { ok: false, error: "No Tag-Team chain is bound to this session." };
    if (command.action === "message") {
      if (!chain.running || chain.state !== "running") {
        return { ok: false, error: "The chain is idle; use steer next, steer skip or stop." };
      }
      const text = command.text.trim();
      if (!text) return { ok: false, error: "steer message needs text." };
      try {
        await deps.bridge.prompt({ sessionID: chain.childSessionID, text, delivery: "steer" });
        return { ok: true, message: `Message delivered to chain ${chain.id}.` };
      } catch (e) {
        return { ok: false, error: `The steer message failed: ${errorText(e)}` };
      }
    }
    if (command.action === "skip") {
      if (chain.state !== "awaiting-decision") {
        return { ok: false, error: "steer skip is accepted only while the chain awaits a decision." };
      }
      const hop = chain.hops[chain.hopIndex];
      if (!hop) return { ok: false, error: "No failed hop remains to skip." };
      if (hop.agent !== command.target.agent) {
        return {
          ok: false,
          error: `steer skip must name the failed hop's variant ${hop.agent}, not ${command.target.agent}.`,
        };
      }
      hop.state = "skipped";
      hop.endedAt = now();
      chain.hopIndex += 1;
      chain.noticeSent = false;
      if (chain.hopIndex >= chain.hops.length) {
        await complete(chain);
        return { ok: true, message: `Skipped ${hop.agent}; the chain is complete.\n${renderFinalReport(chain)}` };
      }
      if (!(await enterHop(chain))) {
        return { ok: false, error: `The switch to the next hop after skipping ${hop.agent} failed; see status.` };
      }
      chain.state = "running";
      chain.running = true;
      chain.updatedAt = now();
      schedule(chain);
      return { ok: true, message: `Skipped ${hop.agent}; the next hop is starting.` };
    }
    const target = command.target;
    if (chain.state === "completed" || chain.state === "stopped" || chain.state === "failed") {
      return { ok: false, error: `Chain ${chain.id} is ${chain.state}; steer is closed.` };
    }
    if (chain.running && chain.state === "running") {
      chain.steerTo = { agent: target.agent, model: target.model };
      try {
        await deps.bridge.interrupt({ sessionID: chain.childSessionID });
      } catch (e) {
        chain.steerTo = null;
        return { ok: false, error: `The interrupt before steer failed: ${errorText(e)}` };
      }
      return { ok: true, message: `Steering chain ${chain.id} to ${target.agent}.` };
    }
    const hop = chain.hops[chain.hopIndex];
    if (!hop) return { ok: false, error: "No hop remains to steer." };
    const switched = await applyIdentity(chain, hop, target, true, false);
    if (!switched) return { ok: false, error: `The switch to ${target.agent} failed; see status.` };
    chain.state = "running";
    chain.running = true;
    chain.noticeSent = false;
    chain.updatedAt = now();
    schedule(chain);
    return { ok: true, message: `Chain ${chain.id} resumes hop ${hop.index + 1} as ${target.agent}.` };
  }

  async function stop(parentSessionID: string): Promise<TagTeamCommandResult> {
    const chain = getChainForSession(parentSessionID);
    if (!chain) return { ok: false, error: "No Tag-Team chain is bound to this session." };
    if (chain.state === "stopped" || chain.state === "completed") {
      return { ok: true, message: `Chain ${chain.id} is already ${chain.state}.` };
    }
    if (chain.running) {
      chain.stopRequested = true;
      try {
        await deps.bridge.interrupt({ sessionID: chain.childSessionID });
      } catch (e) {
        chain.stopRequested = false;
        return {
          ok: false,
          error: `The stop interrupt could not be confirmed; the chain keeps ownership of its child: ${errorText(e)}`,
        };
      }
    }
    await stopConfirmed(chain);
    return { ok: true, message: renderFinalReport(chain) };
  }

  async function scanOrphans(): Promise<{ stopped: number; quarantined: number }> {
    let stopped = 0;
    let quarantined = 0;
    let cursor: string | undefined;
    for (;;) {
      let page: { data: TagTeamBridgeInfo[]; cursor?: { next?: string | null } | null };
      try {
        page = await deps.bridge.list({ limit: 50, order: "desc", ...(cursor ? { cursor } : {}) });
      } catch (e) {
        logger.warn("[tawassul] tag-team boot scan could not list sessions:", errorText(e));
        break;
      }
      for (const info of page.data) {
        if (!info.metadata || typeof info.metadata[TAG_TEAM_METADATA_KEY] !== "string") continue;
        if (isSessionOwned(info.id)) continue;
        try {
          await deps.bridge.interrupt({ sessionID: info.id });
          stopped += 1;
          releaseTagTeamQuarantine(info.id);
          releaseSessionOwnership(info.id);
        } catch (e) {
          quarantined += 1;
          quarantineTagTeamChild(info.id);
          logger.warn(`[tawassul] tag-team boot scan kept ${info.id} quarantined:`, errorText(e));
        }
      }
      const next = page.cursor?.next;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return { stopped, quarantined };
  }

  async function stopAll(): Promise<void> {
    for (const chain of listChains()) {
      if (chain.state !== "running" && chain.state !== "awaiting-decision") continue;
      chain.stopRequested = true;
      try {
        await deps.bridge.interrupt({ sessionID: chain.childSessionID });
        await stopConfirmed(chain);
      } catch (e) {
        logger.warn(`[tawassul] tag-team teardown kept ${chain.childSessionID} owned:`, errorText(e));
      }
    }
  }

  return {
    start,
    status,
    steer,
    stop,
    noteLifecycleEvent: (event) => noteTagTeamLifecycleEvent(event, now(), wall()),
    compactionSummary: (event) => chainCompactionSummary(event),
    scanOrphans,
    stopAll,
    getChainForParent: (parentSessionID) => getChainForSession(parentSessionID),
  };
}

export function chainCompactionSummary(event: unknown): boolean {
  const record =
    event && typeof event === "object" && !Array.isArray(event)
      ? (event as Record<string, unknown>)
      : undefined;
  if (!record) return false;
  const sessionID = typeof record.sessionID === "string" ? record.sessionID : "";
  if (!sessionID) return false;
  const chain = getChainByChild(sessionID);
  if (!chain) return false;
  if (!chain.hops.some((hop) => hop.state === "done")) return false;
  if (chain.hops.some((hop) => hop.state === "done" && !hop.checkpoint)) return false;
  record.result = { summary: renderChainSummary(chain) };
  return true;
}

let _runtime: TagTeamRuntime | null = null;

export function installTagTeamRuntime(runtime: TagTeamRuntime | null): void {
  _runtime = runtime;
}

export function getTagTeamRuntime(): TagTeamRuntime | null {
  return _runtime;
}
