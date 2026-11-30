import "./proof-log-isolate.ts";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RatingManager } from "../src/context/managers/RatingManager.ts";
import { StateManager } from "../src/context/managers/StateManager.ts";
import type { TawaOrchestratorContext } from "../src/core/service-context.ts";
import { LifecycleController } from "../src/services/lifecycle-controller.ts";
import { StatePersistence } from "../src/services/state-persistence.ts";
import type { TawassulEvent } from "../src/services/event-hub.ts";
import { unwrapWithHmacReadOnly } from "../src/utils/crypto.ts";

let passed = 0;

function fail(msg: string): never {
  console.error(`PROOF FAIL: ${msg}`);
  process.exitCode = 1;
  throw new Error(msg);
}

function assert(cond: boolean, name: string): void {
  if (!cond) fail(name);
  passed++;
  console.log(`ok ${name}`);
}

const envKeys = [
  "HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "TAWASSUL_STATE_DIR",
  "TAWASSUL_V2_STATE_DIR",
  "TAWASSUL_HMAC_KEY_DIR",
  "TAWASSUL_LOG_FILE",
] as const;

const savedEnv = new Map<string, string | undefined>();
for (const key of envKeys) savedEnv.set(key, process.env[key]);

const work = mkdtempSync(join(tmpdir(), "tawassul-dropped-"));
const home = join(work, "home");
const hmacDir = join(work, "hmac");
mkdirSync(hmacDir, { recursive: true, mode: 0o700 });
writeFileSync(join(hmacDir, ".tawassul-hmac-key"), randomBytes(32), { mode: 0o600 });
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = join(home, ".config");
process.env.XDG_DATA_HOME = join(home, ".local", "share");
process.env.XDG_STATE_HOME = join(home, ".local", "state");
process.env.XDG_CACHE_HOME = join(home, ".cache");
process.env.TAWASSUL_HMAC_KEY_DIR = hmacDir;
process.env.TAWASSUL_LOG_FILE = join(work, "tawassul.log");
delete process.env.TAWASSUL_STATE_DIR;
delete process.env.TAWASSUL_V2_STATE_DIR;

function acceptedHandoff() {
  return {
    id: "h1",
    to: "dev",
    from: "tester",
    status: "accepted",
    context: "ship the counter",
    task: "ship the counter",
    files: [],
    timestamp: new Date(0).toISOString(),
  };
}

async function controllerMarker(): Promise<void> {
  const ratingManager = new RatingManager();
  let markDirtyCalls = 0;
  let detachCalls = 0;
  let releaseCalls = 0;
  const persistence = {
    saveTimeout: null,
    markDirty() {
      markDirtyCalls += 1;
    },
    markDisposing() {},
    getSaveCount() {
      return 0;
    },
    async flushSaves() {},
  } as unknown as StatePersistence;
  const ctx = {
    handoffs: new Map([["h1", acceptedHandoff()]]),
    ratingManager,
    sessionManager: { getSessionId: () => "s1", cleanup: async () => undefined },
    timerManager: { dispose: () => undefined, clear: () => undefined },
    stateManager: {
      detach() {
        detachCalls += 1;
      },
      async releaseLock() {
        releaseCalls += 1;
      },
    },
  } as unknown as TawaOrchestratorContext;
  const controller = new LifecycleController(ctx, persistence);
  await controller.destroy();
  assert(markDirtyCalls === 1, "destroy marks the state dirty once when it counts a new drop");
  assert(
    ratingManager.agentRatings.dev?.handoffsDropped === 1,
    "destroy records the dropped handoff on the rating",
  );
  assert(detachCalls === 1, "destroy detaches the state manager so the static set drops it");
  assert(releaseCalls === 1, "destroy releases the state lock after the teardown body");
  await controller.destroy();
  assert(markDirtyCalls === 1, "a second destroy does not mark the state dirty again");
  assert(detachCalls === 1, "a second destroy does not detach the state manager again");
  assert(releaseCalls === 1, "a second destroy does not release the state lock again");
}

async function detectReturn(): Promise<void> {
  const ratingManager = new RatingManager();
  const first = ratingManager.detectDroppedHandoffs([{ to: "dev", status: "accepted" }]);
  assert(first === 1, "detectDroppedHandoffs reports the newly counted drop");
  const second = ratingManager.detectDroppedHandoffs([{ to: "dev", status: "accepted" }]);
  assert(second === 0, "detectDroppedHandoffs reports no new count for the same handoff");
}

function persistenceContext(
  stateDir: string,
  statePath: string,
  stateManager: StateManager,
  emit: (event: TawassulEvent) => void,
): TawaOrchestratorContext {
  return {
    persistDir: stateDir,
    stateReadOnly: false,
    statePath: () => statePath,
    stateManager,
    records: [],
    handoffs: new Map([["h1", acceptedHandoff()]]),
    recSeq: 0,
    hoffSeq: 0,
    seenAgents: new Map(),
    pauseState: null,
    errorManager: { agentErrors: {} },
    ratingManager: new RatingManager(),
    capabilityTracker: { toJSON: () => [] },
    agentManager: {
      dynamicAgents: [],
      getMaxHandoffs: () => 100,
      getMaxRecords: () => 100,
    },
    modelManager: { agentModelMap: {} },
    discussionManager: {
      getEvidenceManager: () => undefined,
      getFullState: () => ({ discussions: [], evidencedDiscussions: [] }),
      getSequence: () => 0,
    },
    trainingEvaluator: { toJSON: () => ({}) },
    sharedMemory: { get: () => undefined, compact: () => undefined },
    eventHub: { emit },
    featureIndex: { toJSON: () => ({}) },
    sessionManager: { getSessionId: () => "s1" },
  } as unknown as TawaOrchestratorContext;
}

async function persistedCounter(): Promise<void> {
  const stateDir = join(work, "state");
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, "state.json");
  const stateManager = new StateManager(stateDir, () => statePath);
  const ctx = persistenceContext(stateDir, statePath, stateManager, () => undefined);
  const persistence = new StatePersistence(ctx);
  const detected = ctx.ratingManager.detectDroppedHandoffs([...ctx.handoffs.values()]);
  assert(detected === 1, "the real rating manager counts one new drop");
  await persistence.saveState();
  const raw = readFileSync(statePath, "utf8");
  const unsigned = unwrapWithHmacReadOnly(raw) ?? raw;
  const saved = JSON.parse(unsigned) as {
    agentRatings?: Record<string, { handoffsDropped?: number }>;
  };
  assert(saved.agentRatings?.dev?.handoffsDropped === 1, "the dropped count is on disk");
  const again = ctx.ratingManager.detectDroppedHandoffs([...ctx.handoffs.values()]);
  assert(again === 0, "a repeated detection in the same instance does not count again");
  await persistence.saveState();
  const after = JSON.parse(unwrapWithHmacReadOnly(readFileSync(statePath, "utf8")) ?? readFileSync(statePath, "utf8")) as {
    agentRatings?: Record<string, { handoffsDropped?: number }>;
  };
  assert(after.agentRatings?.dev?.handoffsDropped === 1, "the persisted count stays at one");
}

async function hungSaveWatch(): Promise<void> {
  const stateDir = join(work, "state-hung");
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, "state.json");
  const stateManager = new StateManager(stateDir, () => statePath);
  const events: TawassulEvent[] = [];
  const lines: string[] = [];
  const ctx = persistenceContext(stateDir, statePath, stateManager, (event) => events.push(event));
  const persistence = new StatePersistence(ctx);
  persistence.saveHungThresholdMs = 40;
  const realSave = stateManager.saveWithRevision.bind(stateManager);
  let releaseFirstWrite: () => void = () => undefined;
  let markFirstWrite: () => void = () => undefined;
  const firstWriteGate = new Promise<void>((resolve) => {
    releaseFirstWrite = resolve;
  });
  const firstWriteStarted = new Promise<void>((resolve) => {
    markFirstWrite = resolve;
  });
  let writes = 0;
  stateManager.saveWithRevision = async (...args: Parameters<typeof realSave>) => {
    writes += 1;
    if (writes === 1) {
      markFirstWrite();
      await firstWriteGate;
    }
    return realSave(...args);
  };
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    lines.push(args.map((arg) => (typeof arg === "string" ? arg : String(arg))).join(" "));
  };
  try {
    const first = persistence.saveState();
    await firstWriteStarted;
    const second = persistence.saveState();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const duringWrite = events.filter((e) => e.type === "STATE_SAVE_HUNG").length;
    assert(duringWrite === 1, "the waiting save emits STATE_SAVE_HUNG while the write is still in progress");
    releaseFirstWrite();
    await Promise.all([first, second]);
  } finally {
    releaseFirstWrite();
    console.error = originalError;
  }
  const hung = events.filter(
    (e): e is Extract<TawassulEvent, { type: "STATE_SAVE_HUNG" }> => e.type === "STATE_SAVE_HUNG",
  );
  assert(hung.length === 1, "the wait emits STATE_SAVE_HUNG exactly once");
  assert((hung[0]?.payload.waitedMs ?? 0) >= 40, "the event reports the waited time at or past the threshold");
  assert(
    lines.some((line) => line.includes("still waiting, no write is dropped")),
    "the hung save logs that it keeps waiting",
  );
  assert(writes === 2, "the waited caller performs its own write instead of dropping the save");
  assert(persistence.getPersistedGeneration() >= 2, "both dirty generations reach the persisted revision");
}

try {
  await controllerMarker();
  await detectReturn();
  await persistedCounter();
  await hungSaveWatch();
  console.log(`PROOF PASS: a dropped handoff marks dirty and survives a real save (${passed} assertions)`);
} catch (e) {
  if (!String((e as Error)?.message ?? "").includes("PROOF FAIL")) {
    console.error(e);
    process.exitCode = 1;
  }
} finally {
  for (const key of envKeys) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(work, { recursive: true, force: true });
}
