import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_AGENTS } from "../src/core/agent-data.ts";
import type { AgentTemplate } from "../src/core/agent-data.ts";
import { buildSynthAgentTemplate, generateAgentMd } from "../src/core/render-agent.ts";
import { registerDynamicRoles } from "../src/utils/agent.ts";

type Mode = "classify" | "dry-run" | "apply";

type EntryStatus =
  | "pristine"
  | "non-pristine"
  | "missing"
  | "excluded"
  | "current"
  | "replace"
  | "review"
  | "blocked"
  | "written";

type ReportEntry = {
  kind: "base" | "variant" | "special";
  name: string;
  base?: string;
  path: string | null;
  exists: boolean;
  bytes: number;
  lines: number;
  sha256: string | null;
  expectedSha256: string | null;
  status: EntryStatus;
  reason?: string;
};

type ReportSummary = Record<EntryStatus, number>;

type SyncReport = {
  tool: string;
  version: number;
  mode: Mode;
  generatedAt: string;
  repo: string;
  agentsDir: string;
  source: { agentDataSha256: string; renderAgentSha256: string };
  baseline?: string;
  entries: ReportEntry[];
  summary: ReportSummary;
};

type CustomVariant = { name: string; base: string };

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = (() => {
  const value = valueAfter("--root");
  return value ? resolve(value) : REPO;
})();
const AGENTS_DIR = join(ROOT, ".opencode", "agents");
const REPORT_DIR = join(ROOT, ".opencode");
const BACKUP_ROOT = join(ROOT, ".opencode", "sync-backups");

const CUSTOM_VARIANTS: CustomVariant[] = [
  { name: "analyst-hy4-flash-free", base: "analyst" },
  { name: "analyst-nemotron-3.5-super-vl-free", base: "analyst" },
  { name: "analyst-stepfun-ai-step-5-preview", base: "analyst" },
  { name: "analyst-thinkingmachines-inkling-2-small", base: "analyst" },
];

const FORCED_VARIANTS = new Set(["analyst-nemotron-3.5-super-vl-free"]);

registerDynamicRoles(CUSTOM_VARIANTS.map((variant) => variant.name));

const SPECIAL_EXCLUSIONS = [
  {
    name: "analyst-deepseek",
    reason: "no .md by design: the suffix is not generated and the read fallback covers it",
  },
];

const MODE: Mode = process.argv.includes("--apply")
  ? "apply"
  : process.argv.includes("--dry-run")
    ? "dry-run"
    : "classify";
const BASELINE_ARG = valueAfter("--baseline");
const APPROVE_FORCED = process.argv.includes("--approve-forced");
const EXPECTED = new Map<string, string>();
let baselineSource: string | undefined;

function valueAfter(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) return undefined;
  return value;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf-8").digest("hex");
}

function lineCount(text: string): number {
  return (text.match(/\n/g) ?? []).length;
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function frontmatterBlock(text: string): string | null {
  if (!text.startsWith("---\n")) return null;
  const end = text.indexOf("\n---\n", 4);
  if (end === -1) return null;
  return text.slice(0, end + 5);
}

function readModel(text: string): string | null {
  const block = frontmatterBlock(text);
  if (!block) return null;
  const quoted = block.match(/^model:\s*"([^"]+)"\s*$/m);
  if (quoted) return quoted[1] ?? null;
  const single = block.match(/^model:\s*'([^']+)'\s*$/m);
  if (single) return single[1] ?? null;
  const bare = block.match(/^model:\s*(\S+)\s*$/m);
  return bare ? (bare[1] ?? null) : null;
}

function baseTemplate(name: string): AgentTemplate | undefined {
  return ALL_AGENTS.find((agent) => agent.name === name);
}

function expectedVariant(variant: CustomVariant, current: string | null, instructions?: string): string | null {
  const base = baseTemplate(variant.base);
  if (!base || current === null) return null;
  const model = readModel(current);
  if (!model) return null;
  return generateAgentMd(
    buildSynthAgentTemplate({
      name: variant.name,
      tag: variant.name,
      role: base.role,
      responsibilities: base.responsibilities,
      capability: base.capability,
      description: base.description,
      permissions: base.permissions,
      instructions,
    }),
    model,
  );
}

function makeEntry(
  kind: "base" | "variant",
  name: string,
  path: string,
  base: string | undefined,
  current: string | null,
  expected: string | null,
): ReportEntry {
  const exists = current !== null;
  const expectedSha = expected === null ? null : sha256(expected);
  const sha = exists ? sha256(current) : null;
  let status: EntryStatus;
  if (!exists) status = "missing";
  else if (expected === null) status = "non-pristine";
  else status = sha === expectedSha ? "pristine" : "non-pristine";
  const entry: ReportEntry = {
    kind,
    name,
    path: relative(ROOT, path).split("\\").join("/"),
    exists,
    bytes: current === null ? 0 : Buffer.byteLength(current, "utf-8"),
    lines: current === null ? 0 : lineCount(current),
    sha256: sha,
    expectedSha256: expectedSha,
    status,
  };
  if (base) entry.base = base;
  if (expected === null && exists) entry.reason = "expected content cannot be computed (missing base or model)";
  return entry;
}

function specialEntry(name: string, reason: string): ReportEntry {
  return {
    kind: "special",
    name,
    path: null,
    exists: false,
    bytes: 0,
    lines: 0,
    sha256: null,
    expectedSha256: null,
    status: "excluded",
    reason,
  };
}

function summaryOf(entries: ReportEntry[]): ReportSummary {
  const summary: ReportSummary = {
    pristine: 0,
    "non-pristine": 0,
    missing: 0,
    excluded: 0,
    current: 0,
    replace: 0,
    review: 0,
    blocked: 0,
    written: 0,
  };
  for (const entry of entries) summary[entry.status] += 1;
  return summary;
}

function sourceHashes(): { agentDataSha256: string; renderAgentSha256: string } {
  return {
    agentDataSha256: sha256(readFileSync(join(REPO, "src", "core", "agent-data.ts"), "utf-8")),
    renderAgentSha256: sha256(readFileSync(join(REPO, "src", "core", "render-agent.ts"), "utf-8")),
  };
}

function writeReport(report: SyncReport): string {
  mkdirSync(REPORT_DIR, { recursive: true });
  const path = join(REPORT_DIR, `sync-report-${timestamp()}.json`);
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, "utf-8");
  return path;
}

function readJson(path: string): SyncReport {
  return JSON.parse(readFileSync(path, "utf-8")) as SyncReport;
}

function newestBaseline(explicit: string | undefined): { path: string; report: SyncReport } {
  if (explicit) {
    const path = resolve(explicit);
    return { path, report: readJson(path) };
  }
  if (!existsSync(REPORT_DIR)) {
    throw new Error("no .opencode directory: run the classify mode first");
  }
  const candidates = readdirSync(REPORT_DIR)
    .filter((name) => name.startsWith("sync-report-") && name.endsWith(".json"))
    .sort();
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const path = join(REPORT_DIR, candidates[i]!);
    const report = readJson(path);
    if (report.mode === "classify") return { path, report };
  }
  throw new Error("no classify report found: run the classify mode first");
}

function baselineByName(report: SyncReport): Map<string, ReportEntry> {
  return new Map(
    report.entries.map((entry) => {
      if (entry.status === "written" && entry.expectedSha256 !== null) {
        return [entry.name, { ...entry, status: "pristine" as const, sha256: entry.expectedSha256 }];
      }
      if (entry.status === "current" && entry.sha256 !== null) {
        return [entry.name, { ...entry, status: "pristine" as const }];
      }
      return [entry.name, entry];
    }),
  );
}

function classify(): ReportEntry[] {
  const entries: ReportEntry[] = [];
  for (const agent of ALL_AGENTS) {
    const path = join(AGENTS_DIR, `${agent.name}.md`);
    const current = existsSync(path) ? readFileSync(path, "utf-8") : null;
    const expected = generateAgentMd(agent);
    if (current !== null) EXPECTED.set(agent.name, expected);
    entries.push(makeEntry("base", agent.name, path, undefined, current, expected));
  }
  for (const variant of CUSTOM_VARIANTS) {
    const path = join(AGENTS_DIR, `${variant.name}.md`);
    const current = existsSync(path) ? readFileSync(path, "utf-8") : null;
    const expected = expectedVariant(variant, current);
    if (current !== null && expected !== null) EXPECTED.set(variant.name, expected);
    entries.push(makeEntry("variant", variant.name, path, variant.base, current, expected));
  }
  for (const special of SPECIAL_EXCLUSIONS) entries.push(specialEntry(special.name, special.reason));
  return entries;
}

function planForBase(agent: AgentTemplate, baseline: Map<string, ReportEntry>): ReportEntry {
  const path = join(AGENTS_DIR, `${agent.name}.md`);
  const current = existsSync(path) ? readFileSync(path, "utf-8") : null;
  const expected = generateAgentMd(agent);
  const entry = makeEntry("base", agent.name, path, undefined, current, expected);
  if (!entry.exists) {
    entry.status = "missing";
    entry.reason = "file is missing";
    return entry;
  }
  EXPECTED.set(agent.name, expected);
  if (entry.sha256 === entry.expectedSha256) {
    entry.status = "current";
    return entry;
  }
  const snapshot = baseline.get(agent.name);
  if (snapshot !== undefined && snapshot.status === "pristine" && snapshot.sha256 === entry.sha256) {
    entry.status = "replace";
    return entry;
  }
  entry.status = "review";
  entry.reason =
    snapshot === undefined
      ? "no baseline entry; explicit user decision required before replacement"
      : "file is non-pristine or changed since the baseline; explicit user decision required";
  return entry;
}

function planForVariant(variant: CustomVariant, baseline: Map<string, ReportEntry>): ReportEntry {
  const path = join(AGENTS_DIR, `${variant.name}.md`);
  const current = existsSync(path) ? readFileSync(path, "utf-8") : null;
  const base = baseTemplate(variant.base);
  const expected = base && current !== null ? expectedVariant(variant, current, base.instructions) : null;
  const entry = makeEntry("variant", variant.name, path, variant.base, current, expected);
  if (!entry.exists) {
    entry.status = "missing";
    entry.reason = "file is missing";
    return entry;
  }
  if (expected === null) {
    entry.status = "blocked";
    entry.reason = "expected content cannot be computed (missing base or model)";
    return entry;
  }
  EXPECTED.set(variant.name, expected);
  if (entry.sha256 === entry.expectedSha256) {
    entry.status = "current";
    return entry;
  }
  const snapshot = baseline.get(variant.name);
  if (snapshot !== undefined && snapshot.status === "pristine" && snapshot.sha256 === entry.sha256) {
    entry.status = "replace";
    return entry;
  }
  if (FORCED_VARIANTS.has(variant.name)) {
    const generatedFrontmatter = frontmatterBlock(expected);
    const currentFrontmatter = frontmatterBlock(current!);
    if (generatedFrontmatter !== null && currentFrontmatter !== null && generatedFrontmatter === currentFrontmatter) {
      entry.status = "replace";
      return entry;
    }
    if (APPROVE_FORCED) {
      entry.status = "replace";
      entry.reason = "explicitly approved stale-base regeneration; the current file is backed up outside agents/";
      return entry;
    }
    entry.status = "blocked";
    entry.reason = "forced regeneration would change the frontmatter; explicit user decision required";
    return entry;
  }
  entry.status = "review";
  entry.reason =
    snapshot === undefined
      ? "no baseline entry; explicit user decision required before replacement"
      : "file is non-pristine or changed since the baseline; explicit user decision required";
  return entry;
}

function plan(): ReportEntry[] {
  const { path: baselinePath, report: baselineReport } = newestBaseline(BASELINE_ARG);
  baselineSource = baselinePath;
  const baseline = baselineByName(baselineReport);
  const entries: ReportEntry[] = [];
  for (const agent of ALL_AGENTS) entries.push(planForBase(agent, baseline));
  for (const variant of CUSTOM_VARIANTS) entries.push(planForVariant(variant, baseline));
  for (const special of SPECIAL_EXCLUSIONS) entries.push(specialEntry(special.name, special.reason));
  return entries;
}

function applyPlan(entries: ReportEntry[]): void {
  const dir = join(BACKUP_ROOT, timestamp());
  for (const entry of entries) {
    if (entry.status !== "replace" || entry.path === null) continue;
    const expected = EXPECTED.get(entry.name);
    if (expected === undefined) {
      entry.status = "blocked";
      entry.reason = "expected content is unavailable at write time";
      continue;
    }
    const path = resolve(ROOT, entry.path);
    const current = readFileSync(path, "utf-8");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${entry.name}.md`), current, "utf-8");
    writeFileSync(path, expected, "utf-8");
    entry.status = "written";
  }
}

function emit(entries: ReportEntry[]): void {
  const report: SyncReport = {
    tool: "sync-generated-agents",
    version: 1,
    mode: MODE,
    generatedAt: new Date().toISOString(),
    repo: ROOT,
    agentsDir: relative(ROOT, AGENTS_DIR).split("\\").join("/"),
    source: sourceHashes(),
    baseline: baselineSource === undefined ? undefined : relative(ROOT, baselineSource).split("\\").join("/"),
    entries,
    summary: summaryOf(entries),
  };
  const path = writeReport(report);
  for (const entry of entries) {
    console.log(`${entry.status}\t${entry.name}\t${entry.path ?? "-"}${entry.reason ? `\t${entry.reason}` : ""}`);
  }
  console.log(`report: ${path}`);
  const summary = report.summary;
  console.log(
    `summary: pristine=${summary.pristine} non-pristine=${summary["non-pristine"]} missing=${summary.missing} current=${summary.current} replace=${summary.replace} review=${summary.review} blocked=${summary.blocked} written=${summary.written} excluded=${summary.excluded}`,
  );
}

if (MODE === "classify") {
  emit(classify());
} else {
  const entries = plan();
  if (MODE === "apply") applyPlan(entries);
  emit(entries);
}
