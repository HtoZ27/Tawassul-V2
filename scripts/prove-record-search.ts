import "./proof-log-isolate.ts";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TawassulContext } from "../src/context.ts";
import type { Checkpoint, RecordEntry } from "../src/context/types.ts";
import type { ToolContext } from "../src/tool.ts";
import { StateManager, type StateData } from "../src/context/managers/StateManager.ts";
import { buildRecordTool } from "../src/tools/record.ts";
import { mergeFullScope } from "../src/services/state-persistence.ts";
import { CHECKPOINT_UNVERIFIED_MAX, asCheckpoint, buildHandoffTool } from "../src/tools/handoff.ts";
import { CheckpointSchema } from "../src/validation.ts";
import { resetContinuity } from "../src/services/continuity/detect.ts";
import { configureContinuity } from "../src/services/continuity/owner.ts";
import { t } from "../src/translations.ts";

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

function show(value: unknown): string {
  const text = JSON.stringify(value) ?? "undefined";
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

function eq<T>(actual: T, expected: T, name: string): void {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${name} (${show(actual)} === ${show(expected)})`);
}

type SearchResult = {
  output: string;
  metadata?: { search: string; scanned: number; matched: number; limit: number; hits: string[] };
};

const work = mkdtempSync(join(tmpdir(), "tawassul-record-search-"));
const agent = { agent: "@dev", sessionID: "ses_search" } as unknown as ToolContext;

function record(
  id: string,
  severity: RecordEntry["severity"],
  timestamp: string,
  title: string,
  detail: string,
): RecordEntry {
  return {
    id,
    type: severity === "critical" || severity === "severe" ? "incident" : "note",
    timestamp,
    agent: "@tester",
    title,
    detail,
    ...(severity ? { severity } : {}),
  };
}

async function search(
  tool: ReturnType<typeof buildRecordTool>,
  args: Record<string, unknown>,
): Promise<SearchResult> {
  return (await tool.execute(args, agent)) as SearchResult;
}

async function main(): Promise<void> {
  try {
    process.env.TAWASSUL_CONTINUITY = "1";
    resetContinuity();
    configureContinuity({ baseDir: join(work, "state") });

    const handoffBytes = Buffer.byteLength(buildHandoffTool({} as TawassulContext).description ?? "");
    const recordBytes = Buffer.byteLength(buildRecordTool({} as TawassulContext).description ?? "");
    eq(handoffBytes, 1008, "the handoff description measures 1,008 bytes");
    eq(recordBytes, 496, "the record description measures 496 bytes");
    eq(handoffBytes + recordBytes, 1504, "the pair measures 1,504 bytes");

    const ranked: RecordEntry[] = [
      record("R-001", "minor", "2026-01-05T00:00:00.000Z", "needle in the title", "plain detail"),
      record("R-002", "critical", "2026-01-01T00:00:00.000Z", "oldest critical", "the needle is in the detail"),
      record("R-003", "severe", "2026-01-03T00:00:00.000Z", "a needle appears here", "plain detail"),
      record("R-004", undefined, "2026-01-06T00:00:00.000Z", "newest unranked needle", "plain detail"),
      record("R-005", "critical", "2026-01-04T00:00:00.000Z", "newer needle", "plain detail"),
    ];
    const bulk: RecordEntry[] = [];
    for (let i = 1; i <= 25; i++) {
      const id = `R-${String(100 + i).padStart(3, "0")}`;
      bulk.push(record(id, i % 2 === 0 ? "minor" : undefined, `2026-02-${String(i).padStart(2, "0")}T00:00:00.000Z`, `bulk item ${i}`, "bulk detail"));
    }
    const other: RecordEntry[] = [
      record("R-201", "minor", "2026-03-01T00:00:00.000Z", "unrelated", "nothing here"),
      record("R-202", "minor", "2026-03-02T00:00:00.000Z", "also unrelated", "still nothing"),
    ];
    const records: RecordEntry[] = [...ranked, ...bulk, ...other];
    const ctx = {
      records,
      recSeq: records.length,
      getMaxRecords: () => 5000,
      saveState: async () => undefined,
      recordRecordCreated: () => undefined,
    } as unknown as TawassulContext;
    const tool = buildRecordTool(ctx);
    const snapshot = JSON.stringify(records);

    const rankedHits = await search(tool, { search: "needle" });
    eq(rankedHits.metadata?.hits, ["R-005", "R-002", "R-003", "R-001", "R-004"], "hits rank by severity then recency");
    eq(rankedHits.metadata?.matched, 5, "the ranking query matches five records");
    eq(rankedHits.metadata?.scanned, records.length, "the search scans every record exactly once");

    const folded = await search(tool, { search: "NEEDLE" });
    eq(folded.metadata?.hits, rankedHits.metadata?.hits, "the search is case-folded");

    const detailHit = await search(tool, { search: "in the detail" });
    eq(detailHit.metadata?.hits, ["R-002"], "the search reads the detail, not only the title");

    const capped = await search(tool, { search: "bulk" });
    eq(capped.metadata?.matched, 25, "twenty-five records match the bulk query");
    eq(capped.metadata?.hits.length, 20, "the default search cap is twenty");
    eq(capped.metadata?.limit, 20, "the default limit is twenty");

    const three = await search(tool, { search: "bulk", limit: 3 });
    eq(three.metadata?.hits.length, 3, "an explicit limit returns exactly that many hits");
    eq(three.metadata?.limit, 3, "an explicit limit is reported unchanged");

    const clamped = await search(tool, { search: "bulk", limit: 50 });
    eq(clamped.metadata?.hits.length, 20, "a limit above twenty is clamped at the writer");
    eq(clamped.metadata?.limit, 20, "the clamp is reported as twenty");

    const missing = await search(tool, { search: "absent-token" });
    assert(missing.output.includes(t("recordSearchEmpty", { query: "absent-token", limit: "20" })), "an empty result names the query and the limit");
    eq(missing.metadata?.hits, [], "an empty result reports no hits");

    const blank = await search(tool, { search: "   " });
    eq(blank.output, t("recordSearchRequired"), "a blank query refuses without scanning");

    eq(JSON.stringify(records), snapshot, "no search mutates the record list");

    const listed = (await tool.execute({ list: true }, agent)) as { output: string };
    assert(listed.output.includes("R-202"), "an unlimited list keeps the last record");
    const limited = (await tool.execute({ list: true, limit: 2 }, agent)) as { output: string };
    assert(limited.output.includes(t("recordListLimited", { shown: "2", total: String(records.length) })), "a limited list names the shown and total counts");

    process.env.TAWASSUL_CONTINUITY = "0";
    const refused = await search(tool, { search: "needle" });
    eq(refused.output, t("continuityDisabled"), "a disabled continuity gate refuses the search");
    eq(refused.metadata, undefined, "a refused search writes no metadata");
    eq(JSON.stringify(records), snapshot, "a refused search does not touch the record list");
    process.env.TAWASSUL_CONTINUITY = "1";

    eq(CHECKPOINT_UNVERIFIED_MAX, 5, "the checkpoint unverified cap is five");
    const checkpoint: Checkpoint = {
      completed: ["one"],
      remaining: ["two"],
      filesChanged: ["src/a.ts"],
      decisions: [{ title: "choose", detail: "the smaller path" }],
      unverified: ["a", "b", "c", "d", "e", "f", "g"],
    };
    const parsed = CheckpointSchema.parse(checkpoint);
    eq(parsed?.unverified?.length, 7, "the schema declares no maximum on unverified");
    const clipped = asCheckpoint(checkpoint);
    eq(clipped?.unverified, ["a", "b", "c", "d", "e"], "the writer clips unverified to five entries");
    eq(clipped?.completed, ["one"], "the clip keeps the completed list");
    const mixed = asCheckpoint({ ...checkpoint, unverified: ["a", 3, "b"] });
    eq(mixed?.unverified, ["a", "b"], "the writer drops non-string unverified entries");
    const absent = asCheckpoint({ ...checkpoint, unverified: "not-an-array" });
    eq(absent?.unverified, undefined, "the writer drops a non-array unverified value");

    const schemaDir = join(work, "state-schema");
    mkdirSync(schemaDir, { recursive: true });
    const schemaPath = join(schemaDir, "state.json");
    const manager = new StateManager(schemaDir, () => schemaPath);
    const trim = (records: RecordEntry[], max: number): (() => void) =>
      manager.enforceStateLimits(
        {
          records,
          handoffs: [],
          recSeq: 0,
          hoffSeq: 0,
          agentErrors: {},
          agentRatings: {},
          dynamicAgents: [],
          agentModelMap: {},
        },
        5,
        max,
        50,
        50,
        50,
        10,
        50,
      );

    const rotationRecords: RecordEntry[] = [
      record("R-301", undefined, "2026-04-01T00:00:00.000Z", "rotation one", "first"),
      record("R-302", undefined, "2026-04-02T00:00:00.000Z", "rotation two", "second"),
      record("R-303", undefined, "2026-04-03T00:00:00.000Z", "rotation three", "third"),
    ];
    const rotationCtx = {
      records: rotationRecords,
      recSeq: 303,
      getMaxRecords: () => 3,
      saveState: async () => {
        trim(rotationRecords, 3);
      },
      recordRecordCreated: () => undefined,
      getSaveHealth: () => ({ stale: false, failureCount: 0, backingOff: false }),
    } as unknown as TawassulContext;
    const rotationTool = buildRecordTool(rotationCtx);
    const fourth = (await rotationTool.execute(
      { type: "note", title: "rotation four", detail: "fourth" },
      agent,
    )) as { metadata?: { record?: RecordEntry } };
    eq(fourth.metadata?.record?.id, "R-304", "the writer admits a record at the cap");
    eq(rotationRecords.map((r) => r.id), ["R-302", "R-303", "R-304"], "the save trims the oldest record");
    const fifth = (await rotationTool.execute(
      { type: "note", title: "rotation five", detail: "fifth" },
      agent,
    )) as { metadata?: { record?: RecordEntry } };
    eq(fifth.metadata?.record?.id, "R-305", "rotation continues at the cap");
    eq(rotationRecords.map((r) => r.id), ["R-303", "R-304", "R-305"], "each save keeps the list at the cap");

    const overflowRecords: RecordEntry[] = [
      record("R-401", undefined, "2026-05-01T00:00:00.000Z", "overflow one", "first"),
      record("R-402", undefined, "2026-05-02T00:00:00.000Z", "overflow two", "second"),
      record("R-403", undefined, "2026-05-03T00:00:00.000Z", "overflow three", "third"),
      record("R-404", undefined, "2026-05-04T00:00:00.000Z", "overflow four", "fourth"),
    ];
    const overflowCtx = {
      records: overflowRecords,
      recSeq: 4,
      getMaxRecords: () => 3,
      saveState: async () => undefined,
      recordRecordCreated: () => undefined,
    } as unknown as TawassulContext;
    const blocked = (await buildRecordTool(overflowCtx).execute(
      { type: "note", title: "overflow five", detail: "fifth" },
      agent,
    )) as { output: string };
    eq(blocked.output, t("recordMaxReached", { max: "3" }), "the guard still refuses beyond the cap");
    eq(overflowRecords.length, 4, "a refused write leaves the list unchanged");

    const dedupeRecords: RecordEntry[] = [
      record("R-501", undefined, "2026-06-01T00:00:00.000Z", "same title", "same detail"),
    ];
    const dedupeCtx = {
      records: dedupeRecords,
      recSeq: 501,
      getMaxRecords: () => 5000,
      saveState: async () => undefined,
      recordRecordCreated: () => undefined,
      getSaveHealth: () => ({ stale: false, failureCount: 0, backingOff: false }),
    } as unknown as TawassulContext;
    const dedupeTool = buildRecordTool(dedupeCtx);
    const duplicate = (await dedupeTool.execute(
      { type: "note", title: "same title", detail: "same detail" },
      agent,
    )) as { output: string };
    eq(
      duplicate.output,
      t("recordDuplicate", { id: "R-501", title: "same title" }),
      "an identical record is refused with the existing id",
    );
    eq(dedupeRecords.length, 1, "a duplicate writes nothing");
    eq(dedupeCtx.recSeq, 501, "a duplicate consumes no sequence number");
    const variant = (await dedupeTool.execute(
      { type: "note", title: "same title", detail: "different detail" },
      agent,
    )) as { metadata?: { record?: RecordEntry } };
    eq(variant.metadata?.record?.id, "R-502", "a different detail is a new record");

    const mergeRecord = (id: string, title: string, detail: string, ts = "2026-10-28T05:31:17.376Z"): RecordEntry => ({
      id,
      type: "fix",
      timestamp: ts,
      agent: "@tester",
      title,
      detail,
    });
    const mergeState = (records: RecordEntry[]): StateData =>
      ({
        records,
        handoffs: [],
        recSeq: 400,
        hoffSeq: 0,
        agentErrors: {},
        agentRatings: {},
        capabilities: [],
        dynamicAgents: [],
        agentModelMap: {},
        discussions: [],
        evidencedDiscussions: [],
        sharedMemory: {},
        sessionData: {},
      }) as unknown as StateData;
    const block: RecordEntry[] = [];
    for (let i = 1; i <= 34; i += 1) {
      block.push(mergeRecord(`R-${String(i).padStart(3, "0")}`, `merge record ${i}`, `merge detail ${i}`));
    }
    const mergedOnce = mergeFullScope(mergeState(block), mergeState(block), "ses_merge");
    eq(mergedOnce.merged.records.length, 34, "a rebase with equal timestamps and content keeps 34 rows");
    eq(mergedOnce.renamed.size, 0, "an identical rebase rekeys nothing");
    const mergedTwice = mergeFullScope(mergedOnce.merged, mergeState(block), "ses_merge");
    eq(mergedTwice.merged.records.length, 34, "a second identical rebase still keeps 34 rows");
    const mergedThrice = mergeFullScope(mergedTwice.merged, mergeState(block), "ses_merge");
    eq(mergedThrice.merged.records.length, 34, "a third identical rebase still keeps 34 rows");

    const editedLive = mergeState([mergeRecord("R-001", "live title", "live detail")]);
    const editedDisk = mergeState([mergeRecord("R-001", "disk title", "disk detail")]);
    const edited = mergeFullScope(editedLive, editedDisk, "ses_merge");
    eq(edited.merged.records.length, 2, "equal timestamps with different content keep both rows");
    eq(edited.renamed.size, 1, "the loser of a content conflict is rekeyed");
    const liveNewer = mergeState([mergeRecord("R-001", "live title", "live detail", "2026-10-29T00:00:00.000Z")]);
    const diskOlder = mergeState([mergeRecord("R-001", "disk title", "disk detail", "2026-10-28T00:00:00.000Z")]);
    const newer = mergeFullScope(liveNewer, diskOlder, "ses_merge");
    eq(newer.merged.records.length, 2, "a newer live edit keeps both rows");
    assert(newer.merged.records.some((r) => r.title === "live title"), "the newer live content survives");
    const liveOlder = mergeState([mergeRecord("R-001", "live title", "live detail", "2026-10-28T00:00:00.000Z")]);
    const diskNewer = mergeState([mergeRecord("R-001", "disk title", "disk detail", "2026-10-29T00:00:00.000Z")]);
    const older = mergeFullScope(liveOlder, diskNewer, "ses_merge");
    eq(older.merged.records.length, 2, "a newer disk edit keeps both rows");
    assert(older.merged.records.some((r) => r.title === "disk title"), "the newer disk content survives");

    const discBase = mergeState([]);
    const discussion = (id: string, updatedAt: string): unknown => ({
      id,
      phase: "completed",
      errors: [],
      participants: [],
      proposals: [],
      votes: [],
      createdAt: updatedAt,
      updatedAt,
    });
    const discLive: StateData = {
      ...discBase,
      discussions: [discussion("D-001", "2026-10-29T00:00:00.000Z")],
      discussionSeq: 10,
    };
    const discOnce = mergeFullScope(discLive, discLive, "ses_merge");
    eq(discOnce.merged.discussions?.length, 1, "an identical discussion rebase keeps one row");
    const discTwice = mergeFullScope(discOnce.merged, discLive, "ses_merge");
    eq(discTwice.merged.discussions?.length, 1, "a second identical discussion rebase keeps one row");
    eq(discTwice.renamed.size, 0, "an identical discussion rebase rekeys nothing");
    const manyDiscussions: unknown[] = [];
    for (let i = 1; i <= 60; i += 1) {
      manyDiscussions.push(
        discussion(`D-${String(i + 100)}`, new Date(Date.UTC(2026, 9, 29, 0, 0, i)).toISOString()),
      );
    }
    const discCapped = mergeFullScope(
      { ...discBase, discussions: manyDiscussions, discussionSeq: 200 } as StateData,
      discBase,
      "ses_merge",
    );
    eq(discCapped.merged.discussions?.length, 50, "the merge persists at most 50 discussions");
    assert(
      (discCapped.merged.discussions ?? []).some((d) => (d as { id?: string }).id === "D-160"),
      "the merge keeps the newest discussions",
    );
    const duplicateCopies: unknown[] = [];
    for (let i = 0; i < 60; i += 1) {
      duplicateCopies.push(discussion(`D-9${String(i).padStart(2, "0")}`, "2026-10-29T02:00:00.000Z"));
    }
    const distinctOlder: unknown[] = [];
    for (let i = 1; i <= 4; i += 1) {
      distinctOlder.push(discussion(`D-8${String(i).padStart(2, "0")}`, `2026-10-29T01:0${i}:00.000Z`));
    }
    const duplicateState = {
      ...discBase,
      discussions: [...duplicateCopies, ...distinctOlder],
      discussionSeq: 300,
    } as StateData;
    const deduped = mergeFullScope(duplicateState, discBase, "ses_merge");
    eq(deduped.merged.discussions?.length, 5, "duplicate copies do not crowd out distinct discussions");
    assert(
      (deduped.merged.discussions ?? []).some((d) => (d as { id?: string }).id === "D-801"),
      "an older distinct discussion survives the content dedupe",
    );

    const replayBlock: RecordEntry[] = [];
    for (let i = 0; i < 34; i += 1) {
      replayBlock.push(
        mergeRecord(`R-${String(i + 1).padStart(3, "0")}`, `cycle title ${i % 35}`, `distinct detail ${i}`),
      );
    }
    const replayOnce = mergeFullScope(mergeState([]), mergeState(replayBlock), "ses_replay");
    eq(replayOnce.merged.records.length, 34, "a live-shaped batch with cycling titles lands once");
    const replayTwice = mergeFullScope(replayOnce.merged, mergeState(replayBlock), "ses_replay");
    eq(replayTwice.merged.records.length, 34, "replaying the same ids adds no duplicate rows");
    const replayThrice = mergeFullScope(replayTwice.merged, mergeState(replayBlock), "ses_replay");
    eq(replayThrice.merged.records.length, 34, "a third replay of the same batch still adds nothing");
    const signature = (r: RecordEntry): string => `${r.type}|${r.agent}|${r.title}|${r.detail}`;
    const countSignatures = (rows: RecordEntry[]): number => {
      const seen = new Map<string, number>();
      for (const row of rows) seen.set(signature(row), (seen.get(signature(row)) ?? 0) + 1);
      return [...seen.values()].filter((count) => count > 1).length;
    };
    eq(countSignatures(replayThrice.merged.records), 0, "the live-shaped batch holds no duplicate content under distinct ids");
    const freshIds = replayBlock.map((row, index) => ({ ...row, id: `R-9${String(index).padStart(2, "0")}` }));
    const contentReplay = [...replayThrice.merged.records, ...freshIds];
    eq(countSignatures(contentReplay), 34, "a content replay under fresh ids is detected even though the id merge cannot see it");
    eq(contentReplay.length, 68, "the id merge keeps both copies, so only the content check exposes the replay");

    const seed = {
      id: "H-900",
      from: "@tawa",
      to: "dev",
      task: "checkpoint round trip",
      context: "a handoff carrying the clipped checkpoint",
      files: [],
      timestamp: new Date().toISOString(),
      status: "pending",
      checkpoint: clipped,
    };
    const validation = manager.validateStateData({ version: 1, records: [], handoffs: [seed] });
    assert(validation.valid, "a handoff with a clipped checkpoint passes validateStateData");
    if (validation.valid) {
      const sanitized = validation.sanitized.handoffs as Array<{ checkpoint?: Checkpoint }>;
      eq(sanitized[0]?.checkpoint?.unverified, ["a", "b", "c", "d", "e"], "validation keeps exactly five unverified entries");
    }

    console.log(`PROOF PASS: record search ranks, caps, and never mutates (${passed} assertions)`);
  } finally {
    resetContinuity();
    rmSync(work, { recursive: true, force: true });
  }
}

await main();
