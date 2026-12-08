import { computeBudget, resolveReserve } from "../context-pack/accounting.ts";
import { fitInjectionTo } from "../injection-budget.ts";
import type {
  TagTeamChain,
  TagTeamCheckpoint,
  TagTeamCompactionPlan,
  TagTeamHop,
  TagTeamMeasurement,
} from "./types.ts";
import { TAG_TEAM_MEMORY_BYTES, TAG_TEAM_SOFT_COMPACT_FRACTION } from "./types.ts";

const MAX_TEXT = 1600;
const HOP_DIRECTIVE_MAX_BYTES = 4_096;
const HOP_DIRECTIVE_MIN_BYTES = 448;
const HOP_DIRECTIVE_WINDOW_FRACTION = 0.01;
const HOP_CHECKPOINT_CONTRACT = [
  'End your reply with one fenced json block: {"status":"done|blocked|needs-input","completed":[],"remaining":[],"filesChanged":[],"decisions":[{"title":"","detail":""}],"unverified":[]}',
  "Use done when the hop is complete, blocked when you cannot continue, and needs-input when the user must decide.",
  "Record full findings with evaluationreport before your final summary; keep this block to short decisions and read prior findings with evaluationreport(get: true, featureId) — that read is a compact index with one file per round, so open the round file you need instead of repeating them.",
].join("\n\n");

export function boundedText(text: string, max = MAX_TEXT): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 24))}\n[truncated ${text.length - max} chars]`;
}

function rawRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function textOfPart(part: unknown): string {
  const record = rawRecord(part);
  if (!record) return "";
  if (typeof record.text === "string") return record.text;
  if (typeof record.content === "string") return record.content;
  return "";
}

function contentText(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const out: string[] = [];
  for (const part of value) {
    const record = rawRecord(part);
    if (!record || record.type !== "text") continue;
    const text = textOfPart(record);
    if (text.trim()) out.push(text);
  }
  return out.join("\n");
}

export function messageText(message: unknown): string {
  const record = rawRecord(message);
  if (!record) return "";
  if (typeof record.text === "string" && record.text.trim()) return record.text;
  const info = rawRecord(record.info);
  if (info && typeof info.role === "string" && typeof record.text === "string") return record.text;
  const parts = record.parts;
  if (Array.isArray(parts)) {
    return parts
      .map((part) => textOfPart(part))
      .filter((text) => text.trim().length > 0)
      .join("\n");
  }
  const content = contentText(record.content);
  if (content.trim()) return content;
  return "";
}

export function messageRole(message: unknown): string {
  const record = rawRecord(message);
  if (!record) return "";
  if (typeof record.role === "string") return record.role;
  const info = rawRecord(record.info);
  if (info && typeof info.role === "string") return info.role;
  return typeof record.type === "string" ? record.type : "";
}

export function lastAssistantText(messages: readonly unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (messageRole(message) === "assistant") {
      const text = messageText(message).trim();
      if (text) return text;
    }
  }
  return "";
}

function stringArray(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    out.push(item);
  }
  return out;
}

function decisionArray(value: unknown): { title: string; detail: string }[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const out: { title: string; detail: string }[] = [];
  for (const item of value) {
    const record = rawRecord(item);
    if (!record || typeof record.title !== "string" || typeof record.detail !== "string") return null;
    out.push({ title: record.title, detail: record.detail });
  }
  return out;
}

export function validateCheckpoint(value: unknown): TagTeamCheckpoint | null {
  const record = rawRecord(value);
  if (!record) return null;
  const status = record.status;
  if (status !== "done" && status !== "blocked" && status !== "needs-input") return null;
  const completed = stringArray(record.completed);
  const remaining = stringArray(record.remaining);
  const filesChanged = stringArray(record.filesChanged);
  const decisions = decisionArray(record.decisions);
  const unverified = record.unverified === undefined ? undefined : stringArray(record.unverified);
  if (!completed || !remaining || !filesChanged || !decisions) return null;
  if (unverified === null) return null;
  return {
    status,
    completed,
    remaining,
    filesChanged,
    decisions,
    ...(unverified ? { unverified } : {}),
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function parseTagTeamCheckpoint(text: string): TagTeamCheckpoint | null {
  const fences: string[] = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/gi;
  for (const match of text.matchAll(fence)) fences.push(match[1] ?? "");
  for (let i = fences.length - 1; i >= 0; i -= 1) {
    const parsed = parseJson(fences[i] as string);
    const checkpoint = validateCheckpoint(parsed);
    if (checkpoint) return checkpoint;
  }
  const start = text.lastIndexOf("{");
  if (start >= 0) {
    const tail = text.slice(start);
    let depth = 0;
    for (let i = 0; i < tail.length; i += 1) {
      const ch = tail[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          const checkpoint = validateCheckpoint(parseJson(tail.slice(0, i + 1)));
          if (checkpoint) return checkpoint;
          break;
        }
      }
    }
  }
  return null;
}

export function renderPriorCheckpoint(hop: TagTeamHop | undefined): string {
  if (!hop?.checkpoint) return "No completed hop yet.";
  const cp = hop.checkpoint;
  const lines = [
    `Hop ${hop.index + 1} (${hop.agent}) checkpoint: ${cp.status}`,
    cp.completed.length > 0 ? `completed: ${cp.completed.join("; ")}` : "",
    cp.remaining.length > 0 ? `remaining: ${cp.remaining.join("; ")}` : "",
    cp.filesChanged.length > 0 ? `files: ${cp.filesChanged.join(", ")}` : "",
    cp.decisions.length > 0
      ? `decisions: ${cp.decisions.map((decision) => `${decision.title}: ${decision.detail}`).join("; ")}`
      : "",
  ];
  return boundedText(lines.filter((line) => line).join("\n"), 900);
}

export function hopDirectiveBudget(window: number): number {
  const safe = Number.isFinite(window) && window > 0 ? Math.floor(window) : 1;
  const fromWindow = Math.floor(safe * HOP_DIRECTIVE_WINDOW_FRACTION) * 4;
  return Math.max(HOP_DIRECTIVE_MIN_BYTES, Math.min(HOP_DIRECTIVE_MAX_BYTES, fromWindow));
}

export function renderChainMemory(chain: TagTeamChain, maxBytes = TAG_TEAM_MEMORY_BYTES): string {
  const entries: Array<{ score: number; line: string }> = [];
  for (const hop of chain.hops) {
    const checkpoint = hop.checkpoint;
    if (!checkpoint) continue;
    for (const decision of checkpoint.decisions) {
      entries.push({
        score: (hop.index + 1) * 100 + (entries.length % 100),
        line: `- hop ${hop.index + 1} ${decision.title}: ${decision.detail}`,
      });
    }
    for (const item of checkpoint.unverified ?? []) {
      entries.push({
        score: (hop.index + 1) * 100 + (entries.length % 100),
        line: `- hop ${hop.index + 1} unverified: ${item}`,
      });
    }
  }
  if (entries.length === 0) return "";
  entries.sort((a, b) => b.score - a.score);
  const header = `Chain ${chain.id} memory (${entries.length} entries, cap ${maxBytes} B):`;
  return fitInjectionTo(
    [header, ...entries.map((entry) => entry.line)].join("\n"),
    "hop_directive",
    maxBytes,
    "record(list: true) returns every chain record",
  ).text;
}

export function planTagTeamCompaction(
  measurement: TagTeamMeasurement,
  directiveBytes: number,
  window: number,
  fraction = TAG_TEAM_SOFT_COMPACT_FRACTION,
): TagTeamCompactionPlan {
  const safeWindow = Number.isFinite(window) && window > 0 ? Math.floor(window) : 1;
  const directiveTokens = Math.ceil(Math.max(0, directiveBytes) / 4);
  const base = computeBudget(safeWindow, 0);
  const charged = computeBudget(safeWindow, directiveBytes);
  const projectedInput = Math.max(0, measurement.projectedInput) + directiveTokens;
  const threshold = Math.floor(safeWindow * fraction);
  const expectedAfter = Math.min(projectedInput, resolveReserve(safeWindow));
  const savedTokens = Math.max(0, projectedInput - expectedAfter);
  const cacheLossTokens = Math.max(0, measurement.cacheRead) + Math.max(0, measurement.cacheWrite);
  const common = {
    window: safeWindow,
    threshold,
    room: base.room,
    projectedInput,
    expectedAfter,
    savedTokens,
    cacheLossTokens,
    overflow: charged.overflow,
  };
  if (charged.overflow) {
    return {
      ...common,
      trigger: "none",
      reason: "the hop directive and checkpoint cannot fit the compacted window; capacity is exhausted",
    };
  }
  if (projectedInput >= base.room) {
    return {
      ...common,
      trigger: "hard",
      reason: "the capacity floor is reached; compaction is mandatory before the next request",
    };
  }
  if (projectedInput >= threshold) {
    if (savedTokens > cacheLossTokens) {
      return {
        ...common,
        trigger: "soft",
        reason: "the projected saving exceeds the cache prefix that compaction invalidates",
      };
    }
    return {
      ...common,
      trigger: "none",
      reason: "the cache benefit is higher than the projected compaction saving",
    };
  }
  return {
    ...common,
    trigger: "none",
    reason: "the projected input stays below the soft threshold",
  };
}

export function renderUsageSummary(chain: TagTeamChain): string {
  const last = chain.measurements[chain.measurements.length - 1];
  const percent = last ? Math.round((last.projectedInput / Math.max(1, last.window)) * 100) : 0;
  const context = last
    ? `Context: input ${last.projectedInput} tok of ${last.window} window (${percent}%), cache read ${last.cacheRead} / write ${last.cacheWrite}, directive ${last.directiveBytes} B`
    : "Context: not measured";
  const compactions =
    chain.compactions.length === 0
      ? "Compactions: none"
      : `Compactions: ${chain.compactions
          .map((record) => `hop ${record.hopIndex + 1} ${record.trigger} at ${record.projectedInput} tok`)
          .join(", ")}`;
  return `${context}\n${compactions}`;
}

export function renderHopDirective(
  chain: TagTeamChain,
  hop: TagTeamHop,
  prior: TagTeamHop | undefined,
  budgetBytes = HOP_DIRECTIVE_MAX_BYTES,
): string {
  const memory = renderChainMemory(chain);
  const contractBytes = Buffer.byteLength(HOP_CHECKPOINT_CONTRACT, "utf8");
  const bodyBudget = Math.max(0, budgetBytes - contractBytes - 2);
  if (bodyBudget < 1) return HOP_CHECKPOINT_CONTRACT;
  const taskBudget = Math.max(64, Math.floor(bodyBudget / 2));
  const task = fitInjectionTo(
    `Task: ${chain.task}`,
    "hop_directive",
    taskBudget,
    "shorten the task or raise the model window",
  ).text;
  const text = [
    `Tag-Team hop ${hop.index + 1} of ${chain.hops.length}. Act as ${hop.agent}.`,
    task,
    renderPriorCheckpoint(prior),
    memory,
    "Work in this session and keep the work moving. Do not replay the transcript.",
  ]
    .filter((line) => line)
    .join("\n\n");
  const body = fitInjectionTo(
    text,
    "hop_directive",
    bodyBudget,
    "shorten the task or raise the model window",
  ).text;
  return `${body}\n\n${HOP_CHECKPOINT_CONTRACT}`;
}

export function renderChainSummary(chain: TagTeamChain): string {
  const lines = [`Tag-Team chain ${chain.id}: ${chain.task}`, `Requested: ${chain.request}`];
  for (const hop of chain.hops) {
    const cp = hop.checkpoint;
    const state = cp ? cp.status : hop.state;
    const files = cp && cp.filesChanged.length > 0 ? ` files=${cp.filesChanged.join(",")}` : "";
    const remaining = cp && cp.remaining.length > 0 ? ` remaining=${cp.remaining.join(";")}` : "";
    lines.push(`Hop ${hop.index + 1} ${hop.agent} (${hop.model.providerID}/${hop.model.modelID}) ${state}${files}${remaining}`);
  }
  return boundedText(lines.join("\n"), 2600);
}

export function renderFinalReport(chain: TagTeamChain): string {
  const executed = chain.hops
    .map((hop) => `${hop.agent}${hop.state === "skipped" ? " (skipped)" : ""}`)
    .join(" -> ");
  const replaced = chain.hops
    .filter((hop) => hop.replacedFrom)
    .map((hop) => `${hop.index + 1}:${hop.replacedFrom}->${hop.agent}`);
  return boundedText(
    [
      `Tag-Team ${chain.id} ${chain.state}.`,
      `Executed plan: ${boundedText(executed || "none", 400)}`,
      `Child session: ${chain.childSessionID}`,
      boundedText(renderUsageSummary(chain), 400),
      replaced.length > 0
        ? `Runtime replacements: ${boundedText(replaced.join(", "), 300)}`
        : "Runtime replacements: none",
      `User request: ${boundedText(chain.request, 500)}`,
    ].join("\n"),
    1800,
  );
}

export function renderStatus(chain: TagTeamChain): string {
  const lines = [
    `${chain.id} ${chain.state} hop ${Math.min(chain.hopIndex + 1, chain.hops.length)}/${chain.hops.length} child=${chain.childSessionID}`,
    `Task: ${boundedText(chain.task, 240)}`,
  ];
  for (const hop of chain.hops) {
    lines.push(
      `  ${hop.index + 1}. ${hop.agent} (${hop.model.providerID}/${hop.model.modelID}) ${hop.state}${hop.error ? ` — ${boundedText(hop.error, 160)}` : ""}`,
    );
  }
  return boundedText(lines.join("\n"), 1600);
}
