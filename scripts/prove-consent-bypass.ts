import "./proof-log-isolate.ts";
import {
  ASK_PENDING,
  AskChannel,
  DEFERRED_TIMEOUT_MS,
} from "../src/services/ask-channel.ts";
import { TimerManager } from "../src/services/timer-manager.ts";
import {
  CONSENT_APPROVAL_TTL_MS,
  CONSENT_DENIAL_TTL_MS,
  CONSENT_QUESTION_TIMEOUT_MS,
  ConsentBlockedError,
  HOST_ASK_TIMEOUT_MS,
  consentGateGuard,
  resetConsentApprovals,
  setConsentGateEnabled,
} from "../src/hooks/guards/consent-gate-guard.ts";
import {
  type ConsentBypassProbes,
  type ConsentBypassResult,
  isConsentBypassEnvironment,
  resetConsentBypassCache,
  resolveConsentGateMode,
} from "../src/services/consent-bypass.ts";
import { logger } from "../src/utils/logger.ts";

let passed = 0;

function fail(msg: string): never {
  console.error(`PROOF FAIL: ${msg}`);
  process.exitCode = 1;
  throw new Error(msg);
}

function assert(cond: unknown, name: string): void {
  if (!cond) fail(name);
  passed++;
  console.log(`ok ${name}`);
}

function bypassWith(overrides: ConsentBypassProbes): ConsentBypassResult {
  resetConsentBypassCache();
  return isConsentBypassEnvironment({
    env: {},
    readFile: () => null,
    exists: () => false,
    ...overrides,
  });
}

function modeCases(): void {
  assert(resolveConsentGateMode({}).mode === "auto", "an unset override resolves to auto");
  assert(
    resolveConsentGateMode({ TAWASSUL_CONSENT_GATE: " auto " }).mode === "auto",
    "an explicit auto resolves to auto",
  );
  assert(
    resolveConsentGateMode({ TAWASSUL_CONSENT_GATE: "ON" }).mode === "on",
    "on resolves case-insensitively",
  );
  assert(
    resolveConsentGateMode({ TAWASSUL_CONSENT_GATE: "off" }).mode === "off",
    "off resolves exactly",
  );
  const invalid = resolveConsentGateMode({ TAWASSUL_CONSENT_GATE: "banana" });
  assert(invalid.mode === "on", "an unknown override fails closed to on");
  assert(invalid.invalid === "banana", "an unknown override keeps its raw value for the warning");
}

function detectorCases(): void {
  const isolated = bypassWith({ env: { TAWASSUL_ISOLATED: "1" } });
  assert(
    isolated.bypass && isolated.reason === "env:TAWASSUL_ISOLATED",
    "TAWASSUL_ISOLATED=1 bypasses with the env reason",
  );

  const isolatedTrue = bypassWith({ env: { TAWASSUL_ISOLATED: "true" } });
  assert(isolatedTrue.bypass, "TAWASSUL_ISOLATED=true bypasses");

  const dockerenv = bypassWith({ exists: (path) => path === "/.dockerenv" });
  assert(
    dockerenv.bypass && dockerenv.reason === "container:/.dockerenv",
    "a dockerenv marker bypasses as a container",
  );

  const containerenv = bypassWith({ exists: (path) => path === "/run/.containerenv" });
  assert(containerenv.bypass, "a containerenv marker bypasses as a container");

  const kubernetes = bypassWith({ env: { KUBERNETES_SERVICE_HOST: "10.0.0.1" } });
  assert(
    kubernetes.bypass && kubernetes.reason === "container:kubernetes",
    "KUBERNETES_SERVICE_HOST bypasses as a container",
  );

  const cgroup = bypassWith({
    readFile: (path) => (path === "/proc/1/cgroup" ? "0::/kubepods/burstable" : null),
  });
  assert(
    cgroup.bypass && cgroup.reason === "container:cgroup:kubepods",
    "a kubepods cgroup marker bypasses as a container",
  );

  const github = bypassWith({ env: { GITHUB_ACTIONS: "true" } });
  assert(
    github.bypass && github.reason === "ci:GITHUB_ACTIONS",
    "a GitHub Actions marker bypasses as CI",
  );

  const ciFalse = bypassWith({ env: { CI: "false" } });
  assert(ciFalse.bypass === false, "CI=false does not count as CI");

  const hypervisor = bypassWith({
    readFile: (path) =>
      path === "/proc/cpuinfo" ? "flags\t\t: fpu vmx hypervisor\n" : null,
  });
  assert(
    hypervisor.bypass && hypervisor.reason === "vm:cpuinfo",
    "the cpuinfo hypervisor flag bypasses as a VM",
  );

  const dmi = bypassWith({
    readFile: (path) =>
      path === "/sys/class/dmi/id/product_name"
        ? "Standard PC (i440FX + PIIX, 1996)"
        : null,
  });
  assert(
    dmi.bypass && dmi.reason === "vm:dmi:standard pc",
    "the default QEMU product name bypasses as a VM",
  );

  const qemuVendor = bypassWith({
    readFile: (path) => (path === "/sys/class/dmi/id/sys_vendor" ? "QEMU" : null),
  });
  assert(
    qemuVendor.bypass && qemuVendor.reason === "vm:dmi:qemu",
    "a QEMU sys_vendor bypasses as a VM",
  );

  const bareMetal = bypassWith({
    readFile: (path) => {
      if (path === "/sys/class/dmi/id/product_name") return "G5420fr";
      if (path === "/sys/class/dmi/id/sys_vendor") return "Hewlett-Packard";
      if (path === "/proc/cpuinfo") return "flags\t\t: fpu vmx\n";
      return null;
    },
  });
  assert(bareMetal.bypass === false, "a bare-metal DMI identity does not bypass");

  const wsl = bypassWith({
    readFile: (path) => {
      if (path === "/proc/version") return "Linux 5.15 microsoft-standard-WSL2";
      if (path === "/proc/cpuinfo") return "flags\t\t: fpu hypervisor\n";
      return null;
    },
  });
  assert(wsl.bypass === false, "WSL is excluded from the VM layer");

  const throwing = bypassWith({
    readFile: () => {
      throw new Error("permission denied");
    },
  });
  assert(throwing.bypass === false, "a throwing probe fails closed");

  const clean = bypassWith({});
  assert(clean.bypass === false, "a clean environment does not bypass");
}

class RecordingTimers extends TimerManager {
  readonly delays: number[] = [];
  readonly callbacks: Array<() => void> = [];

  override setTimeout(
    fn: (...args: unknown[]) => void,
    ms: number,
    ...args: unknown[]
  ): ReturnType<typeof setTimeout> {
    this.delays.push(ms);
    this.callbacks.push(() => fn(...args));
    return 0 as unknown as ReturnType<typeof setTimeout>;
  }

  override clear(): void {}
}

function askWindowCases(): void {
  assert(DEFERRED_TIMEOUT_MS === 60_000, "the shared deferred window stays 60000 ms");
  assert(CONSENT_QUESTION_TIMEOUT_MS === 180_000, "the consent question window is 180000 ms");
  assert(CONSENT_DENIAL_TTL_MS === 60_000, "the denial cache stays 60000 ms");
  assert(CONSENT_APPROVAL_TTL_MS === 600_000, "the approval cache stays 600000 ms");
  assert(HOST_ASK_TIMEOUT_MS === 25_000, "the host-ask belt stays 25000 ms");

  const timers = new RecordingTimers();
  const channel = new AskChannel({
    sessionID: () => "sess-consent-window",
    timers,
    blockingTimeoutMs: 25_000,
  });
  try {
    let timedOut = false;
    channel.deferConsent(
      "consent",
      { type: "confirm", default: false },
      "sess-consent-window",
      undefined,
      () => {
        timedOut = true;
      },
      CONSENT_QUESTION_TIMEOUT_MS,
    );
    assert(timers.delays.at(-1) === 180_000, "the consent question schedules the 180000 ms delay");
    const fire = timers.callbacks.at(-1);
    assert(typeof fire === "function", "the consent question registers a timer callback");
    fire?.();
    assert(timedOut, "firing the consent timer runs onTimeout");
    channel.deferConsent(
      "other",
      { type: "confirm", default: false },
      "sess-consent-window",
      undefined,
      undefined,
    );
    assert(timers.delays.at(-1) === 60_000, "a default deferred question schedules the 60000 ms delay");
  } finally {
    channel.dispose();
    timers.dispose();
  }
}

type PendingCall = {
  timeoutMs?: number;
  onResolve?: (answer: unknown) => void;
  onTimeout?: () => void;
};

async function runCheck(
  ctx: unknown,
  tool: string,
  args: Record<string, unknown>,
): Promise<boolean | Error> {
  try {
    return await consentGateGuard.check(
      ctx as never,
      { tool, sessionID: "sess-consent-guard" },
      { args },
    );
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

async function guardCases(): Promise<void> {
  setConsentGateEnabled(true);
  resetConsentApprovals();
  resetConsentBypassCache();

  const events: Array<{ event: string; details?: Record<string, unknown> }> = [];
  const originalAudit = logger.audit;
  logger.audit = (event, details) => {
    events.push({ event, details });
    originalAudit(event, details);
  };

  const pending: PendingCall[] = [];
  const fakeChannel = {
    currentSessionOverride: undefined,
    hasPending: () => false,
    deferConsent: (
      _title: string,
      _kind: unknown,
      _toolSessionID: string,
      onResolve?: (answer: unknown) => void,
      onTimeout?: () => void,
      timeoutMs?: number,
    ) => {
      pending.push({ onResolve, onTimeout, timeoutMs });
      return ASK_PENDING;
    },
  };
  const ctx = { askChannelInstance: fakeChannel };
  const output = { args: { file: "/tmp/consent-proof" } };

  try {
    process.env.TAWASSUL_CONSENT_GATE = "on";
    const blocked = await runCheck(ctx, "delete", output.args);
    assert(blocked instanceof ConsentBlockedError, "forced on blocks a delete without an approval");
    const firstCall = pending[0];
    assert(firstCall !== undefined, "the guard parks a consent question");
    assert(firstCall?.timeoutMs === 180_000, "the guard passes the 180000 ms window to deferConsent");

    firstCall?.onResolve?.("deny");
    const cachedDenial = await runCheck(ctx, "delete", output.args);
    assert(
      cachedDenial instanceof ConsentBlockedError,
      "a cached denial blocks on the next call while protection is on",
    );

    process.env.TAWASSUL_CONSENT_GATE = "off";
    const forcedOff = await runCheck(ctx, "delete", output.args);
    assert(forcedOff === true, "forced off allows a delete despite the cached denial");
    assert(
      events.some(
        (entry) =>
          entry.event === "CONSENT_AUTOAPPROVED" &&
          entry.details?.reason === "env:TAWASSUL_CONSENT_GATE=off",
      ),
      "the forced-off bypass is audited with its reason",
    );

    process.env.TAWASSUL_CONSENT_GATE = "auto";
    process.env.TAWASSUL_ISOLATED = "1";
    resetConsentBypassCache();
    const isolated = await runCheck(ctx, "delete", output.args);
    assert(isolated === true, "an isolated runtime allows a delete");
    assert(
      events.some(
        (entry) =>
          entry.event === "CONSENT_AUTOAPPROVED" &&
          entry.details?.reason === "env:TAWASSUL_ISOLATED",
      ),
      "the isolated bypass is audited with its reason",
    );
    delete process.env.TAWASSUL_ISOLATED;
    resetConsentBypassCache();

    process.env.TAWASSUL_CONSENT_GATE = "on";
    resetConsentApprovals();
    const bashBlocked = await runCheck({}, "bash", {
      command: "sudo systemctl restart sshd",
    });
    assert(
      bashBlocked instanceof ConsentBlockedError,
      "forced on keeps a dangerous bash blocked without a channel",
    );

    process.env.TAWASSUL_CONSENT_GATE = "off";
    const bashAllowed = await runCheck({}, "bash", {
      command: "sudo systemctl restart sshd",
    });
    assert(bashAllowed === true, "forced off allows a dangerous bash");
  } finally {
    delete process.env.TAWASSUL_CONSENT_GATE;
    delete process.env.TAWASSUL_ISOLATED;
    logger.audit = originalAudit;
    resetConsentApprovals();
    resetConsentBypassCache();
  }
}

async function main(): Promise<void> {
  modeCases();
  detectorCases();
  askWindowCases();
  await guardCases();
  console.log(`PROOF PASS: ${passed} consent-bypass assertions`);
}

await main();
