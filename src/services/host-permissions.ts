import { existsSync } from "node:fs";
import {
  OFFICIAL_PERMISSION_KEYS,
  buildAgents,
  wildcardToRegExp,
} from "../scripts/gen-opencode-config.ts";
import { normalizeName } from "../utils/name-utils.ts";
import { resolveRole } from "../utils/agent.ts";
import { readJsoncFile, readTawassulRoster } from "../utils/opencode-config.ts";
import {
  resolveActiveConfigPath,
  resolveAgentsDir,
  resolveTawassulConfigPath,
} from "../utils/path-resolver.ts";

export type HostPermissionAction = "allow" | "ask" | "deny";
export type HostPermissionValue = string | Record<string, string>;
export type HostPermissionMap = Record<string, HostPermissionValue>;

export type HostPermissionRead =
  | {
      ok: true;
      agent: string;
      scope: "project" | "global";
      path: string;
      map: HostPermissionMap;
    }
  | { ok: false; agent: string; reason: string };

export type HostPermissionWidening = {
  key: string;
  pattern: string;
  reference: HostPermissionAction;
  target: HostPermissionAction;
};

const ACTIONS: ReadonlySet<string> = new Set(["allow", "ask", "deny"]);

function actionOf(value: unknown): HostPermissionAction | undefined {
  if (typeof value !== "string" || !ACTIONS.has(value)) return undefined;
  return value as HostPermissionAction;
}

function permissionMap(raw: unknown): HostPermissionMap | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: HostPermissionMap = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string") {
      out[key] = value;
      continue;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const nested: Record<string, string> = {};
    for (const [pattern, verdict] of Object.entries(value as Record<string, unknown>)) {
      if (typeof verdict === "string") nested[pattern] = verdict;
    }
    out[key] = nested;
  }
  return out;
}

function resolveAction(value: HostPermissionValue | undefined, probe: string): HostPermissionAction {
  if (typeof value === "string") return actionOf(value) ?? "deny";
  if (!value) return "deny";
  let last: HostPermissionAction = "deny";
  let matched = false;
  for (const [pattern, verdict] of Object.entries(value)) {
    if (wildcardToRegExp(pattern).test(probe)) {
      last = actionOf(verdict) ?? "deny";
      matched = true;
    }
  }
  return matched ? last : "deny";
}

function targetAllows(value: HostPermissionValue | undefined): Array<{ pattern: string; action: "allow" }> {
  if (typeof value === "string") {
    return actionOf(value) === "allow" ? [{ pattern: "*", action: "allow" }] : [];
  }
  if (!value) return [];
  const out: Array<{ pattern: string; action: "allow" }> = [];
  for (const [pattern, verdict] of Object.entries(value)) {
    if (actionOf(verdict) === "allow") out.push({ pattern, action: "allow" });
  }
  return out;
}

export function hostPermissionWidening(
  reference: HostPermissionMap,
  target: HostPermissionMap,
): HostPermissionWidening[] {
  const out: HostPermissionWidening[] = [];
  for (const key of OFFICIAL_PERMISSION_KEYS) {
    const allows = targetAllows(target[key]);
    if (allows.length === 0) continue;
    for (const entry of allows) {
      const referenceAction = resolveAction(reference[key], entry.pattern);
      if (referenceAction !== "allow") {
        out.push({ key, pattern: entry.pattern, reference: referenceAction, target: entry.action });
      }
    }
  }
  return out;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function findAgent(agents: Record<string, unknown>, name: string): unknown {
  if (agents[name] !== undefined) return agents[name];
  const key = Object.keys(agents).find((candidate) => normalizeName(candidate) === name);
  return key ? agents[key] : undefined;
}

function readProjectMap(path: string, agent: string): HostPermissionRead {
  let parsed: Record<string, unknown>;
  try {
    parsed = readJsoncFile(path);
  } catch (e) {
    return { ok: false, agent, reason: `${path} is unreadable: ${errorText(e)}` };
  }
  const agents = parsed.agent;
  if (!agents || typeof agents !== "object" || Array.isArray(agents)) {
    return { ok: false, agent, reason: `${path} has no agent map` };
  }
  const entry = findAgent(agents as Record<string, unknown>, agent);
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return { ok: false, agent, reason: `agent "${agent}" is not in ${path}` };
  }
  const map = permissionMap((entry as Record<string, unknown>).permission);
  if (!map) {
    return { ok: false, agent, reason: `agent "${agent}" has no readable permission map in ${path}` };
  }
  return { ok: true, agent, scope: "project", path, map };
}

function readGlobalMap(directory: string, agent: string): HostPermissionRead {
  const rosterPath = resolveTawassulConfigPath(directory, "global");
  let roster: ReturnType<typeof readTawassulRoster>["roster"];
  try {
    roster = readTawassulRoster(rosterPath).roster;
  } catch (e) {
    return { ok: false, agent, reason: `${rosterPath} is unreadable: ${errorText(e)}` };
  }
  const deleted = roster.deleted;
  if (deleted.some((name) => normalizeName(name) === agent)) {
    return { ok: false, agent, reason: `agent "${agent}" is deleted in ${rosterPath}` };
  }
  const agentsDir = resolveAgentsDir(directory, "global");
  let agents: ReturnType<typeof buildAgents>;
  try {
    agents = buildAgents(deleted, { projectRoot: directory, agentsDir });
  } catch (e) {
    return { ok: false, agent, reason: `base agent frontmatter is unavailable: ${errorText(e)}` };
  }
  let entry = agents[agent];
  if (!entry) {
    const dynamic = Object.keys(roster.agents).some((name) => normalizeName(name) === agent);
    const base = dynamic ? resolveRole(agent) : null;
    if (base) entry = agents[base];
  }
  if (!entry) {
    return { ok: false, agent, reason: `agent "${agent}" is not in the global pool` };
  }
  const map = permissionMap(entry.permission);
  if (!map) {
    return { ok: false, agent, reason: `agent "${agent}" has no readable permission map in the global frontmatter` };
  }
  return { ok: true, agent, scope: "global", path: agentsDir, map };
}

export function readHostPermissionMap(directory: string, agent: string): HostPermissionRead {
  const name = normalizeName(agent);
  if (!directory || !name) {
    return { ok: false, agent: name, reason: "an empty directory or agent name has no host permission map" };
  }
  const configPath = resolveActiveConfigPath(directory);
  if (existsSync(configPath)) return readProjectMap(configPath, name);
  return readGlobalMap(directory, name);
}
