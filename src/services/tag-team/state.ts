import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { logger, logFilePath } from "../../utils/logger.ts";
import type { TagTeamChain, TagTeamHooks, TagTeamTerminalEvent } from "./types.ts";

type Settler = {
  sessionID: string;
  generation: number;
  resolve: (event: TagTeamTerminalEvent) => void;
  promise: Promise<TagTeamTerminalEvent>;
};

type CompactionWaiter = {
  sessionID: string;
  resolve: (ok: boolean) => void;
  promise: Promise<boolean>;
};

type DescendantNode = {
  sessionID: string;
  parentID: string;
  live: boolean;
  outcome?: TagTeamTerminalEvent;
  updatedAt: number;
};

type OwnerRun = {
  running: boolean;
  runs: number;
  outcome?: TagTeamTerminalEvent;
  error?: unknown;
  updatedAt: number;
};

type BackgroundVersion = {
  version: number;
  lastEventAt: number;
  lastDescendantAt: number;
};

const _chains = new Map<string, TagTeamChain>();
const _byChild = new Map<string, string>();
const _settlers = new Map<string, Settler>();
const _compactions = new Map<string, CompactionWaiter>();
const _descendants = new Map<string, Map<string, DescendantNode>>();
const _descendantChain = new Map<string, string>();
const _ownerRuns = new Map<string, OwnerRun>();
const _backgroundVersions = new Map<string, BackgroundVersion>();
const STALE_INTERRUPT_TTL_MS = 5_000;
let _seq = 0;

function nextChainId(): string {
  _seq += 1;
  return `TT-${String(_seq).padStart(3, "0")}`;
}

export function createChain(input: {
  parentSessionID: string;
  request: string;
  task: string;
  messageID: string | null;
  hops: TagTeamChain["hops"];
  hooks: TagTeamHooks;
  now: number;
}): TagTeamChain {
  const id = nextChainId();
  const chain: TagTeamChain = {
    id,
    parentSessionID: input.parentSessionID,
    childSessionID: "",
    request: input.request,
    task: input.task,
    messageID: input.messageID,
    hops: input.hops,
    state: "running",
    running: true,
    hopIndex: 0,
    generation: 0,
    noticeSent: false,
    replacements: 0,
    measurements: [],
    compactions: [],
    hooks: input.hooks,
    createdAt: input.now,
    updatedAt: input.now,
  };
  _chains.set(id, chain);
  pruneTerminalChains();
  syncTagTeamActivity();
  return chain;
}

export function bindChild(chain: TagTeamChain, childSessionID: string): void {
  chain.childSessionID = childSessionID;
  chain.updatedAt = Date.now();
  _byChild.set(childSessionID, chain.id);
}

export function getChainByChild(childSessionID: string): TagTeamChain | undefined {
  const id = _byChild.get(childSessionID);
  return id ? _chains.get(id) : undefined;
}

export function getChainForSession(sessionID: string): TagTeamChain | undefined {
  let found: TagTeamChain | undefined;
  for (const chain of _chains.values()) {
    if (chain.parentSessionID !== sessionID) continue;
    if (!found || chain.createdAt >= found.createdAt) found = chain;
  }
  return found;
}

export function listChains(): TagTeamChain[] {
  return [..._chains.values()].sort((a, b) => a.createdAt - b.createdAt);
}

export function runningChainCount(): number {
  let count = 0;
  for (const chain of _chains.values()) if (chain.running) count += 1;
  return count;
}

export function activeChainCount(): number {
  let count = 0;
  for (const chain of _chains.values()) {
    if (chain.state === "running" || chain.state === "awaiting-decision") count += 1;
  }
  return count;
}

export const TAG_TEAM_ACTIVITY_FILE = "tag-team-active.json";

export function tagTeamActivityPath(): string {
  const override = process.env.TAWASSUL_TAG_TEAM_ACTIVE_FILE?.trim();
  if (override) return override;
  const log = logFilePath();
  return log ? join(dirname(log), TAG_TEAM_ACTIVITY_FILE) : "";
}

export function syncTagTeamActivity(): void {
  const path = tagTeamActivityPath();
  if (!path) return;
  const chains = [..._chains.values()]
    .filter((chain) => chain.state === "running" || chain.state === "awaiting-decision")
    .map((chain) => chain.id);
  try {
    if (chains.length === 0) {
      rmSync(path, { force: true });
      return;
    }
    mkdirSync(dirname(path), { recursive: true });
    const body = { pid: process.pid, chains, updatedAt: Date.now() };
    writeFileSync(path, `${JSON.stringify(body)}\n`, { mode: 0o600 });
  } catch (e) {
    logger.debug("[tawassul] tag-team activity marker update failed:", e);
  }
}

const MAX_TERMINAL_CHAINS = 32;

function pruneTerminalChains(): void {
  const terminal = [..._chains.values()]
    .filter((chain) => chain.state === "completed" || chain.state === "stopped" || chain.state === "failed")
    .sort((a, b) => a.createdAt - b.createdAt);
  const excess = terminal.length - MAX_TERMINAL_CHAINS;
  for (let i = 0; i < excess; i += 1) {
    const chain = terminal[i];
    if (chain) removeChain(chain.id);
  }
}

export function installSettler(chain: TagTeamChain, generation: number): Promise<TagTeamTerminalEvent> {
  let resolveFn: (event: TagTeamTerminalEvent) => void = () => undefined;
  const promise = new Promise<TagTeamTerminalEvent>((resolve) => {
    resolveFn = resolve;
  });
  _settlers.set(chain.childSessionID, {
    sessionID: chain.childSessionID,
    generation,
    resolve: resolveFn,
    promise,
  });
  return promise;
}

export function clearSettler(chain: TagTeamChain): void {
  _settlers.delete(chain.childSessionID);
}

export function waitForCompaction(chain: TagTeamChain): Promise<boolean> {
  let resolveFn: (ok: boolean) => void = () => undefined;
  const promise = new Promise<boolean>((resolve) => {
    resolveFn = resolve;
  });
  _compactions.set(chain.childSessionID, { sessionID: chain.childSessionID, resolve: resolveFn, promise });
  return promise;
}

function rawRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function rawSessionID(record: Record<string, unknown>): string | undefined {
  const data = rawRecord(record.data);
  if (data && typeof data.sessionID === "string") return data.sessionID;
  if (typeof record.sessionID === "string") return record.sessionID;
  const properties = rawRecord(record.properties);
  if (properties && typeof properties.sessionID === "string") return properties.sessionID;
  return undefined;
}

function rawError(record: Record<string, unknown>): unknown {
  const data = rawRecord(record.data);
  if (data && data.error !== undefined) return data.error;
  if (record.error !== undefined) return record.error;
  return undefined;
}

function rawSeq(record: Record<string, unknown>): { aggregateID: string; seq: number } | null {
  const data = rawRecord(record.data);
  const durable = rawRecord(data?.durable) ?? rawRecord(record.durable);
  if (!durable) return null;
  const aggregateID = typeof durable.aggregateID === "string" ? durable.aggregateID : "";
  const seq = typeof durable.seq === "number" ? durable.seq : Number.NaN;
  if (!aggregateID || !Number.isFinite(seq)) return null;
  return { aggregateID, seq };
}

function rawParentID(record: Record<string, unknown>): string | undefined {
  const data = rawRecord(record.data);
  if (data && typeof data.parentID === "string") return data.parentID;
  return undefined;
}

function backgroundVersion(chainID: string): BackgroundVersion {
  let entry = _backgroundVersions.get(chainID);
  if (!entry) {
    entry = { version: 0, lastEventAt: 0, lastDescendantAt: 0 };
    _backgroundVersions.set(chainID, entry);
  }
  return entry;
}

function bumpBackground(chainID: string, descendant: boolean, wall = Date.now()): void {
  const entry = backgroundVersion(chainID);
  entry.version += 1;
  entry.lastEventAt = wall;
  if (descendant) entry.lastDescendantAt = wall;
}

function ownerRun(sessionID: string): OwnerRun {
  let run = _ownerRuns.get(sessionID);
  if (!run) {
    run = { running: false, runs: 0, updatedAt: 0 };
    _ownerRuns.set(sessionID, run);
  }
  return run;
}

function descendantOf(sessionID: string): { chain: TagTeamChain; node: DescendantNode } | undefined {
  const chainID = _descendantChain.get(sessionID);
  if (!chainID) return undefined;
  const chain = _chains.get(chainID);
  const node = _descendants.get(chainID)?.get(sessionID);
  if (!chain || !node) return undefined;
  return { chain, node };
}

function chainOwningSession(sessionID: string): TagTeamChain | undefined {
  const direct = _byChild.get(sessionID);
  if (direct) return _chains.get(direct);
  const descendant = _descendantChain.get(sessionID);
  return descendant ? _chains.get(descendant) : undefined;
}

function registerDescendant(chain: TagTeamChain, sessionID: string, parentID: string, wall: number): void {
  if (!sessionID || sessionID === chain.childSessionID) return;
  if (_descendantChain.has(sessionID)) return;
  let nodes = _descendants.get(chain.id);
  if (!nodes) {
    nodes = new Map<string, DescendantNode>();
    _descendants.set(chain.id, nodes);
  }
  nodes.set(sessionID, { sessionID, parentID, live: true, updatedAt: wall });
  _descendantChain.set(sessionID, chain.id);
  bumpBackground(chain.id, true, wall);
}

export type TagTeamBackgroundState = {
  liveDescendants: number;
  ownerRunning: boolean;
  ownerRuns: number;
  ownerOutcome?: TagTeamTerminalEvent;
  ownerError?: unknown;
  ownerUpdatedAt: number;
  version: number;
  lastEventAt: number;
  lastDescendantAt: number;
};

export function tagTeamBackgroundState(
  chain: TagTeamChain,
  options: { now?: number; failureGraceMs?: number } = {},
): TagTeamBackgroundState {
  const current = options.now ?? Date.now();
  const failureGraceMs = options.failureGraceMs ?? 0;
  let liveDescendants = 0;
  for (const node of _descendants.get(chain.id)?.values() ?? []) {
    if (node.live) {
      liveDescendants += 1;
      continue;
    }
    if (node.outcome?.kind === "failed" && current - node.updatedAt < failureGraceMs) {
      liveDescendants += 1;
    }
  }
  const owner = _ownerRuns.get(chain.childSessionID);
  const entry = _backgroundVersions.get(chain.id);
  return {
    liveDescendants,
    ownerRunning: owner?.running === true,
    ownerRuns: owner?.runs ?? 0,
    ownerOutcome: owner?.outcome,
    ownerError: owner?.error,
    ownerUpdatedAt: owner?.updatedAt ?? 0,
    version: entry?.version ?? 0,
    lastEventAt: entry?.lastEventAt ?? 0,
    lastDescendantAt: entry?.lastDescendantAt ?? 0,
  };
}

export function tagTeamHasDescendants(chain: TagTeamChain): boolean {
  return (_descendants.get(chain.id)?.size ?? 0) > 0;
}

function staleInterruptDecision(
  chain: TagTeamChain,
  sessionID: string,
  now: number,
): "retry" | "ignore" | "none" {
  const stale = chain.staleInterrupt;
  if (!stale) return "none";
  const age = now - stale.at;
  if (age < 0 || age > STALE_INTERRUPT_TTL_MS) return "none";
  if (chain.stopRequested === true || chain.steerTo) return "none";
  const active = _settlers.get(sessionID);
  if (active && active.generation === chain.generation && chain.hopIndex === stale.hopIndex) return "retry";
  return "ignore";
}

export function noteTagTeamLifecycleEvent(event: unknown, now = Date.now(), wall = Date.now()): boolean {
  const record = rawRecord(event);
  if (!record) return false;
  const type = typeof record.type === "string" ? record.type : typeof record.event === "string" ? record.event : "";
  const sessionID = rawSessionID(record);
  if (!sessionID) return false;
  if (type === "session.created") {
    const parentID = rawParentID(record);
    if (!parentID) return false;
    const owner = chainOwningSession(parentID);
    if (!owner) return false;
    registerDescendant(owner, sessionID, parentID, wall);
    return true;
  }
  if (type === "session.retry.scheduled" || type === "session.execution.started") {
    const owner = chainOwningSession(sessionID);
    if (!owner) return false;
    const direct = owner.childSessionID === sessionID;
    if (direct) {
      const run = ownerRun(sessionID);
      if (type === "session.execution.started") run.runs += 1;
      run.running = true;
      run.outcome = undefined;
      run.error = undefined;
      run.updatedAt = wall;
    } else {
      const descendant = descendantOf(sessionID);
      if (!descendant) return false;
      descendant.node.live = true;
      descendant.node.outcome = undefined;
      descendant.node.updatedAt = wall;
    }
    bumpBackground(owner.id, !direct, wall);
    owner.updatedAt = now;
    return true;
  }
  if (type === "session.compaction.ended" || type === "session.compaction.failed") {
    const waiter = _compactions.get(sessionID);
    if (!waiter) return false;
    _compactions.delete(sessionID);
    waiter.resolve(type === "session.compaction.ended");
    return true;
  }
  const outcome =
    type === "session.execution.succeeded"
      ? "succeeded"
      : type === "session.execution.failed"
        ? "failed"
        : type === "session.execution.interrupted"
          ? "interrupted"
          : null;
  if (!outcome) return false;
  const directChain = _byChild.get(sessionID) ? _chains.get(_byChild.get(sessionID) as string) : undefined;
  const descendant = descendantOf(sessionID);
  const staleDecision =
    outcome === "interrupted" && directChain
      ? staleInterruptDecision(directChain, sessionID, now)
      : "none";
  const backgroundChain = directChain ?? descendant?.chain;
  const terminal: TagTeamTerminalEvent =
    outcome === "failed" ? { kind: "failed", error: rawError(record) } : { kind: outcome };
  if (backgroundChain) {
    if (directChain) {
      if (staleDecision !== "ignore") {
        const run = ownerRun(sessionID);
        run.running = false;
        run.outcome = terminal;
        run.error = terminal.error;
        run.updatedAt = wall;
      }
    } else if (descendant) {
      descendant.node.live = false;
      descendant.node.outcome = terminal;
      descendant.node.updatedAt = wall;
    }
    if (staleDecision !== "ignore") bumpBackground(backgroundChain.id, !directChain, wall);
    backgroundChain.updatedAt = now;
  }
  const chain = directChain;
  if (chain) {
    const seq = rawSeq(record);
    if (seq) {
      if (typeof chain.lastSeq === "number" && seq.seq > chain.lastSeq + 1) chain.seqGap = true;
      chain.lastSeq = Math.max(chain.lastSeq ?? 0, seq.seq);
    }
    chain.updatedAt = now;
  }
  if (outcome === "interrupted" && chain?.staleInterrupt) {
    const stale = chain.staleInterrupt;
    const age = now - stale.at;
    const expected = age >= 0 && age <= STALE_INTERRUPT_TTL_MS;
    if (expected && chain.stopRequested !== true && !chain.steerTo) {
      stale.count -= 1;
      if (stale.count <= 0) chain.staleInterrupt = undefined;
      const active = _settlers.get(sessionID);
      if (active && active.generation === chain.generation && chain.hopIndex === stale.hopIndex) {
        _settlers.delete(sessionID);
        chain.retryInterruptedHop = true;
        active.resolve({ kind: "interrupted" });
        logger.debug(`[tawassul] tag-team retried the hop after a late interrupt for ${sessionID}`);
        return true;
      }
      logger.debug(`[tawassul] tag-team ignored an interrupt from a closed hop for ${sessionID}`);
      return true;
    }
    chain.staleInterrupt = undefined;
  }
  const settler = _settlers.get(sessionID);
  if (!settler) {
    logger.debug(`[tawassul] tag-team lifecycle event ${type} for ${sessionID} has no open hop`);
    return false;
  }
  const current = chain?.generation ?? settler.generation;
  if (settler.generation !== current) {
    logger.debug(`[tawassul] tag-team lifecycle event ${type} for a closed hop generation ${settler.generation}`);
    return false;
  }
  _settlers.delete(sessionID);
  settler.resolve(terminal);
  return true;
}

export function removeChain(chainID: string): void {
  const chain = _chains.get(chainID);
  if (!chain) return;
  _chains.delete(chainID);
  if (chain.childSessionID) {
    _byChild.delete(chain.childSessionID);
    _settlers.delete(chain.childSessionID);
    _compactions.delete(chain.childSessionID);
    _ownerRuns.delete(chain.childSessionID);
  }
  const descendants = _descendants.get(chainID);
  if (descendants) {
    for (const sessionID of descendants.keys()) _descendantChain.delete(sessionID);
    _descendants.delete(chainID);
  }
  _backgroundVersions.delete(chainID);
  syncTagTeamActivity();
}

let _bootReady = false;
const _quarantine = new Set<string>();

export function beginTagTeamBoot(): void {
  _bootReady = false;
  const path = tagTeamActivityPath();
  if (!path) return;
  try {
    const body = JSON.parse(readFileSync(path, "utf8")) as { pid?: unknown };
    if (body && typeof body === "object" && body.pid === process.pid) rmSync(path, { force: true });
  } catch (e) {
    logger.debug("[tawassul] tag-team boot marker cleanup skipped:", e);
  }
}

export function markTagTeamBootReady(): void {
  _bootReady = true;
}

export function tagTeamBootReady(): boolean {
  return _bootReady;
}

export function quarantineTagTeamChild(childSessionID: string): void {
  if (childSessionID) _quarantine.add(childSessionID);
}

export function releaseTagTeamQuarantine(childSessionID: string): void {
  _quarantine.delete(childSessionID);
}

export function isTagTeamQuarantined(childSessionID: string): boolean {
  return _quarantine.has(childSessionID);
}

export function resetTagTeamState(): void {
  _chains.clear();
  _byChild.clear();
  _settlers.clear();
  _compactions.clear();
  _descendants.clear();
  _descendantChain.clear();
  _ownerRuns.clear();
  _backgroundVersions.clear();
  _quarantine.clear();
  _bootReady = false;
  _seq = 0;
  syncTagTeamActivity();
}
