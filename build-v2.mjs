import { build } from "bun";
import { execSync } from "node:child_process";
import { rmSync, existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, appendFileSync } from "node:fs";
import { dirname, delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceDigest } from "./scripts/source-digest.ts";
import { readTagTeamActivity, syncLiveEntry } from "./scripts/live-entry-sync.ts";
import { v2DataRoot } from "./src/utils/state-paths.ts";

const outdir = "./dist";
rmSync(outdir, { recursive: true, force: true });

const staleFiles = existsSync(outdir) ? readdirSync(outdir) : [];
for (const f of staleFiles) {
  if (f.endsWith(".tmp")) rmSync(join(outdir, f), { force: true });
}

function resolvesModule(id) {
  try {
    import.meta.resolve(id);
    return true;
  } catch {
    return false;
  }
}

const explicitExternal = ["@opencode/plugin"];
const transitiveExternal = ["@opencode/ai", "@opencode/client", "@opencode/protocol", "@opencode/schema", "@opencode/util", "effect", "zod"];
const external = resolvesModule("@opencode/plugin") ? [...explicitExternal, ...transitiveExternal] : [];

console.log(`resolve guard: @opencode/plugin ${external.length > 0 ? "external" : "bundled"}`);

const result = await build({
  outdir,
  target: "node",
  format: "esm",
  sourcemap: "none",
  external,
  splitting: false,
  entrypoints: ["./src/index.ts"],
  naming: { entry: "index.js" },
});

if (!result.success) {
  console.error("Build failed:", result.logs);
  process.exit(1);
}

const dtsTarget = join(outdir, "index.d.ts");
if (existsSync(dtsTarget)) {
  const content = readFileSync(dtsTarget, "utf8");
  const fixed = content.replace(/from\s+["']([^"']+)\.ts["']/g, (match, path) => {
    return match.replace(".ts\"", ".js\"");
  });
  if (fixed !== content) writeFileSync(dtsTarget, fixed, "utf8");
}

console.log(`Build complete: ${join(outdir, "index.js")}`);

const globalShim = `import { define } from "@opencode/plugin/promise/plugin";\nexport const Plugin = { define };\n`;
const globalResult = await build({
  outdir,
  target: "node",
  format: "esm",
  sourcemap: "none",
  splitting: false,
  entrypoints: ["./src/index.ts"],
  naming: { entry: "global.js" },
  external: [],
  plugins: [
    {
      name: "tawassul-global-define",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^@opencode\/plugin$/ }, () => ({
          path: "plugin-shim",
          namespace: "tawassul-global",
        }));
        pluginBuild.onLoad(
          { filter: /^plugin-shim$/, namespace: "tawassul-global" },
          () => ({ contents: globalShim, loader: "js" }),
        );
      },
    },
    {
      name: "tawassul-english-locales",
      setup(pluginBuild) {
        pluginBuild.onLoad(
          { filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]([^\\/]+)\.js$/ },
          async (args) => {
            const separator = Math.max(args.path.lastIndexOf("/"), args.path.lastIndexOf("\\"));
            const base = args.path.slice(separator + 1);
            if (base === "en.js" || base === "index.js") return;
            return { contents: 'export { default } from "./en.js";\n', loader: "js" };
          },
        );
      },
    },
  ],
});

if (!globalResult.success) {
  console.error("Global build failed:", globalResult.logs);
  process.exit(1);
}

const globalText = readFileSync(join(outdir, "global.js"), "utf8");
const runtimeDependency = globalText.match(/from\s+"(?:@opencode|zod|web-tree-sitter|effect)[^"]*"/);
if (runtimeDependency) {
  console.error(`Global build is not self-contained: ${runtimeDependency[0]}`);
  process.exit(1);
}
console.log(`Global build complete: ${join(outdir, "global.js")}`);

const sourceSha = (() => {
  const root = dirname(fileURLToPath(import.meta.url));
  if (!existsSync(join(root, ".git"))) return "unknown";
  try {
    return execSync("git rev-parse HEAD", { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "unknown";
  }
})();
const contentSha = sourceDigest();
const shaMarker =
  `\n// TAWASSUL_SOURCE_SHA=${sourceSha}\n` +
  `// TAWASSUL_CONTENT_SHA=${contentSha}\n`;
appendFileSync(join(outdir, "global.js"), shaMarker);
if (existsSync(join(outdir, "index.js"))) appendFileSync(join(outdir, "index.js"), shaMarker);
console.log(`Embedded source SHA: ${sourceSha}`);
console.log(`Embedded content SHA: ${contentSha.slice(0, 12)}`);

const pluginDir = join(".opencode", "plugins");
mkdirSync(pluginDir, { recursive: true });
const liveEntry = join(pluginDir, "tawassul.js");
const activityOverride = process.env.TAWASSUL_TAG_TEAM_ACTIVE_FILE?.trim();
const logOverride = process.env.TAWASSUL_LOG_FILE?.trim();
const dataRoot = v2DataRoot();
const activityMarker =
  activityOverride ||
  (logOverride
    ? join(dirname(logOverride), "tag-team-active.json")
    : dataRoot
      ? join(dataRoot, "tawassul", "tag-team-active.json")
      : "");
const activeChains = readTagTeamActivity(activityMarker);
const liveSync = syncLiveEntry(join(outdir, "index.js"), liveEntry, {
  blockedBy:
    activeChains.length > 0
      ? `Tag-Team chain(s) ${activeChains.join(", ")} are running; the live entry was left untouched`
      : undefined,
});
if (liveSync.blockedBy) {
  console.log(`Plugin entry not synced: ${liveSync.blockedBy}`);
} else {
  console.log(`Plugin entry ${liveSync.written ? "rewritten" : "unchanged"}: ${liveEntry}`);
}
const localRuntimeDir = join(".opencode", "tawassul-runtime", "db");
mkdirSync(localRuntimeDir, { recursive: true });
for (const file of [
  "opencode-db-maintenance.sh",
  "guard-db-generation.sh",
  "opencode-db-scheduled.sh",
  "db-env.sh",
  "doctor-v2.sh",
]) {
  copyFileSync(join("scripts", file), join(localRuntimeDir, file));
}
console.log(`Local runtime ready: ${localRuntimeDir}`);
const localWasmDir = join(".opencode", "tawassul-runtime", "wasm");
const assetOverride = process.env.TAWASSUL_ASSET_ROOTS?.trim();
const assetRoots = assetOverride
  ? assetOverride
      .split(delimiter)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => resolve(entry))
  : [join("node_modules"), join(".opencode", "node_modules")];
for (const relative of [
  join("web-tree-sitter", "web-tree-sitter.wasm"),
  join("tree-sitter-javascript", "tree-sitter-javascript.wasm"),
  join("tree-sitter-typescript", "tree-sitter-typescript.wasm"),
  join("tree-sitter-typescript", "tree-sitter-tsx.wasm"),
]) {
  const source = assetRoots
    .map((root) => join(root, relative))
    .find((candidate) => existsSync(candidate));
  if (!source) {
    console.error(`Build failed: missing wasm asset ${relative}; run npm install`);
    process.exit(1);
  }
  const dest = join(localWasmDir, relative);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(source, dest);
}
console.log(`Local wasm ready: ${localWasmDir}`);
console.log(`Plugin entry ready: ${join(pluginDir, "tawassul.js")} (run bun install --cwd .opencode once)`);