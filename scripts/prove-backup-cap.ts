import "./proof-log-isolate.ts";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWriteFile } from "../src/utils/atomic.ts";
import { unwrapWithHmac } from "../src/utils/crypto.ts";
import { ensureAgentModels } from "../src/utils/opencode-config.ts";
import { StateManager } from "../src/context/managers/StateManager.ts";

let failures = 0;

function check(name: string, cond: boolean): void {
  if (cond) {
    console.log(`ok ${name}`);
    return;
  }
  failures += 1;
  console.error(`PROOF FAIL: ${name}`);
}

const root = mkdtempSync(join(tmpdir(), "tawassul-backup-cap-"));
const target = join(root, "state.json");
const atomicPattern = /^state\.json\.bak\.(\d+)\.[0-9a-f]{12}$/;

try {
  delete process.env.TAWASSUL_ISOLATED;
  writeFileSync(target, "v0", "utf8");

  const numbered = [`${target}.bak.0`, `${target}.bak.1`];
  for (const path of numbered) writeFileSync(path, "numbered", "utf8");
  writeFileSync(`${target}.bak.orphan-1000`, "orphan", "utf8");

  for (const at of [100, 200]) {
    writeFileSync(`${target}.bak.${at}.aaaaaaaaaaaa`, `old-${at}`, "utf8");
  }

  await atomicWriteFile(target, "v1");
  await atomicWriteFile(target, "v2");

  check("numbered backup 0 survives the atomic prune", existsSync(`${target}.bak.0`));
  check("numbered backup 1 survives the atomic prune", existsSync(`${target}.bak.1`));
  check("the orphan backup survives the atomic prune", existsSync(`${target}.bak.orphan-1000`));

  const entries = readdirSync(root);
  const own = entries.filter((entry) => atomicPattern.test(entry)).sort();
  check("atomic keeps exactly two of its own backups", own.length === 2);
  check("the two oldest atomic backups were pruned", !own.includes("state.json.bak.100.aaaaaaaaaaaa") && !own.includes("state.json.bak.200.aaaaaaaaaaaa"));

  const newest = own
    .map((entry) => ({ entry, at: Number(atomicPattern.exec(entry)?.[1] ?? 0) }))
    .sort((a, b) => b.at - a.at)[0];
  check("the newest atomic backup holds the previous version", newest !== undefined && readFileSync(join(root, newest.entry), "utf8") === "v1");

  writeFileSync(`${target}.bak.orphan-2000`, "orphan-2", "utf8");
  writeFileSync(`${target}.bak.orphan-3000`, "orphan-3", "utf8");
  writeFileSync(`${target}.tmp`, "partial", "utf8");
  writeFileSync(`${target}.delta`, "partial", "utf8");

  const manager = new StateManager(root, () => target);
  await manager.cleanOrphanedTmp(target);

  check("orphans are capped at one", !existsSync(`${target}.bak.orphan-1000`) && !existsSync(`${target}.bak.orphan-2000`) && existsSync(`${target}.bak.orphan-3000`));
  check("tmp files are cleaned", !existsSync(`${target}.tmp`));
  check("delta files are cleaned", !existsSync(`${target}.delta`));
  check("the numbered chain is untouched by cleanup", existsSync(`${target}.bak.0`) && existsSync(`${target}.bak.1`));

  const project = join(root, "project");
  mkdirSync(project, { recursive: true });
  const config = join(project, "opencode.json");
  const dynamicConfig = `{\n  "agent": {\n    "dev": {\n      "model": "dynamic"\n    }\n  }\n}\n`;
  let lastBackup: string | null = null;
  for (let run = 0; run < 3; run++) {
    writeFileSync(config, dynamicConfig, "utf8");
    const result = await ensureAgentModels(project);
    if (result.changed) lastBackup = result.backupPath;
  }
  const configBackups = readdirSync(project).filter((entry) => /^opencode\.json\.bak\.\d+\.[0-9a-f]{12}$/.test(entry));
  check("config repair uses the atomic backup scheme", lastBackup !== null && /\.bak\.\d+\.[0-9a-f]{12}$/.test(lastBackup));
  check("config repair keeps exactly two backups", configBackups.length === 2);
  check("config repair writes no uncapped timestamped backup", !readdirSync(project).some((entry) => /^opencode\.json\.bak\.\d{4}-/.test(entry)));

  const large = join(root, "large-state.json");
  const largeBytes = StateManager.BACKUP_SIZE_WARN_BYTES + 1024;
  writeFileSync(large, "x".repeat(largeBytes), "utf8");
  const largeManager = new StateManager(root, () => large);
  const rotate = (largeManager as unknown as { rotateBackups: (fp: string) => Promise<void> }).rotateBackups.bind(largeManager);
  await rotate(large);
  check("a state file above the warning size still gets a backup", existsSync(`${large}.bak.0`));
  check("the large backup keeps the full content", existsSync(`${large}.bak.0`) && statSync(`${large}.bak.0`).size === largeBytes);

  const loadCap = StateManager.MAX_STATE_LOAD_BYTES;
  const backupCap = StateManager.MAX_BACKUP_BYTES;
  StateManager.MAX_STATE_LOAD_BYTES = 1024;
  StateManager.MAX_BACKUP_BYTES = 1024;

  const huge = join(root, "huge-state.json");
  const hugeBytes = 2048;
  writeFileSync(huge, "x".repeat(hugeBytes), "utf8");
  const hugeManager = new StateManager(root, () => huge);
  const hugeRotate = (hugeManager as unknown as { rotateBackups: (fp: string) => Promise<void> }).rotateBackups.bind(hugeManager);
  await hugeRotate(huge);
  check("a state file above the backup limit gets no .bak copy", !existsSync(`${huge}.bak.0`));
  check("the oversized canonical is left for the save", existsSync(huge));

  const tiny = join(root, "tiny-state.json");
  writeFileSync(tiny, "y".repeat(hugeBytes), "utf8");
  const tinyManager = new StateManager(root, () => tiny);
  const rejected = await tinyManager.tryLoadFile(tiny);
  check("a state file above the load limit is rejected before parsing", rejected === null);
  check(
    "the oversize rejection is recorded",
    tinyManager.getRejectedStateFiles().some((entry) => entry.path === tiny && entry.reason === "oversize"),
  );

  const pruneTarget = join(root, "prune-state.json");
  writeFileSync(pruneTarget, "current", "utf8");
  writeFileSync(`${pruneTarget}.bak.0`, "x".repeat(hugeBytes), "utf8");
  writeFileSync(`${pruneTarget}.bak.1`, "small", "utf8");
  writeFileSync(`${pruneTarget}.bak.2`, "small", "utf8");
  const old = new Date(Date.now() - StateManager.MAX_BACKUP_AGE_MS - 60_000);
  for (const at of [100, 200, 300, 400]) {
    const path = `${pruneTarget}.bak.${at}.aaaaaaaaaaaa`;
    writeFileSync(path, `old-${at}`, "utf8");
    if (at <= 200) utimesSync(path, old, old);
  }
  const pruneManager = new StateManager(root, () => pruneTarget);
  const prune = (pruneManager as unknown as { pruneOldBackups: (fp: string) => Promise<void> }).pruneOldBackups.bind(pruneManager);
  await prune(pruneTarget);
  check("an oversized numbered backup is deleted", !existsSync(`${pruneTarget}.bak.0`));
  check("a numbered backup inside the chain is kept", existsSync(`${pruneTarget}.bak.1`));
  check("a numbered backup beyond the chain is deleted", !existsSync(`${pruneTarget}.bak.2`));
  check(
    "old atomic backups are deleted",
    !existsSync(`${pruneTarget}.bak.100.aaaaaaaaaaaa`) && !existsSync(`${pruneTarget}.bak.200.aaaaaaaaaaaa`),
  );
  check(
    "recent atomic backups are capped at two",
    existsSync(`${pruneTarget}.bak.300.aaaaaaaaaaaa`) && existsSync(`${pruneTarget}.bak.400.aaaaaaaaaaaa`),
  );

  StateManager.MAX_STATE_LOAD_BYTES = loadCap;
  StateManager.MAX_BACKUP_BYTES = backupCap;

  const softOriginal = StateManager.STATE_SOFT_LIMIT_BYTES;
  StateManager.STATE_SOFT_LIMIT_BYTES = 4_096;
  const softPath = join(root, "soft-state.json");
  const softManager = new StateManager(root, () => softPath);
  const bigMessage = "z".repeat(1_500);
  const makeDiscussion = (id: string, at: string) => ({
    id,
    phase: "completed" as const,
    errors: [{ id: `E-${id}`, file: "a.ts", line: 1, type: "test", severity: "low" as const, message: bigMessage }],
    participants: ["dev"],
    proposals: [],
    votes: [],
    createdAt: at,
    updatedAt: at,
  });
  const softPayload = {
    records: [],
    handoffs: [],
    recSeq: 0,
    hoffSeq: 0,
    agentErrors: {},
    agentRatings: {},
    dynamicAgents: [],
    agentModelMap: {},
    discussions: [
      makeDiscussion("D-1", "2026-01-01T00:00:00Z"),
      makeDiscussion("D-2", "2026-01-02T00:00:00Z"),
      makeDiscussion("D-3", "2026-01-03T00:00:00Z"),
      makeDiscussion("D-4", "2026-01-04T00:00:00Z"),
    ],
  };
  const save = (softManager as unknown as { saveIncremental: (fp: string, data: Record<string, unknown>) => Promise<boolean> }).saveIncremental.bind(softManager);
  await save(softPath, softPayload);
  const softRaw = readFileSync(softPath, "utf8");
  const softJson = unwrapWithHmac(softRaw) ?? "";
  const softRestored = JSON.parse(softJson) as { discussions?: Array<{ id: string }> };
  check("the soft limit bounds the persisted payload", Buffer.byteLength(softJson) <= 4_096);
  check(
    "the oldest discussions are dropped first",
    softRestored.discussions?.length === 2 && !softRestored.discussions.some((item) => item.id === "D-1"),
  );
  check("the newest discussion survives the soft trim", softRestored.discussions?.some((item) => item.id === "D-4") === true);
  StateManager.STATE_SOFT_LIMIT_BYTES = softOriginal;
} finally {
  rmSync(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`PROOF FAIL: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("PROOF PASS: backup schemes are namespaced, size-capped, pruned and soft-trimmed without evicting the recovery chain");
