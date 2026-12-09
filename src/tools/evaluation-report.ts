import { tool } from "../tool.ts";
import type { ToolContext } from "../tool.ts";
import type { TawassulContext } from "../context.ts";
import { t } from "../translations.ts";
import { randomUUID } from "node:crypto";
import type { IssueSeverity, IssueCategory } from "../context/evaluation-report.ts";
import { mergeEvaluationReports, deduplicateIssues, findCoverageGaps } from "../services/evaluation-utils.ts";
import {
  pruneEvaluationReportFiles,
  renderEvaluationIndex,
  resolveEvalReportPaths,
  sanitizeReportTextForConsumption,
  severityLine,
  writeEvaluationReportFiles,
  type EvalReportPaths,
} from "../services/evaluation-report-files.ts";

const SEVERITIES: IssueSeverity[] = ["critical", "major", "minor", "info"];
const CATEGORIES: IssueCategory[] = [
  "security",
  "correctness",
  "performance",
  "usability",
  "maintainability",
  "completeness",
];

function workspaceFor(cctx: ToolContext, ctx: TawassulContext): string | undefined {
  return cctx.worktree?.trim() || cctx.directory?.trim() || ctx.projectRoot?.trim() || undefined;
}

function reportPathsFor(cctx: ToolContext, ctx: TawassulContext, featureId: string): EvalReportPaths | null {
  const workspace = workspaceFor(cctx, ctx);
  if (!workspace) return null;
  try {
    return resolveEvalReportPaths(workspace, featureId);
  } catch {
    return null;
  }
}

export function buildEvaluationReportTool(ctx: TawassulContext) {
  return tool({
    description: [
      "Evaluation Report — structured evaluation of a feature.",
      "",
      "WRITE — Required: featureId, at least one issue with description and recommendation. The write returns a receipt plus project-local index and round files.",
      "READ — evaluationreport(get: true, featureId) returns a compact index; open the round file you need.",
      "",
      "Each issue requires: severity critical|major|minor|info; category security|correctness|performance|usability|maintainability|completeness; description (the problem); recommendation (the fix).",
      "Optional per issue: file, line, relatedRecordIds (array of record/handoff IDs).",
      "Top-level optional: recommendations (general), uncoveredAreas, coverageMap, summary.",
      "You MUST report ALL issues you find — not just the biggest ones.",
    ].join("\n"),
    args: {
      featureId: tool.schema.string().describe("Feature ID"),
      get: tool.schema.boolean().optional().describe("Read stored evaluations"),
      issues: tool.schema
        .array(
          tool.schema.object({
            severity: tool.schema.enum(SEVERITIES).describe("Severity"),
            category: tool.schema.enum(CATEGORIES).describe("Category"),
            file: tool.schema.string().optional().describe("File path"),
            line: tool.schema.number().optional().describe("Line number"),
            dedupKey: tool.schema.string().describe("Dedup key"),
            description: tool.schema.string().describe("Problem"),
            recommendation: tool.schema.string().describe("Fix"),
            relatedRecordIds: tool.schema
              .array(tool.schema.string())
              .optional()
              .describe("Related record/handoff IDs"),
          }),
        )
        .optional()
        .describe("Issues (required on write)"),
      recommendations: tool.schema.array(tool.schema.string()).optional().describe("General recommendations"),
      uncoveredAreas: tool.schema.array(tool.schema.string()).optional().describe("Areas not yet evaluated"),
      summary: tool.schema.string().optional().describe("Evaluation summary"),
      coverageMap: tool.schema
        .record(tool.schema.string(), tool.schema.array(tool.schema.string()))
        .optional()
        .describe("Area to files map"),
    },
    async execute(args, cctx: ToolContext) {
      const tracker = ctx.evaluationTracker;
      const featureIndex = ctx.featureIndex;

      let feature = featureIndex.getById(args.featureId);
      let fallbackUsed = false;
      if (!feature) {
        fallbackUsed = true;
        const fallbackName = `session:${ctx.sessionId ?? "unknown"}`;
        feature = featureIndex.getByName(fallbackName);
        if (!feature) {
          feature = featureIndex.register({
            name: fallbackName,
            description: "Session-scoped evaluations for features not yet registered",
          });
        }
      }

      if (args.get) {
        const reports = featureIndex.getEvaluationReports(feature.id);
        if (reports.length === 0) {
          const emptyPaths = reportPathsFor(cctx, ctx, feature.id);
          if (emptyPaths) await pruneEvaluationReportFiles(emptyPaths);
          return { output: t("evalEmpty", { feature: feature.name }) };
        }
        const paths = reportPathsFor(cctx, ctx, feature.id);
        let note = "";
        if (paths) {
          const written = await writeEvaluationReportFiles(paths, feature, () =>
            featureIndex.getEvaluationReports(feature.id),
          );
          if (written.failures.length > 0) {
            note = t("evalFilesWriteFailed", { error: written.failures[0] ?? "unknown" });
          }
        } else {
          note = t("evalFilesUnavailable");
        }
        const current = featureIndex.getEvaluationReports(feature.id);
        const body = renderEvaluationIndex(feature, current, paths);
        return {
          title: t("evalReadTitle", { feature: feature.name, rounds: String(current.length) }),
          output: sanitizeReportTextForConsumption([body, note].filter((line) => line).join("\n\n")),
        };
      }

      const issuesArg = args.issues;
      if (!args.get && (!Array.isArray(issuesArg) || issuesArg.length === 0)) {
        return { title: "Missing issues", output: t("evalRequiredIssues") };
      }

      const reportId = `eval-${randomUUID().slice(0, 8)}`;
      const reports = featureIndex.getEvaluationReports(feature.id);
      const round = reports.length + 1;

      const issues = (issuesArg ?? []).map((issue) => ({
        id: `iss-${randomUUID().slice(0, 8)}`,
        severity: issue.severity as IssueSeverity,
        category: issue.category as IssueCategory,
        file: issue.file,
        line: issue.line,
        dedupKey: issue.dedupKey,
        description: issue.description,
        recommendation: issue.recommendation,
        status: "open" as const,
        createdAt: new Date().toISOString(),
        reportedBy: cctx.agent,
        relatedRecordIds: issue.relatedRecordIds,
      }));

      const dedupedIssues = deduplicateIssues(issues);

      const report = {
        featureId: feature.id,
        reportId,
        round,
        issues: dedupedIssues,
        recommendations: args.recommendations ?? [],
        uncoveredAreas: args.uncoveredAreas ?? [],
        summary: args.summary ?? `Evaluation round ${round}: ${dedupedIssues.length} issues`,
        coverageMap: args.coverageMap ?? {},
        metadata: {
          agent: cctx.agent,
          sessionId: ctx.sessionId,
          timestamp: new Date().toISOString(),
        },
      };

      const recorded = tracker.recordEvaluation(feature.id, report);
      if (!recorded) {
        return { title: "Report Limit Reached", output: t("evalLimitReached", { max: "50" }) };
      }

      await ctx.saveState();
      const health = ctx.getSaveHealth();
      const persistenceNote = health.stale
        ? `\n\n⚠️ Persistence warning: on-disk save failed (${String(health.failureCount)} failure(s)) — this report is in memory but may not survive a restart.`
        : "";

      const paths = reportPathsFor(cctx, ctx, feature.id);
      const written = paths
        ? await writeEvaluationReportFiles(paths, feature, () => featureIndex.getEvaluationReports(feature.id))
        : null;
      const finalReports = featureIndex.getEvaluationReports(feature.id);
      const mergedReport = finalReports.length > 1 ? mergeEvaluationReports(finalReports) : report;
      const totalIssues = mergedReport.issues?.length ?? dedupedIssues.length;
      const roundWritten = written?.roundFiles.has(round) ?? false;
      const roundPath = paths && roundWritten ? paths.roundFile(round) : "";
      const indexWritten = written?.indexWritten ?? false;
      const fileNote = !paths
        ? `\n\n${t("evalFilesUnavailable")}`
        : written && written.failures.length > 0
          ? `\n\n${t("evalFilesWriteFailed", { error: written.failures[0] ?? "unknown" })}`
          : "";

      const coverageGaps = findCoverageGaps([...finalReports]);

      const fallbackNote = fallbackUsed
        ? `\n${t("evalFallbackFeature", { featureId: args.featureId, featureName: feature.name })}`
        : "";

      const rawOutput = [
        `## ${t("evalRecorded", { count: String(dedupedIssues.length) })} — ${reportId}`,
        ``,
        `**Feature:** ${feature.name} (${feature.id})`,
        `**Round:** ${round}`,
        `**Issues:** ${totalIssues} (merged from ${finalReports.length} report(s); ${severityLine(mergedReport.issues ?? [])})`,
        paths && indexWritten ? `**Index:** ${paths.indexFile}` : "",
        roundPath ? `**This round:** ${roundPath}` : "",
        paths && indexWritten
          ? `Read one round file from \`${paths.indexFile}\`; the default read is the compact index.`
          : "",
        fileNote,
        args.recommendations?.length
          ? `\n**Recommendations:**\n${args.recommendations.map((r) => `- ${r}`).join("\n")}`
          : "",
        coverageGaps.length > 0 ? `\n**Coverage Gaps:**\n${coverageGaps.map((g) => `- ${g}`).join("\n")}` : "",
        fallbackNote,
        persistenceNote,
      ]
        .filter((line) => line !== "")
        .join("\n");

      return sanitizeReportTextForConsumption(rawOutput);
    },
  });
}
