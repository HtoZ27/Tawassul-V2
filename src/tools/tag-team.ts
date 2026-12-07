import { tool } from "../tool.ts";
import type { TagTeamHooks, TagTeamModel } from "../services/tag-team/types.ts";
import type { PlannedHop } from "../services/tag-team/types.ts";
import type { TagTeamRuntime } from "../services/tag-team/runner.ts";
import { getTagTeamRuntime } from "../services/tag-team/runner.ts";
import { readEffectivePool, poolModelsFor } from "../services/tag-team/command.ts";
import type { EffectivePool } from "../services/tag-team/planner.ts";
import {
  checkTagTeamCaller,
  normalizeRequestedName,
  planHops,
} from "../services/tag-team/planner.ts";
import { readHostUserMessages, recoverTagTeamAuthorisation, takeTagTeamAuthorisation } from "../services/tag-team/auth.ts";
import { getSessionBridge } from "../v2/session-bridge.ts";
import { isRegisteredDynamicRole } from "../utils/agent.ts";

export type TagTeamToolRuntime = {
  enabled: () => boolean;
  directory: string;
  scope: "project" | "global";
  agentModelMap: Record<string, string>;
  hooks: () => TagTeamHooks;
  runtime?: () => TagTeamRuntime | null;
  readPool?: (directory: string, scope: "project" | "global") => { pool: EffectivePool; error?: string };
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseAgents(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => parseAgents(entry));
  }
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((part) => normalizeRequestedName(part))
    .filter((part) => part.length > 0);
}

function targetModel(agent: string, runtime: TagTeamToolRuntime, pool: EffectivePool): TagTeamModel {
  const planned = planHops([agent], pool, poolModelsFor([...pool.agents], runtime.agentModelMap, pool.models));
  const hop = planned[0];
  if (!hop) throw new Error(`The target ${agent} did not resolve to a Tag-Team hop.`);
  return hop.model;
}

function assertBeta(runtime: TagTeamToolRuntime): void {
  if (runtime.enabled()) return;
  throw new Error(
    "Tag-Team is disabled in the active config (innovations.tagTeam.enabled is false). Nothing was started or changed.",
  );
}

export function buildTagTeamTool(runtime: TagTeamToolRuntime) {
  return tool({
    description: [
      "Start and control a Tag-Team chain of derived agent variants: start, status, steer, stop.",
      "Only a build/plan session with a matching user request, or tawa, may start one.",
      "The named list runs verbatim; a role resolves to its derived variants and repeats are kept.",
    ].join("\n"),
    args: {
      action: tool.schema.enum(["start", "status", "steer", "stop"]).describe("Chain action"),
      agents: tool.schema.string().optional().describe("Comma list for start"),
      task: tool.schema.string().optional().describe("Task for start"),
      agent: tool.schema.string().optional().describe("Steer target agent"),
      text: tool.schema.string().optional().describe("Steer message"),
      skip: tool.schema.boolean().optional().describe("Skip the failed hop"),
    },
    async execute(args, cctx) {
      assertBeta(runtime);
      const active = (runtime.runtime ?? getTagTeamRuntime)();
      if (!active) {
        throw new Error("Tag-Team control is not installed on this host; the action failed closed.");
      }
      const sessionID = cctx.sessionID;

      if (args.action === "status") {
        const result = active.status(sessionID);
        if (!result.ok) throw new Error(result.error);
        return {
          title: "🧬 Tag-Team status",
          output: result.message,
          metadata: { action: "status", sessionID },
        };
      }

      if (args.action === "stop") {
        const result = await active.stop(sessionID);
        if (!result.ok) throw new Error(result.error);
        return {
          title: "🧬 Tag-Team stopped",
          output: result.message,
          metadata: { action: "stop", sessionID },
        };
      }

      if (args.action === "steer") {
        const target = normalizeRequestedName(args.agent ?? "");
        const text = args.text?.trim() ?? "";
        let command: Parameters<TagTeamRuntime["steer"]>[1];
        if (args.skip === true) {
          if (!target) throw new Error("steer skip needs the failed hop's agent name.");
          command = { action: "skip", target: { agent: target } };
        } else if (target) {
          const read = (runtime.readPool ?? readEffectivePool)(runtime.directory, runtime.scope);
          if (read.error) throw new Error(`The effective pool is unreadable: ${read.error}`);
          command = {
            action: "next",
            target: { agent: target, model: targetModel(target, runtime, read.pool) },
          };
        } else if (text) {
          command = { action: "message", text };
        } else {
          throw new Error("steer needs an agent (next), an agent with skip, or text (message).");
        }
        const result = await active.steer(sessionID, command);
        if (!result.ok) throw new Error(result.error);
        return {
          title: "🧬 Tag-Team steer",
          output: result.message,
          metadata: { action: "steer", sessionID, target: target || null, skip: args.skip === true },
        };
      }

      const caller = checkTagTeamCaller(cctx.agent, isRegisteredDynamicRole);
      if (!caller.ok) throw new Error(caller.error);
      const agents = parseAgents(args.agents);
      if (agents.length === 0) {
        throw new Error(
          "start needs an explicit non-empty agent list in agents; the list is never guessed or substituted.",
        );
      }
      const queued = active.getChainForParent(sessionID);
      if (queued && (queued.state === "running" || queued.state === "awaiting-decision")) {
        throw new Error(
          `This session already owns chain ${queued.id} (${queued.state}); use status, steer or stop before starting another.`,
        );
      }
      const read = (runtime.readPool ?? readEffectivePool)(runtime.directory, runtime.scope);
      if (read.error || read.pool.agents.size === 0) {
        throw new Error(
          `The effective agent pool is unreadable, so Tag-Team failed closed: ${read.error ?? "no agents"}.`,
        );
      }
      let hops: PlannedHop[];
      try {
        hops = planHops(agents, read.pool, poolModelsFor([...read.pool.agents], runtime.agentModelMap, read.pool.models));
      } catch (e) {
        throw new Error(`Tag-Team could not plan the list: ${errorText(e)}`);
      }
      let request = args.task?.trim() ?? "";
      if (caller.kind === "model") {
        let authorization = takeTagTeamAuthorisation(sessionID, hops.map((hop) => hop.requested));
        if (!authorization.ok && authorization.reason === "empty") {
          const bridge = getSessionBridge();
          if (bridge) {
            authorization = await recoverTagTeamAuthorisation({
              sessionID,
              agents: hops.map((hop) => hop.requested),
              pool: read.pool,
              context: bridge.context,
              stored: readHostUserMessages,
            });
          }
        }
        if (!authorization.ok) throw new Error(authorization.error);
        request = authorization.record.request;
      } else if (!request) {
        throw new Error("tawa must pass the task it is acting on; no chain was started.");
      }
      const task = (args.task?.trim() || request).trim();
      if (!task) throw new Error("start needs a non-empty task; no chain was started.");
      const started = await active.start({
        parentSessionID: sessionID,
        request: request || task,
        task,
        messageID: cctx.messageID ?? null,
        hops,
        hooks: runtime.hooks(),
      });
      return {
        title: "🧬 Tag-Team started",
        output: [
          `Chain ${started.chainId} started in child session ${started.childSessionID}.`,
          `Plan: ${hops.map((hop) => `${hop.agent} (${hop.model.providerID}/${hop.model.modelID})`).join(" -> ")}`,
          "The chain runs in the background; use status, steer or stop. Completion sends one bounded notice.",
        ].join("\n"),
        metadata: {
          action: "start",
          sessionID,
          chainId: started.chainId,
          childSessionID: started.childSessionID,
          agents: hops.map((hop) => hop.agent),
          task,
        },
      };
    },
  });
}
