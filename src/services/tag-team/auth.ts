import { normalizeName } from "../../utils/name-utils.ts";
import { extractRequestedNames, normalizeRequestedName, sameAgentList } from "./planner.ts";
import type { EffectivePool } from "./planner.ts";
import { TAG_TEAM_AUTH_TTL_MS } from "./types.ts";

export type TagTeamAuthorisation = {
  sessionID: string;
  messageID: string | null;
  request: string;
  agents: string[];
  at: number;
  consumed: boolean;
};

const _records = new Map<string, TagTeamAuthorisation[]>();
const MAX_PER_SESSION = 20;
const MAX_SESSIONS = 100;

function prune(now: number): void {
  for (const [sessionID, list] of _records) {
    const kept = list.filter((record) => now - record.at <= TAG_TEAM_AUTH_TTL_MS);
    if (kept.length === 0) _records.delete(sessionID);
    else _records.set(sessionID, kept);
  }
  if (_records.size <= MAX_SESSIONS) return;
  const oldest = [..._records.entries()]
    .sort((a, b) => {
      const left = a[1][a[1].length - 1]?.at ?? 0;
      const right = b[1][b[1].length - 1]?.at ?? 0;
      return left - right;
    })
    .slice(0, _records.size - MAX_SESSIONS);
  for (const [sessionID] of oldest) _records.delete(sessionID);
}

export function captureTagTeamRequest(input: {
  sessionID: string;
  messageID?: string | null;
  text: string;
  pool: EffectivePool;
  now?: number;
}): TagTeamAuthorisation | null {
  if (!input.sessionID || !input.text) return null;
  const agents = extractRequestedNames(input.text, input.pool);
  if (!agents || agents.length === 0) return null;
  const now = input.now ?? Date.now();
  prune(now);
  const messageID = typeof input.messageID === "string" && input.messageID ? input.messageID : null;
  const list = _records.get(input.sessionID) ?? [];
  const duplicate = list.find((record) => messageID !== null && record.messageID === messageID);
  if (duplicate) return duplicate;
  const record: TagTeamAuthorisation = {
    sessionID: input.sessionID,
    messageID,
    request: input.text,
    agents,
    at: now,
    consumed: false,
  };
  list.push(record);
  while (list.length > MAX_PER_SESSION) list.shift();
  _records.set(input.sessionID, list);
  return record;
}

export type AuthorisationResult =
  | { ok: true; record: TagTeamAuthorisation }
  | { ok: false; error: string };

export function takeTagTeamAuthorisation(
  sessionID: string,
  agents: readonly string[],
  now = Date.now(),
): AuthorisationResult {
  prune(now);
  const list = _records.get(sessionID) ?? [];
  const wanted = agents.map((agent) => normalizeRequestedName(agent));
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const record = list[i] as TagTeamAuthorisation;
    if (record.consumed) continue;
    if (!sameAgentList(record.agents, wanted)) continue;
    record.consumed = true;
    return { ok: true, record };
  }
  const used = list.find((record) => record.consumed && sameAgentList(record.agents, wanted));
  if (used) {
    return {
      ok: false,
      error:
        "Tag-Team needs a new explicit user request: the matching authorisation was already consumed by one start. Ask the user to repeat the request before starting again.",
    };
  }
  const latest = list[list.length - 1];
  if (latest) {
    return {
      ok: false,
      error: `The requested list (${wanted.join(", ") || "empty"}) does not match the user's request (${latest.agents.join(", ")}). Ask the user to name the agents explicitly; the list is never silently substituted.`,
    };
  }
  return {
    ok: false,
    error:
      "Tag-Team needs an explicit user request. Ask the user to name the agents and ask for the feature.",
  };
}

export function authorisationForAgent(agent: string): boolean {
  return normalizeName(agent) !== "";
}

export function resetTagTeamAuth(): void {
  _records.clear();
}

export function tagTeamAuthorisationCount(): number {
  let count = 0;
  for (const list of _records.values()) count += list.length;
  return count;
}
