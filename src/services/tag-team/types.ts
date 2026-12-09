import type { Checkpoint } from "../../context/types.ts";

export type TagTeamModel = { providerID: string; modelID: string };

export type TagTeamCheckpointStatus = "done" | "blocked" | "needs-input";

export type TagTeamCheckpoint = Checkpoint & { status: TagTeamCheckpointStatus };

export type TagTeamHopState = "pending" | "running" | "done" | "failed" | "skipped";

export type TagTeamAlternative = { agent: string; model: TagTeamModel };

export type TagTeamHop = {
  index: number;
  requested: string;
  role: string;
  agent: string;
  model: TagTeamModel;
  alternatives: TagTeamAlternative[];
  state: TagTeamHopState;
  generation: number;
  replacedFrom?: string;
  checkpoint?: TagTeamCheckpoint;
  fallback?: string;
  error?: string;
  startedAt?: number;
  endedAt?: number;
};

export type TagTeamChainState = "running" | "awaiting-decision" | "completed" | "stopped" | "failed";

export type TagTeamMeasurement = {
  hopIndex: number;
  window: number;
  projectedInput: number;
  directiveBytes: number;
  cacheRead: number;
  cacheWrite: number;
};

export type TagTeamCompactionTrigger = "soft" | "hard";

export type TagTeamCompactionRecord = {
  hopIndex: number;
  trigger: TagTeamCompactionTrigger;
  projectedInput: number;
  window: number;
  savedTokens: number;
  cacheLossTokens: number;
};

export type TagTeamCompactionPlan = {
  trigger: "none" | TagTeamCompactionTrigger;
  window: number;
  threshold: number;
  room: number;
  projectedInput: number;
  expectedAfter: number;
  savedTokens: number;
  cacheLossTokens: number;
  overflow: boolean;
  reason: string;
};

export type TagTeamChain = {
  id: string;
  parentSessionID: string;
  childSessionID: string;
  request: string;
  task: string;
  messageID: string | null;
  hops: TagTeamHop[];
  state: TagTeamChainState;
  running: boolean;
  hopIndex: number;
  generation: number;
  noticeSent: boolean;
  replacements: number;
  stopRequested?: boolean;
  steerTo?: { agent: string; model: TagTeamModel } | null;
  staleInterrupt?: { count: number; at: number; hopIndex: number };
  retryInterruptedHop?: boolean;
  lastSeq?: number;
  seqGap?: boolean;
  baseline?: { input: number; cacheRead: number; cacheWrite: number };
  measurements: TagTeamMeasurement[];
  compactions: TagTeamCompactionRecord[];
  hooks?: TagTeamHooks;
  backgroundQuietVersion?: number;
  backgroundQuietAt?: number;
  backgroundTimedOut?: boolean;
  backgroundTimedOutVersion?: number;
  createdAt: number;
  updatedAt: number;
};

export type PlannedHop = {
  requested: string;
  role: string;
  agent: string;
  model: TagTeamModel;
  alternatives: TagTeamAlternative[];
};

export type TagTeamLifecycleOutcome = "succeeded" | "failed" | "interrupted";

export type TagTeamTerminalEvent = {
  kind: TagTeamLifecycleOutcome | "indeterminate";
  error?: unknown;
};

export type TagTeamRecordEvent = {
  type: "decision" | "fix" | "incident" | "note";
  title: string;
  detail: string;
  agent: string;
  severity?: "critical" | "severe" | "moderate" | "minor";
};

export type TagTeamTimelineEvent = {
  type: "task_started" | "task_completed" | "task_failed" | "checkpoint";
  summary: string;
  agent?: string;
  durationMs?: number;
  success?: boolean;
  metadata?: Record<string, unknown>;
};

export type TagTeamHooks = {
  notice?: (parentSessionID: string, text: string) => Promise<void>;
  record: (event: TagTeamRecordEvent) => void;
  timeline: (event: TagTeamTimelineEvent) => void;
};

export const TAG_TEAM_MAX_HOPS = 12;
export const TAG_TEAM_MAX_RUNNING = 4;
export const TAG_TEAM_MAX_CHAINS = 8;
export const TAG_TEAM_SETTLE_TIMEOUT_MS = 30_000;
export const TAG_TEAM_AUTH_MAX_AGE_MS = 24 * 60 * 60_000;
export const TAG_TEAM_BACKGROUND_POLL_MS = 1_000;
export const TAG_TEAM_BACKGROUND_GRACE_MS = 1_500;
export const TAG_TEAM_BACKGROUND_TIMEOUT_MS = 10 * 60_000;
export const TAG_TEAM_BACKGROUND_FAILURE_GRACE_MS = 5_000;
export const TAG_TEAM_METADATA_KEY = "tawassulChain";
export const TAG_TEAM_MEMORY_BYTES = 4_096;
export const TAG_TEAM_SOFT_COMPACT_FRACTION = 0.7;
