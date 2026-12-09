import "./proof-log-isolate.ts";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOL_COUNT, TOOL_NAME_SET_HASH } from "../src/generated/tool-tripwire.ts";
import { DYNAMIC_MODEL_SENTINEL } from "../src/services/proxy-fallback-chains.ts";
import { regenerateProjectConfigPassively } from "../src/bootstrap/f6-regen.ts";
import { repairProjectConfigBoot } from "../src/utils/opencode-config.ts";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const PROJECT_ENTRY = join(REPO, ".opencode", "plugins", "tawassul.js");
const INSTALLER = join(REPO, "scripts", "install-global.ts");
const MODEL = process.env.TAWASSUL_SMOKE_MODEL ?? "opencode/big-pickle";
const BOOT_TIMEOUT = Number(process.env.TAWASSUL_SMOKE_TIMEOUT ?? 90);
const PROVIDER_REFUSAL = /provider\.[a-z-]+|FreeUsageLimitError|"status": *429|Free usage limit/i;
const BOOT_MARKER = `v2 registered ${TOOL_COUNT} tools name-set ${TOOL_NAME_SET_HASH}`;
const BOOT_MARKER_RE = new RegExp(BOOT_MARKER);

let passed = 0;
let HOST_BIN = "";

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

function resolveHostBin(): string {
  const explicit = process.env.TAWASSUL_OPENCODE_BIN?.trim();
  if (explicit && existsSync(explicit)) return explicit;
  const userBin = process.env.OPENCODE?.trim();
  if (userBin && existsSync(userBin)) return userBin;
  const local = join(process.env.HOME ?? "", ".opencode", "bin", "opencode");
  if (existsSync(local)) return local;
  const cliRoot = join(process.env.HOME ?? "", ".config", "ai.opencode.desktop", "cli");
  if (existsSync(cliRoot)) {
    const versions = readdirSync(cliRoot).sort();
    for (let i = versions.length - 1; i >= 0; i -= 1) {
      const entry = versions[i] as string;
      const candidate = join(cliRoot, entry, "opencode-cli");
      if (existsSync(candidate)) return candidate;
    }
  }
  const onPath = spawnSync("which", ["opencode"], { encoding: "utf-8" }).stdout?.trim();
  return onPath ?? "";
}

function resolveBun(): string {
  const explicit = process.env.TAWASSUL_BUN_BIN?.trim();
  if (explicit && existsSync(explicit)) return explicit;
  const onPath = spawnSync("which", ["bun"], { encoding: "utf-8" }).stdout?.trim();
  return onPath ?? "bun";
}

function hostVersion(bin: string): string {
  const result = spawnSync(bin, ["--version"], { encoding: "utf-8" });
  const match = `${result.stdout ?? ""}${result.stderr ?? ""}`.match(/\d+\.\d+\.\d+/);
  return match ? match[0] : "";
}

function versionAtLeast(actual: string, minimum: string): boolean {
  const left = actual.split(".").map((part) => Number(part));
  const right = minimum.split(".").map((part) => Number(part));
  for (let i = 0; i < right.length; i += 1) {
    if ((left[i] ?? 0) < (right[i] ?? 0)) return false;
    if ((left[i] ?? 0) > (right[i] ?? 0)) return true;
  }
  return true;
}

type EnvMap = Record<string, string>;

function isolate(work: string, db: string, log: string): EnvMap {
  const home = join(work, "home");
  const keyDir = join(work, "hmac");
  mkdirSync(join(home, ".config"), { recursive: true });
  mkdirSync(join(home, ".local", "share"), { recursive: true });
  mkdirSync(join(home, ".local", "state"), { recursive: true });
  mkdirSync(join(home, ".cache"), { recursive: true });
  mkdirSync(keyDir, { recursive: true });
  writeFileSync(join(keyDir, ".tawassul-hmac-key"), randomBytes(32), { mode: 0o600 });
  return {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    XDG_CACHE_HOME: join(home, ".cache"),
    TAWASSUL_HMAC_KEY_DIR: keyDir,
    TAWASSUL_V2_STATE_DIR: join(work, "state"),
    TAWASSUL_LOG_FILE: log,
    TAWASSUL_N2_LOG: join(work, "n2.jsonl"),
    OPENCODE_DB: db,
    TAWASSUL_REGISTER_TRIGGERS: "off",
  };
}

function childEnv(env: EnvMap, extra: EnvMap = {}): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env };
  delete merged.TAWASSUL_OPENCODE_VERSION;
  delete merged.OPENCODE_BIN;
  return { ...merged, ...env, ...extra };
}

function run(
  env: EnvMap,
  command: string,
  args: string[],
  cwd: string,
  extra: EnvMap = {},
): { code: number; out: string } {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf-8",
    timeout: 300_000,
    env: childEnv(env, extra),
  });
  return {
    code: result.status ?? -1,
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function boot(env: EnvMap, workspace: string, prompt: string): { code: number; out: string } {
  const result = spawnSync(
    HOST_BIN,
    ["run", "--standalone", "--auto", "--format", "json", "--model", MODEL, prompt],
    {
      cwd: workspace,
      encoding: "utf-8",
      timeout: BOOT_TIMEOUT * 1000,
      env: childEnv(env, { PWD: workspace, OLDPWD: workspace }),
    },
  );
  return {
    code: result.status ?? -1,
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function lineTime(line: string): number {
  const match = line.match(/^(?:timestamp=)?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)/);
  return match ? Date.parse(match[1] as string) : Number.NaN;
}

function firstSince(file: string, pattern: RegExp, since: number): string {
  if (!existsSync(file)) return "";
  for (const line of readFileSync(file, "utf-8").split("\n")) {
    const at = lineTime(line);
    if (Number.isNaN(at) || at < since) continue;
    if (pattern.test(line)) return line;
  }
  return "";
}

function countSince(file: string, pattern: RegExp, since: number): number {
  if (!existsSync(file)) return 0;
  let count = 0;
  for (const line of readFileSync(file, "utf-8").split("\n")) {
    const at = lineTime(line);
    if (Number.isNaN(at) || at < since) continue;
    if (pattern.test(line)) count += 1;
  }
  return count;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function refusal(booted: { code: number; out: string }): boolean {
  return booted.code !== 0 && PROVIDER_REFUSAL.test(booted.out);
}

try {
  HOST_BIN = resolveHostBin();
  assert(HOST_BIN.length > 0 && existsSync(HOST_BIN), `host binary resolved (${HOST_BIN || "not found"})`);
  if (HOST_BIN.length === 0) fail("host binary missing");
  const BUN = resolveBun();
  const bunCheck = run({ HOME: process.env.HOME ?? "" }, BUN, ["--version"], REPO);
  assert(bunCheck.code === 0, `bun is available for the direct tool probe (${bunCheck.out.trim()})`);
  const actual = hostVersion(HOST_BIN);
  assert(actual.length > 0, `host version readable (${actual || "unknown"})`);
  assert(
    versionAtLeast(actual, "2.3.0"),
    `host ${actual} is inside the supported range (>=2.3.0; audited 2.4.6)`,
  );

  const ROOT = mkdtempSync(join(tmpdir(), "tawassul-global-boot-"));
  const globalEnv = isolate(join(ROOT, "global"), join(ROOT, "global", "opencode.db"), join(ROOT, "global", "tawassul.log"));
  const globalConfig = join(ROOT, "global", "home", ".config", "opencode");
  const globalTarget = join(globalConfig, "plugins", "tawassul.js");
  const globalWasm = join(globalConfig, "tawassul-runtime", "wasm");

  const installed = run(globalEnv, BUN, [INSTALLER], REPO, { OPENCODE_BIN: HOST_BIN });
  assert(installed.code === 0, `the flat global file installs into the isolated HOME (${installed.out.slice(0, 400)})`);
  assert(existsSync(globalTarget), "the installed global bundle exists at the flat path");
  assert(existsSync(join(globalConfig, "tawassul-runtime", "VERSION")), "the installed marker records the runtime");
  for (const wasm of [
    "web-tree-sitter/web-tree-sitter.wasm",
    "tree-sitter-javascript/tree-sitter-javascript.wasm",
    "tree-sitter-typescript/tree-sitter-typescript.wasm",
    "tree-sitter-typescript/tree-sitter-tsx.wasm",
  ]) {
    assert(existsSync(join(globalWasm, wasm)), `the wasm asset ${wasm.split("/").at(-1)} is staged`);
  }

  const globalWorkspace = join(ROOT, "global", "ws-empty");
  mkdirSync(globalWorkspace, { recursive: true });
  const globalWorkspaceConfig = join(globalWorkspace, "opencode.json");
  const globalWorkspaceBytes =
    JSON.stringify(
      {
        $schema: "https://opencode.ai/config.json",
        agent: { tawa: { model: DYNAMIC_MODEL_SENTINEL, permission: { edit: "allow" } } },
      },
      null,
      2,
    ) + "\n";
  writeFileSync(globalWorkspaceConfig, globalWorkspaceBytes);
  const hostLog = join(globalEnv.XDG_DATA_HOME as string, "opencode", "log", "opencode.log");
  rmSync(hostLog, { force: true });
  const beforeGlobal = Date.now() - 1;
  const globalBoot = boot(globalEnv, globalWorkspace, "Reply with exactly: GLOBAL");
  assert(globalBoot.code === 0 || refusal(globalBoot), `the global bundle boots the host (rc=${globalBoot.code})`);
  const loadLine = firstSince(hostLog, new RegExp(`loading plugin.*${escapeRegExp(globalTarget)}`), beforeGlobal);
  assert(loadLine.length > 0, "the host log records loading the global plugin file");
  const registered = firstSince(globalEnv.TAWASSUL_LOG_FILE as string, BOOT_MARKER_RE, beforeGlobal);
  assert(registered.length > 0, `the global bundle registers ${TOOL_COUNT} tools`);
  const initLine = firstSince(globalEnv.TAWASSUL_LOG_FILE as string, /initPlugin=/, beforeGlobal);
  const initMs = initLine.match(/initPlugin=([\d.]+)ms/);
  assert(initMs !== null, `the global boot records initPlugin (${initMs?.[1] ?? "?"} ms)`);
  const globalSpan = lineTime(registered) - lineTime(loadLine);
  console.log(`INFO  global bundle boot: load->registered ${Math.max(globalSpan, 0)} ms, initPlugin=${initMs?.[1] ?? "?"} ms`);
  assert(globalSpan >= 0, "the global load-to-registered span is measurable");
  assert(
    readFileSync(globalWorkspaceConfig, "utf-8") === globalWorkspaceBytes,
    "a global-scope boot leaves the workspace config byte-identical",
  );
  assert(
    !existsSync(join(globalWorkspace, ".opencode", "agents")),
    "a global-scope boot seeds no workspace agent files",
  );
  assert(
    countSince(globalEnv.TAWASSUL_LOG_FILE as string, /Boot repair done:|F6 passive regen:/, beforeGlobal) === 0,
    "a global-scope boot runs neither project writer",
  );

  const tools = run(globalEnv, BUN, ["-e", directToolProbe()], ROOT, {
    SMOKE_ENTRY: globalTarget,
    SMOKE_DIR: globalWorkspace,
  });
  assert(
    tools.code === 0 && tools.out.includes("tools-ok"),
    `the installed global bundle executes direct tools (${tools.out.slice(0, 400)})`,
  );
  assert(
    !tools.out.includes("Config path rejected"),
    "a global-scope boot reports no false config-path rejection",
  );

  const coexistWorkspace = join(ROOT, "global", "ws-both");
  mkdirSync(join(coexistWorkspace, ".opencode", "plugins"), { recursive: true });
  const coexistEntry = join(coexistWorkspace, ".opencode", "plugins", "tawassul.js");
  copyFileSync(PROJECT_ENTRY, coexistEntry);
  symlinkSync(join(REPO, ".opencode", "node_modules"), join(coexistWorkspace, ".opencode", "node_modules"), "dir");
  writeFileSync(join(coexistWorkspace, "keep.txt"), "coexist workspace\n");
  const beforeCoexist = Date.now() - 1;
  const coexistBoot = boot(globalEnv, coexistWorkspace, "Reply with exactly: BOTH");
  assert(coexistBoot.code === 0 || refusal(coexistBoot), `the coexistence boot runs (rc=${coexistBoot.code})`);
  assert(
    firstSince(hostLog, new RegExp(`loading plugin.*${escapeRegExp(coexistEntry)}`), beforeCoexist).length > 0,
    "the host log records loading the project plugin file",
  );
  assert(
    firstSince(hostLog, new RegExp(`loading plugin.*${escapeRegExp(globalTarget)}`), beforeCoexist).length > 0,
    "the host log records loading the global plugin file",
  );
  const delegate = firstSince(
    globalEnv.TAWASSUL_LOG_FILE as string,
    /global copy delegates to the project copy at /,
    beforeCoexist,
  );
  assert(delegate.length > 0, "the global copy delegates to the project copy in the coexistence boot");
  assert(delegate.includes(coexistEntry), "the delegation names the project entry path");
  assert(
    countSince(globalEnv.TAWASSUL_LOG_FILE as string, BOOT_MARKER_RE, beforeCoexist) > 0,
    `the coexistence boot registers ${TOOL_COUNT} tools after delegation`,
  );
  assert(
    countSince(hostLog, /failed to load plugin/i, beforeCoexist) === 0,
    "the coexistence boot has no plugin load failure",
  );

  const projectEnv = isolate(join(ROOT, "project"), join(ROOT, "project", "opencode.db"), join(ROOT, "project", "tawassul.log"));
  const projectWorkspace = join(ROOT, "project", "ws-only");
  mkdirSync(join(projectWorkspace, ".opencode", "plugins"), { recursive: true });
  const projectEntry = join(projectWorkspace, ".opencode", "plugins", "tawassul.js");
  copyFileSync(PROJECT_ENTRY, projectEntry);
  symlinkSync(join(REPO, ".opencode", "node_modules"), join(projectWorkspace, ".opencode", "node_modules"), "dir");
  const projectConfigPath = join(projectWorkspace, "opencode.json");
  const projectConfigBytes =
    JSON.stringify(
      {
        $schema: "https://opencode.ai/config.json",
        agent: { tawa: { model: DYNAMIC_MODEL_SENTINEL, permission: { edit: "allow" } } },
      },
      null,
      2,
    ) + "\n";
  writeFileSync(projectConfigPath, projectConfigBytes);
  const projectHostLog = join(projectEnv.XDG_DATA_HOME as string, "opencode", "log", "opencode.log");
  rmSync(projectHostLog, { force: true });
  const beforeProject = Date.now() - 1;
  const projectBoot = boot(projectEnv, projectWorkspace, "Reply with exactly: PROJECT");
  assert(projectBoot.code === 0 || refusal(projectBoot), `the project bundle boots the host (rc=${projectBoot.code})`);
  assert(
    firstSince(projectHostLog, new RegExp(`loading plugin.*${escapeRegExp(globalTarget)}`), beforeProject).length === 0,
    "the project-only HOME has no global install to load",
  );
  const projectLoad = firstSince(projectHostLog, new RegExp(`loading plugin.*${escapeRegExp(projectEntry)}`), beforeProject);
  assert(projectLoad.length > 0, "the project-only boot loads the project plugin file");
  const projectRegistered = firstSince(projectEnv.TAWASSUL_LOG_FILE as string, BOOT_MARKER_RE, beforeProject);
  assert(projectRegistered.length > 0, `the project bundle registers ${TOOL_COUNT} tools`);
  const projectSpan = lineTime(projectRegistered) - lineTime(projectLoad);
  console.log(`INFO  project bundle boot: load->registered ${Math.max(projectSpan, 0)} ms`);
  assert(projectSpan >= 0, "the project load-to-registered span is measurable");
  const initSource = readFileSync(join(REPO, "src", "bootstrap", "plugin-init.ts"), "utf-8");
  assert(
    /coexistenceScope === "project"\) \{\s*void repairProjectConfigBoot\(ctx\.directory\)/.test(initSource),
    "the project-scope boot schedules boot repair",
  );
  assert(
    /coexistenceScope === "project"\) \{\s*void regenerateProjectConfigPassively\(\);/.test(initSource),
    "the project-scope boot schedules the F6 passive regen",
  );

  const repairRoot = mkdtempSync(join(ROOT, "boot-repair-"));
  const repairConfigPath = join(repairRoot, "opencode.json");
  const repairDrifted = projectConfigBytes;
  writeFileSync(repairConfigPath, repairDrifted);
  try {
    const repaired = await repairProjectConfigBoot(repairRoot);
    assert(repaired.changed, "boot repair reports the drifted project config as changed");
    const repairedRaw = readFileSync(repairConfigPath, "utf-8");
    assert(repairedRaw !== repairDrifted, "boot repair rewrites the drifted project config");
    const repairedConfig = JSON.parse(repairedRaw) as {
      agent?: Record<string, { permission?: { edit?: string } }>;
    };
    assert(
      repairedConfig.agent?.tawa?.permission?.edit === "deny",
      "boot repair tightens the tawa edit permission",
    );
    const secondRepair = await repairProjectConfigBoot(repairRoot);
    assert(!secondRepair.changed, "a second boot repair leaves the repaired config unchanged");
    assert(
      readFileSync(repairConfigPath, "utf-8") === repairedRaw,
      "a second boot repair keeps the repaired bytes",
    );
  } finally {
    rmSync(repairRoot, { recursive: true, force: true });
  }

  const missingRepairRoot = mkdtempSync(join(ROOT, "boot-repair-missing-"));
  try {
    const missingRepair = await repairProjectConfigBoot(missingRepairRoot);
    assert(
      !missingRepair.changed && missingRepair.configPath === null,
      "boot repair skips a workspace without a config",
    );
  } finally {
    rmSync(missingRepairRoot, { recursive: true, force: true });
  }

  const f6Root = mkdtempSync(join(ROOT, "f6-regen-"));
  const f6ConfigPath = join(f6Root, "opencode.json");
  const f6Drifted =
    JSON.stringify(
      {
        $schema: "https://opencode.ai/config.json",
        agent: { tawa: { model: DYNAMIC_MODEL_SENTINEL, permission: { edit: "allow" } } },
      },
      null,
      2,
    ) + "\n";
  writeFileSync(f6ConfigPath, f6Drifted);
  const previousProjectDir = process.env.TAWASSUL_PROJECT_DIR;
  process.env.TAWASSUL_PROJECT_DIR = f6Root;
  try {
    await regenerateProjectConfigPassively();
    const f6Repaired = readFileSync(f6ConfigPath, "utf-8");
    assert(f6Repaired !== f6Drifted, "F6 passive regen repairs a drifted project config");
    const f6Config = JSON.parse(f6Repaired) as {
      agent?: Record<string, { model?: string; permission?: { edit?: string } }>;
    };
    assert(f6Config.agent?.dev !== undefined, "F6 passive regen restores the generated roster");
    await regenerateProjectConfigPassively();
    assert(
      readFileSync(f6ConfigPath, "utf-8") === f6Repaired,
      "a second passive regen leaves the repaired config unchanged",
    );

    const missingRoot = mkdtempSync(join(ROOT, "f6-missing-"));
    process.env.TAWASSUL_PROJECT_DIR = missingRoot;
    try {
      await regenerateProjectConfigPassively();
      assert(
        !existsSync(join(missingRoot, "opencode.json")),
        "F6 passive regen does not create a missing project config",
      );
    } finally {
      rmSync(missingRoot, { recursive: true, force: true });
    }

    const globalRoot = mkdtempSync(join(ROOT, "f6-global-"));
    const globalConfigDir = join(globalRoot, "opencode");
    mkdirSync(globalConfigDir, { recursive: true });
    const globalConfigPath = join(globalConfigDir, "opencode.json");
    writeFileSync(globalConfigPath, f6Drifted);
    const previousGlobalDir = process.env.TAWASSUL_GLOBAL_DIR;
    process.env.TAWASSUL_GLOBAL_DIR = globalRoot;
    process.env.TAWASSUL_PROJECT_DIR = globalConfigDir;
    try {
      await regenerateProjectConfigPassively();
      assert(
        readFileSync(globalConfigPath, "utf-8") === f6Drifted,
        "F6 passive regen refuses to write the global config",
      );
    } finally {
      if (previousGlobalDir === undefined) delete process.env.TAWASSUL_GLOBAL_DIR;
      else process.env.TAWASSUL_GLOBAL_DIR = previousGlobalDir;
      rmSync(globalRoot, { recursive: true, force: true });
    }
  } finally {
    if (previousProjectDir === undefined) delete process.env.TAWASSUL_PROJECT_DIR;
    else process.env.TAWASSUL_PROJECT_DIR = previousProjectDir;
    rmSync(f6Root, { recursive: true, force: true });
  }

  console.log(
    `PROOF PASS: isolated global install, one effective plugin in coexistence, and direct tools (${passed} assertions)`,
  );
} catch (e) {
  if (!String((e as Error)?.message ?? "").includes("PROOF FAIL")) {
    console.error(`PROOF FAIL: ${(e as Error)?.message ?? e}`);
    process.exitCode = 1;
  }
}

function directToolProbe(): string {
  return [
    "const mod = await import(process.env.SMOKE_ENTRY);",
    "const hooks = await mod.createHooks({ client: {}, directory: process.env.SMOKE_DIR, worktree: process.env.SMOKE_DIR });",
    "const names = Object.keys(hooks.tool ?? {});",
    'const { createHash } = await import("node:crypto");',
    'const actualHash = createHash("sha256").update([...names].sort().join("\\n")).digest("hex");',
    `if (names.length !== ${TOOL_COUNT} || actualHash !== "${TOOL_NAME_SET_HASH}") { console.error("tools=" + names.length + " hash=" + actualHash); process.exit(4); }`,
    "const health = await hooks.tool.health.execute({}, {});",
    'const healthOut = String(health && typeof health === "object" && "output" in health ? health.output : health);',
    'if (!healthOut.includes("Event-loop lag") || !healthOut.includes("RSS")) process.exit(4);',
    "const help = await hooks.tool.help.execute({}, {});",
    'const helpOut = String(help && typeof help === "object" && "output" in help ? help.output : help);',
    'if (!helpOut.includes("Tawassul is an in-process team plugin")) process.exit(4);',
    'console.log("tools-ok");',
  ].join("\n");
}
