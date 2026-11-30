import "./proof-log-isolate.ts";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { armDbMaintenanceTrigger, dbMaintenanceState } from "../src/services/db-maintenance-trigger.ts";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const ROOT = mkdtempSync(join(tmpdir(), "tawassul-db-scheduler-"));
const DATA = join(ROOT, "data");
const STAMP_DIR = join(DATA, "tawassul-v2", "db-maintenance");
const SCHEDULED = join(REPO, "scripts", "opencode-db-scheduled.sh");

function stampDirFor(dbPath: string): string {
  let canonical = dbPath;
  try {
    canonical = realpathSync(dbPath);
  } catch {
    try {
      canonical = join(realpathSync(dirname(dbPath)), basename(dbPath));
    } catch {
      canonical = dbPath;
    }
  }
  const key = createHash("sha256").update(canonical).digest("hex").slice(0, 16);
  return join(STAMP_DIR, "stamps", key);
}

function stampPaths(dbPath: string): { dir: string; ok: string; failure: string } {
  const dir = stampDirFor(dbPath);
  return { dir, ok: join(dir, "last-run.stamp"), failure: join(dir, "last-failure.stamp") };
}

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

function stampEnv(dbPath: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: join(ROOT, "home"),
    XDG_DATA_HOME: DATA,
    XDG_CACHE_HOME: join(ROOT, "cache"),
    XDG_CONFIG_HOME: join(ROOT, "config"),
    XDG_STATE_HOME: join(ROOT, "state"),
    OPENCODE_DB: dbPath,
    TAWASSUL_REGISTER_TRIGGERS: "manual",
    TAWASSUL_DB_GAP_SECONDS: "0",
  };
}

function runScheduled(args: string[], env: NodeJS.ProcessEnv): { code: number; out: string } {
  const result = spawnSync("bash", [SCHEDULED, ...args], { env, encoding: "utf-8", timeout: 60_000 });
  return { code: result.status ?? -1, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function makeV2Db(path: string): void {
  const result = spawnSync(
    "sqlite3",
    [
      path,
      "CREATE TABLE session_v2 (id TEXT PRIMARY KEY); CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);",
    ],
    { encoding: "utf-8" },
  );
  if (result.status !== 0) fail(`cannot create a v2 fixture at ${path}: ${result.stderr}`);
}

function schedulerStamps(): void {
  mkdirSync(join(ROOT, "home"), { recursive: true });
  mkdirSync(DATA, { recursive: true });
  const smoke = join(ROOT, "smoke.db");
  makeV2Db(smoke);
  const missing = join(ROOT, "missing.db");
  const smokePaths = stampPaths(smoke);
  const missingPaths = stampPaths(missing);
  const okStamp = smokePaths.ok;
  const failureStamp = smokePaths.failure;

  const first = runScheduled(["--run"], stampEnv(smoke));
  assert(first.code === 0, "a small quiescent DB finishes the scheduled run with exit 0");
  const laneLog = join(DATA, "tawassul-v2", "backups", "opencode-db-scheduled.log");
  assert(
    existsSync(laneLog) && readFileSync(laneLog, "utf-8").includes("nothing to do"),
    "the scheduled run reports nothing to do",
  );
  assert(
    existsSync(laneLog) && readFileSync(laneLog, "utf-8").includes("retention rung: quiet"),
    "a quiet lane runs the retention rung",
  );
  assert(
    readdirSync(join(DATA, "tawassul-v2", "backups")).filter((name) => name.endsWith(".db")).length === 0,
    "an idle retention rung writes no backup",
  );
  assert(existsSync(okStamp), "a successful run writes the last-run stamp");
  assert(readFileSync(okStamp, "utf-8").includes("rc=0"), "the last-run stamp records rc=0");
  assert(/^started=\d+$/m.test(readFileSync(okStamp, "utf-8")), "the last-run stamp records the run start");
  assert(!existsSync(failureStamp), "a successful run leaves no failure stamp");
  const okBefore = readFileSync(okStamp, "utf-8");

  const failed = runScheduled(["--run"], stampEnv(missing));
  assert(failed.code === 2, "a missing OPENCODE_DB fails the scheduled run with exit 2");
  assert(existsSync(missingPaths.failure), "a failed run writes the failure stamp");
  assert(readFileSync(missingPaths.failure, "utf-8").includes("rc=2"), "the failure stamp records the actual exit code");
  assert(readFileSync(okStamp, "utf-8") === okBefore, "a failed run leaves the last-run stamp untouched");

  const recovered = runScheduled(["--run"], stampEnv(smoke));
  assert(recovered.code === 0, "a later successful run exits 0 again");
  assert(!existsSync(failureStamp), "a successful run clears the failure stamp");
  assert(readFileSync(okStamp, "utf-8").includes("rc=0"), "the last-run stamp survives the recovery");

  rmSync(okStamp, { force: true });
  rmSync(failureStamp, { force: true });
  const check = runScheduled(["--check"], stampEnv(smoke));
  assert(check.code === 0, "check mode exits 0");
  assert(check.out.includes("ladder:"), "check mode prints the ladder decision");
  assert(!existsSync(okStamp) && !existsSync(failureStamp), "check mode writes no stamp");

  const rungScript = stagedLane(0);
  writeFileSync(join(dirname(rungScript), "opencode-db-maintenance.sh"), "#!/bin/sh\nexit 7\n");
  chmodSync(join(dirname(rungScript), "opencode-db-maintenance.sh"), 0o755);
  const rungDb = join(ROOT, "rung-failure.db");
  writeFileSync(rungDb, "");
  const rungPaths = stampPaths(rungDb);
  const rung = runStaged(rungScript, ["--run"], {
    ...stampEnv(rungDb),
    TAWASSUL_SOFT_BYTES: "0",
  });
  assert(rung.code === 7, "a failing maintenance rung fails the scheduled run with its exit code");
  assert(
    existsSync(rungPaths.failure) && readFileSync(rungPaths.failure, "utf-8").includes("rc=7"),
    "a failing maintenance rung records the failure stamp",
  );
  assert(!existsSync(rungPaths.ok), "a failing maintenance rung leaves the last-run stamp absent");

  const beforeBackoff = laneLogText().length;
  const backoff = runStaged(rungScript, ["--run"], {
    ...stampEnv(rungDb),
    TAWASSUL_DB_GAP_SECONDS: "86400",
    TAWASSUL_SOFT_BYTES: "0",
  });
  assert(backoff.code === 0, "a failed run inside the retry backoff exits cleanly");
  assert(laneLogText().slice(beforeBackoff).includes("retry backoff"), "a failed run explains the retry backoff");
  assert(readFileSync(rungPaths.failure, "utf-8").includes("rc=7"), "the retry backoff preserves the failure stamp");
  assert(!existsSync(rungPaths.ok), "the retry backoff writes no success stamp");

  const heldScript = stagedLane(0);
  const stubLog = join(ROOT, "held-stub.log");
  writeFileSync(
    join(dirname(heldScript), "opencode-db-maintenance.sh"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "$STUB_LOG"\nexit 0\n`,
  );
  chmodSync(join(dirname(heldScript), "opencode-db-maintenance.sh"), 0o755);
  const heldDb = join(ROOT, "held.db");
  writeFileSync(heldDb, "x");
  const holder = spawn("bash", ["-c", `exec 3<"${heldDb}"; sleep 20`], { stdio: "ignore" });
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    const heldBefore = laneLogText().length;
    const held = runStaged(heldScript, ["--run"], {
      ...stampEnv(heldDb),
      STUB_LOG: stubLog,
      TAWASSUL_SOFT_BYTES: "0",
    });
    const heldSegment = laneLogText().slice(heldBefore);
    assert(held.code === 0, "a held DB finishes the scheduled run through the in-use rung");
    assert(heldSegment.includes("in-use rung"), "a held DB takes the in-use rung");
    assert(!heldSegment.includes("retention rung"), "a held DB skips the quiet retention rung");
    assert(
      existsSync(stubLog) && readFileSync(stubLog, "utf-8").includes("--allow-in-use"),
      "the in-use rung passes --allow-in-use",
    );
    assert(
      existsSync(stubLog) && readFileSync(stubLog, "utf-8").includes("--tool-retention-days"),
      "the in-use rung passes the retention window",
    );
    assert(
      existsSync(stubLog) && !readFileSync(stubLog, "utf-8").includes("--target-bytes"),
      "the in-use rung never asks for a solver prune",
    );
  } finally {
    holder.kill();
  }
}

function laneLogText(): string {
  const file = join(DATA, "tawassul-v2", "backups", "opencode-db-scheduled.log");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function stampKeyCases(): void {
  const real = join(ROOT, "key-real.db");
  const link = join(ROOT, "key-link.db");
  const missing = join(ROOT, "key-missing.db");
  writeFileSync(real, "");
  rmSync(link, { force: true });
  symlinkSync(real, link);
  const shellDir = (arg: string): string => {
    const result = spawnSync(
      "bash",
      ["-c", '. "$1/db-env.sh"; tawassul_stamp_dir "$2"', "_", join(REPO, "scripts"), arg],
      { cwd: ROOT, encoding: "utf-8", env: { ...process.env, XDG_DATA_HOME: DATA } },
    );
    return (result.stdout ?? "").trim();
  };
  assert(shellDir(real) === stampDirFor(real), "the shell and the trigger agree on an absolute DB path");
  assert(shellDir(link) === stampDirFor(link), "the shell and the trigger agree on a symlinked DB path");
  assert(shellDir("key-real.db") === stampDirFor(join(ROOT, "key-real.db")), "the shell and the trigger agree on a relative DB path");
  assert(shellDir(missing) === stampDirFor(missing), "the shell and the trigger agree on a missing DB path");
  assert(stampDirFor(link) === stampDirFor(real), "a symlink and its target share one stamp key");
  assert(stampDirFor(missing) !== stampDirFor(real), "a different DB path gets a different stamp key");
  rmSync(link, { force: true });
}

function multiDbCases(): void {
  const db1 = join(ROOT, "multi-one.db");
  const db2 = join(ROOT, "multi-two.db");
  makeV2Db(db1);
  makeV2Db(db2);
  const p1 = stampPaths(db1);
  const p2 = stampPaths(db2);
  rmSync(p1.dir, { recursive: true, force: true });
  rmSync(p2.dir, { recursive: true, force: true });
  const gapEnv = (db: string): NodeJS.ProcessEnv => ({ ...stampEnv(db), TAWASSUL_DB_GAP_SECONDS: "86400" });

  const first = runScheduled(["--run"], gapEnv(db1));
  assert(first.code === 0, "the first DB runs with no stamp");
  assert(existsSync(p1.ok), "the first DB writes its own stamp");

  const second = runScheduled(["--run"], gapEnv(db2));
  assert(second.code === 0, "the second DB is not starved by the first DB stamp");
  assert(existsSync(p2.ok), "the second DB writes its own stamp");
  assert(p1.ok !== p2.ok, "the two DBs use different stamp paths");

  const beforeSkip = laneLogText().length;
  const again = runScheduled(["--run"], gapEnv(db2));
  assert(again.code === 0, "a fresh second DB run exits cleanly");
  assert(
    laneLogText().slice(beforeSkip).includes("skipping:") && laneLogText().slice(beforeSkip).includes("gap"),
    "the second DB's own stamp suppresses the next run",
  );
  rmSync(p1.dir, { recursive: true, force: true });
  rmSync(p2.dir, { recursive: true, force: true });
}

function gateCases(): void {
  const db = join(ROOT, "gate.db");
  makeV2Db(db);
  const gatePaths = stampPaths(db);
  const stamp = gatePaths.ok;
  const env = stampEnv(db);
  delete env.TAWASSUL_DB_GAP_SECONDS;
  rmSync(stamp, { force: true });
  rmSync(gatePaths.failure, { force: true });

  const first = runScheduled(["--run"], env);
  assert(first.code === 0, "the default gap still allows the first scheduled run");
  assert(existsSync(stamp), "the default gap still writes the stamp");

  writeFileSync(stamp, "rc=0\nat=2026-11-29 00:00:00\n");
  const recent = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(stamp, recent, recent);
  const beforeGap = laneLogText().length;
  const gapped = runScheduled(["--run"], env);
  assert(gapped.code === 0, "a run inside the 24h gap exits cleanly");
  assert(laneLogText().slice(beforeGap).includes("skipping:") && laneLogText().slice(beforeGap).includes("gap"), "a gapped run explains the skip");
  assert(statSync(stamp).mtimeMs === recent.getTime(), "a gapped run leaves the stamp untouched");

  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  utimesSync(stamp, old, old);
  const due = runScheduled(["--run"], env);
  assert(due.code === 0, "a run past the 24h gap executes");
  assert(statSync(stamp).mtimeMs > old.getTime(), "a due run refreshes the stamp");

  const startOldSeconds = Math.floor((Date.now() - 25 * 60 * 60 * 1000) / 1000);
  writeFileSync(stamp, `rc=0\nat=2026-11-29 00:00:00\nstarted=${startOldSeconds}\n`);
  const freshMtime = new Date();
  utimesSync(stamp, freshMtime, freshMtime);
  const beforeStartOld = laneLogText().length;
  const startOld = runScheduled(["--run"], env);
  assert(startOld.code === 0, "a stamp with an old start and a fresh mtime exits cleanly");
  assert(
    laneLogText().slice(beforeStartOld).includes("scheduled run"),
    "the lane measures the gap from the run start, not the stamp mtime",
  );

  const startFreshSeconds = Math.floor(Date.now() / 1000);
  writeFileSync(stamp, `rc=0\nat=2026-11-29 00:00:00\nstarted=${startFreshSeconds}\n`);
  const oldMtime = new Date(Date.now() - 25 * 60 * 60 * 1000);
  utimesSync(stamp, oldMtime, oldMtime);
  const beforeStartFresh = laneLogText().length;
  const startFresh = runScheduled(["--run"], env);
  assert(startFresh.code === 0, "a stamp with a fresh start and an old mtime exits cleanly");
  assert(
    laneLogText().slice(beforeStartFresh).includes("skipping:") &&
      laneLogText().slice(beforeStartFresh).includes("gap"),
    "the lane keeps a recent start inside the gap despite an old mtime",
  );

  const boundarySeconds = Math.floor((Date.now() - 24 * 60 * 60 * 1000 + 30 * 1000) / 1000);
  writeFileSync(stamp, `rc=0\nat=2026-11-29 00:00:00\nstarted=${boundarySeconds}\n`);
  const beforeBoundary = laneLogText().length;
  const boundary = runScheduled(["--run"], env);
  assert(boundary.code === 0, "a run 30s inside the gap exits cleanly");
  assert(
    laneLogText().slice(beforeBoundary).includes("scheduled run"),
    "the lane treats a start 30s inside the gap as due inside the tolerance",
  );

  const tooFreshSeconds = Math.floor((Date.now() - 24 * 60 * 60 * 1000 + 20 * 60 * 1000) / 1000);
  writeFileSync(stamp, `rc=0\nat=2026-11-29 00:00:00\nstarted=${tooFreshSeconds}\n`);
  const beforeTooFresh = laneLogText().length;
  const tooFresh = runScheduled(["--run"], env);
  assert(tooFresh.code === 0, "a run 20m inside the gap exits cleanly");
  assert(
    laneLogText().slice(beforeTooFresh).includes("skipping:"),
    "the lane keeps a start 20m inside the gap",
  );

  rmSync(stamp, { force: true });
  const lock = join(STAMP_DIR, "trigger.lock");
  mkdirSync(lock, { recursive: true });
  const beforeLock = laneLogText().length;
  const held = runScheduled(["--run"], env);
  assert(held.code === 0, "a run blocked by another lock exits cleanly");
  assert(laneLogText().slice(beforeLock).includes("holds the lock"), "a locked run explains the skip");
  assert(!existsSync(stamp), "a locked run writes no stamp");
  rmSync(lock, { recursive: true, force: true });
}

async function waitFor(path: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return existsSync(path);
}

async function waitForGone(path: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!existsSync(path)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !existsSync(path);
}

const LOCK = join(STAMP_DIR, "trigger.lock");
let STAMP = join(STAMP_DIR, "last-run.stamp");

function stagedLane(gap: number | string): string {
  const dir = join(ROOT, "staged");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const name of ["opencode-db-scheduled.sh", "db-env.sh"]) {
    copyFileSync(join(REPO, "scripts", name), join(dir, name));
  }
  writeFileSync(join(dir, "opencode-db-maintenance.sh"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(dir, "opencode-db-maintenance.sh"), 0o755);
  writeFileSync(join(dir, "MAINTENANCE"), `${JSON.stringify({ gapSeconds: gap })}\n`);
  return join(dir, "opencode-db-scheduled.sh");
}

function runStaged(script: string, args: string[], env: NodeJS.ProcessEnv): { code: number; out: string } {
  const result = spawnSync("bash", [script, ...args], { env, encoding: "utf-8", timeout: 60_000 });
  return { code: result.status ?? -1, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function shellGapCases(): void {
  const db = join(ROOT, "gap-shell.db");
  writeFileSync(db, "");
  const gapPaths = stampPaths(db);
  STAMP = gapPaths.ok;
  mkdirSync(gapPaths.dir, { recursive: true });
  const base = stampEnv(db);
  delete base.TAWASSUL_DB_GAP_SECONDS;
  mkdirSync(STAMP_DIR, { recursive: true });
  const caseRun = (gap: number | string, extra: NodeJS.ProcessEnv = {}): string => {
    const script = stagedLane(gap);
    const now = new Date();
    writeFileSync(STAMP, "rc=0\n");
    utimesSync(STAMP, now, now);
    const before = laneLogText().length;
    const result = runStaged(script, ["--run"], { ...base, ...extra });
    const segment = laneLogText().slice(before);
    assert(result.code === 0, `the staged lane exits 0 with gap ${JSON.stringify(gap)}`);
    return segment;
  };

  const marker = caseRun(86400);
  assert(
    marker.includes("skipping:") && marker.includes("86400s gap"),
    "the staged lane reads gapSeconds from MAINTENANCE",
  );
  const env = caseRun(86400, { TAWASSUL_DB_GAP_SECONDS: "0" });
  assert(
    env.includes("scheduled run") && !env.includes("skipping:"),
    "the staged lane lets the environment gap win over the marker",
  );
  const zero = caseRun(0);
  assert(zero.includes("scheduled run") && !zero.includes("skipping:"), "a zero marker gap lets the staged lane run");
  const malformed = caseRun("soon");
  assert(
    malformed.includes("skipping:") && malformed.includes("86400s gap"),
    "a malformed marker gap falls back to 86400",
  );
  const badEnv = caseRun(86400, { TAWASSUL_DB_GAP_SECONDS: "soon" });
  assert(
    badEnv.includes("skipping:") && badEnv.includes("86400s gap"),
    "an invalid environment gap falls back to the marker value",
  );

  const lockScript = stagedLane(0);
  rmSync(LOCK, { recursive: true, force: true });
  mkdirSync(LOCK, { recursive: true });
  writeFileSync(join(LOCK, "pid"), "not-a-pid\n");
  rmSync(STAMP, { force: true });
  const heldRun = runStaged(lockScript, ["--run"], base);
  assert(heldRun.code === 0, "a corrupt-pid lock does not fail the staged lane");
  assert(
    laneLogText().includes("skipping: another maintenance run holds the lock"),
    "a fresh corrupt-pid lock is not reclaimed",
  );
  assert(existsSync(LOCK), "the fresh corrupt-pid lock is left in place");
  const oldLock = new Date(Date.now() - 4 * 60 * 60 * 1000);
  utimesSync(LOCK, oldLock, oldLock);
  const reclaimed = runStaged(lockScript, ["--run"], base);
  assert(reclaimed.code === 0, "an old corrupt-pid lock is reclaimed by the staged lane");
  assert(!existsSync(LOCK), "the staged lane removes the old corrupt-pid lock after the run");

  rmSync(join(ROOT, "staged"), { recursive: true, force: true });
  rmSync(STAMP, { force: true });
}

function envCases(): void {
  const script = stagedLane(0);
  const stubLog = join(ROOT, "env-stub.log");
  rmSync(stubLog, { force: true });
  writeFileSync(
    join(dirname(script), "opencode-db-maintenance.sh"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "$STUB_LOG"\nexit 0\n`,
  );
  chmodSync(join(dirname(script), "opencode-db-maintenance.sh"), 0o755);
  const db = join(ROOT, "env.db");
  writeFileSync(db, "x");
  const base = { ...stampEnv(db), STUB_LOG: stubLog };
  const runCase = (extra: NodeJS.ProcessEnv): { code: number; log: string } => {
    rmSync(stubLog, { force: true });
    const before = laneLogText().length;
    const result = runStaged(script, ["--run"], { ...base, ...extra });
    return { code: result.code, log: laneLogText().slice(before) };
  };

  const invalid = runCase({
    TAWASSUL_SOFT_BYTES: "2G",
    TAWASSUL_CAP_BYTES: "4G",
    TAWASSUL_TARGET_BYTES: "1G",
  });
  assert(invalid.code === 0, "invalid byte settings fall back instead of aborting the lane");
  assert(invalid.log.includes("invalid TAWASSUL_SOFT_BYTES"), "an invalid soft limit is named in the log");
  assert(invalid.log.includes("invalid TAWASSUL_CAP_BYTES"), "an invalid cap is named in the log");
  assert(invalid.log.includes("invalid TAWASSUL_TARGET_BYTES"), "an invalid target is named in the log");
  assert(invalid.log.includes("retention rung: quiet"), "the lane still runs after invalid byte settings");

  const zeroCap = runCase({ TAWASSUL_CAP_BYTES: "0", TAWASSUL_SOFT_BYTES: "1" });
  assert(zeroCap.code === 0, "a zero cap falls back instead of pruning to zero");
  assert(zeroCap.log.includes("invalid TAWASSUL_CAP_BYTES"), "a zero cap is named in the log");
  assert(!zeroCap.log.includes("cap rung"), "a zero cap does not trigger the cap rung");

  const clampTarget = runCase({ TAWASSUL_CAP_BYTES: "1", TAWASSUL_TARGET_BYTES: "1000000" });
  assert(clampTarget.code === 0, "a target above the cap still completes");
  assert(clampTarget.log.includes("target 1000000 above cap 1 — clamping to the cap"), "a target above the cap is clamped");
  assert(
    existsSync(stubLog) && readFileSync(stubLog, "utf-8").split("\n").some((line) => line.includes("--target-bytes 1")),
    "the cap rung receives the clamped target",
  );

  const holder = spawn("bash", ["-c", `exec 3<"${db}"; sleep 20`], { stdio: "ignore" });
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    const clampSoft = runCase({ TAWASSUL_CAP_BYTES: "1", TAWASSUL_SOFT_BYTES: "1000000" });
    assert(clampSoft.code === 0, "a soft limit above the cap still completes while held");
    assert(clampSoft.log.includes("soft 1000000 above cap 1 — clamping to the cap"), "a soft limit above the cap is clamped");
    assert(clampSoft.log.includes("in-use rung"), "the clamped soft limit keeps the in-use rung reachable");
  } finally {
    holder.kill();
  }
}

function stickyFailureCase(): void {
  const script = stagedLane(0);
  const counter = join(ROOT, "sticky.counter");
  const stubLog = join(ROOT, "sticky-stub.log");
  rmSync(counter, { force: true });
  rmSync(stubLog, { force: true });
  writeFileSync(
    join(dirname(script), "opencode-db-maintenance.sh"),
    `#!/bin/sh\nn=0\n[ -f "$STICKY_COUNTER" ] && n="$(cat "$STICKY_COUNTER")"\nn=$((n + 1))\nprintf '%s\\n' "$n" > "$STICKY_COUNTER"\nprintf '%s\\n' "$*" >> "$STICKY_LOG"\n[ "$n" -eq 1 ] && exit 9\nexit 0\n`,
  );
  chmodSync(join(dirname(script), "opencode-db-maintenance.sh"), 0o755);
  const db = join(ROOT, "sticky.db");
  writeFileSync(db, "x");
  const before = laneLogText().length;
  const result = runStaged(script, ["--run"], {
    ...stampEnv(db),
    STICKY_COUNTER: counter,
    STICKY_LOG: stubLog,
    TAWASSUL_CAP_BYTES: "1",
    TAWASSUL_TARGET_BYTES: "1",
  });
  const segment = laneLogText().slice(before);
  assert(result.code === 9, "a quiet-rung failure is not cleared by a later successful rung");
  assert(segment.includes("retention rung: maintenance exited non-zero (rc=9)"), "the quiet-rung failure is logged");
  assert(segment.includes("cap rung") && segment.includes("scheduled run failed (rc=9)"), "the lane reports the failure after the cap rung");
  assert(existsSync(counter) && readFileSync(counter, "utf-8").trim() === "2", "both the quiet and cap rungs ran");
}

async function triggerCases(): Promise<void> {
  const db = join(ROOT, "trigger.db");
  writeFileSync(db, "");
  STAMP = stampPaths(db).ok;
  mkdirSync(stampPaths(db).dir, { recursive: true });
  rmSync(stampPaths(db).failure, { force: true });
  process.env.OPENCODE_DB = db;
  const proofDir = join(ROOT, "project");
  const scriptDir = join(proofDir, "scripts");
  const shim = join(scriptDir, "opencode-db-scheduled.sh");
  mkdirSync(scriptDir, { recursive: true });
  writeFileSync(shim, '#!/bin/sh\nsleep 1\nprintf "ran\\n" >> "$TAWASSUL_PROOF_EVIDENCE"\n');
  chmodSync(shim, 0o755);

  const arm = async (label: string): Promise<boolean> => {
    const evidence = join(ROOT, `${label}.evidence`);
    rmSync(evidence, { force: true });
    process.env.TAWASSUL_PROOF_EVIDENCE = evidence;
    process.env.XDG_DATA_HOME = DATA;
    mkdirSync(STAMP_DIR, { recursive: true });
    const handle = armDbMaintenanceTrigger(proofDir);
    const ran = await waitFor(evidence, 5000);
    handle?.dispose();
    return ran;
  };

  delete process.env.TAWASSUL_DB_SCRIPT;
  const nonCanonical = await arm("non-canonical");
  assert(!nonCanonical, "a non-canonical project cannot supply the lane script");

  process.env.TAWASSUL_DB_SCRIPT = shim;
  if (process.platform !== "win32") {
    process.env.TAWASSUL_DB_MAINTENANCE = "off";
    assert(dbMaintenanceState() === "disabled", "TAWASSUL_DB_MAINTENANCE=off reports disabled");
    const disabled = await arm("disabled");
    assert(!disabled, "TAWASSUL_DB_MAINTENANCE=off skips the lane");
    delete process.env.TAWASSUL_DB_MAINTENANCE;
    assert(dbMaintenanceState() === "enabled", "the trigger is enabled by default");
  }

  const markerFile = join(scriptDir, "MAINTENANCE");
  const freshStamp = (): void => {
    const now = new Date();
    writeFileSync(STAMP, "rc=0\n");
    utimesSync(STAMP, now, now);
  };
  delete process.env.TAWASSUL_DB_GAP_SECONDS;

  writeFileSync(markerFile, `${JSON.stringify({ gapSeconds: 0 })}\n`);
  freshStamp();
  const markerZero = await arm("trigger-gap-zero");
  assert(markerZero, "the trigger reads gapSeconds from the marker");
  assert(await waitForGone(LOCK, 5000), "the trigger releases the lock after a marker-gap run");

  writeFileSync(markerFile, `${JSON.stringify({ gapSeconds: 3600 })}\n`);
  freshStamp();
  const gappedMtime = statSync(STAMP).mtimeMs;
  const gapped = await arm("trigger-gap-skip");
  assert(!gapped, "the trigger honours a marker gap");
  assert(statSync(STAMP).mtimeMs === gappedMtime, "a gapped trigger leaves the stamp untouched");

  writeFileSync(markerFile, `${JSON.stringify({ gapSeconds: 86400 })}\n`);
  const startOldSeconds = Math.floor((Date.now() - 25 * 60 * 60 * 1000) / 1000);
  writeFileSync(STAMP, `rc=0\nat=2026-11-29 00:00:00\nstarted=${startOldSeconds}\n`);
  const freshMtime = new Date();
  utimesSync(STAMP, freshMtime, freshMtime);
  const startOld = await arm("trigger-start-old");
  assert(startOld, "the trigger measures the gap from the run start, not the stamp mtime");
  assert(await waitForGone(LOCK, 5000), "the start-anchored trigger releases the lock after the run");

  const startFreshSeconds = Math.floor(Date.now() / 1000);
  writeFileSync(STAMP, `rc=0\nat=2026-11-29 00:00:00\nstarted=${startFreshSeconds}\n`);
  const oldMtime = new Date(Date.now() - 25 * 60 * 60 * 1000);
  utimesSync(STAMP, oldMtime, oldMtime);
  const startFresh = await arm("trigger-start-fresh");
  assert(!startFresh, "a recent run start keeps the trigger inside the gap even with an old mtime");

  const boundarySeconds = Math.floor((Date.now() - 24 * 60 * 60 * 1000 + 30 * 1000) / 1000);
  writeFileSync(STAMP, `rc=0\nat=2026-11-29 00:00:00\nstarted=${boundarySeconds}\n`);
  const boundaryMtime = new Date();
  utimesSync(STAMP, boundaryMtime, boundaryMtime);
  const startBoundary = await arm("trigger-start-boundary");
  assert(startBoundary, "the trigger treats a start 30s inside the gap as due inside the tolerance");
  assert(await waitForGone(LOCK, 5000), "the boundary trigger releases the lock after the run");

  const tooFreshSeconds = Math.floor((Date.now() - 24 * 60 * 60 * 1000 + 20 * 60 * 1000) / 1000);
  writeFileSync(STAMP, `rc=0\nat=2026-11-29 00:00:00\nstarted=${tooFreshSeconds}\n`);
  const tooFreshMtime = new Date();
  utimesSync(STAMP, tooFreshMtime, tooFreshMtime);
  const startTooFresh = await arm("trigger-start-too-fresh");
  assert(!startTooFresh, "the trigger keeps a start 20m inside the gap");

  process.env.TAWASSUL_DB_GAP_SECONDS = "0";
  const envWins = await arm("trigger-gap-env");
  assert(envWins, "the trigger lets the environment gap win over the marker");
  assert(await waitForGone(LOCK, 5000), "the trigger releases the lock after an environment-gap run");
  delete process.env.TAWASSUL_DB_GAP_SECONDS;

  writeFileSync(markerFile, `${JSON.stringify({ gapSeconds: "soon" })}\n`);
  freshStamp();
  const malformed = await arm("trigger-gap-malformed");
  assert(!malformed, "the trigger falls back to 86400 when the marker gap is malformed");
  rmSync(markerFile, { force: true });

  rmSync(STAMP, { force: true });
  mkdirSync(LOCK, { recursive: true });
  writeFileSync(join(LOCK, "pid"), "999999\n");
  const deadOwner = await arm("dead-owner");
  assert(deadOwner, "a lock held by a dead pid is reclaimed and the lane runs");
  assert(await waitForGone(LOCK, 5000), "the trigger releases the reclaimed lock after the child exits");

  rmSync(STAMP, { force: true });
  mkdirSync(LOCK, { recursive: true });
  writeFileSync(join(LOCK, "pid"), `${process.pid}\n`);
  const liveOwner = await arm("live-owner");
  assert(!liveOwner, "a lock held by a live pid is not reclaimed");
  assert(existsSync(LOCK), "the live lock is left in place");
  rmSync(LOCK, { recursive: true, force: true });

  rmSync(STAMP, { force: true });
  mkdirSync(LOCK, { recursive: true });
  const freshUntagged = await arm("fresh-untagged");
  assert(!freshUntagged, "a fresh lock without a pid file is not reclaimed");
  rmSync(LOCK, { recursive: true, force: true });

  rmSync(STAMP, { force: true });
  mkdirSync(LOCK, { recursive: true });
  const old = new Date(Date.now() - 4 * 60 * 60 * 1000);
  utimesSync(LOCK, old, old);
  const staleUntagged = await arm("stale-untagged");
  assert(staleUntagged, "an old lock without a pid file is reclaimed");
  assert(await waitForGone(LOCK, 5000), "the trigger releases the pid-less lock it reclaimed");

  rmSync(STAMP, { force: true });
  mkdirSync(LOCK, { recursive: true });
  writeFileSync(join(LOCK, "pid"), "999999\n");
  mkdirSync(`${LOCK}.reclaim`, { recursive: true });
  writeFileSync(join(`${LOCK}.reclaim`, "pid"), "999998\n");
  const staleMutex = await arm("stale-mutex");
  assert(staleMutex, "a stale reclaim mutex is cleared and the lane runs");
  assert(await waitForGone(LOCK, 5000), "the stale-mutex recovery releases the lock");

  rmSync(STAMP, { force: true });
  const evidence = join(ROOT, "concurrent.evidence");
  rmSync(evidence, { force: true });
  process.env.TAWASSUL_PROOF_EVIDENCE = evidence;
  const firstHandle = armDbMaintenanceTrigger(proofDir);
  const secondHandle = armDbMaintenanceTrigger(proofDir);
  const concurrentRan = await waitFor(evidence, 5000);
  const concurrentGone = await waitForGone(LOCK, 5000);
  const concurrentRuns = existsSync(evidence)
    ? readFileSync(evidence, "utf-8")
        .split("\n")
        .filter((line) => line.trim() !== "").length
    : 0;
  assert(
    concurrentRan && concurrentGone && concurrentRuns === 1,
    "two concurrent actors never both run",
  );
  const leftovers = readdirSync(STAMP_DIR).filter((name) => name.startsWith("trigger.lock"));
  assert(leftovers.length === 0, "a clean lock directory remains after every trigger run");
  firstHandle?.dispose();
  secondHandle?.dispose();
  const disposable = armDbMaintenanceTrigger(proofDir);
  assert(disposable !== undefined, "an enabled trigger returns a handle");
  disposable?.dispose();

  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let pollDelay = -1;
  writeFileSync(markerFile, `${JSON.stringify({ gapSeconds: 86400 })}\n`);
  freshStamp();
  (globalThis as unknown as { setTimeout: unknown }).setTimeout = ((_fn: unknown, delay: number) => {
    pollDelay = delay;
    return { unref: () => undefined, ref: () => undefined };
  }) as unknown;
  (globalThis as unknown as { clearTimeout: unknown }).clearTimeout = (() => undefined) as unknown;
  try {
    const fakeTimer = armDbMaintenanceTrigger(proofDir);
    assert(fakeTimer !== undefined, "the enabled trigger returns a handle under the fake clock");
    assert(
      pollDelay > 24 * 60 * 60 * 1000 - 2000 && pollDelay <= 24 * 60 * 60 * 1000,
      "the maintenance poll is scheduled within the 24h gap",
    );
    fakeTimer?.dispose();

    const lastRun = new Date(Date.now() - 23 * 60 * 60 * 1000);
    writeFileSync(STAMP, `rc=0\nstarted=${Math.floor(lastRun.getTime() / 1000)}\n`);
    utimesSync(STAMP, lastRun, lastRun);
    pollDelay = -1;
    const gap47 = armDbMaintenanceTrigger(proofDir);
    assert(gap47 !== undefined, "the trigger arms after a 23h-old run");
    assert(
      pollDelay >= 3500000 && pollDelay <= 3700000,
      `a 23h-old run schedules the remaining hour, not a fresh 24h (got ${pollDelay})`,
    );
    gap47?.dispose();
  } finally {
    (globalThis as unknown as { setTimeout: unknown }).setTimeout = realSetTimeout;
    (globalThis as unknown as { clearTimeout: unknown }).clearTimeout = realClearTimeout;
  }
  rmSync(markerFile, { force: true });
  delete process.env.TAWASSUL_DB_SCRIPT;
}

try {
  schedulerStamps();
  stampKeyCases();
  multiDbCases();
  gateCases();
  shellGapCases();
  envCases();
  stickyFailureCase();
  await triggerCases();
  console.log(
    `PROOF PASS: the scheduled lane stamps only real runs and one gap source and lock protocol govern both actors (${passed} assertions)`,
  );
} catch (e) {
  if (!String((e as Error)?.message ?? "").includes("PROOF FAIL")) {
    console.error(`PROOF FAIL: ${(e as Error)?.message ?? e}`);
    process.exitCode = 1;
  }
} finally {
  rmSync(ROOT, { recursive: true, force: true });
}
