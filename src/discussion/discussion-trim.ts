import { createHash } from "node:crypto";

function discussionIdentity(value: unknown): string {
  const rest = { ...(value as Record<string, unknown>) };
  delete rest.id;
  return createHash("sha256").update(JSON.stringify(rest) ?? "").digest("hex");
}

function updatedAtOf(value: unknown): string {
  const at = (value as { updatedAt?: unknown }).updatedAt;
  return typeof at === "string" ? at : "";
}

export function trimDiscussions<T>(list: T[], max: number): T[] {
  if (list.length <= 1) return [...list];
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of list) {
    const key = discussionIdentity(item);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  if (unique.length <= max) return unique;
  unique.sort((a, b) => updatedAtOf(b).localeCompare(updatedAtOf(a)));
  return unique.slice(0, max);
}
