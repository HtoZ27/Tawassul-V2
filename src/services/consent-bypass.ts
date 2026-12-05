import { existsSync, readFileSync } from "node:fs";

export type ConsentGateMode = "auto" | "on" | "off";

export interface ConsentGateModeResult {
  mode: ConsentGateMode;
  invalid?: string;
}

export interface ConsentBypassProbes {
  env?: Record<string, string | undefined>;
  readFile?: (path: string) => string | null;
  exists?: (path: string) => boolean;
}

export interface ConsentBypassResult {
  bypass: boolean;
  reason?: string;
}

const VM_SIGNATURES = [
  "standard pc",
  "i440fx",
  "q35",
  "ich9",
  "qemu",
  "bochs",
  "kvm",
  "virtualbox",
  "innotek",
  "vmware",
  "xen",
  "parallels",
  "google compute engine",
  "amazon ec2",
  "openstack",
  "zstack",
  "nutanix",
  "acrn",
  "bhyve",
];

const CI_VARS = [
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "JENKINS_URL",
  "BUILDKITE",
  "CIRCLECI",
  "TRAVIS",
  "TF_BUILD",
  "TEAMCITY_VERSION",
  "DRONE",
  "CODEBUILD_BUILD_ID",
];

const CONTAINER_MARKERS = ["/.dockerenv", "/run/.containerenv"];

const CGROUP_MARKERS = ["docker", "kubepods", "containerd"];

const DMI_FILES = [
  "/sys/class/dmi/id/product_name",
  "/sys/class/dmi/id/sys_vendor",
  "/sys/class/dmi/id/product_version",
  "/sys/class/dmi/id/bios_vendor",
];

const CGROUP_FILES = ["/proc/1/cgroup", "/proc/self/cgroup"];

function truthy(value: string | undefined): boolean {
  if (value === undefined) return false;
  const norm = value.trim().toLowerCase();
  return norm !== "" && norm !== "0" && norm !== "false" && norm !== "no";
}

function isolatedFlag(value: string | undefined): boolean {
  const norm = value?.trim().toLowerCase();
  return norm === "1" || norm === "true";
}

export function resolveConsentGateMode(
  env: Record<string, string | undefined> = process.env,
): ConsentGateModeResult {
  const raw = env.TAWASSUL_CONSENT_GATE?.trim().toLowerCase();
  if (raw === undefined || raw === "" || raw === "auto") return { mode: "auto" };
  if (raw === "on") return { mode: "on" };
  if (raw === "off") return { mode: "off" };
  return { mode: "on", invalid: raw };
}

let cachedDefault: ConsentBypassResult | undefined;

export function resetConsentBypassCache(): void {
  cachedDefault = undefined;
}

function readProbe(path: string, probes?: ConsentBypassProbes): string | null {
  try {
    return probes?.readFile ? probes.readFile(path) : readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function existsProbe(path: string, probes?: ConsentBypassProbes): boolean {
  try {
    return probes?.exists ? probes.exists(path) : existsSync(path);
  } catch {
    return false;
  }
}

function detectVm(probes?: ConsentBypassProbes): string | null {
  const procVersion = readProbe("/proc/version", probes);
  if (procVersion !== null && /microsoft/i.test(procVersion)) return null;
  const cpuinfo = readProbe("/proc/cpuinfo", probes);
  if (cpuinfo !== null && /^\s*flags\s*:.*\bhypervisor\b/m.test(cpuinfo)) return "vm:cpuinfo";
  const identity: string[] = [];
  for (const file of DMI_FILES) {
    const value = readProbe(file, probes);
    if (value !== null && value.trim() !== "") identity.push(value.trim().toLowerCase());
  }
  const joined = identity.join(" ");
  if (joined === "") return null;
  for (const signature of VM_SIGNATURES) {
    if (joined.includes(signature)) return `vm:dmi:${signature}`;
  }
  return null;
}

function detectContainer(
  env: Record<string, string | undefined>,
  probes?: ConsentBypassProbes,
): string | null {
  for (const marker of CONTAINER_MARKERS) {
    if (existsProbe(marker, probes)) return `container:${marker}`;
  }
  if (truthy(env.KUBERNETES_SERVICE_HOST)) return "container:kubernetes";
  for (const file of CGROUP_FILES) {
    const content = readProbe(file, probes);
    if (content === null) continue;
    for (const marker of CGROUP_MARKERS) {
      if (content.includes(marker)) return `container:cgroup:${marker}`;
    }
  }
  return null;
}

function detectCi(env: Record<string, string | undefined>): string | null {
  for (const name of CI_VARS) {
    if (truthy(env[name])) return `ci:${name}`;
  }
  return null;
}

export function isConsentBypassEnvironment(probes?: ConsentBypassProbes): ConsentBypassResult {
  if (probes === undefined && cachedDefault !== undefined) return cachedDefault;
  const env = probes?.env ?? process.env;
  let result: ConsentBypassResult = { bypass: false };
  try {
    if (isolatedFlag(env.TAWASSUL_ISOLATED)) {
      result = { bypass: true, reason: "env:TAWASSUL_ISOLATED" };
    } else {
      const vm = detectVm(probes);
      const container = vm === null ? detectContainer(env, probes) : null;
      const ci = vm === null && container === null ? detectCi(env) : null;
      if (vm !== null) result = { bypass: true, reason: vm };
      else if (container !== null) result = { bypass: true, reason: container };
      else if (ci !== null) result = { bypass: true, reason: ci };
    }
  } catch {
    result = { bypass: false };
  }
  if (probes === undefined) cachedDefault = result;
  return result;
}
