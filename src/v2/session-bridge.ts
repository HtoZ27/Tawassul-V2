import type {
  V2Context,
  V2ModelList,
  V2SessionCreateInput,
  V2SessionFile,
  V2SessionInfo,
  V2SessionList,
  V2SessionListInput,
} from "./types.ts";

export type SessionBridge = {
  create: (input: V2SessionCreateInput) => Promise<{ id: string; [key: string]: unknown }>;
  get: (input: { sessionID: string }) => Promise<V2SessionInfo>;
  list: (input?: V2SessionListInput) => Promise<V2SessionList>;
  prompt: (input: {
    sessionID: string;
    text: string;
    files?: V2SessionFile[];
    delivery?: "steer" | "queue";
    resume?: boolean;
  }) => Promise<unknown>;
  switchAgent: (input: { sessionID: string; agent: string }) => Promise<unknown>;
  switchModel: (input: {
    sessionID: string;
    model: { id: string; providerID: string; variant?: string };
  }) => Promise<unknown>;
  compact: (input: { sessionID: string }) => Promise<unknown>;
  interrupt: (input: { sessionID: string; resume?: boolean }) => Promise<unknown>;
  context: (input: { sessionID: string }) => Promise<Array<Record<string, unknown>>>;
  wait: (input: { sessionID: string }) => Promise<unknown>;
  modelList: () => Promise<V2ModelList>;
};

let active: SessionBridge | null = null;

export function installSessionBridge(ctx: V2Context): SessionBridge {
  const bridge: SessionBridge = {
    create: (input) => ctx.session.create(input),
    get: (input) => ctx.session.get(input),
    list: (input) => ctx.session.list(input),
    prompt: (input) => ctx.session.prompt(input),
    switchAgent: (input) => ctx.session.switchAgent(input),
    switchModel: (input) => ctx.session.switchModel(input),
    compact: (input) => {
      if (typeof ctx.session.compact !== "function") {
        throw new Error("the host session domain has no compact method");
      }
      return ctx.session.compact(input);
    },
    interrupt: (input) => ctx.session.interrupt(input),
    context: (input) => ctx.session.context(input),
    wait: (input) => ctx.session.wait(input),
    modelList: async () => {
      if (!ctx.model || typeof ctx.model.list !== "function") return { data: [] };
      return ctx.model.list();
    },
  };
  active = bridge;
  return bridge;
}

export function getSessionBridge(): SessionBridge | null {
  return active;
}

export function clearSessionBridge(instance?: SessionBridge): void {
  if (!instance || active === instance) active = null;
}
