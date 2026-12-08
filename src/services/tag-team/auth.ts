import { extractRequestedNames, normalizeRequestedName, sameAgentList } from "./planner.ts";
import type { EffectivePool } from "./planner.ts";
import { messageRole, messageText } from "./summary.ts";
import { TAG_TEAM_AUTH_TTL_MS } from "./types.ts";
import { logger } from "../../utils/logger.ts";
import { createRequire } from "node:module";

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

const CHAIN_NOTICE = /^(?:Tag-Team\s+)?TT-\d{3}\b/;

function isChainNoticeText(text: string): boolean {
  return CHAIN_NOTICE.test(text.trim());
}

function prune(now: number): void {
  for (const [sessionID, list] of _records) {
    const kept = list.filter((record) => record.consumed || now - record.at <= TAG_TEAM_AUTH_TTL_MS);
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
  if (isChainNoticeText(input.text)) return null;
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

export type AuthorisationFailureReason = "empty" | "consumed" | "mismatch";

export type AuthorisationResult =
  | { ok: true; record: TagTeamAuthorisation }
  | { ok: false; error: string; reason: AuthorisationFailureReason };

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
      reason: "consumed",
      error:
        "Tag-Team needs a new explicit user request: the matching authorisation was already consumed by one start. Ask the user to repeat the request before starting again.",
    };
  }
  const latest = list[list.length - 1];
  if (latest) {
    return {
      ok: false,
      reason: "mismatch",
      error: `The requested list (${wanted.join(", ") || "empty"}) does not match the user's request (${latest.agents.join(", ")}). Ask the user to name the agents explicitly; the list is never silently substituted.`,
    };
  }
  return {
    ok: false,
    reason: "empty",
    error:
      "Tag-Team needs an explicit user request. Ask the user to name the agents and ask for the feature.",
  };
}

const NO_REQUEST =
  "Tag-Team needs an explicit user request. Ask the user to name the agents and ask for the feature.";

function messageCreatedAt(message: Record<string, unknown>): number | null {
  const time = message.time;
  if (time && typeof time === "object" && !Array.isArray(time)) {
    const created = (time as Record<string, unknown>).created;
    if (typeof created === "number" && Number.isFinite(created)) return created;
    if (typeof created === "string" && created.trim() !== "" && Number.isFinite(Number(created))) {
      return Number(created);
    }
  }
  const direct = message.created;
  if (typeof direct === "number" && Number.isFinite(direct)) return direct;
  return null;
}

const HOST_USER_LIMIT = 200;
const hostRequire = createRequire(import.meta.url);

type HostDatabase = {
  query: (sql: string) => { all: (...params: unknown[]) => unknown[] };
  close: () => void;
};

export function readHostUserMessages(sessionID: string): Array<Record<string, unknown>> {
  const path = process.env.OPENCODE_DB;
  if (!path || !sessionID) return [];
  try {
    const { Database } = hostRequire("bun:sqlite") as {
      Database: new (file: string, options?: { readonly?: boolean }) => HostDatabase;
    };
    const db = new Database(path, { readonly: true });
    try {
      const rows = db
        .query(
          "select id, data from session_message where session_id = ? and type = 'user' order by seq desc limit ?",
        )
        .all(sessionID, HOST_USER_LIMIT);
      const out: Array<Record<string, unknown>> = [];
      for (const raw of rows) {
        const row = raw as Record<string, unknown>;
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(String(row.data ?? "")) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (!data || typeof data !== "object") continue;
        out.push({ ...data, type: "user", id: typeof row.id === "string" ? row.id : data.id });
      }
      return out.reverse();
    } finally {
      db.close();
    }
  } catch (e) {
    logger.warn("[tawassul] tag-team authorisation recovery could not read the host log:", e);
    return [];
  }
}

export async function recoverTagTeamAuthorisation(input: {
  sessionID: string;
  agents: readonly string[];
  pool: EffectivePool;
  context: (input: { sessionID: string }) => Promise<Array<Record<string, unknown>>>;
  stored?: (sessionID: string) => Array<Record<string, unknown>>;
  now?: number;
}): Promise<AuthorisationResult> {
  const now = input.now ?? Date.now();
  prune(now);
  const wanted = input.agents.map((agent) => normalizeRequestedName(agent));
  let users = 0;
  let named = 0;
  let expired = 0;
  const scan = (messages: Array<Record<string, unknown>>): AuthorisationResult | null => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (!message || messageRole(message) !== "user") continue;
      const text = messageText(message).trim();
      if (!text || isChainNoticeText(text)) continue;
      users += 1;
      const createdAt = messageCreatedAt(message);
      if (createdAt !== null && now - createdAt > TAG_TEAM_AUTH_TTL_MS) {
        expired += 1;
        continue;
      }
      const agents = extractRequestedNames(text, input.pool);
      if (!agents || agents.length === 0) continue;
      named += 1;
      if (!sameAgentList(agents, wanted)) {
        return {
          ok: false,
          reason: "mismatch",
          error: `The requested list (${wanted.join(", ") || "empty"}) does not match the user's request (${agents.join(", ")}). Ask the user to name the agents explicitly; the list is never silently substituted.`,
        };
      }
      const list = _records.get(input.sessionID) ?? [];
      if (list.some((record) => record.consumed && sameAgentList(record.agents, wanted))) {
        return {
          ok: false,
          reason: "consumed",
          error:
            "Tag-Team needs a new explicit user request: this directive already authorised one start. Ask the user to repeat the request before starting again.",
        };
      }
      const id = message.id;
      const record: TagTeamAuthorisation = {
        sessionID: input.sessionID,
        messageID: typeof id === "string" && id ? id : null,
        request: text,
        agents,
        at: createdAt ?? now,
        consumed: true,
      };
      list.push(record);
      while (list.length > MAX_PER_SESSION) list.shift();
      _records.set(input.sessionID, list);
      return { ok: true, record };
    }
    return null;
  };
  let messages: Array<Record<string, unknown>> = [];
  try {
    messages = await input.context({ sessionID: input.sessionID });
  } catch (e) {
    logger.warn("[tawassul] tag-team authorisation recovery could not read the session:", e);
  }
  const fromContext = scan(messages);
  if (fromContext) return fromContext;
  if (input.stored) {
    const fromStored = scan(input.stored(input.sessionID));
    if (fromStored) return fromStored;
  }
  logger.info(
    `[tawassul] tag-team authorisation recovery found no directive: context=${messages.length} users=${users} named=${named} expired=${expired} stored=${input.stored ? "read" : "off"}`,
  );
  if (expired > 0) {
    const minutes = Math.round(TAG_TEAM_AUTH_TTL_MS / 60_000);
    return {
      ok: false,
      reason: "empty",
      error: `Tag-Team needs a fresh explicit user request: the last directive is older than ${minutes} minutes. Ask the user to repeat the request before starting again.`,
    };
  }
  return { ok: false, reason: "empty", error: NO_REQUEST };
}

export function resetTagTeamAuth(): void {
  _records.clear();
}

export function tagTeamAuthorisationCount(): number {
  let count = 0;
  for (const list of _records.values()) count += list.length;
  return count;
}
