import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sourceDigest } from "./source-digest.ts";
import {
  HMAC_KEY_FILE,
  dependencyProbeCommand,
  installLane,
  operatorKeyProblem,
  usesPosixDatabaseLane,
  windowsAclPath,
  windowsKeyAclArgv,
  windowsKeyDirectory,
} from "../src/core/install-lane.ts";
import { hostProbeCommand } from "../src/core/install-host.ts";
import { durableWriteFile } from "../src/core/install-write.ts";
import {
  HOST_AUDITED as HOST_AUDITED_VERSION,
  HOST_FLOOR,
  compareHostVersions,
  parseHostVersion,
} from "../src/core/host-floor.ts";
import { v2DataRoot } from "../src/utils/state-paths.ts";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const GLOBAL_BUNDLE = join(REPO, "dist", "global.js");
const PROJECT_BUNDLE = join(REPO, ".opencode", "plugins", "tawassul.js");
const HOME = process.env.HOME?.trim() || homedir();
const HOST_MIN = HOST_FLOOR;
const HOST_AUDITED = HOST_AUDITED_VERSION;
const HOST_AUDITED_MAJOR = 2;
const HOST_OVERRIDE = process.env.TAWASSUL_OPENCODE_VERSION?.trim();
const PLUGIN_ID = "tawassul-v2";
const MARKER_NAME = "VERSION";
const REPO_PACKAGE = JSON.parse(readFileSync(join(REPO, "package.json"), "utf-8")) as {
  version?: string;
};

type AssetSpec = { id: string; relative: string };
type ResolvedAsset = AssetSpec & { source: string; dest: string };
type AssetRecord = { path: string; sha256: string; bytes: number };
type Marker = {
  package?: string;
  version?: string;
  host?: string;
  sourceSha?: string;
  contentSha?: string;
  bundle?: AssetRecord;
  wasm?: Record<string, AssetRecord>;
  db?: Record<string, AssetRecord>;
  preflight?: Record<string, string>;
  trigger?: string;
  cron?: "none" | "owned";
  installedAt?: string;
};
type Host = { bin: string; version: string };

const ASSETS: AssetSpec[] = [
  { id: "web-tree-sitter", relative: join("web-tree-sitter", "web-tree-sitter.wasm") },
  { id: "tree-sitter-javascript", relative: join("tree-sitter-javascript", "tree-sitter-javascript.wasm") },
  { id: "tree-sitter-typescript", relative: join("tree-sitter-typescript", "tree-sitter-typescript.wasm") },
  { id: "tree-sitter-tsx", relative: join("tree-sitter-typescript", "tree-sitter-tsx.wasm") },
];

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith("--")));
const KNOWN_FLAGS = new Set([
  "--install",
  "--uninstall",
  "--verify",
  "--purge",
  "--force",
  "--dry-run",
  "--takeover",
  "--yes",
  "--help",
  "-h",
]);

function fail(message: string): never {
  console.error(`install-global: ${message}`);
  process.exit(2);
}

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function readSourceSha(text: string): string | undefined {
  const match = text.match(/TAWASSUL_SOURCE_SHA=([0-9a-f]{7,40})/);
  return match?.[1];
}

function readContentSha(text: string): string | undefined {
  const match = text.match(/TAWASSUL_CONTENT_SHA=([0-9a-f]{64})/);
  return match?.[1];
}

function configBase(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  return xdg ? resolve(xdg) : resolve(HOME, ".config");
}

function globalConfigDir(): string {
  const override = process.env.TAWASSUL_GLOBAL_DIR?.trim();
  return override ? resolve(override) : resolve(configBase(), "opencode");
}

const GLOBAL_DIR = globalConfigDir();
const PLUGIN_DIR = join(GLOBAL_DIR, "plugins");
const TARGET = join(PLUGIN_DIR, "tawassul.js");
const LEGACY_PACKAGE = join(PLUGIN_DIR, "tawassul");
const RUNTIME = join(GLOBAL_DIR, "tawassul-runtime");
const WASM_DIR = join(RUNTIME, "wasm");
const DB_DIR = join(RUNTIME, "db");
const MARKER_FILE = join(RUNTIME, MARKER_NAME);

const DB_SHIP: Array<{ id: string; file: string }> = [
  { id: "maintenance", file: "opencode-db-maintenance.sh" },
  { id: "guard", file: "guard-db-generation.sh" },
  { id: "scheduled", file: "opencode-db-scheduled.sh" },
  { id: "db-env", file: "db-env.sh" },
  { id: "doctor", file: "doctor-v2.sh" },
];
function dbShipSource(item: { file: string }): string {
  return join(REPO, "scripts", item.file);
}

function markerPath(path: string): string {
  return relative(GLOBAL_DIR, path).split(sep).join("/");
}

function fromMarker(path: string): string {
  return resolve(GLOBAL_DIR, path);
}

function parseVersion(text: string): string | undefined {
  const match = text.match(/(\d+\.\d+\.\d+)/);
  return match?.[1];
}

function isSupportedHost(version: string): boolean {
  const parts = parseHostVersion(version);
  if (!parts) return false;
  if (compareHostVersions(version, HOST_MIN) < 0) return false;
  return HOST_OVERRIDE ? version === HOST_OVERRIDE : true;
}

function overrideRangeError(): string | undefined {
  if (!HOST_OVERRIDE) return undefined;
  const parts = parseHostVersion(HOST_OVERRIDE);
  if (!parts) {
    return `TAWASSUL_OPENCODE_VERSION=v${HOST_OVERRIDE} is not a semantic version`;
  }
  if (compareHostVersions(HOST_OVERRIDE, HOST_MIN) < 0) {
    return `TAWASSUL_OPENCODE_VERSION=v${HOST_OVERRIDE} is outside the supported range >=${HOST_MIN}`;
  }
  return undefined;
}

function hostRange(): string {
  return HOST_OVERRIDE
    ? `the pinned v${HOST_OVERRIDE}`
    : `a supported host v>=${HOST_MIN} (audited v${HOST_AUDITED}; newer majors run untested)`;
}

function hostWarning(version: string): string | undefined {
  if (HOST_OVERRIDE || !isSupportedHost(version)) return undefined;
  if (compareHostVersions(version, HOST_AUDITED) > 0) {
    const major = parseHostVersion(version)?.[0] ?? HOST_AUDITED_MAJOR;
    if (major > HOST_AUDITED_MAJOR) {
      return `host v${version} is a newer major than the audited v${HOST_AUDITED}; installing in untested mode — the plugin probes host capabilities at init and reports any missing domain`;
    }
    return `host v${version} is newer than the audited v${HOST_AUDITED}; run npm run check:upstream`;
  }
  return undefined;
}

function readHost(bin: string): Host | undefined {
  if (!existsSync(bin)) return undefined;
  const probe = hostProbeCommand(bin, process.platform, process.env);
  const result = spawnSync(probe.command, probe.args, {
    encoding: "utf-8",
    timeout: 5_000,
    shell: probe.shell,
  });
  if (result.status !== 0) return undefined;
  const version = parseVersion(`${result.stdout ?? ""}${result.stderr ?? ""}`);
  return version ? { bin, version } : undefined;
}

export function hostCandidates(): string[] {
  const out: string[] = [];
  const explicit = process.env.OPENCODE_BIN?.trim();
  if (explicit) out.push(resolve(explicit));
  const desktopRoots = [
    join(HOME, ".config", "ai.opencode.desktop", "cli"),
    join(HOME, "Library", "Application Support", "ai.opencode.desktop", "cli"),
  ];
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (localAppData) desktopRoots.push(join(localAppData, "ai.opencode.desktop", "cli"));
  for (const desktop of desktopRoots) {
    if (!existsSync(desktop)) continue;
    for (const entry of readdirSync(desktop).sort()) {
      out.push(join(desktop, entry, "opencode-cli"));
      out.push(join(desktop, entry, "opencode-cli.exe"));
    }
  }
  const desktopResources: string[] = [];
  if (localAppData) {
    desktopResources.push(
      join(localAppData, "Programs", "ai.opencode.desktop", "resources", "opencode-cli.exe"),
    );
  }
  const programFiles = process.env.ProgramFiles?.trim();
  if (programFiles) {
    desktopResources.push(join(programFiles, "ai.opencode.desktop", "resources", "opencode-cli.exe"));
  }
  for (const candidate of desktopResources) out.push(candidate);
  const names = ["opencode", "opencode.cmd", "opencode.exe"];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const name of names) out.push(join(dir, name));
  }
  return [...new Set(out)];
}

export function hosts(): Host[] {
  const found: Host[] = [];
  for (const candidate of hostCandidates()) {
    const host = readHost(candidate);
    if (host) found.push(host);
  }
  return found;
}

function checkHosts(): Host {
  const overrideError = overrideRangeError();
  if (overrideError) fail(overrideError);
  const all = hosts();
  const found = all.filter((host) => isSupportedHost(host.version));
  for (const host of all) {
    if (isSupportedHost(host.version)) continue;
    console.warn(`install-global: ignoring ${host.bin} (v${host.version}); expected ${hostRange()}`);
  }
  if (found.length === 0) {
    if (all.length > 0) {
      fail(`no supported OpenCode host found; expected ${hostRange()}`);
    }
    const fallback = HOST_OVERRIDE ?? HOST_AUDITED;
    console.warn(`install-global: no OpenCode host found; installing for v${fallback}`);
    return { bin: "", version: fallback };
  }
  found.sort((left, right) => compareHostVersions(right.version, left.version));
  const selected = found[0]!;
  const warning = hostWarning(selected.version);
  if (warning) console.warn(`install-global: ${warning}`);
  return selected;
}

function refuseLegacyPackage(): void {
  if (existsSync(LEGACY_PACKAGE)) {
    fail(
      `legacy package-directory install present: ${LEGACY_PACKAGE} ` +
        "(remove it before installing the flat self-contained file)",
    );
  }
}

function projectDuplicatePaths(): string[] {
  const dirs = [
    resolve(process.cwd(), ".opencode", "plugin"),
    resolve(process.cwd(), ".opencode", "plugins"),
  ];
  const ownEntry = resolve(REPO, ".opencode", "plugins", "tawassul.js");
  const fromRepoRoot = resolve(process.cwd()) === resolve(REPO);
  const found: string[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!/\.(?:ts|js|mjs|cjs)$/.test(name)) continue;
      const candidate = join(dir, name);
      if (fromRepoRoot && resolve(candidate) === ownEntry) continue;
      let entry;
      try {
        entry = statSync(candidate);
      } catch {
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      let text = "";
      try {
        text = readFileSync(candidate, "utf-8");
      } catch {
        continue;
      }
      if (text.includes(PLUGIN_ID) || /^tawassul(?:-v2)?\.(?:ts|js|mjs|cjs)$/u.test(name)) {
        found.push(candidate);
      }
    }
  }
  return found;
}

function refuseProjectDuplicate(): void {
  const duplicates = projectDuplicatePaths();
  if (duplicates.length === 0) return;
  fail(
    `a project copy of this plugin exists at ${duplicates.join(", ")} while the global target is ${TARGET} — ` +
      "the plugin would be loaded twice. Remove the project copy, or run this installer from another directory.",
  );
}

function noteRepoOwnEntry(): void {
  const ownEntry = resolve(REPO, ".opencode", "plugins", "tawassul.js");
  const fromRepoRoot = resolve(process.cwd()) === resolve(REPO);
  if (!fromRepoRoot || !existsSync(ownEntry)) return;
  console.log(
    "install-global: this tree keeps its own project entry at .opencode/plugins/tawassul.js; " +
      "the project copy supersedes the global copy when this repository is opened",
  );
}

const OWNER_FILE = join(GLOBAL_DIR, "tawassul-install-owner");

function readOwner(): string | undefined {
  if (!existsSync(OWNER_FILE)) return undefined;
  try {
    const value = readFileSync(OWNER_FILE, "utf-8").trim();
    return value.length > 0 ? value : undefined;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
    throw e;
  }
}

function claimOwnership(): void {
  const owner = readOwner();
  if (owner === REPO) return;
  if (owner !== undefined && existsSync(owner) && !flags.has("--takeover")) {
    fail(
      `another Tawassul v2 tree owns the global install: ${owner}. ` +
        "Pass --takeover to transfer ownership here, or run that tree's installer.",
    );
  }
  if (owner !== undefined) {
    console.log(
      existsSync(owner)
        ? `install-global: taking over the global install from ${owner}`
        : `install-global: the recorded owner ${owner} is gone — transferring ownership here`,
    );
  }
  writeAtomic(OWNER_FILE, `${REPO}\n`);
}

function refuseForeignOwner(): void {
  const owner = readOwner();
  if (owner === undefined || owner === REPO) return;
  if (existsSync(owner) && !flags.has("--takeover")) {
    fail(
      `another Tawassul v2 tree owns the global install: ${owner}. ` +
        "Pass --takeover to transfer ownership here, or run that tree's installer.",
    );
  }
}

function releaseOwnership(): void {
  const owner = readOwner();
  if (owner === undefined) return;
  if (owner !== REPO) {
    console.log(`install-global: the owner record points at ${owner} — left untouched`);
    return;
  }
  rmSync(OWNER_FILE, { force: true });
}

function readMarker(): Marker | undefined {
  let text: string;
  try {
    text = readFileSync(MARKER_FILE, "utf-8");
  } catch {
    return undefined;
  }
  let marker: Marker;
  try {
    const parsed = JSON.parse(text) as Marker;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    marker = parsed;
  } catch {
    return undefined;
  }
  if ((text.match(/"cron"\s*:/g) ?? []).length !== 1) {
    return { ...marker, cron: undefined };
  }
  return marker;
}

function requireBundle(): {
  bytes: Buffer;
  sha: string;
  sourceSha: string | undefined;
  contentSha: string | undefined;
} {
  if (!existsSync(GLOBAL_BUNDLE)) {
    fail(`missing ${GLOBAL_BUNDLE}; run npm run build first`);
  }
  const bytes = readFileSync(GLOBAL_BUNDLE);
  const text = bytes.toString("utf8");
  const bare = text.match(
    /(?:from|import\()\s*["'](?:@opencode|zod|web-tree-sitter|effect)(?:\/[^"']*)?["']/,
  );
  if (bare) {
    fail(`dist/global.js is not self-contained: ${bare[0]}`);
  }
  return {
    bytes,
    sha: hash(bytes),
    sourceSha: readSourceSha(text),
    contentSha: readContentSha(text),
  };
}

function assertBundleMatchesSource(contentSha: string | undefined): void {
  if (!contentSha) {
    fail("dist/global.js has no content digest; run npm run build to refresh it");
  }
  const live = sourceDigest();
  if (contentSha !== live) {
    fail(
      `dist/global.js was built from different sources (bundle ${contentSha.slice(0, 12)} vs tree ${live.slice(0, 12)}); ` +
        "run npm run build before installing",
    );
  }
}

function assetRoots(): string[] {
  const override = process.env.TAWASSUL_ASSET_ROOTS?.trim();
  if (override) {
    const roots = override
      .split(delimiter)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => resolve(entry));
    if (roots.length > 0) return roots;
  }
  return [join(REPO, "node_modules"), join(REPO, ".opencode", "node_modules")];
}

function locateAssets(): { resolved: ResolvedAsset[]; missing: AssetSpec[] } {
  const roots = assetRoots();
  const resolved: ResolvedAsset[] = [];
  const missing: AssetSpec[] = [];
  for (const asset of ASSETS) {
    let source: string | undefined;
    for (const root of roots) {
      const candidate = join(root, asset.relative);
      if (existsSync(candidate)) {
        source = candidate;
        break;
      }
    }
    if (source) {
      resolved.push({ ...asset, source, dest: join(WASM_DIR, asset.relative) });
    } else {
      missing.push(asset);
    }
  }
  return { resolved, missing };
}

function resolveAssets(): ResolvedAsset[] {
  const scan = locateAssets();
  if (scan.missing.length > 0) {
    fail(
      `missing wasm assets: ${scan.missing.map((asset) => asset.id).join(", ")}; ` +
        `run npm install in ${REPO}`,
    );
  }
  return scan.resolved;
}

function assetRecords(assets: ResolvedAsset[]): Record<string, AssetRecord> {
  const records: Record<string, AssetRecord> = {};
  for (const asset of assets) {
    const bytes = readFileSync(asset.source);
    records[asset.id] = {
      path: markerPath(asset.dest),
      sha256: hash(bytes),
      bytes: bytes.length,
    };
  }
  return records;
}

function writeAtomic(file: string, data: string | Buffer, mode = 0o600): void {
  durableWriteFile(file, data, mode);
}

function dbRecords(): Record<string, AssetRecord> {
  const records: Record<string, AssetRecord> = {};
  if (!usesPosixDatabaseLane(installLane(process.platform))) return records;
  for (const item of DB_SHIP) {
    const bytes = readFileSync(dbShipSource(item));
    records[item.id] = {
      path: markerPath(join(DB_DIR, item.file)),
      sha256: hash(bytes),
      bytes: bytes.length,
    };
  }
  return records;
}

function depPresent(bin: string): boolean {
  try {
    execFileSync(dependencyProbeCommand(process.platform), [bin], { stdio: "pipe", timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

function preflightMarks(): Record<string, string> {
  const deps: Array<[string, boolean]> = [
    ["sqlite3", true],
    ["timeout", false],
    ["python3", false],
    ["free", true],
    ["fuser", false],
  ];
  const marks: Record<string, string> = {};
  for (const [bin] of deps) {
    marks[bin] = depPresent(bin) ? "present" : "missing";
  }
  return marks;
}

function preflightLaptop(): void {
  const lane = installLane(process.platform);
  if (lane === "windows") {
    console.log("install-global: Windows preflight — native lane, database maintenance and triggers unavailable");
    console.log("install-global: the key directory ACL is restricted with icacls; no POSIX mode is claimed");
    return;
  }
  const marks = preflightMarks();
  if (lane === "macos") {
    console.log("install-global: macOS preflight — manual lane, no automation claim (P4 pending)");
    for (const [bin, state] of Object.entries(marks)) {
      console.log(`  ${bin}: ${state}`);
    }
    return;
  }
  const bounded = marks.timeout === "present" || marks.python3 === "present";
  const hardGaps: string[] = [];
  if (marks.sqlite3 !== "present") hardGaps.push("sqlite3 (sqlite3 package — every probe and mutation refuses without it)");
  if (!bounded) hardGaps.push("timeout or python3 (the guard refuses unbounded queries without one)");
  if (marks.free !== "present") hardGaps.push("free (procps — the space gate refuses without it)");
  for (const gap of hardGaps) {
    fail(`install-global: missing hard dependency: ${gap}`);
  }
  if (marks.fuser !== "present") {
    console.warn("install-global: fuser (psmisc) is missing — the default run and --event-only refuse without it; only the VACUUM-skip degrade is_soft.");
  }
  for (const [bin, state] of Object.entries(marks)) {
    console.log(`  dep ${bin}: ${state}`);
  }
}

function dbPathSafe(path: string): boolean {
  return !/[\x00-\x1f\x7f"'`$%\\]/.test(path);
}

function resolveDbPath(): string {
  const opencodeDb = process.env.OPENCODE_DB;
  const dataHome = process.env.XDG_DATA_HOME || join(HOME, ".local", "share");
  const resolved = opencodeDb || join(dataHome, "opencode", "opencode.db");
  if (!dbPathSafe(resolved)) {
    fail(`unsupported character in the database path: ${resolved}`);
  }
  return resolved;
}

function dbSmoke(resolved: string): void {
  const maint = join(DB_DIR, "opencode-db-maintenance.sh");
  if (!resolved || !existsSync(resolved)) {
    console.log(`install-global: smoke skipped — no DB yet at ${resolved || "(unresolved)"}`);
    return;
  }
  try {
    execFileSync("bash", [maint, "--db", resolved, "--check"], { stdio: "pipe", timeout: 240000 });
    console.log(`install-global: smoke ok (--check against ${resolved})`);
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string };
    fail(
      `install-global: smoke --check failed against ${resolved}: ${String(err.stdout ?? "")}${String(err.stderr ?? "")}`,
    );
  }
}

const TRIGGER_TAG = "tawassul-db-maintenance";
const TRIGGER_OWNER = "install-global";
const MAINTENANCE_OWNER = "install.sh-db-maintenance";
const MAINTENANCE_FILE = join(DB_DIR, "MAINTENANCE");
const TRIGGER_UNITS = {
  service: "tawassul-db-maintenance.service",
  timer: "tawassul-db-maintenance.timer",
};

function triggerMode(): "off" | "systemd" | "cron" | "manual" | "auto" {
  const value = process.env.TAWASSUL_REGISTER_TRIGGERS?.trim().toLowerCase();
  if (value === "off" || value === "systemd" || value === "cron" || value === "manual") return value;
  return "auto";
}

function systemdUnitDir(): string {
  return join(configBase(), "systemd", "user");
}

function systemdUnitPath(name: string): string {
  return join(systemdUnitDir(), name);
}

function scheduledPath(): string {
  return join(DB_DIR, "opencode-db-scheduled.sh");
}

function maintenanceLane(): boolean {
  try {
    const marker = JSON.parse(readFileSync(MAINTENANCE_FILE, "utf-8")) as { package?: unknown; lane?: unknown };
    return marker.package === PLUGIN_ID && marker.lane === "install.sh --db-maintenance";
  } catch {
    return false;
  }
}

function unitStamp(path: string): string | undefined {
  try {
    const first = (readFileSync(path, "utf-8").split("\n", 1)[0] ?? "").trim();
    const match = first.match(/^# tawassul-owner: (.+)$/);
    return match?.[1]?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function unitShapeOurs(path: string): boolean {
  try {
    const text = readFileSync(path, "utf-8");
    if (!text.includes("Description=Tawassul v2 DB maintenance")) return false;
    if (path === systemdUnitPath(TRIGGER_UNITS.timer)) {
      return /^\[Timer\]$/m.test(text) && /^OnCalendar=/m.test(text);
    }
    return text.includes(scheduledPath());
  } catch {
    return false;
  }
}

function taggedCronLine(line: string): boolean {
  const normalized = line.replace(/\r+$/, "");
  return new RegExp(`# ${TRIGGER_TAG}(?:[ \\t]+owner=[^ \\t]*)?[ \\t]*$`).test(normalized);
}

function cronOwner(line: string): string | undefined {
  if (!taggedCronLine(line)) return undefined;
  const normalized = line.replace(/\r+$/, "");
  const match = normalized.match(new RegExp(`# ${TRIGGER_TAG} owner=([^ \\t]*)`));
  return match?.[1] || undefined;
}

function cronShapeOurs(line: string): boolean {
  return taggedCronLine(line) && line.includes(scheduledPath()) && line.includes("--run");
}

function markerProvesDb(marker: Marker | undefined): boolean {
  return marker?.package === PLUGIN_ID && Object.keys(marker.db ?? {}).length > 0;
}

function printCleanup(owner: string): void {
  console.log(`install-global: remove the ${TRIGGER_TAG} schedule owned by ${owner} with:`);
  console.log(`  systemctl --user disable --now ${TRIGGER_UNITS.timer}`);
  console.log(
    `  rm -f ${shellQuote(systemdUnitPath(TRIGGER_UNITS.service))} ${shellQuote(systemdUnitPath(TRIGGER_UNITS.timer))}`,
  );
  console.log("  systemctl --user daemon-reload");
  console.log(`  crontab -l | grep -vF ${shellQuote(`# ${TRIGGER_TAG} owner=${owner}`)} | crontab -`);
}

function unitContentSafe(script: string): boolean {
  return !/["%\n\r]/.test(script);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function systemdQuote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function triggerPrefix(dbPath: string): string[] {
  return dbPath.length > 0 ? [`OPENCODE_DB=${dbPath}`] : [];
}

function runTriggerCommand(cmd: string, args: string[], input?: string): number {
  const result = spawnSync(cmd, args, { encoding: "utf-8", timeout: 15_000, ...(input === undefined ? {} : { input }) });
  return result.status ?? -1;
}

function removeUnitFiles(): void {
  rmSync(systemdUnitPath(TRIGGER_UNITS.service), { force: true });
  rmSync(systemdUnitPath(TRIGGER_UNITS.timer), { force: true });
  console.log(`install-global: removed ${TRIGGER_UNITS.service} and ${TRIGGER_UNITS.timer} under ${systemdUnitDir()}`);
}

function writeUnitFiles(script: string, dbPath: string): void {
  mkdirSync(systemdUnitDir(), { recursive: true, mode: 0o755 });
  const environment = dbPath.length > 0 ? [`Environment=${systemdQuote(`OPENCODE_DB=${dbPath}`)}`] : [];
  writeAtomic(
    systemdUnitPath(TRIGGER_UNITS.service),
    [
      `# tawassul-owner: ${TRIGGER_OWNER}`,
      "[Unit]",
      "Description=Tawassul v2 DB maintenance lane",
      "",
      "[Service]",
      "Type=oneshot",
      ...environment,
      `ExecStart=/usr/bin/env bash ${systemdQuote(script)} --run`,
      "",
    ].join("\n"),
    0o644,
  );
  writeAtomic(
    systemdUnitPath(TRIGGER_UNITS.timer),
    [
      `# tawassul-owner: ${TRIGGER_OWNER}`,
      "[Unit]",
      "Description=Tawassul v2 DB maintenance schedule",
      "",
      "[Timer]",
      "OnCalendar=*-*-* 04:17:00 UTC",
      "RandomizedDelaySec=600",
      "Persistent=true",
      "",
      "[Install]",
      "WantedBy=timers.target",
      "",
    ].join("\n"),
    0o644,
  );
}

function trySystemd(script: string, dbPath: string): string | undefined {
  if (!unitContentSafe(script)) return undefined;
  writeUnitFiles(script, dbPath);
  if (runTriggerCommand("systemctl", ["--user", "daemon-reload"]) !== 0) {
    removeUnitFiles();
    return undefined;
  }
  if (runTriggerCommand("systemctl", ["--user", "enable", "--now", "tawassul-db-maintenance.timer"]) !== 0) {
    removeUnitFiles();
    return undefined;
  }
  return "systemd";
}

function cronLine(script: string, dbPath: string): string {
  const prefix = triggerPrefix(dbPath)
    .map((entry) => `${entry.split("=")[0]}=${shellQuote(entry.slice(entry.indexOf("=") + 1))}`)
    .join(" ");
  const env = prefix.length > 0 ? `${prefix} ` : "";
  return `17 4 * * * ${env}/usr/bin/env bash ${shellQuote(script)} --run # ${TRIGGER_TAG} owner=${TRIGGER_OWNER}`;
}

type CronListing = { ok: boolean; lines: Array<string>; reason?: "absent" | "unreadable" };

function readCrontab(): CronListing {
  const result = spawnSync("crontab", ["-l"], { encoding: "utf-8", timeout: 15_000 });
  if ((result.status ?? -1) === 0) {
    const lines = (result.stdout ?? "").split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    return { ok: true, lines };
  }
  if (result.error === undefined && /no crontab for/i.test(`${result.stderr ?? ""}`)) {
    return { ok: true, lines: [] };
  }
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    return { ok: false, lines: [], reason: "absent" };
  }
  return { ok: false, lines: [], reason: "unreadable" };
}

function writeCrontab(lines: Array<string>): boolean {
  const text = lines.length === 0 ? "" : `${lines.join("\n")}\n`;
  return runTriggerCommand("crontab", ["-"], text) === 0;
}

let cronAttempted = false;

function trustedCron(marker: Marker | undefined): "none" | "owned" | undefined {
  if (marker?.package !== PLUGIN_ID) return undefined;
  return marker.cron === "none" || marker.cron === "owned" ? marker.cron : undefined;
}

function crontabEvidence(): "none" | "owned" | undefined {
  const listing = readCrontab();
  if (!listing.ok) return undefined;
  for (const line of listing.lines) {
    if (!taggedCronLine(line)) continue;
    const owner = cronOwner(line);
    if (owner === TRIGGER_OWNER) return "owned";
    if (owner === undefined) return "owned";
  }
  return "none";
}

function resolveCronState(
  previous: Marker | undefined,
  fresh: boolean,
  attempted: boolean,
): "none" | "owned" {
  if (attempted) return "owned";
  const evidence = crontabEvidence();
  if (evidence !== undefined) return evidence;
  if (trustedCron(previous) === "none") return "none";
  if (fresh) return "none";
  return "owned";
}

function tryCron(script: string, dbPath: string): string | undefined {
  cronAttempted = true;
  if (!unitContentSafe(script)) return undefined;
  const listing = readCrontab();
  if (!listing.ok) return undefined;
  const lines = listing.lines;
  const wanted = cronLine(script, dbPath);
  const tagged = lines.filter(taggedCronLine);
  if (tagged.length === 1 && tagged[0] === wanted) return "cron";
  const kept = lines.filter((line) => !taggedCronLine(line));
  if (!writeCrontab([...kept, wanted])) return undefined;
  return "cron";
}

function removeUnits(): void {
  const paths = [systemdUnitPath(TRIGGER_UNITS.service), systemdUnitPath(TRIGGER_UNITS.timer)];
  if (!paths.some((path) => existsSync(path))) return;
  runTriggerCommand("systemctl", ["--user", "disable", "--now", TRIGGER_UNITS.timer]);
  removeUnitFiles();
  runTriggerCommand("systemctl", ["--user", "daemon-reload"]);
}

function removeOwnedCron(includeForeign: boolean): void {
  const listing = readCrontab();
  if (!listing.ok) {
    console.log(
      listing.reason === "absent"
        ? "install-global: crontab is unavailable; a previous cron entry, if any, was left in place"
        : "install-global: crontab could not be read; the previous cron entry was left in place",
    );
    return;
  }
  const marker = readMarker();
  const proven = markerProvesDb(marker) && !maintenanceLane();
  const lines = listing.lines;
  const drop = lines.filter((line) => {
    if (!taggedCronLine(line)) return false;
    const owner = cronOwner(line);
    if (owner === TRIGGER_OWNER) return true;
    if (includeForeign) return true;
    return owner === undefined && proven && cronShapeOurs(line);
  });
  if (drop.length === 0) return;
  const kept = lines.filter((line) => !drop.includes(line));
  if (writeCrontab(kept)) console.log(`install-global: removed ${drop.length} ${TRIGGER_TAG} cron line(s)`);
  else console.log("install-global: could not rewrite the crontab; the owned cron line remains");
}

type TriggerPlan = "off" | "manual" | "systemd" | "cron" | "auto";

function removeOwnedSchedule(): boolean {
  const listing = readCrontab();
  if (!listing.ok && listing.reason !== "absent") {
    console.log("install-global: crontab could not be read; the owned schedule, if any, was left untouched");
    return false;
  }
  const marker = readMarker();
  const proven = markerProvesDb(marker) && !maintenanceLane();
  const paths = [systemdUnitPath(TRIGGER_UNITS.service), systemdUnitPath(TRIGGER_UNITS.timer)];
  const present = paths.filter((path) => existsSync(path));
  const stamps = present.map((path) => unitStamp(path));
  const foreign = stamps.find((stamp) => stamp !== undefined && stamp !== TRIGGER_OWNER);
  const ownsAll =
    present.length > 0 &&
    stamps.every((stamp, index) => {
      if (stamp === TRIGGER_OWNER) return true;
      return stamp === undefined && proven && unitShapeOurs(present[index] as string);
    });
  if (foreign) {
    console.log(`install-global: left the ${TRIGGER_TAG} unit pair owned by ${foreign} in place`);
  } else if (ownsAll) {
    removeUnits();
  }
  if (!listing.ok) {
    console.log("install-global: crontab is unavailable; a previous cron line, if any, was left in place");
    return false;
  }
  const lines = listing.lines;
  const drop = lines.filter((line) => {
    if (!taggedCronLine(line)) return false;
    const owner = cronOwner(line);
    if (owner === TRIGGER_OWNER) return true;
    return owner === undefined && proven && cronShapeOurs(line);
  });
  if (drop.length === 0) return true;
  const kept = lines.filter((line) => !drop.includes(line));
  if (writeCrontab(kept)) {
    console.log(`install-global: removed ${drop.length} owned cron line(s)`);
    return true;
  }
  console.log("install-global: could not rewrite the crontab; the owned cron line remains");
  return false;
}

function foreignTrigger(
  marker: Marker | undefined,
): { owner: string; mechanisms: Array<"systemd" | "cron"> } | undefined {
  const proven = markerProvesDb(marker) && !maintenanceLane();
  const mechanisms: Array<"systemd" | "cron"> = [];
  let owner = "";
  for (const name of [TRIGGER_UNITS.service, TRIGGER_UNITS.timer]) {
    const path = systemdUnitPath(name);
    if (!existsSync(path)) continue;
    const stamp = unitStamp(path);
    if (stamp === TRIGGER_OWNER) continue;
    if (stamp === undefined && proven && unitShapeOurs(path)) continue;
    if (!owner) owner = stamp ?? "an unstamped unit";
    mechanisms.push("systemd");
  }
  for (const line of readCrontab().lines) {
    if (!taggedCronLine(line)) continue;
    const token = cronOwner(line);
    if (token === TRIGGER_OWNER) continue;
    if (token === undefined && proven && cronShapeOurs(line)) continue;
    if (!owner) owner = token ?? "an unstamped cron line";
    mechanisms.push("cron");
  }
  return owner ? { owner, mechanisms } : undefined;
}

function preflightTriggers(marker: Marker | undefined): TriggerPlan {
  const optOut = (process.env.TAWASSUL_DB_MAINTENANCE ?? "").trim().toLowerCase();
  if (optOut === "off" || optOut === "0" || optOut === "false" || optOut === "disabled") {
    console.log("install-global: TAWASSUL_DB_MAINTENANCE disables the schedule — the owned trigger will be removed");
    return "off";
  }
  const mode = triggerMode();
  if (mode === "off" || mode === "manual") {
    console.log(`install-global: trigger registration skipped (TAWASSUL_REGISTER_TRIGGERS=${mode})`);
    return "manual";
  }
  const foreign = foreignTrigger(marker);
  if (!foreign) return mode;
  if (!flags.has("--force")) {
    if (mode === "systemd" || mode === "cron") {
      fail(
        `install-global: a ${TRIGGER_TAG} schedule owned by ${foreign.owner} already exists; ` +
          `refusing to register ${mode} (pass --force to take it over)`,
      );
    }
    console.log(
      `install-global: a ${TRIGGER_TAG} schedule owned by ${foreign.owner} already exists — leaving the trigger manual`,
    );
    return "manual";
  }
  const mechanisms = [...new Set(foreign.mechanisms)];
  console.log(
    `install-global: taking over the ${TRIGGER_TAG} schedule owned by ${foreign.owner} (${mechanisms.join(", ")})`,
  );
  if (mode !== "auto") return mode;
  return mechanisms.includes("systemd") ? "systemd" : "cron";
}

function registerTriggers(plan: TriggerPlan, dbPath: string): string {
  if (plan === "off") {
    const removed = removeOwnedSchedule();
    console.log(
      removed
        ? "install-global: trigger registration skipped (TAWASSUL_DB_MAINTENANCE is off); the owned schedule was removed"
        : "install-global: trigger registration skipped (TAWASSUL_DB_MAINTENANCE is off); the owned schedule could not be fully removed",
    );
    return "off";
  }
  if (plan === "manual") {
    console.log("install-global: trigger registration skipped — the trigger stays manual");
    console.log(`install-global: run the lane manually with: bash ${shellQuote(scheduledPath())} --run`);
    return "manual";
  }
  if (!existsSync(scheduledPath())) {
    console.log("install-global: trigger registration skipped — scheduled script missing");
    return "manual";
  }
  const script = scheduledPath();
  if (plan === "systemd" || plan === "auto") {
    const systemd = trySystemd(script, dbPath);
    if (systemd) {
      removeOwnedCron(flags.has("--force"));
      console.log("install-global: registered systemd user timer tawassul-db-maintenance.timer");
      return systemd;
    }
    if (plan === "systemd") {
      console.log("install-global: systemd registration failed (TAWASSUL_REGISTER_TRIGGERS=systemd) — trigger is manual");
      return "manual";
    }
  }
  removeUnits();
  const cron = tryCron(script, dbPath);
  if (cron) {
    console.log("install-global: registered cron line (tagged) for the daily run");
    return cron;
  }
  if (plan === "cron") {
    console.log("install-global: cron registration failed (TAWASSUL_REGISTER_TRIGGERS=cron) — trigger is manual");
    return "manual";
  }
  console.log("install-global: no systemd or cron available — trigger is manual (the plugin still triggers at boot)");
  return "manual";
}

function uninstallTriggers(marker: Marker | undefined): boolean {
  const maintenance = maintenanceLane();
  const posix = usesPosixDatabaseLane(installLane(process.platform));
  const cron = trustedCron(marker);
  const listing = posix ? readCrontab() : { ok: true, lines: [] as Array<string> };
  if (posix && cron === "none") {
    if (!listing.ok) {
      console.log(
        "install-global: the marker proves this lane wrote no cron line; the crontab is unreadable, so no cron change is made",
      );
    }
  } else if (posix && !listing.ok) {
    if (flags.has("--dry-run")) {
      console.log("install-global: dry run — crontab could not be read; a real uninstall would refuse");
      return false;
    } else {
      fail("install-global: crontab could not be read; the uninstall was not performed");
    }
  }
  const proven = markerProvesDb(marker) && !maintenance;
  const unitPaths = [systemdUnitPath(TRIGGER_UNITS.service), systemdUnitPath(TRIGGER_UNITS.timer)];
  const units = unitPaths.filter((path) => existsSync(path));
  const stamps = units.map((path) => unitStamp(path));
  const foreignUnits = [
    ...new Set(stamps.filter((stamp): stamp is string => stamp !== undefined && stamp !== TRIGGER_OWNER)),
  ];
  const ownedUnits =
    units.length > 0 &&
    stamps.every((stamp, index) => {
      if (stamp === TRIGGER_OWNER) return true;
      return stamp === undefined && proven && unitShapeOurs(units[index] as string);
    });
  const unstampedUnits = units.some(
    (path, index) => stamps[index] === undefined && !(proven && unitShapeOurs(path)),
  );
  const lines = listing.ok ? listing.lines : [];
  const tagged = lines.filter(taggedCronLine);
  const ownedCron = tagged.filter((line) => {
    const owner = cronOwner(line);
    if (owner === TRIGGER_OWNER) return true;
    return owner === undefined && proven && cronShapeOurs(line);
  });
  const foreignOwners = [
    ...new Set(
      [...stamps, ...tagged.map((line) => cronOwner(line))].filter(
        (owner): owner is string => owner !== undefined && owner !== TRIGGER_OWNER,
      ),
    ),
  ];
  const unstampedCron = tagged.some((line) => !cronOwner(line) && !ownedCron.includes(line));
  const reportForeign = (): void => {
    for (const owner of foreignOwners) {
      if (owner === MAINTENANCE_OWNER && maintenance) {
        console.log(
          `install-global: the ${TRIGGER_TAG} schedule owned by ${owner} is preserved while ${MAINTENANCE_FILE} exists`,
        );
      } else {
        printCleanup(owner);
      }
    }
  };

  if (flags.has("--dry-run")) {
    if (ownedUnits) console.log(`install-global: dry run — would remove the ${TRIGGER_TAG} systemd timer`);
    if (ownedCron.length > 0) {
      console.log(`install-global: dry run — would remove ${ownedCron.length} tagged ${TRIGGER_TAG} cron line(s)`);
    }
    if (unstampedUnits) {
      console.log(`install-global: dry run — ${TRIGGER_UNITS.service} has no owner stamp and would be left untouched`);
    }
    if (unstampedCron) {
      console.log("install-global: dry run — a tagged cron line without an owner stamp would be left untouched");
    }
    reportForeign();
    return true;
  }
  if (unstampedCron) {
    fail("install-global: a tagged cron line has no owner stamp; the uninstall was not performed");
  }
  if (ownedCron.length > 0) {
    const kept = lines.filter((line) => !ownedCron.includes(line));
    if (!writeCrontab(kept)) {
      fail("install-global: the crontab could not be rewritten; the uninstall was not performed");
    }
    console.log(`install-global: removed ${ownedCron.length} tagged cron line(s)`);
  }
  if (foreignUnits.length > 0) {
    console.log(`install-global: the ${TRIGGER_TAG} unit pair is owned by ${foreignUnits.join(", ")} — left untouched`);
  } else if (ownedUnits) {
    runTriggerCommand("systemctl", ["--user", "disable", "--now", TRIGGER_UNITS.timer]);
    removeUnitFiles();
    runTriggerCommand("systemctl", ["--user", "daemon-reload"]);
  } else if (unstampedUnits) {
    console.log(`install-global: ${TRIGGER_UNITS.service} exists without an owner stamp — left untouched`);
  }
  reportForeign();
  return true;
}

function unstampedOwnedArtifact(marker: Marker | undefined): boolean {
  const proven = markerProvesDb(marker) && !maintenanceLane();
  if (!proven) return false;
  for (const name of [TRIGGER_UNITS.service, TRIGGER_UNITS.timer]) {
    const path = systemdUnitPath(name);
    if (existsSync(path) && unitStamp(path) === undefined && unitShapeOurs(path)) return true;
  }
  return readCrontab().lines.some(
    (line) => taggedCronLine(line) && cronOwner(line) === undefined && cronShapeOurs(line),
  );
}

function writeMarker(
  bundleSha: string,
  wasm: Record<string, AssetRecord>,
  db: Record<string, AssetRecord>,
  sourceSha: string | undefined,
  contentSha: string | undefined,
  host: string,
  trigger: string,
  cron: "none" | "owned",
): void {
  const bundleBytes = readFileSync(TARGET);
  const marker: Marker = {
    package: PLUGIN_ID,
    version: REPO_PACKAGE.version ?? "0.0.0",
    host,
    sourceSha,
    contentSha,
    bundle: {
      path: markerPath(TARGET),
      sha256: bundleSha,
      bytes: bundleBytes.length,
    },
    wasm,
    ...(Object.keys(db).length > 0 ? { db } : {}),
    preflight: usesPosixDatabaseLane(installLane(process.platform)) ? preflightMarks() : {},
    trigger,
    cron,
    installedAt: new Date().toISOString(),
  };
  writeAtomic(MARKER_FILE, `${JSON.stringify(marker, null, 2)}\n`);
}

function upToDate(
  marker: Marker | undefined,
  bundleSha: string,
  wasm: Record<string, AssetRecord>,
  sourceSha: string | undefined,
  contentSha: string | undefined,
  db: Record<string, AssetRecord>,
): boolean {
  if (!marker || marker.package !== PLUGIN_ID) return false;
  if (marker.version !== (REPO_PACKAGE.version ?? "0.0.0")) return false;
  if (!marker.host || !isSupportedHost(marker.host)) return false;
  if (marker.bundle?.sha256 !== bundleSha) return false;
  if (!existsSync(TARGET)) return false;
  if (hash(readFileSync(TARGET)) !== bundleSha) return false;
  if (sourceSha && marker.sourceSha !== sourceSha) return false;
  if (contentSha ? marker.contentSha !== contentSha : marker.contentSha !== undefined) return false;
  for (const asset of ASSETS) {
    const record = marker.wasm?.[asset.id];
    const want = wasm[asset.id];
    if (!record || !want || record.sha256 !== want.sha256 || record.path !== want.path) return false;
    const installed = fromMarker(record.path);
    if (!existsSync(installed) || hash(readFileSync(installed)) !== record.sha256) return false;
  }
  for (const [id, want] of Object.entries(db)) {
    const record = marker.db?.[id];
    if (!record || record.sha256 !== want.sha256 || record.path !== want.path) return false;
    const installed = fromMarker(record.path);
    if (!existsSync(installed) || hash(readFileSync(installed)) !== record.sha256) return false;
    if (!(statSync(installed).mode & 0o100)) return false;
  }
  return true;
}

function currentUserIdentity(): string | undefined {
  try {
    const result = spawnSync("whoami", ["/user", "/fo", "csv", "/nh"], { encoding: "utf-8", timeout: 15_000 });
    if (result.status !== 0) return undefined;
    const match = result.stdout.match(/"([^"]+)","(S-1-[0-9-]+)"/);
    return match?.[2] ? `*${match[2]}` : undefined;
  } catch {
    return undefined;
  }
}

function secureWindowsKeyDir(): void {
  const key = windowsKeyDirectory(process.env, homedir());
  const dir = key.dir;
  if (!key.managed) {
    console.log(`install-global: TAWASSUL_HMAC_KEY_DIR selects ${dir}; the key directory is operator-managed and left untouched`);
    return;
  }
  const identity = currentUserIdentity();
  if (!identity) {
    console.warn("install-global: could not resolve the current user SID — apply the key directory ACL with icacls manually");
    return;
  }
  try {
    mkdirSync(dir, { recursive: true });
  } catch (e) {
    console.warn(`install-global: cannot create the key directory ${dir}: ${(e as Error)?.message ?? e}`);
    return;
  }
  const argv = windowsKeyAclArgv(windowsAclPath(dir), identity);
  const cmd = argv[0] ?? "icacls";
  const result = spawnSync(cmd, argv.slice(1), { encoding: "utf-8", timeout: 30_000 });
  if (result.status !== 0) {
    const detail = (result.stderr ?? "").trim() || `exit ${result.status ?? "unknown"}`;
    console.warn(`install-global: icacls failed for ${dir}: ${detail}`);
    return;
  }
  console.log(`install-global: restricted the key directory ACL to the current user (${dir})`);
}

function assertKeyDirectoryUsable(): void {
  const dir = process.env.TAWASSUL_HMAC_KEY_DIR?.trim();
  if (!dir) return;
  const keyFile = resolve(dir, HMAC_KEY_FILE);
  const size = existsSync(keyFile) ? readFileSync(keyFile).length : null;
  const problem = operatorKeyProblem(process.env, size);
  if (problem) fail(problem);
}

function install(): void {
  assertKeyDirectoryUsable();
  const lane = installLane(process.platform);
  const posixDb = usesPosixDatabaseLane(lane);
  const maintenance = posixDb && maintenanceLane();
  const dbPath = posixDb && !maintenance ? resolveDbPath() : "";
  const host = checkHosts();
  refuseLegacyPackage();
  refuseProjectDuplicate();
  refuseForeignOwner();
  noteRepoOwnEntry();
  const bundle = requireBundle();
  const assets = resolveAssets();
  const wasm = assetRecords(assets);
  const existing = readMarker();
  const freshLane = maintenance ? !existsSync(MARKER_FILE) : !existsSync(MARKER_FILE) && !existsSync(DB_DIR);
  const db = posixDb && !maintenance ? dbRecords() : {};
  const staleWasm = staleWasmFiles(wasm);
  if (existsSync(TARGET) && !existing && !flags.has("--force")) {
    fail(`target exists without a Tawassul marker: ${TARGET} (use --force to replace)`);
  }
  if (existing && existing.package !== PLUGIN_ID && !flags.has("--force")) {
    fail(`target belongs to another plugin: ${TARGET}`);
  }
  if (!flags.has("--force")) assertBundleMatchesSource(bundle.contentSha);
  if (flags.has("--dry-run")) {
    console.log(
      `install-global: dry run — would write ${TARGET} (${bundle.bytes.length} bytes, ${bundle.sha.slice(0, 12)})`,
    );
    console.log(`install-global: dry run — would write ${assets.length} wasm assets under ${WASM_DIR}`);
    if (posixDb) {
      if (maintenance) {
        console.log(
          `install-global: dry run — ${MAINTENANCE_FILE} owns the database lane; no db scripts would be written`,
        );
      } else {
        console.log(`install-global: dry run — would write ${DB_SHIP.length} db scripts under ${DB_DIR}`);
      }
    } else {
      console.log("install-global: dry run — Windows lane stages no db scripts");
    }
    if (staleWasm.length > 0) {
      console.log(`install-global: dry run — would remove ${staleWasm.length} stale wasm file(s) under ${WASM_DIR}`);
    }
    return;
  }
  const triggerPlan = posixDb && !maintenance ? preflightTriggers(existing) : undefined;
  const mayWriteCron = posixDb && !maintenance && (triggerPlan === "cron" || triggerPlan === "auto");
  const pruned = pruneStaleWasm(wasm);
  if (pruned > 0) {
    console.log(`install-global: removed ${pruned} stale wasm file(s) under ${WASM_DIR}`);
  }
  const reconcile =
    triggerPlan === "off" || (triggerPlan !== undefined && triggerPlan !== "manual" && unstampedOwnedArtifact(existing));
  if (!reconcile && upToDate(existing, bundle.sha, wasm, bundle.sourceSha, bundle.contentSha, db)) {
    claimOwnership();
    console.log(
      `install-global: already installed at ${TARGET} ` +
        `(v${existing?.version ?? "unknown"}, ${bundle.sha.slice(0, 12)})`,
    );
    return;
  }
  try {
    mkdirSync(PLUGIN_DIR, { recursive: true, mode: 0o700 });
    mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
    if (posixDb && !maintenance) mkdirSync(DB_DIR, { recursive: true, mode: 0o700 });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code ?? "unknown";
    fail(
      `cannot create the runtime layout under ${RUNTIME} (${code}) — refusing to write ${TARGET}. ` +
        "A plain file may occupy that path, or it may be read-only; remove it or point TAWASSUL_GLOBAL_DIR elsewhere.",
    );
  }
  claimOwnership();
  if (existsSync(TARGET) && (!existing || existing.package !== PLUGIN_ID)) {
    const backup = `${TARGET}.pre-force-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    renameSync(TARGET, backup);
    console.log(`install-global: kept the previous target at ${backup}`);
  }
  writeAtomic(TARGET, bundle.bytes);
  for (const asset of assets) {
    mkdirSync(dirname(asset.dest), { recursive: true, mode: 0o700 });
    writeAtomic(asset.dest, readFileSync(asset.source));
  }
  if (posixDb && !maintenance) {
    for (const item of DB_SHIP) {
      writeAtomic(join(DB_DIR, item.file), readFileSync(dbShipSource(item)), 0o700);
    }
  }
  preflightLaptop();
  if (posixDb) {
    if (mayWriteCron) {
      try {
        writeMarker(
          bundle.sha,
          wasm,
          db,
          bundle.sourceSha,
          bundle.contentSha,
          host.version,
          existing?.trigger ?? "manual",
          "owned",
        );
      } catch (e) {
        fail(`cannot write ${MARKER_FILE}: ${(e as Error)?.message ?? e}`);
      }
    }
    cronAttempted = false;
    const trigger = maintenance ? "manual" : registerTriggers(triggerPlan ?? "manual", dbPath);
    const cron = resolveCronState(existing, freshLane, maintenance ? false : cronAttempted);
    writeMarker(bundle.sha, wasm, db, bundle.sourceSha, bundle.contentSha, host.version, trigger, cron);
    if (!maintenance) dbSmoke(dbPath);
  } else {
    secureWindowsKeyDir();
    writeMarker(bundle.sha, wasm, db, bundle.sourceSha, bundle.contentSha, host.version, "none", "none");
  }
  console.log(
    `install-global: installed ${TARGET} (v${REPO_PACKAGE.version ?? "0.0.0"}, ${bundle.sha.slice(0, 12)})`,
  );
  console.log(`install-global: installed ${assets.length} wasm assets under ${WASM_DIR}`);
  console.log("install-global: no opencode.json edit is needed; the host discovers this file");
}

function insideGlobalDir(path: string): boolean {
  const rel = relative(GLOBAL_DIR, path);
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

function ownedRuntimeFiles(marker: Marker | undefined): string[] {
  const files = new Set<string>();
  files.add(MARKER_FILE);
  if (marker?.bundle?.path) files.add(fromMarker(marker.bundle.path));
  for (const record of Object.values(marker?.wasm ?? {})) files.add(fromMarker(record.path));
  if (!maintenanceLane()) {
    for (const record of Object.values(marker?.db ?? {})) files.add(fromMarker(record.path));
  }
  return [...files].filter(insideGlobalDir);
}

function fallbackRuntimeFiles(): string[] {
  const files: string[] = [MARKER_FILE];
  if (!maintenanceLane()) {
    for (const item of DB_SHIP) files.push(join(DB_DIR, item.file));
  }
  for (const asset of ASSETS) files.push(join(WASM_DIR, asset.relative));
  return files;
}

function countFiles(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) total += countFiles(join(dir, entry.name));
    else total += 1;
  }
  return total;
}

function runtimeHasFiles(dir: string): boolean {
  try {
    if (!existsSync(dir)) return false;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (runtimeHasFiles(join(dir, entry.name))) return true;
      } else {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function removeEmptyTree(dir: string): void {
  try {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) removeEmptyTree(join(dir, entry.name));
    }
    if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
  } catch {
    return;
  }
}

function staleWasmFiles(current: Record<string, AssetRecord>): string[] {
  if (!existsSync(WASM_DIR)) return [];
  const keep = new Set(Object.values(current).map((record) => resolve(fromMarker(record.path))));
  const stale: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (!keep.has(resolve(path))) stale.push(path);
    }
  };
  walk(WASM_DIR);
  return stale.sort();
}

function pruneStaleWasm(current: Record<string, AssetRecord>): number {
  const stale = staleWasmFiles(current);
  for (const file of stale) rmSync(file, { force: true });
  removeEmptyTree(WASM_DIR);
  return stale.length;
}

function purgePaths(): string[] {
  const data = v2DataRoot();
  return [
    join(configBase(), "tawassul-v2"),
    ...(data ? [data] : []),
    join(GLOBAL_DIR, "tawassul-v2-state"),
    join(GLOBAL_DIR, "tawassul.jsonc"),
    join(GLOBAL_DIR, "tawassul.json"),
    join(GLOBAL_DIR, "tawassul-pins.json"),
  ];
}

function requirePurgeConsent(): void {
  if (flags.has("--dry-run") || flags.has("--yes")) return;
  const present = purgePaths().filter((path) => existsSync(path));
  if (present.length === 0) return;
  fail(
    `purge would archive ${present.length} config/state/data path(s) (${present.join(", ")}); ` +
      "the global agent roster is kept; pass --yes to confirm, or omit --purge to keep them",
  );
}

function purge(): void {
  const present = purgePaths().filter((path) => existsSync(path));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  for (const path of present) {
    if (flags.has("--dry-run")) {
      console.log(`install-global: dry run — would archive ${path}`);
      continue;
    }
    const archive = `${path}.purged-${stamp}`;
    archiveFile(path, archive);
    console.log(`install-global: archived ${path} to ${archive}`);
  }
  const backups = existsSync(PLUGIN_DIR)
    ? readdirSync(PLUGIN_DIR).filter((name) => name.startsWith("tawassul.js.pre-force-"))
    : [];
  if (backups.length > 0) {
    if (flags.has("--dry-run")) {
      console.log(`install-global: dry run — would remove ${backups.length} pre-force target backup(s)`);
    } else {
      for (const name of backups) rmSync(join(PLUGIN_DIR, name), { force: true });
      console.log(`install-global: removed ${backups.length} pre-force target backup(s)`);
    }
  }
  const agents = join(GLOBAL_DIR, "agent");
  if (existsSync(agents)) {
    const count = readdirSync(agents).filter((name) => name.endsWith(".md")).length;
    console.log(
      `install-global: kept ${count} agent file(s) in ${agents} (remove them manually if unwanted)`,
    );
  }
}

function removeFile(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code ?? "unknown";
    fail(
      `cannot remove ${file} (${code}) — a running OpenCode host may still hold it; stop the host and retry`,
    );
  }
}

function archiveFile(path: string, archive: string): void {
  try {
    renameSync(path, archive);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code ?? "unknown";
    fail(
      `cannot archive ${path} (${code}) — a running OpenCode host may still hold it; stop the host and retry`,
    );
  }
}

function uninstall(): void {
  if (flags.has("--purge")) requirePurgeConsent();
  const marker = readMarker();
  const targetExists = existsSync(TARGET);
  if (!targetExists && !runtimeHasFiles(RUNTIME)) {
    console.log(`install-global: nothing installed at ${TARGET}`);
    releaseOwnership();
    if (flags.has("--purge")) purge();
    else console.log("install-global: no plugin files were present; state paths were left untouched");
    return;
  }
  if (!targetExists && (!marker || marker.package !== PLUGIN_ID) && maintenanceLane()) {
    console.log(
      `install-global: no plugin installed at ${TARGET}; the database maintenance lane is managed by ` +
        "install.sh --db-maintenance --uninstall",
    );
    return;
  }
  if ((!marker || marker.package !== PLUGIN_ID) && !flags.has("--force")) {
    fail(`refusing to remove ${TARGET}: no Tawassul marker (use --force)`);
  }
  if (flags.has("--dry-run")) {
    if (uninstallTriggers(marker)) {
      console.log(`install-global: dry run — would remove ${TARGET} and the files this install recorded under ${RUNTIME}`);
    }
    return;
  }
  uninstallTriggers(marker);
  if (targetExists) removeFile(TARGET);
  const owned = marker?.package === PLUGIN_ID ? ownedRuntimeFiles(marker) : [];
  const files = [...new Set([...owned, ...fallbackRuntimeFiles()])].filter(
    (file) => file !== MARKER_FILE,
  );
  let removed = 0;
  for (const file of files) {
    if (!existsSync(file)) continue;
    removeFile(file);
    removed += 1;
  }
  if (existsSync(MARKER_FILE)) removed += 1;
  removeFile(MARKER_FILE);
  removeEmptyTree(RUNTIME);
  console.log(`install-global: removed ${TARGET}`);
  console.log(`install-global: removed ${removed} installed runtime file(s) under ${RUNTIME}`);
  if (existsSync(RUNTIME)) {
    console.log(
      `install-global: kept ${countFiles(RUNTIME)} file(s) under ${RUNTIME} that this install did not write`,
    );
  }
  releaseOwnership();
  if (flags.has("--purge")) purge();
  else
    console.log(
      "install-global: kept the global roster with the state and data namespaces; pass --purge with --yes to archive them",
    );
}

async function verify(): Promise<void> {
  const overrideError = overrideRangeError();
  if (overrideError) fail(overrideError);
  assertKeyDirectoryUsable();
  if (!existsSync(TARGET)) fail(`not installed: ${TARGET}`);
  const owner = readOwner();
  if (owner !== undefined && owner !== REPO) {
    console.warn(`install-global: the owner record points at ${owner}; this tree did not write the global copy`);
  }
  const marker = readMarker();
  if (!marker || marker.package !== PLUGIN_ID) {
    fail(`missing Tawassul marker: ${MARKER_FILE}`);
  }
  if (!marker.bundle?.sha256) fail(`marker has no bundle hash: ${MARKER_FILE}`);
  const installed = readFileSync(TARGET);
  const installedSha = hash(installed);
  if (installedSha !== marker.bundle.sha256) {
    fail(`bundle hash mismatch: installed ${installedSha} vs marker ${marker.bundle.sha256}`);
  }
  if (marker.bundle.bytes !== installed.length) {
    fail(`bundle size mismatch: installed ${installed.length} vs marker ${marker.bundle.bytes}`);
  }
  if (!marker.host || !isSupportedHost(marker.host)) {
    fail(`marker host is v${marker.host ?? "unknown"}; expected ${hostRange()}`);
  }
  if (marker.version !== (REPO_PACKAGE.version ?? "0.0.0")) {
    fail(`marker version is ${marker.version ?? "unknown"}; repo is ${REPO_PACKAGE.version ?? "0.0.0"}`);
  }
  const installedText = installed.toString("utf8");
  if (marker.contentSha) {
    const installedContentSha = readContentSha(installedText);
    if (installedContentSha && installedContentSha !== marker.contentSha) {
      fail(
        `bundle content SHA mismatch: installed ${installedContentSha.slice(0, 12)} vs marker ${marker.contentSha.slice(0, 12)}`,
      );
    }
    const live = sourceDigest();
    if (live !== marker.contentSha) {
      fail(
        `installed bundle is stale: marker ${marker.contentSha.slice(0, 12)} vs source tree ${live.slice(0, 12)}; ` +
          "run npm run build && npm run install:global",
      );
    }
  } else if (marker.sourceSha) {
    console.warn("install-global: marker predates the content digest; run npm run install:global to refresh it");
  }
  if (existsSync(GLOBAL_BUNDLE)) {
    const distSha = hash(readFileSync(GLOBAL_BUNDLE));
    if (distSha !== installedSha) {
      fail(
        `installed bundle differs from dist/global.js (${installedSha} vs ${distSha}); ` +
          "run npm run install:global",
      );
    }
  } else {
    console.warn("install-global: dist/global.js is absent; skipping the source comparison");
  }
  for (const asset of ASSETS) {
    const record = marker.wasm?.[asset.id];
    if (!record) fail(`marker has no record for ${asset.id}`);
    const file = fromMarker(record.path);
    if (!existsSync(file)) fail(`missing wasm asset: ${file}`);
    const bytes = readFileSync(file);
    if (bytes.length !== record.bytes) {
      fail(`wasm size mismatch for ${asset.id}: ${bytes.length} vs ${record.bytes}`);
    }
    if (hash(bytes) !== record.sha256) {
      fail(`wasm hash mismatch for ${asset.id}: run npm run install:global`);
    }
  }
  if (usesPosixDatabaseLane(installLane(process.platform)) && !maintenanceLane()) {
    if (!marker.db || Object.keys(marker.db).length !== DB_SHIP.length) {
      fail(`marker has no db payload — reinstall (npm run install:global) to stage tawassul-runtime/db`);
    }
    for (const item of DB_SHIP) {
      const record = marker.db?.[item.id];
      if (!record) fail(`marker has no db record for ${item.id}`);
      const file = fromMarker(record.path);
      if (!existsSync(file)) fail(`missing db script: ${file}`);
      const bytes = readFileSync(file);
      if (bytes.length !== record.bytes) {
        fail(`db size mismatch for ${item.id}: ${bytes.length} vs ${record.bytes}`);
      }
      if (hash(bytes) !== record.sha256) {
        fail(`db hash mismatch for ${item.id}: run npm run install:global`);
      }
      if (!(statSync(file).mode & 0o100)) {
        fail(`db script lost its exec bit: ${file} — run npm run install:global`);
      }
    }
  }
  refuseLegacyPackage();
  const { detectInstallScope } = await import("../src/core/install-scope.ts");
  const scope = detectInstallScope(pathToFileURL(TARGET).href);
  if (scope !== "global") fail(`scope detection returned ${scope} for ${TARGET}`);
  if (existsSync(PROJECT_BUNDLE)) {
    const projectScope = detectInstallScope(pathToFileURL(PROJECT_BUNDLE).href);
    if (projectScope !== "project") {
      fail(`scope detection returned ${projectScope} for the project bundle`);
    }
  }
  console.log(
    `install-global: verified ${TARGET} (v${marker.version ?? "unknown"}, ` +
      `${installedSha.slice(0, 12)}, global scope, ${ASSETS.length} wasm assets)`,
  );
}

function usage(): void {
  console.log("install-global: manage the opt-in OpenCode global plugin install");
  console.log("  bun scripts/install-global.ts [--dry-run] [--force] [--takeover]");
  console.log("  bun scripts/install-global.ts --verify");
  console.log("  bun scripts/install-global.ts --uninstall [--purge --yes] [--dry-run]");
  console.log(`  plugin:  ${TARGET}`);
  console.log(`  runtime: ${RUNTIME}`);
  console.log(`  owner:   ${OWNER_FILE}`);
  console.log("  --takeover treats a live owner record from another tree as transferable");
  console.log("  --force keeps a previous unmarked target as tawassul.js.pre-force-<timestamp>");
  console.log("  --purge --yes archives the config, state and data paths beside their old locations");
  console.log("  the purge keeps the global agent roster (~/.config/opencode/agent)");
  console.log("  the installer never edits the global opencode.json(c)");
}

async function main(): Promise<void> {
  for (const arg of args) {
    if (!KNOWN_FLAGS.has(arg)) fail(`unknown argument: ${arg}`);
  }
  if (flags.has("--help") || flags.has("-h")) {
    usage();
    return;
  }
  if (flags.has("--verify")) {
    await verify();
    return;
  }
  if (flags.has("--uninstall")) {
    uninstall();
    return;
  }
  install();
}

const invokedDirectly = process.argv[1]
  ? resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;
if (invokedDirectly) await main();
