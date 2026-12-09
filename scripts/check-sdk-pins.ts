import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_AUDITED, HOST_FLOOR } from "../src/core/host-floor.ts";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));

let passed = 0;

function fail(msg: string): never {
  console.error(`CHECK FAIL: ${msg}`);
  process.exitCode = 1;
  throw new Error(msg);
}

function assert(cond: unknown, name: string): void {
  if (!cond) fail(name);
  passed++;
  console.log(`ok ${name}`);
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf-8")) as T;
}

function versionOf(value: unknown): string {
  const match = String(value ?? "").match(/\d+\.\d+\.\d+/);
  if (!match) fail(`cannot read a semantic version from ${JSON.stringify(value)}`);
  return match[0];
}

function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index++) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function notAbove(left: string, right: string): boolean {
  return compareVersions(left, right) <= 0;
}

function caretAllows(range: string, version: string): boolean {
  if (!range.startsWith("^")) return range === version;
  const floor = versionOf(range.slice(1));
  const low = floor.split(".").map(Number);
  const high = version.split(".").map(Number);
  const major = low[0] ?? 0;
  const minor = low[1] ?? 0;
  const patch = low[2] ?? 0;
  const nextMajor = high[0] ?? 0;
  const nextMinor = high[1] ?? 0;
  const nextPatch = high[2] ?? 0;
  if (major > 0) return nextMajor === major && compareVersions(version, floor) >= 0;
  if (minor > 0) return nextMajor === 0 && nextMinor === minor && compareVersions(version, floor) >= 0;
  return nextMajor === 0 && nextMinor === 0 && nextPatch === patch;
}

assert(caretAllows("^2.4.6", "2.5.0"), "a newer minor satisfies the caret range");
assert(caretAllows("^2.5.0", "2.5.9"), "a newer patch satisfies the caret range");
assert(!caretAllows("^2.5.0", "3.0.0"), "a newer major leaves the caret range");

type Manifest = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

type Lock = {
  packages?: Record<string, { version?: string }>;
};

type Registry = {
  auditedThrough?: string;
  releases?: Array<{ version?: string; hostContract?: string }>;
};

const rootManifest = readJson<Manifest>(join(REPO, "package.json"));
const rootLock = readJson<Lock>(join(REPO, "package-lock.json"));
const registry = readJson<Registry>(join(REPO, "src", "upstream", "registry.json"));
const installer = readFileSync(join(REPO, "scripts", "install-global.ts"), "utf-8");
const smoke = readFileSync(join(REPO, "scripts", "release-smoke.sh"), "utf-8");
const launcher = readFileSync(join(REPO, "scripts", "opencode-v2-iso.sh"), "utf-8");
const doctor = readFileSync(join(REPO, "scripts", "doctor-v2.sh"), "utf-8");

const lockKey = "node_modules/@opencode/plugin";
const rootRange = String(rootManifest.devDependencies?.["@opencode/plugin"] ?? "");
const rootFloor = versionOf(rootRange);
const rootLocked = versionOf(rootLock.packages?.[lockKey]?.version);

assert(rootRange.startsWith("^"), "the root range follows newer minor and patch releases (caret)");
assert(caretAllows(rootRange, rootLocked), `the root lockfile satisfies the declared SDK range (${rootLocked} in ${rootRange})`);

const expectedInstalled: Record<string, string> = { root: rootLocked };

const opencodeManifest = join(REPO, ".opencode", "package.json");
const opencodeLockfile = join(REPO, ".opencode", "package-lock.json");
if (existsSync(opencodeManifest) && existsSync(opencodeLockfile)) {
  const opencodeRange = String(readJson<Manifest>(opencodeManifest).dependencies?.["@opencode/plugin"] ?? "");
  const opencodeFloor = versionOf(opencodeRange);
  const opencodeLocked = versionOf(readJson<Lock>(opencodeLockfile).packages?.[lockKey]?.version);
  assert(rootFloor === opencodeFloor, `root and .opencode declare the same SDK minimum (${rootFloor})`);
  assert(caretAllows(opencodeRange, opencodeLocked), `the .opencode lockfile satisfies the declared SDK range (${opencodeLocked} in ${opencodeRange})`);
  expectedInstalled.opencode = opencodeLocked;
} else {
  console.log("skip the .opencode lane; this checkout has no project package yet (the install guide creates it)");
}

for (const [label, path] of [
  ["root", join(REPO, "node_modules", "@opencode", "plugin", "package.json")],
  ["opencode", join(REPO, ".opencode", "node_modules", "@opencode", "plugin", "package.json")],
] as const) {
  if (!existsSync(path)) {
    console.log(`skip the ${label} installed SDK is absent in this checkout`);
    continue;
  }
  const expected = expectedInstalled[label];
  if (!expected) {
    console.log(`skip the ${label} installed SDK has no lockfile entry`);
    continue;
  }
  const installed = versionOf(readJson<{ version?: string }>(path).version);
  assert(installed === expected, `the ${label} installed SDK matches its lockfile (${installed})`);
}

const audited = versionOf(registry.auditedThrough);
const newest = (registry.releases ?? [])[0];
assert(
  notAbove(audited, rootLocked),
  `the registry auditedThrough ${audited} does not lead the locked SDK ${rootLocked}`,
);
assert(newest?.version === audited, `the newest registry release matches auditedThrough (${newest?.version ?? "missing"})`);
assert(
  newest?.hostContract === audited,
  `the newest hostContract matches auditedThrough (${newest?.hostContract ?? "missing"})`,
);

const installerMin = versionOf(HOST_FLOOR);
const installerAudited = versionOf(HOST_AUDITED);
const smokeMin = versionOf(smoke.match(/MIN_VERSION="([^"]+)"/)?.[1]);
const smokeAudited = versionOf(smoke.match(/AUDITED_VERSION="([^"]+)"/)?.[1]);
const launcherAudited = versionOf(launcher.match(/OPENCODE_VERSION_AUDITED="([^"]+)"/)?.[1]);
const pluginInit = readFileSync(join(REPO, "src", "bootstrap", "plugin-init.ts"), "utf-8");
const v2Setup = readFileSync(join(REPO, "src", "v2", "setup.ts"), "utf-8");
assert(installer.includes("const HOST_MIN = HOST_FLOOR"), "the installer takes the floor from the shared host policy");
assert(
  installer.includes("const HOST_AUDITED = HOST_AUDITED_VERSION"),
  "the installer takes the audited host from the shared host policy",
);
assert(pluginInit.includes("hostFloorProblem(ctx.hostVersion)"), "the init path enforces the shared floor");
assert(v2Setup.includes("hostFloorProblem(reportedVersion)"), "the v2 setup path enforces the shared floor");
assert(installerAudited === audited, `the installer audited host matches the registry (${installerAudited})`);
assert(smokeAudited === audited, `the smoke audited host matches the registry (${smokeAudited})`);
assert(launcherAudited === audited, `the launcher audited host matches the registry (${launcherAudited})`);
assert(installerMin === smokeMin, `the installer and smoke host minimum agree (${installerMin})`);
assert(
  notAbove(installerMin, audited),
  `the host minimum ${installerMin} does not exceed the audited ${audited}`,
);
assert(
  doctor.includes(`supported hosts are v>=${installerMin}`),
  `the doctor names the same supported floor (v>=${installerMin})`,
);
assert(
  doctor.includes(`newer major than the audited v${audited}`),
  `the doctor names the untested-major tier (v${audited})`,
);
assert(
  doctor.includes(`newer than the audited v${audited}`),
  `the doctor names the audited ceiling (v${audited})`,
);

console.log(`CHECK PASS: the SDK range admits newer releases, the lockfiles and installed packages agree, and the audited host matches the registry (${passed} assertions)`);
