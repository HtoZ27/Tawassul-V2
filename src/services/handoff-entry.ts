


import type { AgentModelRef, HandoffEntry } from "../context/types.ts";

export interface CreateHandoffEntryParams {
  id: string;
  from: string;
  to: string;
  task: string;
  context?: string;
  files?: string[];
  timestamp?: string;
  status?: HandoffEntry["status"];
  parallelId?: string;
  sourceDiscussionId?: string;
  implementer?: AgentModelRef;
  reviewer?: AgentModelRef;
  sessionId?: string;
  turn?: number;
}

export function createHandoffEntry(params: CreateHandoffEntryParams): HandoffEntry {
  const timestamp = params.timestamp ?? new Date().toISOString();
  return {
    id: params.id,
    from: params.from,
    to: params.to,
    task: params.task,
    context: params.context ?? "",
    files: params.files ?? [],
    timestamp,
    pendingSince: timestamp,
    status: params.status ?? "pending",
    ...(params.parallelId !== undefined ? { parallelId: params.parallelId } : {}),
    ...(params.sourceDiscussionId !== undefined ? { sourceDiscussionId: params.sourceDiscussionId } : {}),
    ...(params.implementer !== undefined ? { implementer: params.implementer } : {}),
    ...(params.reviewer !== undefined ? { reviewer: params.reviewer } : {}),
    ...(params.sessionId !== undefined ? { sessionId: params.sessionId } : {}),
    ...(params.turn !== undefined ? { turn: params.turn } : {}),
  };
}
