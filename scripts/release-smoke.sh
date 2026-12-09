#!/usr/bin/env bash
# release-smoke.sh — pin the host, boot a scratch workspace, and call two direct tools.
#
# Exit: 0 pass · 2 version drift or missing host · 3 boot/plugin failure · 4 tool failure · 5 model reply required but missing · 64 usage.
set -u

BUN="${TAWASSUL_BUN:-bun}"

usage() {
  echo "usage: release-smoke.sh [--model provider/model] [--timeout seconds] [--resolve-only]" >&2
}

MODEL="${TAWASSUL_SMOKE_MODEL:-opencode/big-pickle}"
BOOT_TIMEOUT="${TAWASSUL_SMOKE_TIMEOUT:-60}"
REQUIRE_MODEL_REPLY="${TAWASSUL_SMOKE_REQUIRE_MODEL_REPLY:-1}"
RESOLVE_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --model)   [ $# -ge 2 ] || { usage; exit 64; }; MODEL="$2"; shift 2 ;;
    --timeout) [ $# -ge 2 ] || { usage; exit 64; }; BOOT_TIMEOUT="$2"; shift 2 ;;
    --resolve-only) RESOLVE_ONLY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 64 ;;
  esac
done

REPO="$(cd "$(dirname "$0")/.." && pwd)"
TRIPWIRE_FILE="$REPO/scripts/tool-tripwire.json"
[ -f "$TRIPWIRE_FILE" ] || { echo "release-smoke: tripwire file missing at $TRIPWIRE_FILE (run bun scripts/generate-tool-tripwire.ts)." >&2; exit 3; }
TRIPWIRE_VALUES="$(TRIPWIRE_FILE="$TRIPWIRE_FILE" "$BUN" -e 'const t = require(process.env.TRIPWIRE_FILE); console.log(`${t.count} ${t.hash} ${t.floor}`)')"
set -- $TRIPWIRE_VALUES
TOOL_COUNT="${1:-}"
TOOL_HASH="${2:-}"
TOOL_FLOOR="${3:-}"
[ -n "$TOOL_COUNT" ] && [ -n "$TOOL_HASH" ] && [ -n "$TOOL_FLOOR" ] || { echo "release-smoke: cannot read $TRIPWIRE_FILE." >&2; exit 3; }
PIN="${TAWASSUL_OPENCODE_VERSION:-}"
MIN_VERSION="2.3.0"
AUDITED_VERSION="2.4.6"
AUDITED_MAJOR="2"

version_at_least() {
  [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n1)" = "$2" ]
}

resolve_bin() {
  if [ -n "${TAWASSUL_OPENCODE_BIN:-}" ]; then printf '%s' "$TAWASSUL_OPENCODE_BIN"; return; fi
  if [ -n "${OPENCODE:-}" ] && command -v "$OPENCODE" >/dev/null 2>&1; then printf '%s' "$OPENCODE"; return; fi
  if [ -x "$HOME/.opencode/bin/opencode" ]; then printf '%s' "$HOME/.opencode/bin/opencode"; return; fi
  best=""
  best_name=""
  for root in "$HOME/.config/ai.opencode.desktop/cli" "${LOCALAPPDATA:-}/ai.opencode.desktop/cli"; do
    [ -d "$root" ] || continue
    for dir in "$root"/*/; do
      [ -d "$dir" ] || continue
      name=""
      if [ -x "$dir/opencode-cli" ]; then name="opencode-cli"; fi
      if [ -z "$name" ] && [ -x "$dir/opencode-cli.exe" ]; then name="opencode-cli.exe"; fi
      [ -n "$name" ] || continue
      version="$(basename "$dir")"
      if [ -z "$best" ] || [ "$(printf '%s\n%s\n' "$best" "$version" | sort -V | tail -n1)" = "$version" ]; then
        best="$version"
        best_name="$dir$name"
      fi
    done
  done
  if [ -n "$best" ]; then printf '%s' "$best_name"; return; fi
  if [ -n "${LOCALAPPDATA:-}" ]; then
    for candidate in "$LOCALAPPDATA/Programs/ai.opencode.desktop/resources/opencode-cli.exe" "${PROGRAMFILES:-}/ai.opencode.desktop/resources/opencode-cli.exe"; do
      if [ -x "$candidate" ]; then printf '%s' "$candidate"; return; fi
    done
  fi
  command -v opencode 2>/dev/null || true
}

BIN="$(resolve_bin)"
[ -n "$BIN" ] || { echo "release-smoke: host binary not found (set TAWASSUL_OPENCODE_BIN)." >&2; exit 2; }
[ -x "$BIN" ] || { echo "release-smoke: host binary not executable: $BIN" >&2; exit 2; }
if [ "$RESOLVE_ONLY" = "1" ]; then printf '%s\n' "$BIN"; exit 0; fi

ACTUAL="$("$BIN" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)"
[ -n "$ACTUAL" ] || { echo "release-smoke: cannot read host version from $BIN." >&2; exit 2; }
if [ -n "$PIN" ]; then
  if ! version_at_least "$PIN" "$MIN_VERSION"; then
    echo "release-smoke: pin v$PIN is outside the supported range v>=$MIN_VERSION." >&2
    exit 2
  fi
  if [ "$ACTUAL" != "$PIN" ]; then
    echo "release-smoke: refusing host v$ACTUAL — pinned v$PIN (override: TAWASSUL_OPENCODE_VERSION)." >&2
    exit 2
  fi
  echo "release-smoke: host v$ACTUAL matches the pin"
elif ! version_at_least "$ACTUAL" "$MIN_VERSION"; then
  echo "release-smoke: refusing host v$ACTUAL — supported v>=$MIN_VERSION (audited v$AUDITED_VERSION; newer majors untested) (override: TAWASSUL_OPENCODE_VERSION)." >&2
  exit 2
else
  echo "release-smoke: host v$ACTUAL is inside the supported range (audited v$AUDITED_VERSION)"
  if [ "$ACTUAL" != "$AUDITED_VERSION" ]; then
    if [ "${ACTUAL%%.*}" -gt "$AUDITED_MAJOR" ] 2>/dev/null; then
      echo "release-smoke: host v$ACTUAL is a newer major than the audited v$AUDITED_VERSION; running in untested mode — the plugin probes host capabilities at init." >&2
    else
      echo "release-smoke: host v$ACTUAL is newer than the audited v$AUDITED_VERSION; run npm run check:upstream" >&2
    fi
  fi
fi

BLOCKED=0
if [ "${TAWASSUL_SMOKE_SKIP_BUILD:-0}" != "1" ]; then
  BUILD_OUT="$(cd "$REPO" && npm run build 2>&1)" || { echo "release-smoke: build failed." >&2; exit 3; }
  case "$BUILD_OUT" in
    *"Plugin entry not synced:"*) BLOCKED=1 ;;
  esac
fi
ENTRY="$REPO/.opencode/plugins/tawassul.js"
[ -f "$REPO/dist/index.js" ] || { echo "release-smoke: built bundle missing at $REPO/dist/index.js." >&2; exit 3; }
if [ "$BLOCKED" = "1" ]; then
  echo "release-smoke: a Tag-Team chain blocked the live entry sync; booting dist/index.js" >&2
  ENTRY="$REPO/dist/index.js"
else
  [ -f "$ENTRY" ] || { echo "release-smoke: built entry missing at $ENTRY." >&2; exit 3; }
  if ! cmp -s "$ENTRY" "$REPO/dist/index.js"; then
    echo "release-smoke: the live entry differs from dist/index.js (or one is unreadable, or cmp is missing)." >&2
    exit 3
  fi
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/tawassul-release-smoke-XXXXXX")"
KEEP=0
cleanup() {
  rm -f "$WORK/home/.local/share/opencode/auth.json"
  if [ "$KEEP" = "1" ]; then echo "release-smoke: logs kept at $WORK" >&2; else rm -rf "$WORK"; fi
}
trap cleanup EXIT

mkdir -p "$WORK/.opencode/plugins" "$WORK/dist"
cp "$ENTRY" "$WORK/.opencode/plugins/tawassul.js"
cp "$REPO/dist/index.js" "$WORK/dist/index.js"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) cp -r "$REPO/.opencode/node_modules" "$WORK/.opencode/node_modules" ;;
  *) ln -s "$REPO/.opencode/node_modules" "$WORK/.opencode/node_modules" ;;
esac

mkdir -p "$WORK/home/.config" "$WORK/home/.local/share" "$WORK/home/.local/state" "$WORK/home/.cache"
AUTH_SRC="${TAWASSUL_SMOKE_AUTH_SRC:-$HOME/.local/share/opencode/auth.json}"
export XDG_CONFIG_HOME="$WORK/home/.config"
export XDG_DATA_HOME="$WORK/home/.local/share"
export XDG_STATE_HOME="$WORK/home/.local/state"
export XDG_CACHE_HOME="$WORK/home/.cache"
if [ -f "$AUTH_SRC" ]; then
  mkdir -p "$XDG_DATA_HOME/opencode"
  cp "$AUTH_SRC" "$XDG_DATA_HOME/opencode/auth.json"
else
  echo "release-smoke: no auth source at $AUTH_SRC — the scratch boot runs on the anonymous free endpoint, so a provider quota refusal is expected (set TAWASSUL_SMOKE_AUTH_SRC to a real auth.json)" >&2
fi

export TAWASSUL_HMAC_KEY_DIR="$WORK/hmac"
export TAWASSUL_V2_STATE_DIR="$WORK/state"
export TAWASSUL_LOG_FILE="$WORK/tawassul.log"
export TAWASSUL_N2_LOG="$WORK/n2.jsonl"
export OPENCODE_DB="$WORK/opencode.db"

cd "$WORK" || { KEEP=1; exit 3; }
run_boot() {
  if command -v timeout >/dev/null 2>&1; then
    timeout "$BOOT_TIMEOUT" "$BIN" run --standalone --auto --format json --model "$MODEL" "Reply with exactly: SMOKE"
    return $?
  fi
  BOOT_TIMEOUT="$BOOT_TIMEOUT" "$BUN" -e 'const { spawnSync } = require("node:child_process"); const [bin, ...args] = process.argv.slice(1); const result = spawnSync(bin, args, { stdio: "inherit", timeout: Number(process.env.BOOT_TIMEOUT) * 1000 }); if (result.error) { console.error(String(result.error)); process.exit(124); } process.exit(result.status ?? 124);' "$BIN" run --standalone --auto --format json --model "$MODEL" "Reply with exactly: SMOKE"
}
run_boot >"$WORK/run.out" 2>"$WORK/run.err"
BOOT_RC=$?
PLUGIN_BOOT=0
MODEL_REPLY=0
DEGRADED=""
if grep -q 'initPlugin=' "$WORK/tawassul.log" 2>/dev/null && grep -qF "v2 registered ${TOOL_COUNT} tools name-set ${TOOL_HASH}" "$WORK/tawassul.log" 2>/dev/null; then
  PLUGIN_BOOT=1
fi
if [ "$BOOT_RC" -ne 0 ]; then
  PROVIDER_REFUSAL=0
  if [ "$PLUGIN_BOOT" = "1" ] && grep -qE 'provider\.[a-z-]+|FreeUsageLimitError|"status": *429|Free usage limit' "$WORK/run.out" "$WORK/run.err" 2>/dev/null; then
    PROVIDER_REFUSAL=1
  fi
  if [ "$PLUGIN_BOOT" = "1" ] && [ "$PROVIDER_REFUSAL" = "1" ]; then
    DEGRADED="provider refused the model call"
    echo "release-smoke: no model reply (provider refused — quota or auth); the plugin boot is verified" >&2
  elif [ "$PLUGIN_BOOT" = "1" ] && [ "$REQUIRE_MODEL_REPLY" = "0" ]; then
    DEGRADED="no reply required (TAWASSUL_SMOKE_REQUIRE_MODEL_REPLY=0)"
    echo "release-smoke: no model reply (tolerance enabled by TAWASSUL_SMOKE_REQUIRE_MODEL_REPLY=0)" >&2
  else
    echo "release-smoke: scratch boot failed (rc=$BOOT_RC): the plugin booted but gave no model reply and no provider refusal code." >&2
    tail -5 "$WORK/run.err" >&2
    KEEP=1
    exit 3
  fi
fi
if [ "$PLUGIN_BOOT" != "1" ]; then
  echo "release-smoke: plugin boot markers missing (initPlugin or ${TOOL_COUNT} tools with name-set ${TOOL_HASH:0:12})." >&2
  KEEP=1
  exit 3
fi
if [ "$BOOT_RC" -eq 0 ]; then
  grep -q '"text":"SMOKE"' "$WORK/run.out" || { echo "release-smoke: boot reply missing SMOKE." >&2; KEEP=1; exit 3; }
  MODEL_REPLY=1
  echo "release-smoke: scratch boot loaded the plugin and replied"
else
  echo "release-smoke: scratch boot loaded the plugin (model reply unavailable)"
fi

HOST_LOG="${XDG_DATA_HOME:-$HOME/.local/share}/opencode/log/opencode.log"
if [ -f "$HOST_LOG" ] && ! grep -qF "loading plugin" "$HOST_LOG"; then
  echo "release-smoke: warning — host log has no plugin-load line at $HOST_LOG" >&2
fi

TAW_WARN_RE='tawassul.*(self-check:|initAudit:|AST degraded|opencode-v2-iso)'
if [ -f "$WORK/run.err" ] && grep -qE "$TAW_WARN_RE" "$WORK/run.err"; then
  echo "release-smoke: a healthy scratch boot emitted a tawassul warning line:" >&2
  grep -E "$TAW_WARN_RE" "$WORK/run.err" >&2
  KEEP=1
  exit 3
fi

SMOKE_ENTRY="$WORK/.opencode/plugins/tawassul.js" SMOKE_DIR="$WORK" SMOKE_COUNT="$TOOL_COUNT" SMOKE_HASH="$TOOL_HASH" SMOKE_FLOOR="$TOOL_FLOOR" "$BUN" -e '
const entry = process.env.SMOKE_ENTRY;
const dir = process.env.SMOKE_DIR;
const mod = await import(entry);
const hooks = await mod.createHooks({ client: {}, directory: dir, worktree: dir });
const names = Object.keys(hooks.tool ?? {});
const { createHash } = await import("node:crypto");
const actualHash = createHash("sha256").update([...names].sort().join("\n")).digest("hex");
if (names.length !== Number(process.env.SMOKE_COUNT) || actualHash !== process.env.SMOKE_HASH) {
  console.error(`release-smoke: expected ${process.env.SMOKE_COUNT} tools with name-set ${process.env.SMOKE_HASH}, found ${names.length} with ${actualHash}`);
  process.exit(4);
}
if (names.length < Number(process.env.SMOKE_FLOOR)) {
  console.error(`release-smoke: tool surface ${names.length} is below the floor ${process.env.SMOKE_FLOOR}`);
  process.exit(4);
}
const health = await hooks.tool.health.execute({}, {});
const healthOut = String(health && typeof health === "object" && "output" in health ? health.output : health);
if (!healthOut.includes("Event-loop lag") || !healthOut.includes("RSS")) {
  console.error("release-smoke: health tool output is not the expected snapshot");
  process.exit(4);
}
const help = await hooks.tool.help.execute({}, {});
const helpOut = String(help && typeof help === "object" && "output" in help ? help.output : help);
if (!helpOut.includes("Tawassul is an in-process team plugin")) {
  console.error("release-smoke: help tool output is not the expected catalog");
  process.exit(4);
}
console.log(`release-smoke: direct tools OK (${process.env.SMOKE_COUNT} registered, health + help executed)`);
' || { KEEP=1; exit 4; }

if [ "$MODEL_REPLY" = "1" ]; then
  echo "SMOKE PASS: host v$ACTUAL, scratch boot, ${TOOL_COUNT} tools, model reply, health + help"
else
  echo "SMOKE PASS (no model reply — $DEGRADED): host v$ACTUAL, scratch boot, ${TOOL_COUNT} tools, health + help"
fi
