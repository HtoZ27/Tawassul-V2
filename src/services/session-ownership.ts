const MAX_OWNED_SESSIONS = 64;

const _owned = new Set<string>();

export function takeSessionOwnership(sessionID: string): void {
  if (!sessionID) return;
  _owned.delete(sessionID);
  _owned.add(sessionID);
  if (_owned.size > MAX_OWNED_SESSIONS) {
    const oldest = _owned.values().next().value;
    if (oldest !== undefined && oldest !== sessionID) _owned.delete(oldest);
  }
}

export function releaseSessionOwnership(sessionID: string): void {
  _owned.delete(sessionID);
}

export function isSessionOwned(sessionID: string): boolean {
  return _owned.has(sessionID);
}

export function resetSessionOwnership(): void {
  _owned.clear();
}
