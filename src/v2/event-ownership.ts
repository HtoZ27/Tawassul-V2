import { realpathSync } from "node:fs";
import { resolve } from "node:path";

type EventShape = {
  type?: unknown;
  location?: { directory?: unknown };
  data?: { sessionID?: unknown; location?: { directory?: unknown } };
};

const LOCATIONS_KEY = Symbol.for("tawassul.v2.eventLocations");

function readText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function locationRegistry(): Set<string> {
  const existing = (globalThis as Record<symbol, unknown>)[LOCATIONS_KEY];
  if (existing instanceof Set) return existing as Set<string>;
  const registry = new Set<string>();
  (globalThis as Record<symbol, unknown>)[LOCATIONS_KEY] = registry;
  return registry;
}

const canonicalCache = new Map<string, string>();

export function canonicalLocation(directory: string): string {
  const cached = canonicalCache.get(directory);
  if (cached !== undefined) return cached;
  let resolved: string;
  try {
    resolved = realpathSync(directory);
  } catch {
    return resolve(directory);
  }
  if (canonicalCache.size >= 256) canonicalCache.clear();
  canonicalCache.set(directory, resolved);
  return resolved;
}

export function registerOwnLocation(location: string): void {
  locationRegistry().add(location);
}

export function unregisterOwnLocation(location: string): void {
  locationRegistry().delete(location);
}

export function eventSessionID(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as EventShape;
  return readText(record.data?.sessionID);
}

export function eventLocationDirectory(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as EventShape;
  const type = typeof record.type === "string" ? record.type : "";
  const nested = type === "session.created" || type === "session.moved" ? readText(record.data?.location?.directory) : undefined;
  const top = readText(record.location?.directory);
  const directory = nested ?? top;
  return directory ? canonicalLocation(directory) : undefined;
}

export function isOwnerLocation(location: string | undefined, own: string): boolean {
  if (location === undefined) return true;
  if (!locationRegistry().has(location)) return true;
  return location === own;
}

export function resolveEventLocation(
  eventLocation: string | undefined,
  sessionID: string | undefined,
  locations: Map<string, string>,
): string | undefined {
  if (eventLocation !== undefined) return eventLocation;
  return sessionID ? locations.get(sessionID) : undefined;
}

export type ForkAwareSession = {
  parentID?: string | null;
  fork?: { sessionID?: string } | null;
};

export function withForkParent<T extends ForkAwareSession>(info: T | null | undefined): T | null | undefined {
  if (!info || info.parentID) return info;
  const parentID = info.fork?.sessionID;
  return typeof parentID === "string" && parentID ? { ...info, parentID } : info;
}
