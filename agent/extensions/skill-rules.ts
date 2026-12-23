/**
 * Skill Rules Extension
 *
 * Agents often skip the "read the skill first" rule in AGENTS.md. On the first
 * codemode, subagent, edit, twg or package-manager call, this extension sends the
 * matching sections of the agent-tool-procedures skill to the model.
 *
 * - The rules arrive after the current tool calls and before the next model
 *   call, so the first call itself runs without them. Rules that must hold from
 *   the first call belong in AGENTS.md.
 * - They go through pi's message channel, not the tool result, so command
 *   output stays unchanged for codemode scripts that parse it.
 * - Each rule is sent once per session, and again after compaction, which can
 *   drop the earlier copy. A full read of the skill file counts as sent.
 */

import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SKILL = "agent-tool-procedures";
const SKILL_DIR = path.join(os.homedir(), ".agents", "skills", SKILL);

type Rule = {
  label: string;
  tool: string;
  command?: RegExp;
  file: string;
  headings: string[];
};

const RULES: Rule[] = [
  {
    label: "codemode",
    tool: "codemode",
    file: "SKILL.md",
    headings: ["Tool calls and execution"],
  },
  {
    label: "subagent",
    tool: "subagent",
    file: "SKILL.md",
    headings: ["Subagent and workflow details"],
  },
  {
    label: "edit",
    tool: "edit",
    file: "SKILL.md",
    headings: ["Edits and tests"],
  },
  {
    label: "npm/pnpm/yarn",
    tool: "bash",
    command: /(?:^|[\s;&|('"])(?:npm|pnpm|yarn)(?=[\s;&|)'"]|$)/,
    file: "SKILL.md",
    headings: ["Node and test runners"],
  },
  {
    label: "twg",
    tool: "bash",
    command: /(?:^|[\s;&|('"])twg(?=[\s;&|)'"]|$)/,
    file: "references/data-handling.md",
    headings: ["Fetch, parse, and display", "Redact before emitting", "TWG failures and retries"],
  },
];

function readSections(rule: Rule): string {
  const file = path.join(SKILL_DIR, rule.file);
  const sections = readFileSync(file, "utf8").split(/^(?=## )/m);
  return rule.headings
    .map((heading) => {
      const section = sections.find((text) => text.startsWith(`## ${heading}\n`));
      if (!section) throw new Error(`skill-rules: "## ${heading}" not found in ${file}`);
      return section.trim();
    })
    .join("\n\n");
}

export default function (pi: ExtensionAPI) {
  const sent = new Set<Rule>();
  pi.on("session_start", () => sent.clear());
  pi.on("session_compact", () => sent.clear());

  // An error in tool_call would block the tool; in tool_result it is only logged.
  pi.on("tool_result", (event, ctx) => {
    const input = event.input as Record<string, unknown>;

    // A read nested in codemode returns to the script, so the model may not see it.
    const isFullRead =
      event.toolName === "read" &&
      !event.parentToolCallId &&
      !event.isError &&
      input.offset === undefined &&
      input.limit === undefined;

    for (const rule of RULES) {
      if (sent.has(rule)) continue;
      if (isFullRead && String(input.path).endsWith(`${SKILL}/${rule.file}`)) {
        sent.add(rule);
        continue;
      }
      if (event.toolName !== rule.tool) continue;
      if (rule.command && !rule.command.test(String(input.command))) continue;

      sent.add(rule);
      pi.sendMessage(
        {
          customType: "skill-rules",
          content:
            `[skill-rules] Automatic message, not a user request. Rules for ${rule.label}, ` +
            `from ~/.agents/skills/${SKILL}/${rule.file}. Follow them for the rest of this session.\n\n` +
            readSections(rule),
          display: false,
        },
        // Steering delivers one message per model call and can add an extra turn.
        { triggerTurn: false },
      );
      if (ctx.hasUI) ctx.ui.notify(`Sent ${rule.label} rules to the agent`, "info");
    }
    return undefined;
  });
}
