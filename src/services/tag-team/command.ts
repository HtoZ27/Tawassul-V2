import { existsSync } from "node:fs";
import type { V2Context, V2Registration } from "../../v2/types.ts";
import { buildAgents, buildGlobalRoster } from "../../scripts/gen-opencode-config.ts";
import { readJsoncFile, readTawassulRoster } from "../../utils/opencode-config.ts";
import { resolveActiveConfigPath, resolveTawassulConfigPath } from "../../utils/path-resolver.ts";
import { normalizeName } from "../../utils/name-utils.ts";
import { logger } from "../../utils/logger.ts";
import { resolveAgentModelRef } from "../model-refs.ts";
import type { EffectivePool } from "./planner.ts";
import type { TagTeamModel } from "./types.ts";

export const TAG_TEAM_COMMAND_NAME = "tawassul-tag-team";

export type PoolRead = { pool: EffectivePool; error?: string };

function deletedFor(directory: string, scope: "project" | "global"): Set<string> {
  const path = resolveTawassulConfigPath(directory, scope);
  const { roster } = readTawassulRoster(path);
  return new Set(roster.deleted.map((name) => normalizeName(String(name))));
}

function modelsOf(agents: Readonly<Record<string, unknown>>): Record<string, string> {
  const models: Record<string, string> = {};
  for (const [name, cfg] of Object.entries(agents)) {
    const model = cfg && typeof cfg === "object" ? (cfg as { model?: unknown }).model : undefined;
    if (typeof model === "string" && model.trim()) models[normalizeName(name)] = model;
  }
  return models;
}

export function readEffectivePool(directory: string, scope: "project" | "global" = "project"): PoolRead {
  try {
    const deleted = deletedFor(directory, scope);
    if (scope === "global") {
      const roster = buildGlobalRoster();
      const agents = roster.agents as Record<string, unknown>;
      return {
        pool: {
          agents: new Set(Object.keys(agents).map((name) => normalizeName(name))),
          deleted,
          models: modelsOf(agents),
          source: "global-roster",
        },
      };
    }
    const projectPath = resolveActiveConfigPath(directory);
    if (existsSync(projectPath)) {
      const parsed = readJsoncFile(projectPath);
      const map = parsed.agent;
      if (!map || typeof map !== "object" || Array.isArray(map)) {
        return {
          pool: { agents: new Set(), deleted, models: {}, source: "unreadable" },
          error: "the active config has no agent map",
        };
      }
      const agents = map as Record<string, unknown>;
      return {
        pool: {
          agents: new Set(Object.keys(agents).map((name) => normalizeName(name))),
          deleted,
          models: modelsOf(agents),
          source: "project-config",
        },
      };
    }
    const agents = buildAgents([...deleted], { projectRoot: directory }) as Record<string, unknown>;
    return {
      pool: {
        agents: new Set(Object.keys(agents).map((name) => normalizeName(name))),
        deleted,
        models: modelsOf(agents),
        source: "base-frontmatter",
      },
    };
  } catch (e) {
    return {
      pool: { agents: new Set(), deleted: new Set(), models: {}, source: "unreadable" },
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export function poolModelsFor(
  names: readonly string[],
  agentModelMap: Record<string, string>,
  configuredModels: Readonly<Record<string, string>> = {},
): Record<string, TagTeamModel> {
  const out: Record<string, TagTeamModel> = {};
  for (const name of names) {
    const key = normalizeName(name);
    const ref = resolveAgentModelRef(name, agentModelMap, configuredModels[key]);
    out[key] = { providerID: ref.providerID, modelID: ref.modelID };
  }
  return out;
}

const ARGUMENTS = /^\s*--agents\s+(.+?)\s+--\s*([\s\S]*)$/i;
const LEADING_MENTION = /^\s*tag[\s-]?team\s*/i;
const AT_MENTION = /@[a-zA-Z0-9][a-zA-Z0-9._-]*/;

export function buildTagTeamCommandMessage(typed: string): string {
  const text = typed.trim();
  if (text === "") {
    return [
      "Tag-Team needs a request.",
      "Use /tawassul-tag-team with an agent list and a task, or name the agents with @mentions.",
    ].join("\n");
  }
  const message = /tag[\s-]?team/i.test(text) ? text : `Tag-Team ${text}`;
  if (!ARGUMENTS.test(text.replace(LEADING_MENTION, "")) && !AT_MENTION.test(text)) {
    return [
      message,
      "Tag-Team needs an explicit agent list and a task; no chain was started. Name the agents with @mentions, or use the --agents flag with comma-separated names, a double dash, then the task.",
    ].join("\n\n");
  }
  return `${message}\n\nStart the Tag-Team chain with tag_team and exactly the agents named above.`;
}

export async function registerTagTeamCommand(
  ctx: V2Context,
  options: { enabled: () => boolean } = { enabled: () => true },
): Promise<V2Registration | undefined> {
  const domain = ctx.command;
  if (!domain?.transform) return undefined;
  try {
    return await domain.transform((editor) => {
      editor.add({
        name: TAG_TEAM_COMMAND_NAME,
        description: "Compose a Tag-Team request: /tawassul-tag-team --agents <a,b> -- <task>.",
        execute: async (invocation) => {
          const typed = typeof invocation.prompt?.text === "string" ? invocation.prompt.text : "";
          const text = options.enabled()
            ? buildTagTeamCommandMessage(typed)
            : "Tag-Team is disabled in the active config (innovations.tagTeam.enabled is false). Nothing was started or changed.";
          await ctx.session.prompt({
            sessionID: invocation.sessionID,
            text,
            delivery: "queue",
          });
        },
      });
    });
  } catch (e) {
    logger.warn(
      `[tawassul] v2 tag-team command registration failed: ${e instanceof Error ? e.message : String(e)}`,
    );
    return undefined;
  }
}
