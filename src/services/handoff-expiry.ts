import type { HandoffEntry } from "../context/types.ts";

export const DEFAULT_PENDING_HANDOFF_TTL_MS = 10 * 60 * 1000;

export function pendingHandoffTtlMs(): number {
  const raw = process.env.TAWASSUL_HANDOFF_TTL_MINUTES?.trim();
  if (!raw) return DEFAULT_PENDING_HANDOFF_TTL_MS;
  const minutes = Number(raw);
  if (!Number.isFinite(minutes) || minutes < 0) return DEFAULT_PENDING_HANDOFF_TTL_MS;
  return Math.round(minutes * 60 * 1000);
}

export function isPendingHandoffExpired(h: HandoffEntry, now: number, ttlMs: number): boolean {
  if (h.status !== "pending" || ttlMs <= 0) return false;
  const pendingSince = Date.parse(h.pendingSince ?? h.timestamp);
  if (!Number.isFinite(pendingSince)) return false;
  return now - pendingSince >= ttlMs;
}
