import "./proof-log-isolate.ts";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FeatureIndex } from "../src/services/feature-index.ts";
import { EvaluationTracker } from "../src/services/evaluation-tracker.ts";
import { buildRecordTool } from "../src/tools/record.ts";
import { buildEvaluationReportTool } from "../src/tools/evaluation-report.ts";
import {
  evalReportFeatureDirName,
  renderEvaluationIndex,
  resolveEvalReportPaths,
  writeEvaluationReportFiles,
} from "../src/services/evaluation-report-files.ts";
import type { TawassulEvaluationReport } from "../src/context/evaluation-report.ts";
import { SecurityPolicy } from "../src/security-policy.ts";
import { TAWASSUL_TOOL_ROLES, getAllowedToolsForRole } from "../src/role-matrix.ts";
import { SYSTEM_CONCORDANCE_TEXT } from "../src/services/concordance.ts";
import { ensureMinimalProjectContract } from "../src/utils/opencode-config.ts";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));

let passed = 0;

function fail(msg: string): never {
  console.error(`PROOF FAIL: ${msg}`);
  process.exitCode = 1;
  throw new Error(msg);
}

function assert(cond: unknown, name: string): void {
  if (!cond) fail(name);
  passed += 1;
  console.log(`ok ${name}`);
}

const roles = ["tawa", "dev", "tester", "analyst", "reviewer", "architect", "designer", "doc", "addagent"];
assert(roles.every((role) => role in TAWASSUL_TOOL_ROLES), "the matrix names every base role");
assert(getAllowedToolsForRole("dev").includes("handoff"), "dev receives the handoff tool");
assert(getAllowedToolsForRole("dev").includes("record"), "dev receives the record tool");
assert(!getAllowedToolsForRole("tawa").includes("addagent"), "tawa never receives management tools");
assert(!getAllowedToolsForRole("dev").includes("addagent"), "dev never receives management tools");
assert(getAllowedToolsForRole("addagent").includes("addagent"), "the addagent role owns its tool");
assert(!getAllowedToolsForRole("addagent").includes("handoff"), "the addagent role stays management-only");
assert(
  roles.every((role) => SecurityPolicy.checkTawassulToolPermission(role, "thread").allowed === true),
  "thread is available to every base role",
);
assert(getAllowedToolsForRole("unknown-role").length === 0, "an unknown role receives no tools");
assert(SecurityPolicy.checkTawassulToolPermission("dev", "handoff").allowed === true, "the policy allows dev handoff");
assert(SecurityPolicy.checkTawassulToolPermission("tawa", "goal").allowed === true, "the policy allows tawa goal");
assert(SecurityPolicy.checkTawassulToolPermission("dev", "addagent").allowed === false, "the policy denies dev addagent");
assert(SecurityPolicy.checkTawassulToolPermission("unknown-role", "handoff").allowed === false, "the policy denies an unknown role");

const matrixSource = readFileSync(join(repo, "src", "role-matrix.ts"), "utf8");
assert(matrixSource.includes("export const TAWASSUL_TOOL_ROLES"), "the role matrix module is present");
assert(!/\bt\(/.test(matrixSource), "the matrix module never calls the translation helper");
assert(!/matchRole|stem|nlp|translations|arabic/i.test(matrixSource), "the matrix module has no i18n or NLP dependency");

const records: Array<{ id: string; type: string; title: string; detail: string; agent: string; timestamp: string }> = [];
let stale = false;
let recSeq = 0;
const recordCtx = {
  records,
  get recSeq(): number {
    return recSeq;
  },
  set recSeq(value: number) {
    recSeq = value;
  },
  getMaxRecords: () => 5000,
  recordRecordCreated: () => undefined,
  saveState: async () => undefined,
  getSaveHealth: () => ({ stale, failureCount: stale ? 2 : 0 }),
} as never;
const recordTool = buildRecordTool(recordCtx);
const recordAgent = { agent: "dev" } as never;
const written = (await recordTool.execute(
  { type: "note", title: "Read-back record", detail: "stored detail" },
  recordAgent,
)) as { output: string };
assert(written.output.includes("Read-back record"), "a record write reports the stored entry");
const readBack = (await recordTool.execute({ get: "R-001" }, recordAgent)) as { output: string };
assert(readBack.output.includes("Read-back record"), "record(get) reads the stored entry back");
assert(readBack.output.includes("stored detail"), "record(get) returns the stored detail");
const listed = (await recordTool.execute({ list: true }, recordAgent)) as { output: string };
assert(listed.output.includes("R-001"), "record(list) lists the stored entry");
stale = true;
const warned = (await recordTool.execute(
  { type: "fix", title: "Stale record", detail: "memory only", severity: "minor" },
  recordAgent,
)) as { output: string };
assert(warned.output.includes("Persistence warning"), "record writes disclose a stale on-disk save");

const evalWorkspace = mkdtempSync(join(tmpdir(), "tawassul-eval-"));
const evalRoot = join(evalWorkspace, ".opencode", "eval-reports");
try {
  const featureIndex = new FeatureIndex();
  const feature = featureIndex.register({ name: "Proof feature", description: "S-013 read-back" });
  const tracker = new EvaluationTracker(featureIndex);
  stale = false;
  const evalCtx = {
    featureIndex,
    evaluationTracker: tracker,
    sessionId: "sess-s013",
    stateDir: evalWorkspace,
    persistDir: join(evalWorkspace, ".local-install-state"),
    projectRoot: evalWorkspace,
    saveState: async () => undefined,
    getSaveHealth: () => ({ stale, failureCount: stale ? 3 : 0 }),
  } as never;
  const evalTool = buildEvaluationReportTool(evalCtx);
  const evalAgent = { agent: "tester", directory: evalWorkspace, worktree: evalWorkspace } as never;
  const reportDir = join(evalRoot, evalReportFeatureDirName(feature.id));
  const indexPath = join(reportDir, "index.md");
  const firstRoundFile = join(reportDir, "round-1.md");

  const firstReceipt = (await evalTool.execute(
    {
      featureId: feature.id,
      issues: [
        {
          severity: "major",
          category: "correctness",
          dedupKey: "s013-readback",
          description: "read-back issue",
          recommendation: "read it back",
        },
      ],
    },
    evalAgent,
  )) as string;
  assert(existsSync(indexPath), "the evaluation index is written inside the project");
  assert(existsSync(firstRoundFile), "the first round file is written inside the project");
  assert(firstReceipt.includes(indexPath), "the record receipt points at the project-local index");
  assert(firstReceipt.includes(firstRoundFile), "the record receipt points at the round file");
  assert(!firstReceipt.includes("read-back issue"), "the record receipt does not repeat the full issue list");
  assert(readFileSync(firstRoundFile, "utf8").includes("read-back issue"), "the round file keeps the full issue");
  if (process.platform !== "win32") {
    assert((statSync(firstRoundFile).mode & 0o777) === 0o600, "round files are owner-read/write only");
    assert((statSync(reportDir).mode & 0o777) === 0o700, "the report directory is owner-only");
  }

  const longSummary = `summary-start ${"y".repeat(500)} summary-end`;
  const boundedIndex = renderEvaluationIndex({ id: "feat-summary-bound", name: "Summary bound" }, [
    {
      featureId: "feat-summary-bound",
      reportId: "eval-summary-bound",
      round: 1,
      issues: [],
      recommendations: [],
      uncoveredAreas: [],
      summary: longSummary,
      coverageMap: {},
      metadata: { agent: "tester", sessionId: "sess-summary", timestamp: "2026-01-01T00:00:00.000Z" },
    } satisfies TawassulEvaluationReport,
  ]);
  const summaryLine = boundedIndex.split("\n").find((line) => line.startsWith("  Summary: ")) ?? "";
  const boundedText = summaryLine.slice("  Summary: ".length);
  const truncation = /^(.*) \[truncated (\d+) chars\]$/.exec(boundedText);
  assert(boundedText.length <= 200, "a long index summary stays inside the 200-character bound");
  assert(truncation !== null, "a long index summary carries an inline truncation marker");
  assert(
    Number(truncation?.[2] ?? "-1") === longSummary.length - (truncation?.[1] ?? "").length,
    "the truncation marker reports every removed character",
  );
  assert(boundedIndex.includes("\n\n## Rounds"), "the index keeps its blank paragraph separators");

  const evalRead = (await evalTool.execute({ get: true, featureId: feature.id }, evalAgent)) as { output: string };
  assert(evalRead.output.includes(indexPath), "the compact read points at the index file");
  assert(evalRead.output.includes("round-1.md"), "the compact read points at every round file");
  assert(!evalRead.output.includes("read-back issue"), "the compact read does not repeat issue text");
  assert(evalRead.output.length < 4_000, "the compact index stays small for a short history");

  const fullHistoryFile = join(reportDir, "full.md");
  assert(evalRead.output.includes(fullHistoryFile), "the compact read points at the full history file");
  assert(existsSync(fullHistoryFile), "the full history file is written inside the project");
  assert(
    readFileSync(fullHistoryFile, "utf8").includes("read-back issue"),
    "the full history file keeps the legacy all-rounds body",
  );

  const failedFeature = featureIndex.register({ name: "Index failure proof", description: "S-013 failed index" });
  const failedPaths = resolveEvalReportPaths(evalWorkspace, failedFeature.id);
  mkdirSync(failedPaths.featureDir, { recursive: true });
  mkdirSync(failedPaths.indexFile);
  const failedReceipt = (await evalTool.execute(
    {
      featureId: failedFeature.id,
      issues: [
        {
          severity: "minor",
          category: "correctness",
          dedupKey: "s013-index-failure",
          description: "index failure probe",
          recommendation: "gate the receipt path",
        },
      ],
    },
    evalAgent,
  )) as string;
  assert(!failedReceipt.includes("**Index:**"), "a failed index write hides the index pointer");
  assert(!failedReceipt.includes("Read one round file from"), "a failed index write hides the index read hint");
  assert(failedReceipt.includes(failedPaths.roundFile(1)), "a failed index write keeps the round pointer");
  assert(failedReceipt.includes("could not be written"), "a failed index write is disclosed");

  stale = true;
  await evalTool.execute(
    {
      featureId: feature.id,
      issues: [
        {
          severity: "minor",
          category: "maintainability",
          dedupKey: "s013-stale",
          description: "stale issue",
          recommendation: "disclose the save",
        },
      ],
    },
    evalAgent,
  );
  const staleRoundFile = join(reportDir, "round-2.md");
  assert(existsSync(staleRoundFile), "a stale save still writes its round file");
  assert(readFileSync(staleRoundFile, "utf8").includes("stale issue"), "the stale round survives on disk");
  const evalStale = (await evalTool.execute({ get: true, featureId: feature.id }, evalAgent)) as { output: string };
  assert(!evalStale.output.includes("stale issue"), "the compact index stays free of issue text after a second round");
  const fullHistory = readFileSync(fullHistoryFile, "utf8");
  assert(
    fullHistory.includes("read-back issue") && fullHistory.includes("stale issue"),
    "the full history file keeps every round",
  );

  const localState = join(evalWorkspace, ".opencode", "plugins", "tawassul");
  const globalState = join(tmpdir(), `tawassul-global-state-${process.pid}`);
  const localTool = buildEvaluationReportTool({
    featureIndex,
    evaluationTracker: tracker,
    sessionId: "sess-local",
    stateDir: localState,
    persistDir: localState,
    saveState: async () => undefined,
    getSaveHealth: () => ({ stale: false, failureCount: 0 }),
  } as never);
  const globalTool = buildEvaluationReportTool({
    featureIndex,
    evaluationTracker: tracker,
    sessionId: "sess-global",
    stateDir: globalState,
    persistDir: globalState,
    saveState: async () => undefined,
    getSaveHealth: () => ({ stale: false, failureCount: 0 }),
  } as never);
  const localReceipt = (await localTool.execute(
    {
      featureId: feature.id,
      issues: [
        {
          severity: "info",
          category: "correctness",
          dedupKey: "s013-local-install",
          description: "local install probe",
          recommendation: "keep one path",
        },
      ],
    },
    evalAgent,
  )) as string;
  const globalReceipt = (await globalTool.execute(
    {
      featureId: feature.id,
      issues: [
        {
          severity: "info",
          category: "correctness",
          dedupKey: "s013-global-install",
          description: "global install probe",
          recommendation: "keep one path",
        },
      ],
    },
    evalAgent,
  )) as string;
  assert(localReceipt.includes(indexPath), "the local install writes the project-local index");
  assert(globalReceipt.includes(indexPath), "the global install writes the same project-local index");
  assert(
    !localReceipt.includes(localState) && !globalReceipt.includes(globalState),
    "install state never relocates the report files",
  );
  const fallbackTool = buildEvaluationReportTool({
    featureIndex,
    evaluationTracker: tracker,
    sessionId: "sess-project-root",
    stateDir: join(evalWorkspace, ".fallback-state"),
    persistDir: join(evalWorkspace, ".fallback-state"),
    projectRoot: evalWorkspace,
    saveState: async () => undefined,
    getSaveHealth: () => ({ stale: false, failureCount: 0 }),
  } as never);
  const fallbackReceipt = (await fallbackTool.execute(
    {
      featureId: feature.id,
      issues: [
        {
          severity: "info",
          category: "correctness",
          dedupKey: "s013-project-root",
          description: "project root fallback",
          recommendation: "resolve the same index",
        },
      ],
    },
    { agent: "tester" } as never,
  )) as string;
  assert(fallbackReceipt.includes(indexPath), "the projectRoot fallback writes the same project-local index");
  const escaped = resolveEvalReportPaths(evalWorkspace, "../../escape");
  assert(
    escaped.featureDir === join(evalRoot, evalReportFeatureDirName("../../escape")),
    "a hostile feature id stays at its own directory inside the evaluation root",
  );
  assert(
    resolveEvalReportPaths(evalWorkspace, "a/b").featureDir !==
      resolveEvalReportPaths(evalWorkspace, "a-b").featureDir,
    "distinct feature ids that sanitise alike get distinct directories",
  );

  const staleFeatureDir = join(evalRoot, "stale-feature");
  mkdirSync(staleFeatureDir, { recursive: true });
  const staleFeatureFile = join(staleFeatureDir, "index.md");
  writeFileSync(staleFeatureFile, "# stale feature\n");
  const staleTime = new Date(Date.now() - 25 * 60 * 60 * 1000);
  utimesSync(staleFeatureFile, staleTime, staleTime);
  utimesSync(staleFeatureDir, staleTime, staleTime);
  const freshFeatureDir = join(evalRoot, "fresh-feature");
  mkdirSync(freshFeatureDir, { recursive: true });
  writeFileSync(join(freshFeatureDir, "index.md"), "# fresh feature\n");
  await evalTool.execute(
    {
      featureId: feature.id,
      issues: [
        {
          severity: "info",
          category: "maintainability",
          dedupKey: "s013-prune",
          description: "prune probe",
          recommendation: "drop stale feature folders",
        },
      ],
    },
    evalAgent,
  );
  assert(!existsSync(staleFeatureDir), "a feature folder untouched for 24 hours is pruned on the next write");
  assert(existsSync(freshFeatureDir), "a fresh feature folder survives the prune");
  assert(existsSync(firstRoundFile), "the written feature keeps its round files through the prune");

  const zeroFeature = featureIndex.register({ name: "Zero read proof", description: "S-013 zero-report read" });
  const zeroStaleDir = join(evalRoot, "zero-read-stale");
  mkdirSync(zeroStaleDir, { recursive: true });
  writeFileSync(join(zeroStaleDir, "index.md"), "# stale zero read\n");
  const zeroTime = new Date(Date.now() - 25 * 60 * 60 * 1000);
  utimesSync(join(zeroStaleDir, "index.md"), zeroTime, zeroTime);
  utimesSync(zeroStaleDir, zeroTime, zeroTime);
  const zeroRead = (await evalTool.execute(
    { get: true, featureId: zeroFeature.id },
    evalAgent,
  )) as { output: string };
  assert(zeroRead.output.includes("No evaluations recorded yet"), "a zero-report read reports the empty history");
  assert(!existsSync(zeroStaleDir), "a zero-report read still prunes a stale feature folder");
  assert(existsSync(freshFeatureDir), "a zero-report read keeps a fresh feature folder");

  const bulk = featureIndex.register({ name: "Bulk proof", description: "S-013 long history" });
  let lastBulkReceipt = "";
  for (let round = 1; round <= 12; round += 1) {
    const issues = Array.from({ length: 6 }, (_, index) => ({
      severity: "major" as const,
      category: "correctness" as const,
      dedupKey: `s013-bulk-${round}-${index}`,
      description: `bulk-marker-${round}-${index} ${"x".repeat(850)}`,
      recommendation: "keep the middle round intact",
    }));
    lastBulkReceipt = (await evalTool.execute({ featureId: bulk.id, issues }, evalAgent)) as string;
  }
  const bulkDir = join(evalRoot, evalReportFeatureDirName(bulk.id));
  const bulkIndex = readFileSync(join(bulkDir, "index.md"), "utf8");
  assert(bulkIndex.length < 6_000, "the compact index stays small for a long history");
  assert(lastBulkReceipt.length < 4_000, "a record receipt stays small for a long history");
  const middleRoundFile = join(bulkDir, "round-6.md");
  assert(readFileSync(middleRoundFile, "utf8").includes("bulk-marker-6-3"), "the middle round file keeps every issue");
  const middleRoundContent = readFileSync(middleRoundFile, "utf8");
  assert(middleRoundContent.includes("bulk-marker-6-3"), "the middle round is readable after twelve rounds");
  assert(middleRoundContent.length > 5_000, "the middle round is returned without item truncation");
  assert(bulkIndex.includes(middleRoundFile), "the long-history index points at the middle round file");
  const bulkFull = readFileSync(join(bulkDir, "full.md"), "utf8");
  assert(bulkFull.length > 50_000, "the full history file exceeds the tool-output cap for a long history");

  const concurrentFeature = featureIndex.register({ name: "Concurrent proof", description: "S-013 write queue" });
  const concurrentOne = {
    featureId: concurrentFeature.id,
    reportId: "eval-concurrent-1",
    round: 1,
    issues: [],
    recommendations: [],
    uncoveredAreas: [],
    summary: "concurrent round one",
    coverageMap: {},
    metadata: { agent: "tester", sessionId: "sess-concurrent", timestamp: new Date().toISOString() },
  } satisfies TawassulEvaluationReport;
  const concurrentTwo = {
    ...concurrentOne,
    reportId: "eval-concurrent-2",
    round: 2,
    summary: "concurrent round two",
  } satisfies TawassulEvaluationReport;
  const concurrentPaths = resolveEvalReportPaths(evalWorkspace, concurrentFeature.id);
  let concurrentSnapshot: TawassulEvaluationReport[] = [concurrentOne];
  const pendingOne = writeEvaluationReportFiles(concurrentPaths, concurrentFeature, () => concurrentSnapshot);
  concurrentSnapshot = [concurrentOne, concurrentTwo];
  const pendingTwo = writeEvaluationReportFiles(concurrentPaths, concurrentFeature, () => concurrentSnapshot);
  const [firstWrite, secondWrite] = await Promise.all([pendingOne, pendingTwo]);
  assert(
    firstWrite.failures.length === 0 && secondWrite.failures.length === 0,
    "queued report writes report no failures",
  );
  assert(
    firstWrite.indexWritten && secondWrite.indexWritten,
    "queued report writes report their index success",
  );
  assert(firstWrite.roundFiles.has(2), "a queued write evaluates its report source when it runs");
  const concurrentIndex = readFileSync(concurrentPaths.indexFile, "utf8");
  assert(concurrentIndex.includes("concurrent round two"), "queued writes leave the latest index");
  assert(
    readFileSync(concurrentPaths.roundFile(2), "utf8").includes("concurrent round two"),
    "queued writes keep the later round file",
  );
} finally {
  rmSync(evalWorkspace, { recursive: true, force: true });
}

assert(!existsSync(join(repo, ".opencode", "mcp")), "the v2 tree has no MCP directory");
assert(!existsSync(join(repo, ".opencode", "mcp", "tawassul.mjs")), "the v2 tree ships no MCP entrypoint");
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const deps = { ...pkg.dependencies, ...pkg.devDependencies };
assert(!Object.keys(deps).some((name) => /mcp/i.test(name)), "no MCP package is installed");
const liveConfig = JSON.parse(readFileSync(join(repo, "opencode.json"), "utf8")) as Record<string, unknown>;
assert(!("mcp" in liveConfig), "the live config registers no MCP server");
assert(
  SYSTEM_CONCORDANCE_TEXT.includes("Never search plugin files or the MCP server"),
  "the boundary guidance still deflects MCP hunting",
);

const work = mkdtempSync(join(tmpdir(), "tawassul-s013-"));
const previousNoAuto = process.env.TAWASSUL_NO_AUTOCONFIG;
try {
  delete process.env.TAWASSUL_NO_AUTOCONFIG;
  mkdirSync(join(work, ".opencode", "mcp"), { recursive: true });
  writeFileSync(join(work, ".opencode", "mcp", "tawassul.mjs"), "export default {};\n", "utf-8");
  const contract = await ensureMinimalProjectContract(work, "project");
  assert(contract.created && contract.configPath !== null, "the minimal contract is generated for an empty project");
  const generated = JSON.parse(readFileSync(contract.configPath!, "utf8")) as Record<string, unknown>;
  assert(!("mcp" in generated), "the legacy MCP entrypoint is ignored");
} finally {
  if (previousNoAuto === undefined) delete process.env.TAWASSUL_NO_AUTOCONFIG;
  else process.env.TAWASSUL_NO_AUTOCONFIG = previousNoAuto;
  rmSync(work, { recursive: true, force: true });
}

console.log(`PROOF PASS: role permissions, record/eval read-back, and the absent MCP surface (${passed} assertions)`);
