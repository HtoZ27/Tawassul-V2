import { mkdirSync, rmSync, writeFileSync } from "node:fs";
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

const _chains = new Map<string, TagTeamChain>();
const _byChild = new Map<string, string>();
const _settlers = new Map<string, Settler>();
const _compactions = new Map<string, CompactionWaiter>();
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

export function noteTagTeamLifecycleEvent(event: unknown, now = Date.now()): boolean {
  const record = rawRecord(event);
  if (!record) return false;
  const type = typeof record.type === "string" ? record.type : typeof record.event === "string" ? record.event : "";
  const sessionID = rawSessionID(record);
  if (!sessionID) return false;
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
  const chain = _byChild.get(sessionID) ? _chains.get(_byChild.get(sessionID) as string) : undefined;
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
  settler.resolve(
    outcome === "failed"
      ? { kind: "failed", error: rawError(record) }
      : outcome === "interrupted"
        ? { kind: "interrupted" }
        : { kind: "succeeded" },
  );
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
  }
  syncTagTeamActivity();
}

let _bootReady = false;
const _quarantine = new Set<string>();

export function beginTagTeamBoot(): void {
  _bootReady = false;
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
  _quarantine.clear();
  _bootReady = false;
  _seq = 0;
  syncTagTeamActivity();
}
