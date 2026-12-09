import type { Dirent } from "node:fs";
import { chmod, mkdir, readdir, rm, stat, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { atomicWriteFileFast } from "../infra/disk-utils.ts";
import { scanToolOutput } from "../hooks/guards/threat_patterns.ts";
import type {
  EvaluationIssue,
  TawassulEvaluationReport,
} from "../context/evaluation-report.ts";

export type EvalReportFeature = { id: string; name: string };

export type EvalReportPaths = {
  reportsRoot: string;
  featureDir: string;
  indexFile: string;
  fullFile: string;
  roundFile: (round: number) => string;
};

export type EvalReportWriteResult = {
  failures: string[];
  roundFiles: Map<number, string>;
  indexWritten: boolean;
};

export type EvalReportSource =
  | readonly TawassulEvaluationReport[]
  | (() => readonly TawassulEvaluationReport[]);

const EVAL_REPORT_TTL_MS = 24 * 60 * 60 * 1000;

const writeChains = new Map<string, Promise<unknown>>();

function serializeReportWrite<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = writeChains.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  writeChains.set(key, run);
  return run.finally(() => {
    if (writeChains.get(key) === run) writeChains.delete(key);
  });
}

export function sanitizeReportTextForConsumption(text: string): string {
  if (!text) return text;
  const threats = scanToolOutput(text);
  if (threats.length === 0) return text;
  let softened = text;
  const flags: string[] = [];
  for (const threat of threats) {
    if (!threat.match || threat.match.length === 0) continue;
    const marker = `[softened:${threat.pattern}]`;
    softened = softened.split(threat.match).join(marker);
    flags.push(`${threat.pattern}(${threat.severity})`);
  }
  const body = softened.trim();
  return `${body.length > 0 ? body : "[content hidden]"}\n\n⚠️ Security alert: the text contained threat patterns and was softened: ${flags.join(", ")}`;
}

function isWithin(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function evalReportFeatureDirName(featureId: string): string {
  const trimmed = featureId.trim();
  const safe = trimmed
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  const digest = createHash("sha256").update(trimmed).digest("hex").slice(0, 8);
  return `${safe || "feature"}-${digest}`;
}

export function resolveEvalReportPaths(workspace: string, featureId: string): EvalReportPaths {
  const root = resolve(workspace);
  if (dirname(root) === root) {
    throw new Error("the filesystem root cannot hold evaluation report files");
  }
  const reportsRoot = resolve(root, ".opencode", "eval-reports");
  if (!isWithin(root, reportsRoot)) {
    throw new Error("the evaluation report directory must stay inside the project");
  }
  const featureDir = resolve(reportsRoot, evalReportFeatureDirName(featureId));
  if (!isWithin(reportsRoot, featureDir)) {
    throw new Error("the feature report directory must stay inside the evaluation root");
  }
  return {
    reportsRoot,
    featureDir,
    indexFile: join(featureDir, "index.md"),
    fullFile: join(featureDir, "full.md"),
    roundFile: (round: number) => join(featureDir, `round-${round}.md`),
  };
}

function inlineText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function boundedLine(value: string, max: number): string {
  const line = inlineText(value);
  if (line.length <= max) return line;
  let keep = Math.max(0, max - 24);
  let suffix = "";
  for (let pass = 0; pass < 4; pass += 1) {
    suffix = ` [truncated ${line.length - keep} chars]`;
    const next = Math.max(0, max - suffix.length);
    if (next === keep) break;
    keep = next;
  }
  if (suffix.length > max) return line.slice(0, max);
  return `${line.slice(0, keep)}${suffix}`;
}

function severityCounts(issues: readonly EvaluationIssue[]): Record<string, number> {
  const counts: Record<string, number> = { critical: 0, major: 0, minor: 0, info: 0 };
  for (const issue of issues) counts[issue.severity] = (counts[issue.severity] ?? 0) + 1;
  return counts;
}

export function severityLine(issues: readonly EvaluationIssue[]): string {
  const counts = severityCounts(issues);
  return `critical ${counts.critical} · major ${counts.major} · minor ${counts.minor} · info ${counts.info}`;
}

function issueLine(issue: EvaluationIssue): string {
  const location = issue.file ? ` [${issue.file}${issue.line ? `:${issue.line}` : ""}]` : "";
  const related = issue.relatedRecordIds?.length ? ` {records: ${issue.relatedRecordIds.join(", ")}}` : "";
  return `- **${issue.severity}** (${issue.category}): ${inlineText(issue.description)} → ${inlineText(issue.recommendation)}${location}${related} (${issue.id}, ${issue.status})`;
}

export function renderEvaluationIndex(
  feature: EvalReportFeature,
  reports: readonly TawassulEvaluationReport[],
  paths?: EvalReportPaths | null,
): string {
  const allIssues = reports.flatMap((report) => report.issues ?? []);
  const lines = [
    `# Evaluation index — ${inlineText(feature.name)}`,
    "",
    `Feature: ${inlineText(feature.name)} (${feature.id})`,
    `Index: ${paths ? paths.indexFile : "unavailable"}`,
    `Full history: ${paths ? paths.fullFile : "unavailable"}`,
    `Rounds: ${reports.length}`,
    `Issues: ${allIssues.length} (${severityLine(allIssues)})`,
    "",
    "Read a round: open the file listed under Rounds.",
    "Full history: open the full history file.",
    "",
    "## Rounds",
  ];
  for (const report of reports) {
    lines.push(
      `- Round ${report.round} — ${report.metadata?.agent ?? "?"} · ${report.metadata?.timestamp ?? ""} · ${report.issues?.length ?? 0} issue(s) (${severityLine(report.issues ?? [])})`,
      `  File: ${paths ? paths.roundFile(report.round) : "unavailable"}`,
    );
    if (report.summary) lines.push(`  Summary: ${boundedLine(report.summary, 200)}`);
  }
  return lines.join("\n");
}

export function renderEvaluationFullHistory(reports: readonly TawassulEvaluationReport[]): string {
  return reports
    .map((report) =>
      [
        `**Round ${report.round}** — ${report.metadata?.agent ?? "?"} · ${report.metadata?.timestamp ?? ""}`,
        report.summary ? `_${report.summary}_` : "",
        ...(report.issues ?? []).map(
          (issue) =>
            `- **${issue.severity}** (${issue.category}): ${issue.description} → ${issue.recommendation}${issue.file ? ` [${issue.file}${issue.line ? `:${issue.line}` : ""}]` : ""}`,
        ),
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n---\n\n");
}

export function renderEvaluationRound(
  feature: EvalReportFeature,
  report: TawassulEvaluationReport,
): string {
  const lines = [
    `# Evaluation round ${report.round} — ${inlineText(feature.name)}`,
    "",
    `Feature: ${inlineText(feature.name)} (${feature.id})`,
    `Report: ${report.reportId}`,
    `Agent: ${report.metadata?.agent ?? "?"}`,
    `Session: ${report.metadata?.sessionId ?? "?"}`,
    `Recorded: ${report.metadata?.timestamp ?? ""}`,
    `Summary: ${report.summary ? inlineText(report.summary) : "(none)"}`,
    "",
    "## Issues",
    ...(report.issues?.length
      ? report.issues.map(issueLine)
      : ["No issues recorded in this round."]),
  ];
  if (report.recommendations?.length) {
    lines.push("", "## Recommendations", ...report.recommendations.map((item) => `- ${inlineText(item)}`));
  }
  if (report.uncoveredAreas?.length) {
    lines.push("", "## Uncovered areas", ...report.uncoveredAreas.map((item) => `- ${inlineText(item)}`));
  }
  const coverage = Object.entries(report.coverageMap ?? {});
  if (coverage.length) {
    lines.push(
      "",
      "## Coverage map",
      ...coverage.map(([area, files]) => `- ${inlineText(area)}: ${files.map((file) => inlineText(file)).join(", ")}`),
    );
  }
  return lines.join("\n");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function newestFileMtime(dir: string): Promise<number> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let newest = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    try {
      const info = await stat(join(dir, entry.name));
      if (info.mtimeMs > newest) newest = info.mtimeMs;
    } catch {
      continue;
    }
  }
  if (newest > 0) return newest;
  try {
    return (await stat(dir)).mtimeMs;
  } catch {
    return 0;
  }
}

async function pruneStaleFeatureDirs(root: string, keepDir: string, now: number): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  const cutoff = now - EVAL_REPORT_TTL_MS;
  const keep = resolve(keepDir);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const target = resolve(dir);
    if (target === keep || writeChains.has(target)) continue;
    const newest = await newestFileMtime(dir);
    if (newest === 0 || newest >= cutoff) continue;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function pruneEvaluationReportFiles(paths: EvalReportPaths, now: number = Date.now()): Promise<void> {
  await pruneStaleFeatureDirs(paths.reportsRoot, paths.featureDir, now);
}

export async function writeEvaluationReportFiles(
  paths: EvalReportPaths,
  feature: EvalReportFeature,
  reports: EvalReportSource,
): Promise<EvalReportWriteResult> {
  return serializeReportWrite(paths.featureDir, async () => {
    const failures: string[] = [];
    const roundFiles = new Map<number, string>();
    let indexWritten = false;
    let current: readonly TawassulEvaluationReport[];
    try {
      current = [...(typeof reports === "function" ? reports() : reports)];
    } catch (error) {
      failures.push(errorText(error));
      return { failures, roundFiles, indexWritten };
    }
    try {
      await mkdir(paths.featureDir, { recursive: true, mode: 0o700 });
      await chmod(paths.featureDir, 0o700).catch(() => undefined);
    } catch (error) {
      failures.push(errorText(error));
      return { failures, roundFiles, indexWritten };
    }
    const keepNames = new Set<string>();
    for (const report of current) {
      const file = paths.roundFile(report.round);
      keepNames.add(basename(file));
      try {
        await atomicWriteFileFast(file, sanitizeReportTextForConsumption(renderEvaluationRound(feature, report)));
        roundFiles.set(report.round, file);
      } catch (error) {
        failures.push(`${file}: ${errorText(error)}`);
      }
    }
    try {
      await atomicWriteFileFast(
        paths.fullFile,
        sanitizeReportTextForConsumption(renderEvaluationFullHistory(current)),
      );
    } catch (error) {
      failures.push(`${paths.fullFile}: ${errorText(error)}`);
    }
    try {
      await atomicWriteFileFast(
        paths.indexFile,
        sanitizeReportTextForConsumption(renderEvaluationIndex(feature, current, paths)),
      );
      indexWritten = true;
    } catch (error) {
      failures.push(`${paths.indexFile}: ${errorText(error)}`);
    }
    try {
      const entries = await readdir(paths.featureDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !/^round-\d+\.md$/.test(entry.name) || keepNames.has(entry.name)) continue;
        await unlink(join(paths.featureDir, entry.name)).catch(() => undefined);
      }
    } catch (error) {
      failures.push(`${paths.featureDir}: ${errorText(error)}`);
    }
    await pruneStaleFeatureDirs(paths.reportsRoot, paths.featureDir, Date.now());
    return { failures, roundFiles, indexWritten };
  });
}
