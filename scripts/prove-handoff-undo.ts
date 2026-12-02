import "./proof-log-isolate.ts";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TawassulContext } from "../src/context-class.ts";
import { HandoffService } from "../src/services/handoff-service.ts";
import { createMessageUpdatedHook } from "../src/hooks/message-updated.ts";
import type { MessageUpdatedContext } from "../src/hooks/message-updated-types.ts";
import { firstResponseGuard } from "../src/hooks/guards/resource-guards.ts";
import { buildCheckTool } from "../src/tools/diagnostics.ts";
import { DEFAULT_PENDING_HANDOFF_TTL_MS, pendingHandoffTtlMs } from "../src/services/handoff-expiry.ts";
import { HealthTracker } from "../src/services/agent-health.ts";
import { CircuitBreaker } from "../src/services/circuit-breaker.ts";
import { buildHandoffTool } from "../src/tools/handoff.ts";
import type { ToolContext } from "../src/tool.ts";
import type { HandoffEntry } from "../src/context/types.ts";

let passed = 0;

function fail(msg: string): never {
  console.error(`PROOF FAIL: ${msg}`);
  process.exitCode = 1;
  throw new Error(msg);
}

function assert(cond: unknown, name: string): void {
  if (!cond) fail(name);
  passed++;
  console.log(`ok ${name}`);
}

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const work = mkdtempSync(join(tmpdir(), "tawassul-handoff-undo-"));

function makeHandoff(id: string, from: string, to: string): HandoffEntry {
  return {
    id,
    from,
    to,
    task: `probe ${id}`,
    context: `the sender completes and reverts ${id} deliberately`,
    files: [],
    timestamp: new Date().toISOString(),
    status: "pending",
  };
}

async function main(): Promise<void> {
  process.env.TAWASSUL_CONTEXT_HANDOFF = "0";
  delete process.env.TAWASSUL_HANDOFF_ACCUMULATED_CONTEXT;
  const previousTtl = process.env.TAWASSUL_HANDOFF_TTL_MINUTES;
  delete process.env.TAWASSUL_HANDOFF_TTL_MINUTES;
  assert(DEFAULT_PENDING_HANDOFF_TTL_MS === 10 * 60 * 1000, "the default pending window is ten minutes");
  assert(pendingHandoffTtlMs() === 10 * 60 * 1000, "the default applies without an override");
  process.env.TAWASSUL_HANDOFF_TTL_MINUTES = "0";
  assert(pendingHandoffTtlMs() === 0, "a zero override disables the pending window");
  if (previousTtl === undefined) delete process.env.TAWASSUL_HANDOFF_TTL_MINUTES;
  else process.env.TAWASSUL_HANDOFF_TTL_MINUTES = previousTtl;
  const dir = join(work, "project");
  mkdirSync(join(dir, ".opencode", "agents"), { recursive: true });
  copyFileSync(join(repo, ".opencode", "agents", "dev.md"), join(dir, ".opencode", "agents", "dev.md"));
  const ctx = new TawassulContext(dir);
  ctx.ensureConfig();
  const healthTracker = new HealthTracker();
  const circuitBreaker = new CircuitBreaker();
  const service = new HandoffService(ctx, healthTracker, circuitBreaker);
  ctx.handoffService = service;
  try {
    const first = makeHandoff("H-101", "@tawa", "dev");
    ctx.handoffs.set(first.id, first);
    ctx.hoffSeq = 101;
    ctx.agentErrors["tawa"] = 2;
    healthTracker.onHandoffCreated("dev", first.id);

    const completed = await service.completeHandoff(first.id, "dev");
    assert(completed.success, "the recipient completes a pending handoff");
    assert(first.status === "completed", "the handoff is recorded as completed");
    assert(ctx.agentErrors["tawa"] === 1, "completion clears one sender error");
    assert(
      ctx.ratingManager.agentRatings["dev"]?.handoffsCompletedAsRecipient === 1,
      "completion credits the recipient rating",
    );
    assert(healthTracker.getStatus("dev")?.completedCount === 1, "completion credits the recipient health count");
    assert(
      ctx.capabilityTracker.getCapabilities("dev").includes("implementation"),
      "completion records the recipient capability",
    );
    assert(
      ctx.capabilityTracker.getSuccessRate("dev", "implementation") > 0.5,
      "completion raises the recipient capability score",
    );
    assert(
      ctx.sharedMemory.get().handoffHistory.some((r) => r.id === first.id),
      "completion records the handoff in shared memory",
    );
    assert(
      ctx.statsCollector.getAgentStats("dev")?.handoffsCompleted === 1,
      "completion credits the recipient team stats",
    );
    assert(
      ctx.gamification.getMetrics("dev")?.completedHandoffs === 1,
      "completion credits the recipient gamification count",
    );
    const learningsAfterCompletion = ctx.sharedMemory.get().learnings.length;

    const undone = await service.undoHandoff(first.id, "@tawa");
    assert(undone.success, "the sender reverts the completed handoff");
    assert(first.status === "pending", "the handoff is pending again");
    assert(ctx.agentErrors["tawa"] === 2, "undo restores the sender error instead of clearing a second one");
    assert(
      ctx.ratingManager.agentRatings["dev"]?.handoffsCompletedAsRecipient === 0,
      "undo removes the completion credit from the recipient rating",
    );
    assert(healthTracker.getStatus("dev")?.completedCount === 0, "undo removes the recipient health credit");
    assert(
      ctx.capabilityTracker.toJSON().every((c) => c.attempts["implementation"] === 0),
      "undo removes the capability attempt",
    );
    assert(
      Math.abs(ctx.capabilityTracker.getSuccessRate("dev", "implementation") - 0.5) < 1e-9,
      "undo restores the capability score",
    );
    assert(
      !ctx.sharedMemory.get().handoffHistory.some((r) => r.id === first.id),
      "undo removes the shared-memory handoff record",
    );
    assert(
      ctx.statsCollector.getAgentStats("dev")?.handoffsCompleted === 0,
      "undo removes the completion credit from the recipient team stats",
    );
    assert(
      ctx.gamification.getMetrics("dev")?.completedHandoffs === 0,
      "undo removes the completion credit from the recipient gamification count",
    );
    assert(
      ctx.sharedMemory.get().learnings.length === learningsAfterCompletion,
      "undo adds no conflict-learning outcome",
    );

    const second = await service.completeHandoff(first.id, "dev");
    assert(second.success && first.status === "completed", "a reverted handoff can be completed again");
    assert(ctx.agentErrors["tawa"] === 1, "the second completion clears one sender error again");
    const secondUndo = await service.undoHandoff(first.id, "@tawa");
    assert(secondUndo.success && first.status === "pending", "the second completion can be reverted again");
    assert(ctx.agentErrors["tawa"] === 2, "the second undo restores the sender error exactly once");
    assert(
      ctx.ratingManager.agentRatings["dev"]?.handoffsCompletedAsRecipient === 0,
      "the second undo leaves the rating at zero, not negative",
    );

    const cancelled = makeHandoff("H-102", "@tawa", "dev");
    ctx.handoffs.set(cancelled.id, cancelled);
    const cancelledResult = await service.cancelHandoff(cancelled.id, "@tawa");
    assert(cancelledResult.success && cancelled.status === "cancelled", "the sender cancels a second handoff");
    const reopened = await service.undoHandoff(cancelled.id, "@tawa");
    assert(reopened.success && cancelled.status === "pending", "undo reopens a cancelled handoff");
    assert(ctx.agentErrors["tawa"] === 2, "reopening a cancelled handoff does not touch the sender error");

    const guarded = makeHandoff("H-103", "@tawa", "dev");
    ctx.handoffs.set(guarded.id, guarded);
    const guardedComplete = await service.completeHandoff(guarded.id, "dev");
    assert(guardedComplete.success, "a third handoff completes for the authorization probe");
    const ratingBefore = ctx.ratingManager.agentRatings["dev"]?.handoffsCompletedAsRecipient;
    const refused = await service.undoHandoff(guarded.id, "dev");
    assert(!refused.success, "the recipient cannot revert the sender's handoff");
    assert(guarded.status === "completed", "a refused undo leaves the status untouched");
    assert(
      ctx.ratingManager.agentRatings["dev"]?.handoffsCompletedAsRecipient === ratingBefore,
      "a refused undo leaves the completion credit untouched",
    );
    const cleared = await service.undoHandoff(guarded.id, "@analyst");
    assert(cleared.success && guarded.status === "pending", "@analyst can revert a completed handoff");
    assert(
      (ctx.ratingManager.agentRatings["dev"]?.handoffsCompletedAsRecipient ?? 0) === 0,
      "the analyst revert removes the last completion credit",
    );

    const clean = makeHandoff("H-104", "reviewer", "dev");
    ctx.handoffs.set(clean.id, clean);
    ctx.agentErrors["reviewer"] = 0;
    const cleanComplete = await service.completeHandoff(clean.id, "dev");
    assert(cleanComplete.success, "a handoff from a clean sender completes");
    assert((ctx.agentErrors["reviewer"] ?? 0) === 0, "completion leaves a clean sender at zero");
    const cleanUndo = await service.undoHandoff(clean.id, "reviewer");
    assert(cleanUndo.success && clean.status === "pending", "a clean sender can revert the completion");
    assert((ctx.agentErrors["reviewer"] ?? 0) === 0, "undo invents no phantom sender error");

    const rescued = makeHandoff("H-105", "@tawa", "dev");
    ctx.handoffs.set(rescued.id, rescued);
    const failedBefore = healthTracker.getStatus("dev")?.failedCount ?? 0;
    rescued.status = "closed";
    rescued.rescue = true;
    healthTracker.onHandoffFailed("dev");
    assert(
      (healthTracker.getStatus("dev")?.failedCount ?? 0) === failedBefore + 1,
      "a rescued handoff charges the recipient failure",
    );
    const rescuedUndo = await service.undoHandoff(rescued.id, "@tawa");
    assert(rescuedUndo.success && String(rescued.status) === "pending", "undo reopens a rescued handoff");
    assert(!rescued.rescue, "undo clears the rescue marker");
    assert(
      (healthTracker.getStatus("dev")?.failedCount ?? 0) === failedBefore,
      "undo removes the rescued recipient failure",
    );

    const failedBeforeExpiry = healthTracker.getStatus("dev")?.failedCount ?? 0;
    const old = makeHandoff("H-106", "@tawa", "dev");
    old.timestamp = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    ctx.handoffs.set(old.id, old);
    const fresh = makeHandoff("H-107", "@tawa", "dev");
    ctx.handoffs.set(fresh.id, fresh);
    const expiredIds = await service.expireStalePending();
    assert(expiredIds.includes(old.id), "the stale pending handoff expires");
    assert(old.status === "closed", "the stale pending handoff is closed");
    assert(fresh.status === "pending", "a fresh pending handoff survives the sweep");
    assert((ctx.agentErrors["tawa"] ?? 0) === 2, "expiry charges no sender error");
    assert(
      (healthTracker.getStatus("dev")?.failedCount ?? 0) === failedBeforeExpiry,
      "expiry charges no recipient failure",
    );
    const disabledOld = makeHandoff("H-108", "@tawa", "dev");
    disabledOld.timestamp = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    ctx.handoffs.set(disabledOld.id, disabledOld);
    const disabledExpired = await service.expireStalePending(Date.now(), 0);
    assert(disabledExpired.length === 0, "a zero ttl disables pending-handoff expiry");
    assert(disabledOld.status === "pending", "a disabled sweep leaves the old handoff pending");
    const reopenedOld = await service.undoHandoff(old.id, "@tawa");
    assert(reopenedOld.success && old.status === "pending", "an expired handoff can be reopened");
    assert(
      old.pendingSince !== undefined && Date.parse(old.pendingSince) > Date.parse(old.timestamp),
      "reopening restarts the pending clock",
    );
    const afterReopen = await service.expireStalePending();
    assert(!afterReopen.includes(old.id) && old.status === "pending", "a reopened handoff survives the sweep");

    const fragile = makeHandoff("H-109", "@tawa", "dev");
    fragile.timestamp = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    ctx.handoffs.set(fragile.id, fragile);
    const locks = ctx.fileLocks as unknown as { releaseAllForHandoff: (id: string) => Promise<void> };
    const originalRelease = locks.releaseAllForHandoff.bind(ctx.fileLocks);
    locks.releaseAllForHandoff = async () => {
      throw new Error("probe release failure");
    };
    let sweepFailed = false;
    try {
      await service.expireStalePending();
    } catch {
      sweepFailed = true;
    } finally {
      locks.releaseAllForHandoff = originalRelease;
    }
    assert(!sweepFailed, "a failing lock release does not reject the sweep");
    assert(fragile.status === "pending", "a failing lock release leaves the handoff pending for the next sweep");
    const retried = await service.expireStalePending();
    assert(retried.includes(fragile.id), "the next sweep retries the pending cleanup");
    assert(fragile.status === "closed", "the retried sweep closes the stale handoff");

    const drainTarget = "dev-drain-probe";
    const staleForDrain: HandoffEntry[] = [];
    for (let i = 0; i < 4; i++) {
      const stale = makeHandoff(`H-D${i}`, "@tawa", drainTarget);
      stale.timestamp = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
      ctx.handoffs.set(stale.id, stale);
      staleForDrain.push(stale);
    }
    assert(!service.shouldDrain(drainTarget), "stale pending handoffs do not trip the drain threshold");
    const freshForDrain = makeHandoff("H-D4", "@tawa", drainTarget);
    ctx.handoffs.set(freshForDrain.id, freshForDrain);
    assert(
      !service.shouldDrain(drainTarget),
      "one fresh handoff under a pile of stale ones stays under the threshold",
    );
    for (let i = 5; i < 9; i++) {
      const fresh = makeHandoff(`H-D${i}`, "@tawa", drainTarget);
      ctx.handoffs.set(fresh.id, fresh);
    }
    assert(service.shouldDrain(drainTarget), "five fresh pending handoffs trip the drain threshold");
    assert(service.shouldDrain(drainTarget, 5, Date.now(), 0), "a zero ttl counts every pending handoff");

    let drained: HandoffEntry[] = [];
    const originalDrainer = ctx.queueDrainer;
    ctx.queueDrainer = {
      shouldDrain: () => true,
      buildDrainEffects: (_agent: string, all: HandoffEntry[]) => {
        drained = all;
        return [];
      },
    } as never;
    const moved = await service.drainAgent(drainTarget, "dev-alt");
    ctx.queueDrainer = originalDrainer;
    assert(moved === 0, "a drain with no effects moves nothing");
    assert(
      !drained.some((h) => h.id === staleForDrain[0]?.id),
      "the drain list excludes a stale pending handoff",
    );
    assert(drained.some((h) => h.id === freshForDrain.id), "the drain list keeps a fresh pending handoff");

    const tool = buildHandoffTool(ctx);
    const callerContext: ToolContext = {
      sessionID: "sess-undo",
      messageID: "msg-undo",
      agent: "@tawa",
      directory: dir,
      worktree: dir,
      abort: new AbortController().signal,
      metadata() {},
    };
    const callerTask = "a task that must survive completion and undo";
    const callerBody = "a context that must survive completion and undo";
    const createdResult = (await tool.execute(
      { to: "@dev", task: callerTask, context: callerBody },
      callerContext,
    )) as { metadata?: { handoff?: HandoffEntry } };
    const createdEntry = createdResult.metadata?.handoff;
    assert(createdEntry !== undefined, "the tool creates a normal handoff for the undo probe");
    const toolComplete = await service.completeHandoff(createdEntry?.id as string, "dev");
    assert(toolComplete.success, "the tool-created handoff completes");
    const toolUndo = await service.undoHandoff(createdEntry?.id as string, "@tawa");
    assert(toolUndo.success, "the tool-created handoff reverts");
    assert(createdEntry?.task === callerTask, "completion and undo leave the task unchanged");
    assert(createdEntry?.context === callerBody, "completion and undo leave the context unchanged");

    const hookHandoff = makeHandoff("H-201", "@tawa", "dev");
    hookHandoff.timestamp = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    ctx.handoffs.set(hookHandoff.id, hookHandoff);
    const hookCtx = {
      detectedMode: null,
      agentModelMap: ctx.agentModelMap,
      seenAgents: ctx.seenAgents,
      onboardedAgents: ctx.onboardedAgents,
      handoffs: ctx.handoffs,
      handoffService: service,
      records: ctx.records,
      config: ctx.config,
      agentErrors: ctx.agentErrors,
      agentRatings: ctx.agentRatings,
      statsCollector: ctx.statsCollector,
      pipelineManager: ctx.pipelineManager,
      directory: dir,
      sessionId: "sess-hook",
      userMentionedTawa: false,
      directRoutingAgent: null,
      userIntervened: false,
      getAgents: () => [],
      readAgentMd: () => null,
      getEvalConfig: () => ({}) as never,
      getOrCreateRating: () => ({}) as never,
      detectFlags: () => [],
      buildModelsInjectionText: async () => "",
      recordHandoffAccepted: () => undefined,
      updateLastActive: () => undefined,
      saveState: async () => undefined,
    } as unknown as MessageUpdatedContext;
    const hook = createMessageUpdatedHook(hookCtx);
    const hookOutput = { message: { role: "assistant" }, parts: [{ type: "text", text: "done" }] };
    await hook({ sessionID: "sess-hook", messageID: "msg-hook-1", agent: "dev" }, hookOutput);
    assert(hookHandoff.status === "closed", "a real agent message closes a stale pending handoff");
    assert(!hookHandoff.acknowledgedBy, "the expired handoff is never acknowledged");

    const hookFresh = makeHandoff("H-202", "@tawa", "dev");
    ctx.handoffs.set(hookFresh.id, hookFresh);
    const hookOutputFresh = { message: { role: "assistant" }, parts: [{ type: "text", text: "continue" }] };
    await hook({ sessionID: "sess-hook", messageID: "msg-hook-2", agent: "dev" }, hookOutputFresh);
    assert(hookFresh.status === "accepted", "the same agent message still accepts a fresh handoff");

    const checkHandoff = makeHandoff("H-203", "@tawa", "dev");
    checkHandoff.timestamp = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    ctx.handoffs.set(checkHandoff.id, checkHandoff);
    const checkTool = buildCheckTool(ctx);
    await checkTool.execute({}, {
      sessionID: "sess-check",
      messageID: "msg-check",
      agent: "tawa",
      directory: dir,
      worktree: dir,
      abort: new AbortController().signal,
      metadata() {},
    });
    assert(checkHandoff.status === "closed", "check() expires the stale pending handoff too");

    const markTool = buildHandoffTool(ctx);
    const markSession = "sess-mark";
    const markCaller: ToolContext = {
      sessionID: markSession,
      messageID: "msg-mark",
      agent: "reviewer",
      directory: dir,
      worktree: dir,
      abort: new AbortController().signal,
      metadata() {},
    };
    const markResult = await markTool.execute(
      { to: "@dev", task: "mark the response", context: "the response mark follows the created entry" },
      markCaller,
    );
    const markEntry = (markResult as { metadata?: { handoff?: HandoffEntry } }).metadata?.handoff;
    assert(markEntry !== undefined, "the response-mark probe creates its handoff");
    assert(ctx.pipelineState.hasAgentResponded(markSession, "reviewer"), "a created handoff marks the caller as responded");
    const markAllowed = await firstResponseGuard.check(
      ctx as never,
      { tool: "task", agent: "reviewer", sessionID: markSession } as never,
      { args: { subagent: ["explore"] } } as never,
    );
    assert(markAllowed === true, "the created handoff unlocks the reviewer's first dispatch");

    console.log(`PROOF PASS: handoff undo reverses completion credits and restores the sender error (${passed} assertions)`);
  } finally {
    delete process.env.TAWASSUL_CONTEXT_HANDOFF;
    delete process.env.TAWASSUL_HANDOFF_ACCUMULATED_CONTEXT;
    await ctx.lifecycleManager.destroy();
  }
}

try {
  await main();
} catch (e) {
  if (!String((e as Error)?.message ?? "").includes("PROOF FAIL")) {
    console.error(`PROOF FAIL: ${(e as Error)?.message ?? e}`);
    process.exitCode = 1;
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
