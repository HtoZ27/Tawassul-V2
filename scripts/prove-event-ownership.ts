import "./proof-log-isolate.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageLedger, type UsageSessionSnapshot } from "../src/services/usage-ledger.ts";
import { resolvePackRoot } from "../src/services/context-pack/store.ts";
import {
  canonicalLocation,
  eventLocationDirectory,
  eventSessionID,
  isOwnerLocation,
  registerOwnLocation,
  resolveEventLocation,
  unregisterOwnLocation,
  withForkParent,
} from "../src/v2/event-ownership.ts";

function fail(message: string): never {
  console.error(`PROOF FAIL: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

function assert(condition: unknown, message: string): void {
  if (!condition) fail(message);
}

function eq(actual: unknown, expected: unknown, label: string): void {
  if (actual !== expected) fail(`${label}: expected ${String(expected)}, got ${String(actual)}`);
}

const work = mkdtempSync(join(tmpdir(), "tawassul-event-ownership-"));

let clock = Date.parse("2026-11-29T00:00:00.000Z");
function tick(ms = 1): void {
  clock += ms;
}

type Tokens = { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number };

function tokens(input: number, output = 0): Tokens {
  return { input, output, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
}

function usageEvent(sessionID: string, value: Tokens, cost: number, directory?: string): unknown {
  const event: Record<string, unknown> = {
    type: "session.usage.updated",
    data: {
      sessionID,
      cost,
      tokens: {
        input: value.input,
        output: value.output,
        reasoning: value.reasoning,
        cache: { read: value.cacheRead, write: value.cacheWrite },
      },
    },
  };
  if (directory) event.location = { directory };
  return event;
}

function createdEvent(sessionID: string, directory?: string): unknown {
  const event: Record<string, unknown> = { type: "session.created", data: { sessionID } };
  if (directory) {
    event.location = { directory };
    event.data = { sessionID, location: { directory } };
  }
  return event;
}

function movedEvent(sessionID: string, from: string, to: string): unknown {
  return { type: "session.moved", location: { directory: from }, data: { sessionID, location: { directory: to } } };
}

function forkedEvent(sessionID: string, parentID: string, directory?: string): unknown {
  const event: Record<string, unknown> = { type: "session.forked", data: { sessionID, parentID } };
  if (directory) event.location = { directory };
  return event;
}

function usageRow(sessionID: string, input: number, ts: string, options: { turn?: number; resync?: boolean } = {}): Record<string, unknown> {
  return {
    v: 1,
    kind: "usage",
    ts,
    source: "event",
    sessionID,
    parentID: null,
    depth: 0,
    agent: null,
    raw: { input, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
    delta: { input, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
    billable: input,
    billableUnit: "weighted_tokens",
    costCumulative: 0,
    costUnpriced: true,
    weights: { read: 0.1, write: 1, source: "default" },
    contextSize: input,
    turn: options.turn ?? 1,
    unobserved: false,
    resync: options.resync ?? false,
  };
}

type Copy = { dir: string; map: Map<string, string>; ledger: UsageLedger };

type GetSession = (sessionID: string) => Promise<UsageSessionSnapshot | undefined | null>;

function makeCopies(path: string, dirs: string[], getSession?: GetSession): Copy[] {
  return dirs.map((dir) => {
    registerOwnLocation(dir);
    const map = new Map<string, string>();
    const ledger = new UsageLedger({
      path,
      now: () => clock,
      getSession,
      isOwned: (sessionID: string) => {
        const location = map.get(sessionID);
        return location === undefined ? true : isOwnerLocation(location, dir);
      },
    });
    return { dir, map, ledger };
  });
}

function setupDirs(root: string, count: number): string[] {
  const dirs: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const dir = join(root, `loc-${index}`);
    mkdirSync(dir, { recursive: true });
    dirs.push(canonicalLocation(dir));
  }
  return dirs;
}

async function dispatch(copies: Copy[], event: unknown): Promise<void> {
  const location = eventLocationDirectory(event);
  const sessionID = eventSessionID(event);
  for (const copy of copies) {
    if (location && sessionID) copy.map.set(sessionID, location);
    await copy.ledger.handleEvent(event);
  }
}

async function flush(copies: Copy[]): Promise<void> {
  await Promise.all(copies.map((copy) => copy.ledger.flush()));
}

function readRows(path: string): Array<Record<string, any>> {
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, any>);
}

async function caseBasic(root: string): Promise<void> {
  const dirs = setupDirs(root, 9);
  const path = join(root, "basic.jsonl");
  const copies = makeCopies(path, dirs);
  await Promise.all(copies.map((copy) => copy.ledger.start()));
  try {
    await dispatch(copies, createdEvent("s1", dirs[0]));
    for (let index = 1; index <= 100; index += 1) {
      tick();
      await dispatch(copies, usageEvent("s1", tokens(index * 10, index), index));
    }
    await flush(copies);
    const rows = readRows(path);
    eq(rows.length, 100, "basic: one row per event");
    eq(rows.every((row) => row.delta?.input === 10), true, "basic: every delta is 10");
    eq(rows[99]?.turn, 100, "basic: the turn reaches 100");
    eq(copies[0]?.ledger.sessionSnapshot("s1")?.billable, 1100, "basic: the owner state is current");
    eq(copies[8]?.ledger.sessionSnapshot("s1")?.billable, 1100, "basic: a non-owner state is current");
    eq(copies[8]?.ledger.sessionSnapshot("s1")?.turn, 100, "basic: a non-owner turn is current");
    eq(copies[8]?.ledger.summary().usageRows, 100, "basic: a non-owner observes every row");
  } finally {
    await Promise.all(copies.map((copy) => copy.ledger.dispose()));
    dirs.forEach(unregisterOwnLocation);
  }
}

async function caseIsolation(root: string): Promise<void> {
  const dirs = setupDirs(root, 9);
  const files = dirs.map((_, index) => join(root, `iso-${index}.jsonl`));
  const copies = dirs.map((dir, index) => {
    registerOwnLocation(dir);
    const map = new Map<string, string>();
    const ledger = new UsageLedger({
      path: files[index] as string,
      now: () => clock,
      isOwned: (sessionID: string) => {
        const location = map.get(sessionID);
        return location === undefined ? true : isOwnerLocation(location, dir);
      },
    });
    return { dir, map, ledger };
  });
  await Promise.all(copies.map((copy) => copy.ledger.start()));
  try {
    await dispatch(copies, createdEvent("iso", dirs[3]));
    for (let index = 1; index <= 50; index += 1) {
      tick();
      await dispatch(copies, usageEvent("iso", tokens(index * 10), index));
    }
    await flush(copies);
    const counts = files.map((file) => readRows(file).length);
    eq(counts[3], 50, "isolation: the owner writes every row");
    eq(counts.filter((_, index) => index !== 3).every((count) => count === 0), true, "isolation: every non-owner writes zero rows");
  } finally {
    await Promise.all(copies.map((copy) => copy.ledger.dispose()));
    dirs.forEach(unregisterOwnLocation);
  }
}

async function caseMove(root: string): Promise<void> {
  const dirs = setupDirs(root, 9);
  const path = join(root, "move.jsonl");
  const copies = makeCopies(path, dirs);
  await Promise.all(copies.map((copy) => copy.ledger.start()));
  try {
    await dispatch(copies, createdEvent("s2", dirs[0]));
    for (let index = 1; index <= 5; index += 1) {
      tick();
      await dispatch(copies, usageEvent("s2", tokens(index * 10), index));
    }
    tick();
    await dispatch(copies, movedEvent("s2", dirs[0] as string, dirs[1] as string));
    for (let index = 6; index <= 10; index += 1) {
      tick();
      await dispatch(copies, usageEvent("s2", tokens(index * 10), index));
    }
    await copies[1]?.ledger.flush();
    await copies[0]?.ledger.flush();
    await flush(copies);
    const rows = readRows(path);
    eq(rows.length, 10, "move: one row per event");
    eq(rows.every((row) => row.delta?.input === 10), true, "move: no 100 to 200 double count");
    eq(rows[0]?.turn, 6, "move: the new owner flushed first");
    eq(rows[9]?.turn, 5, "move: the old owner flushed last");
    const reloaded = new UsageLedger({ path, now: () => clock });
    await reloaded.start();
    eq(reloaded.sessionSnapshot("s2")?.billable, 100, "move: reload reconstructs the newest state");
    eq(reloaded.sessionSnapshot("s2")?.turn, 10, "move: reload reconstructs the newest turn");
    tick(60000);
    await reloaded.handleEvent(usageEvent("s2", tokens(110), 11));
    await reloaded.flush();
    const after = readRows(path).sort((a, b) => a.ts.localeCompare(b.ts));
    eq(after[10]?.delta?.input, 10, "move: the next event is not double counted");
    await reloaded.dispose();
    eq(copies[0]?.ledger.sessionSnapshot("s2")?.billable, 100, "move: the old owner state is current");
    eq(copies[1]?.ledger.sessionSnapshot("s2")?.billable, 100, "move: the new owner state is current");
  } finally {
    await Promise.all(copies.map((copy) => copy.ledger.dispose()));
    dirs.forEach(unregisterOwnLocation);
  }
}

async function caseUnknown(root: string): Promise<void> {
  const dirs = setupDirs(root, 9);
  const path = join(root, "unknown.jsonl");
  const copies = makeCopies(path, dirs);
  await Promise.all(copies.map((copy) => copy.ledger.start()));
  try {
    tick();
    await dispatch(copies, usageEvent("s3", tokens(10), 1));
    await flush(copies);
    eq(readRows(path).length, 9, "unknown: fail-open writes nine rows");
    await dispatch(copies, createdEvent("s3", dirs[0]));
    tick();
    await dispatch(copies, usageEvent("s3", tokens(20), 2));
    await flush(copies);
    const rows = readRows(path);
    eq(rows.length, 10, "unknown: the warmed map reduces the next event to one row");
    eq(rows[9]?.delta?.input, 10, "unknown: the warmed delta is 10");
    eq(rows[9]?.turn, 2, "unknown: the warmed turn is 2");
  } finally {
    await Promise.all(copies.map((copy) => copy.ledger.dispose()));
    dirs.forEach(unregisterOwnLocation);
  }
}

async function caseAbsorb(root: string): Promise<void> {
  mkdirSync(root, { recursive: true });
  const ordered = join(root, "ordered.jsonl");
  writeFileSync(
    ordered,
    [
      usageRow("a1", 100, "2026-11-29T00:00:01.000Z", { turn: 1 }),
      usageRow("a1", 300, "2026-11-29T00:00:03.000Z", { turn: 3 }),
      usageRow("a1", 200, "2026-11-29T00:00:02.000Z", { turn: 2 }),
    ].map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  const ledger = new UsageLedger({ path: ordered, now: () => clock });
  await ledger.start();
  eq(ledger.sessionSnapshot("a1")?.billable, 300, "absorb: the newest row wins");
  eq(ledger.sessionSnapshot("a1")?.turn, 3, "absorb: the turn follows the newest row");
  await ledger.load();
  eq(ledger.sessionSnapshot("a1")?.billable, 300, "absorb: reload is idempotent");
  await ledger.dispose();

  const resync = join(root, "resync.jsonl");
  writeFileSync(
    resync,
    [
      usageRow("a2", 100, "2026-11-29T00:00:01.000Z", { turn: 1 }),
      usageRow("a2", 50, "2026-11-29T00:00:02.000Z", { turn: 1, resync: true }),
      usageRow("a2", 40, "2026-11-29T00:00:03.000Z", { turn: 1, resync: true }),
    ].map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  const resyncLedger = new UsageLedger({ path: resync, now: () => clock });
  await resyncLedger.start();
  eq(resyncLedger.sessionSnapshot("a2")?.billable, 40, "absorb: newer resync rows are accepted");
  await resyncLedger.dispose();

  const stale = join(root, "stale.jsonl");
  writeFileSync(
    stale,
    [
      usageRow("a3", 100, "2026-11-29T00:00:01.000Z", { turn: 1 }),
      usageRow("a3", 50, "2026-11-29T00:00:03.000Z", { turn: 2, resync: true }),
      usageRow("a3", 40, "2026-11-29T00:00:02.000Z", { turn: 1, resync: true }),
    ].map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  const staleLedger = new UsageLedger({ path: stale, now: () => clock });
  await staleLedger.start();
  eq(staleLedger.sessionSnapshot("a3")?.billable, 50, "absorb: an older resync replay is ignored");
  await staleLedger.dispose();

  const resurrection = join(root, "resurrection.jsonl");
  writeFileSync(
    resurrection,
    [
      usageRow("a4", 200, "2026-11-29T00:00:20.000Z", { turn: 2 }),
      usageRow("a4", 50, "2026-11-29T00:00:30.000Z", { turn: 3, resync: true }),
      usageRow("a4", 100, "2026-11-29T00:00:25.000Z", { turn: 2 }),
    ].map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  const resurrectionLedger = new UsageLedger({ path: resurrection, now: () => clock });
  await resurrectionLedger.start();
  eq(resurrectionLedger.sessionSnapshot("a4")?.billable, 50, "absorb: a pre-resync row cannot resurrect old counters");
  eq(resurrectionLedger.sessionSnapshot("a4")?.turn, 3, "absorb: the resync turn wins");
  await resurrectionLedger.dispose();

  const sameTs = join(root, "same-ts.jsonl");
  writeFileSync(
    sameTs,
    [
      usageRow("a5", 100, "2026-11-29T00:00:10.000Z", { turn: 1 }),
      usageRow("a5", 120, "2026-11-29T00:00:10.000Z", { turn: 2 }),
      usageRow("a5", 120, "2026-11-29T00:00:10.000Z", { turn: 3 }),
    ].map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  const sameTsLedger = new UsageLedger({ path: sameTs, now: () => clock });
  await sameTsLedger.start();
  eq(sameTsLedger.sessionSnapshot("a5")?.billable, 120, "absorb: a same-timestamp forward row is accepted");
  eq(sameTsLedger.sessionSnapshot("a5")?.turn, 2, "absorb: an identical same-timestamp row is ignored");
  await sameTsLedger.dispose();
}

async function caseFork(root: string): Promise<void> {
  const dirs = setupDirs(root, 9);
  const path = join(root, "fork.jsonl");
  const copies = makeCopies(path, dirs);
  await Promise.all(copies.map((copy) => copy.ledger.start()));
  try {
    await dispatch(copies, createdEvent("parent", dirs[0]));
    for (let index = 1; index <= 2; index += 1) {
      tick();
      await dispatch(copies, usageEvent("parent", tokens(index * 10), index));
    }
    const fork = forkedEvent("child", "parent", dirs[0]);
    eq(eventLocationDirectory(fork), dirs[0], "fork: the forked event carries the child location");
    eq(eventSessionID(fork), "child", "fork: the forked event names the child");
    await dispatch(copies, fork);
    for (let index = 1; index <= 3; index += 1) {
      tick();
      await dispatch(copies, usageEvent("child", tokens(index * 10), index, dirs[0]));
    }
    await flush(copies);
    let rows = readRows(path);
    eq(rows.filter((row) => row.sessionID === "child").length, 3, "fork: the child has three rows");
    eq(rows.filter((row) => row.sessionID === "child").every((row) => row.delta?.input === 10), true, "fork: the child deltas are 10");
    eq(copies[8]?.ledger.sessionSnapshot("child")?.turn, 3, "fork: the child state is current in every copy");

    tick();
    await dispatch(copies, movedEvent("child", dirs[0] as string, dirs[1] as string));
    tick();
    await dispatch(copies, usageEvent("child", tokens(40), 4));
    await flush(copies);
    rows = readRows(path);
    eq(rows.filter((row) => row.sessionID === "child").length, 4, "fork: the moved child keeps one row per event");
    eq(rows.filter((row) => row.sessionID === "child").every((row) => row.delta?.input === 10), true, "fork: the moved child deltas stay 10");

    await dispatch(copies, forkedEvent("child2", "parent", dirs[2]));
    tick();
    await dispatch(copies, usageEvent("child2", tokens(10), 1));
    await flush(copies);
    rows = readRows(path);
    eq(rows.filter((row) => row.sessionID === "child2").length, 1, "fork: a forked child without created is owned through the fork event");

    await dispatch(copies, forkedEvent("child3", "parent"));
    tick();
    await dispatch(copies, usageEvent("child3", tokens(10), 1));
    await flush(copies);
    rows = readRows(path);
    eq(rows.filter((row) => row.sessionID === "child3").length, 9, "fork: an unknown child location fails open");
  } finally {
    await Promise.all(copies.map((copy) => copy.ledger.dispose()));
    dirs.forEach(unregisterOwnLocation);
  }
}

async function caseSubSessions(root: string): Promise<void> {
  const dirs = setupDirs(root, 9);
  const path = join(root, "subsessions.jsonl");
  const lineage: Record<string, { id: string; parentID: string | null }> = {
    parent: { id: "parent", parentID: null },
    sub1: { id: "sub1", parentID: "parent" },
    sub2: { id: "sub2", parentID: "parent" },
  };
  const copies = makeCopies(path, dirs, async (sessionID) => lineage[sessionID]);
  await Promise.all(copies.map((copy) => copy.ledger.start()));
  try {
    await dispatch(copies, createdEvent("parent", dirs[0]));
    await dispatch(copies, createdEvent("sub1", dirs[0]));
    await dispatch(copies, createdEvent("sub2", dirs[4]));
    for (let index = 1; index <= 5; index += 1) {
      tick();
      await dispatch(copies, usageEvent("parent", tokens(index * 10), index));
      tick();
      await dispatch(copies, usageEvent("sub1", tokens(index * 10), index));
    }
    for (let index = 1; index <= 3; index += 1) {
      tick();
      await dispatch(copies, usageEvent("sub2", tokens(index * 10), index));
    }
    await flush(copies);
    const rows = readRows(path);
    eq(rows.length, 13, "subsessions: one row per event across the parent and two children");
    eq(rows.filter((row) => row.sessionID === "parent").length, 5, "subsessions: the parent has five rows");
    eq(rows.filter((row) => row.sessionID === "sub1").length, 5, "subsessions: the first child has five rows");
    eq(rows.filter((row) => row.sessionID === "sub2").length, 3, "subsessions: the second child has three rows");
    eq(copies[0]?.ledger.sessionSnapshot("sub1")?.parentID, "parent", "subsessions: the child lineage is resolved");
    eq(copies[0]?.ledger.sessionSnapshot("sub1")?.depth, 1, "subsessions: the child depth is one");
    eq(copies[8]?.ledger.sessionSnapshot("sub1")?.parentID, "parent", "subsessions: every copy resolves the lineage");
    eq(copies[0]?.ledger.sessionSnapshot("sub2")?.billable, 30, "subsessions: a child in another directory is tracked");

    tick();
    await dispatch(copies, movedEvent("sub1", dirs[0] as string, dirs[1] as string));
    for (let index = 6; index <= 7; index += 1) {
      tick();
      await dispatch(copies, usageEvent("sub1", tokens(index * 10), index));
    }
    await flush(copies);
    eq(readRows(path).filter((row) => row.sessionID === "sub1").length, 7, "subsessions: the moved child keeps one row per event");
    eq(copies[1]?.ledger.sessionSnapshot("sub1")?.billable, 70, "subsessions: the new owner tracks the moved child");

    await dispatch(copies, createdEvent("sub3"));
    tick();
    await dispatch(copies, usageEvent("sub3", tokens(10), 1));
    await flush(copies);
    eq(readRows(path).filter((row) => row.sessionID === "sub3").length, 9, "subsessions: an unknown child location fails open");
  } finally {
    await Promise.all(copies.map((copy) => copy.ledger.dispose()));
    dirs.forEach(unregisterOwnLocation);
  }
}

async function caseForkLineage(root: string): Promise<void> {
  mkdirSync(root, { recursive: true });
  const path = join(root, "lineage.jsonl");
  const infos: Record<string, { id: string; parentID: string | null; fork?: { sessionID: string } }> = {
    leaf: { id: "leaf", parentID: null, fork: { sessionID: "p3" } },
    p3: { id: "p3", parentID: null, fork: { sessionID: "p2" } },
    p2: { id: "p2", parentID: null, fork: { sessionID: "p1" } },
    p1: { id: "p1", parentID: null },
    root: { id: "root", parentID: null },
    orphan: { id: "orphan", parentID: null, fork: { sessionID: "missing" } },
  };
  const calls: Record<string, number> = {};
  const getSession = async (sessionID: string) => {
    calls[sessionID] = (calls[sessionID] ?? 0) + 1;
    return withForkParent(infos[sessionID]);
  };
  writeFileSync(
    path,
    [
      usageRow("leaf", 10, "2026-11-28T23:59:59.000Z"),
      usageRow("root", 5, "2026-11-28T23:59:59.000Z"),
      usageRow("orphan", 5, "2026-11-28T23:59:59.000Z"),
    ].map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  const ledger = new UsageLedger({ path, now: () => clock, getSession });
  await ledger.start();
  try {
    const direct = withForkParent({ id: "c", parentID: null, fork: { sessionID: "p" } });
    eq(direct?.parentID, "p", "fork lineage: the wrapper maps the fork parent");
    eq(withForkParent({ id: "c", parentID: "explicit", fork: { sessionID: "p" } })?.parentID, "explicit", "fork lineage: an explicit parent wins");
    eq(withForkParent({ id: "c", parentID: null })?.parentID, null, "fork lineage: a session without a fork keeps its parent");
    eq(withForkParent(null), null, "fork lineage: a missing session stays missing");

    eq(ledger.sessionSnapshot("leaf")?.parentID, null, "fork lineage: a loaded row starts without a parent");
    eq(ledger.sessionSnapshot("leaf")?.depth, 0, "fork lineage: a loaded row starts at depth zero");
    tick();
    await ledger.handleEvent(usageEvent("leaf", tokens(20), 2));
    await ledger.flush();
    let rows = readRows(path).filter((row) => row.sessionID === "leaf");
    eq(rows[rows.length - 1]?.parentID, "p3", "fork lineage: the next row carries the fork parent");
    eq(rows[rows.length - 1]?.depth, 3, "fork lineage: the fork chain resolves to depth three");
    eq(ledger.sessionSnapshot("leaf")?.depth, 3, "fork lineage: the state depth follows the chain");
    eq(ledger.sessionSnapshot("p3")?.depth, 2, "fork lineage: the first fork parent is depth two");
    eq(ledger.sessionSnapshot("p1")?.depth, 0, "fork lineage: the chain root is depth zero");
    eq(calls.leaf, 1, "fork lineage: the child is resolved once");
    eq(calls.p3, 1, "fork lineage: the parent is resolved once");
    tick();
    await ledger.handleEvent(usageEvent("leaf", tokens(30), 3));
    await ledger.flush();
    eq(calls.leaf, 1, "fork lineage: a resolved child is not re-queried");
    eq(calls.p3, 1, "fork lineage: a resolved parent is not re-queried");

    tick();
    await ledger.handleEvent(usageEvent("root", tokens(10), 1));
    await ledger.flush();
    eq(ledger.sessionSnapshot("root")?.depth, 0, "fork lineage: a root stays depth zero");
    tick();
    await ledger.handleEvent(usageEvent("root", tokens(20), 2));
    await ledger.flush();
    eq(calls.root, 1, "fork lineage: a root is resolved once");

    tick();
    await ledger.handleEvent(usageEvent("orphan", tokens(10), 1));
    await ledger.flush();
    rows = readRows(path).filter((row) => row.sessionID === "orphan");
    eq(rows[rows.length - 1]?.parentID, "missing", "fork lineage: a missing parent is still recorded");
    eq(rows[rows.length - 1]?.depth, 0, "fork lineage: an unresolved parent keeps the loaded depth");
    tick();
    await ledger.handleEvent(usageEvent("orphan", tokens(20), 2));
    await ledger.flush();
    eq(calls.orphan, 2, "fork lineage: an unresolved parent is retried");
  } finally {
    await ledger.dispose();
  }
}

function caseOwnership(root: string): void {
  const a = canonicalLocation(join(root, "owner-a"));
  const b = canonicalLocation(join(root, "owner-b"));
  const sub = join(a, "sub");
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  mkdirSync(sub, { recursive: true });
  const link = join(root, "link-a");
  symlinkSync(a, link);
  registerOwnLocation(a);
  registerOwnLocation(b);
  try {
    eq(eventLocationDirectory(createdEvent("s9", a)), a, "ownership: created uses data.location");
    eq(eventLocationDirectory(movedEvent("s9", a, b)), b, "ownership: moved uses the new data.location");
    eq(eventLocationDirectory({ type: "session.updated", location: { directory: a }, data: { sessionID: "s9" } }), a, "ownership: other events use the top-level location");
    eq(eventLocationDirectory(usageEvent("s9", tokens(1), 0)), undefined, "ownership: usage without location is unknown");
    eq(eventSessionID(createdEvent("s9", a)), "s9", "ownership: the session id is read from data");
    eq(isOwnerLocation(undefined, a), true, "ownership: a missing location fails open");
    eq(isOwnerLocation(a, a), true, "ownership: a matching location owns");
    eq(isOwnerLocation(b, a), false, "ownership: a known foreign location does not own");
    eq(isOwnerLocation(join(root, "owner-c"), a), true, "ownership: an unregistered location fails open");
    eq(canonicalLocation(link), a, "ownership: a symlink resolves to the same location");
    const map = new Map<string, string>([["s9", a]]);
    eq(resolveEventLocation(undefined, "s9", map), a, "ownership: the session map supplies a missing event location");
    eq(resolveEventLocation(b, "s9", map), b, "ownership: an explicit event location wins");
    eq(resolveEventLocation(undefined, "unknown", map), undefined, "ownership: an unknown session has no fallback");
  } finally {
    unregisterOwnLocation(a);
    unregisterOwnLocation(b);
  }
}

function casePacks(root: string): void {
  const a = join(root, "pack-a");
  const b = join(root, "pack-b");
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  eq(resolvePackRoot(a), resolvePackRoot(a), "packs: the same worktree maps to the same root");
  assert(resolvePackRoot(a) !== resolvePackRoot(b), "packs: different worktrees map to different roots");
  assert(resolvePackRoot(a).includes("context-packs"), "packs: the root lives under the context-packs store");
}

function caseRelaySource(): void {
  const source = readFileSync(join(process.cwd(), "src/v2/setup.ts"), "utf8");
  const dispatchAt = source.indexOf("noteDispatchLifecycleEvent(raw)");
  const gateAt = source.indexOf("if (owned) {");
  const packAt = source.indexOf("await handlePackEvent(raw, input.directory, sessionBridge)");
  const ledgerAt = source.indexOf("await usageLedger.handleEvent(raw)");
  const shadowAt = source.indexOf("usageShadow.handleEvent(raw)");
  assert(dispatchAt >= 0, "relay: dispatch lifecycle is present");
  assert(gateAt >= 0, "relay: the ownership gate is present");
  assert(packAt > gateAt, "relay: pack handling is inside the ownership gate");
  assert(dispatchAt < gateAt, "relay: dispatch lifecycle runs before the gate");
  assert(ledgerAt > packAt, "relay: the ledger runs after the pack block");
  assert(shadowAt > ledgerAt, "relay: the shadow runs after the ledger");
  assert(source.includes("isOwned: isOwnedSession"), "relay: the ledger receives the ownership callback");
  assert(source.includes("resolveEventLocation(eventLocation, eventSession, sessionLocations)"), "relay: the pack gate falls back to the session map");
  assert(source.includes("registerOwnLocation(ownLocation)"), "relay: the own location is registered");
  assert(source.includes("unregisterOwnLocation(ownLocation)"), "relay: the own location is unregistered on cleanup");
  assert(source.includes("usageLedger.handleEvent(raw)"), "relay: the literal ledger call is preserved");
  assert(source.includes("usageShadow.handleEvent(raw)"), "relay: the literal shadow call is preserved");
}

async function caseDispose(root: string): Promise<void> {
  const dirs = setupDirs(root, 9);
  const path = join(root, "dispose.jsonl");
  const copies = makeCopies(path, dirs);
  await Promise.all(copies.map((copy) => copy.ledger.start()));
  await dispatch(copies, createdEvent("s10", dirs[0]));
  for (let index = 1; index <= 3; index += 1) {
    tick();
    await dispatch(copies, usageEvent("s10", tokens(index * 10), index));
  }
  await Promise.all(copies.map((copy) => copy.ledger.dispose()));
  dirs.forEach(unregisterOwnLocation);
  const rows = readRows(path);
  eq(rows.length, 3, "dispose: the owner flushes pending rows on close");
  eq(rows.every((row) => row.delta?.input === 10), true, "dispose: the flushed deltas are 10");
}

async function main(): Promise<void> {
  await caseBasic(join(work, "basic"));
  await caseIsolation(join(work, "isolation"));
  await caseMove(join(work, "move"));
  await caseUnknown(join(work, "unknown"));
  await caseAbsorb(join(work, "absorb"));
  await caseFork(join(work, "fork"));
  await caseSubSessions(join(work, "subsessions"));
  await caseForkLineage(join(work, "fork-lineage"));
  caseOwnership(join(work, "ownership"));
  casePacks(join(work, "packs"));
  caseRelaySource();
  await caseDispose(join(work, "dispose"));
  console.log("PROOF PASS: event ownership gates the ledger and packs, keeps every copy current, and survives moves, forks, and sub-sessions");
}

try {
  await main();
} finally {
  rmSync(work, { recursive: true, force: true });
}
