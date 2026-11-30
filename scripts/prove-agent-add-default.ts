import "./proof-log-isolate.ts";
import { agentConfigFor } from "../src/tools/agent-add-helpers.ts";
import { ALL_AGENTS } from "../src/agent-templates.ts";

function fail(message: string): never {
  console.error(`PROOF FAIL: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

for (const template of ALL_AGENTS) {
  if (template.name === "tawa") continue;
  const config = agentConfigFor(template.name, "test/model");
  if (!config) fail(`no config for ${template.name}`);
  const permission = config.permission as Record<string, unknown>;
  if (permission.browser !== "allow") {
    fail(`${template.name} browser default is not allow`);
  }
  if (permission.task === undefined) fail(`${template.name} task permissions missing`);
  if (permission.handoff === undefined) fail(`${template.name} handoff permissions missing`);
}

const probe = ALL_AGENTS.find((template) => template.name === "dev");
if (!probe) fail("no dev template for the browser fallback");
const probePermissions = probe.permissions as unknown as Record<string, unknown>;
const savedBrowser = probePermissions.browser;
delete probePermissions.browser;
try {
  const fallback = agentConfigFor(probe.name, "test/model");
  if (!fallback) fail(`no config for ${probe.name} without a template browser key`);
  const permission = fallback.permission as Record<string, unknown>;
  if (permission.browser !== "allow") fail(`${probe.name} browser fallback is not allow`);
} finally {
  probePermissions.browser = savedBrowser;
}

console.log(`PROOF PASS: agent-add permission defaults (${ALL_AGENTS.length - 1} templates)`);
