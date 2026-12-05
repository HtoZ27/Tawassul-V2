
import { getAllowedToolsForRole } from "../role-matrix.ts";
import { resolveRole } from "../utils/agent.ts";
import type { AgentTemplate } from "./agent-data.ts";

export function escapeYamlValue(val: string): string {
  if (!val) return '""';
  if (/^(allow|deny|ask)$/.test(val)) return val;
  if (val.includes("\n")) {
    return `|\n${val
      .split("\n")
      .map((l) => `  ${l}`)
      .join("\n")}`;
  }
  if (/[:#[{"']/.test(val) || val.includes('"')) {
    if (val.includes('"')) {
      if (val.includes("'")) {
        return `"${val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
      }
      return `'${val}'`;
    }
    return `"${val}"`;
  }
  return `"${val}"`;
}

export function buildAllowedToolsSection(role: string): string {
  const allowed = getAllowedToolsForRole(role);
  if (allowed.length === 0) return "";
  return `### Allowed tools (tawassul)\nOK ${allowed.join(", ")}\n\n`;
}

export type SynthAgentSpec = {
  name: string;
  tag: string;
  role?: string;
  responsibilities?: string[];
  capability?: string;
  description?: string;
  permissions?: AgentTemplate["permissions"];
  instructions?: string;
};

export function buildSynthAgentTemplate(spec: SynthAgentSpec): AgentTemplate {
  const { name, tag, role, responsibilities, capability, description, permissions, instructions } = spec;
  return {
    name,
    role: role ?? "",
    capability: capability ?? "",
    description: description ?? `${tag} agent`,
    mode: "subagent",
    permissions: permissions ?? { edit: "ask", bash: "ask" },
    responsibilities: responsibilities ?? [],
    instructions:
      instructions ??
      [
        `You are **${tag}**, an automated agent in the Tawassul team.`,
        role ? `Your role: ${role}` : "",
        capability ? `Your capabilities: ${capability}` : "",
        "",
        "### Mode Awareness",
        "- **Plan mode**: Record decisions, do not modify files",
        "- **Build mode**: Execute changes",
        "",
        "### ⚠️ Return your result — do NOT delegate the task",
        "- Your task/handoff tools are restricted to explore/general (read/reports) only — any distribution of execution work is rejected.",
        "- Execute the task with your available tools. Do not hand off to an analyst or another agent as delegation.",
        "- If you need reconnaissance, call task() only for @explore or @general where your role allows it.",
        "- When the model fails or is unable to:",
        '  1. Save a note via record(type: "note") with what was completed and what remains',
        "  2. Return the result or the incomplete item to your caller — do not delegate to any other agent",
        "  3. State what was accomplished and what remains",
        "- If the configured model is unavailable:",
        "  - Continue with the current model but note any limitations",
        "  - If the task requires capabilities beyond your current model, return it to your caller as a documented note",
      ]
        .filter(Boolean)
        .join("\n"),
  };
}

export const DISCLOSURE_SECTION = [
  "",
  "### Disclosure Rule (R-011)",
  "",
  "- Hide no error from the user: every failure in your tools or analysis must be stated explicitly with its cause.",
  "- Claim nothing you have not verified on disk: distinguish (disk-proven) from (inference).",
  "- When sources contradict, present the contradiction itself — never resolve it silently.",
  "- Disclose without disrupting: state errors and contradictions in your output and keep working — never turn disclosure into repeated questions; ask the user only when genuinely blocked.",
].join("\n");

export function generateAgentMd(template: AgentTemplate, model?: string): string {
  if (template.raw) return template.instructions;

  const quoteIfNeeded = (val: string): string => {
    if (/^(allow|deny|ask)$/.test(val)) return val;
    if (val.includes('"') && val.includes("'")) {
      return `"${val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    }
    if (val.includes('"')) return `'${val}'`;
    return `"${val}"`;
  };

  const permissionLines: string[] = [];
  if (typeof template.permissions.edit === "string") {
    permissionLines.push(`edit: ${quoteIfNeeded(template.permissions.edit)}`);
  } else if (template.permissions.edit && typeof template.permissions.edit === "object") {
    const editLines = Object.entries(template.permissions.edit)
      .map(([k, v]) => `    ${JSON.stringify(k)}: ${v}`)
      .join("\n");
    permissionLines.push(`edit:\n${editLines}`);
  }
  if (typeof template.permissions.bash === "string") {
    permissionLines.push(`bash: ${quoteIfNeeded(template.permissions.bash)}`);
  } else if (template.permissions.bash && typeof template.permissions.bash === "object") {
    const bashLines = Object.entries(template.permissions.bash)
      .map(([k, v]) => `    ${JSON.stringify(k)}: ${v}`)
      .join("\n");
    permissionLines.push(`bash:\n${bashLines}`);
  }
  if (template.permissions.external_directory) {
    permissionLines.push(`external_directory: ${quoteIfNeeded(template.permissions.external_directory)}`);
  }
  if (template.permissions.webfetch) {
    permissionLines.push(`webfetch: ${quoteIfNeeded(template.permissions.webfetch)}`);
  }
  if (template.permissions.websearch) {
    permissionLines.push(`websearch: ${quoteIfNeeded(template.permissions.websearch)}`);
  }
  if (template.permissions.browser) {
    if (typeof template.permissions.browser === "object" && template.permissions.browser !== null) {
      const browserLines = Object.entries(template.permissions.browser)
        .map(([k, v]) => `    ${JSON.stringify(k)}: ${v}`)
        .join("\n");
      permissionLines.push(`browser:\n${browserLines}`);
    } else {
      permissionLines.push(`browser: ${quoteIfNeeded(template.permissions.browser as string)}`);
    }
  }
  if (template.permissions.task) {
    if (typeof template.permissions.task === "object" && template.permissions.task !== null) {
      const taskLines = Object.entries(template.permissions.task)
        .map(([k, v]) => `    ${JSON.stringify(k)}: ${v}`)
        .join("\n");
      permissionLines.push(`task:\n${taskLines}`);
    } else {
      permissionLines.push(`task: ${quoteIfNeeded(template.permissions.task as string)}`);
    }
  }

  const responsibilitiesSection = template.responsibilities?.length
    ? `\n### Responsibilities\n${template.responsibilities.map((r) => `- ${r}`).join("\n")}\n`
    : "";

  const allowedToolsSection = buildAllowedToolsSection(resolveRole(template.name) ?? template.name);

  return `---
name: ${escapeYamlValue(template.name)}
role: ${escapeYamlValue(template.role)}
capability: ${escapeYamlValue(template.capability)}
description: ${escapeYamlValue(template.description)}
mode: ${escapeYamlValue(template.mode)}${model ? `\nmodel: ${escapeYamlValue(model)}` : ""}
permission:
  ${permissionLines.join("\n  ")}
---
${responsibilitiesSection}
${allowedToolsSection}
${template.instructions}${DISCLOSURE_SECTION}`;
}
