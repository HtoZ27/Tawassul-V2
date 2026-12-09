import { resolveRole } from "../../utils/agent.ts";
import { normalizeName } from "../../utils/name-utils.ts";
import type { PlannedHop, TagTeamModel } from "./types.ts";
import { TAG_TEAM_MAX_HOPS } from "./types.ts";

export const EXECUTION_ROLES: readonly string[] = [
  "analyst",
  "architect",
  "designer",
  "dev",
  "doc",
  "reviewer",
  "tester",
];

export type EffectivePool = {
  agents: ReadonlySet<string>;
  deleted: ReadonlySet<string>;
  models: Readonly<Record<string, string>>;
  source: string;
};

export type CallerGate = { ok: true; kind: "model" | "tawa" } | { ok: false; error: string };

export function normalizeRequestedName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return normalizeName(raw.replace(/^@+/, "").replace(/[.,;:!?)\]}"']+$/g, "").trim());
}

export function isExecutionRole(name: string): boolean {
  return EXECUTION_ROLES.includes(normalizeName(name));
}

export function isExecutionVariant(name: string): boolean {
  const normalized = normalizeName(name);
  const role = resolveRole(normalized);
  return role !== null && role !== normalized && isExecutionRole(role);
}

export function checkTagTeamCaller(
  agent: string | undefined,
  isRegisteredDynamic: (name: string) => boolean,
): CallerGate {
  const normalized = normalizeName(agent ?? "");
  if (normalized === "" || normalized === "undefined") {
    return {
      ok: false,
      error: "Tag-Team needs an identified caller. A model session or tawa must start it.",
    };
  }
  if (normalized === "tawa") return { ok: true, kind: "tawa" };
  if (normalized === "build" || normalized === "plan") {
    if (isRegisteredDynamic(normalized)) {
      return {
        ok: false,
        error: `The caller ${normalized} is a registered Tawassul agent that shadows a host session name; Tag-Team is started by the host's build or plan session, not by a Tawassul agent.`,
      };
    }
    return { ok: true, kind: "model" };
  }
  return {
    ok: false,
    error: `The caller ${normalized} may not start Tag-Team. Ask the user to address a model session (build or plan) or tawa; a subagent cannot start it.`,
  };
}

export function derivedCandidates(role: string, pool: EffectivePool): string[] {
  const base = normalizeName(role);
  const out: string[] = [];
  for (const agent of pool.agents) {
    const normalized = normalizeName(agent);
    if (normalized === base) continue;
    if (resolveRole(normalized) !== base) continue;
    if (pool.deleted.has(normalized)) continue;
    out.push(normalized);
  }
  out.sort();
  return out;
}

function modelFor(agent: string, models: Readonly<Record<string, TagTeamModel>>): TagTeamModel | null {
  const normalized = normalizeName(agent);
  const direct = models[normalized];
  if (direct && direct.providerID && direct.modelID) return direct;
  for (const key of Object.keys(models)) {
    if (normalizeName(key) === normalized) {
      const found = models[key];
      if (found && found.providerID && found.modelID) return found;
    }
  }
  return null;
}

export function planHops(
  requested: readonly string[],
  pool: EffectivePool,
  models: Readonly<Record<string, TagTeamModel>>,
): PlannedHop[] {
  if (requested.length === 0) {
    throw new Error(
      "Tag-Team needs an explicit non-empty agent list. Name the derived variants or roles the user asked for.",
    );
  }
  if (requested.length > TAG_TEAM_MAX_HOPS) {
    throw new Error(
      `Tag-Team runs at most ${TAG_TEAM_MAX_HOPS} hops; the requested list has ${requested.length}.`,
    );
  }
  const used = new Map<string, number>();
  const hops: PlannedHop[] = [];
  for (const raw of requested) {
    const name = normalizeRequestedName(raw);
    if (name === "") throw new Error("Tag-Team received an empty agent name in its list.");
    if (name === "tawa" || name === "addagent") {
      throw new Error(`The ${name} agent is not a Tag-Team hop target.`);
    }
    if (name === "build" || name === "plan") {
      throw new Error(`The ${name} host session is not a Tag-Team hop target; name a derived variant instead.`);
    }
    if (pool.deleted.has(name)) {
      throw new Error(`The agent ${name} is deleted and cannot be a Tag-Team hop target.`);
    }
    let agent = name;
    let role = name;
    if (isExecutionRole(name)) {
      const candidates = derivedCandidates(name, pool);
      if (candidates.length === 0) {
        throw new Error(
          `The role ${name} has no derived variant in the effective pool. Activate a variant such as ${name}-<model> first.`,
        );
      }
      const occurrence = used.get(name) ?? 0;
      used.set(name, occurrence + 1);
      agent = candidates[occurrence % candidates.length] as string;
      role = name;
    } else if (isExecutionVariant(name)) {
      if (!pool.agents.has(name)) {
        const base = resolveRole(name) ?? name;
        const candidates = derivedCandidates(base, pool);
        throw new Error(
          `The variant ${name} is not in the effective pool. Candidates for ${base}: ${candidates.join(", ") || "none"}.`,
        );
      }
      role = resolveRole(name) ?? name;
    } else {
      if (!pool.agents.has(name)) {
        throw new Error(
          `The dynamic agent ${name} is not in the effective pool and is never substituted for a role.`,
        );
      }
      role = "dynamic";
    }
    const model = modelFor(agent, models) ?? modelFor(role, models);
    if (!model) {
      throw new Error(`The agent ${agent} has no resolved model; Tag-Team refuses to switch without one.`);
    }
    const alternatives: Array<{ agent: string; model: TagTeamModel }> = [];
    if (role !== "dynamic") {
      for (const candidate of derivedCandidates(role, pool)) {
        if (candidate === agent) continue;
        const candidateModel = modelFor(candidate, models) ?? modelFor(role, models);
        if (candidateModel) alternatives.push({ agent: candidate, model: candidateModel });
      }
    }
    hops.push({ requested: raw, role, agent, model, alternatives });
  }
  return hops;
}

const FEATURE_MENTION = /tag[\s-]?team/i;
const AGENTS_FLAG = /--agents\s+([^\s,]+(?:\s*,\s*[^\s,]+)*)\s*--/i;
const AT_MENTION = /@([a-zA-Z0-9][a-zA-Z0-9._-]*)/g;

export function parseTagTeamCommand(text: string): { agents: string[]; task: string } | null {
  if (!FEATURE_MENTION.test(text)) return null;
  const flag = AGENTS_FLAG.exec(text);
  if (!flag) return null;
  const agents = (flag[1] ?? "")
    .split(",")
    .map((part) => normalizeRequestedName(part))
    .filter((part) => part.length > 0);
  if (agents.length === 0) return null;
  if (agents.some((part) => /[<>]/.test(part))) return null;
  const tail = text.slice(flag.index + flag[0].length).trim();
  return { agents, task: tail };
}

export function extractRequestedNames(text: string, pool: EffectivePool): string[] | null {
  const feature = FEATURE_MENTION.exec(text);
  if (!feature) return null;
  const command = parseTagTeamCommand(text);
  if (command) return command.agents;
  const mentions: string[] = [];
  for (const match of text.matchAll(AT_MENTION)) {
    const name = normalizeRequestedName(match[1] ?? "");
    if (name !== "") mentions.push(name);
  }
  if (mentions.length > 0) return mentions;
  const tail = text.slice(feature.index + feature[0].length);
  const tokens = tail.match(/[A-Za-z0-9][A-Za-z0-9._-]*/g) ?? [];
  const found: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const name = normalizeRequestedName(token);
    if (name === "and") continue;
    if (name === "" || (!isExecutionRole(name) && resolveRole(name) === null && !pool.agents.has(name))) break;
    if (seen.has(name)) continue;
    seen.add(name);
    found.push(name);
  }
  return found.length > 0 ? found : null;
}

export function sameAgentList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (normalizeRequestedName(left[i]) !== normalizeRequestedName(right[i])) return false;
  }
  return true;
}
