/**
 * Rex inspector plugin for pi-subagents.
 *
 * pi-subagents ships three built-in inspector hosts: Herdr, Ghostty, and tmux.
 * In a plain Rex terminal, Fleet's open action fails with "No inspector plugin
 * is available". This extension registers a `rex` inspector plugin that opens
 * the live transcript viewer (viewer.mjs, same folder) in a split beside this
 * pane.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const INSPECTOR_REGISTER_EVENT = "pi-subagents:inspector-register:v1";
const REX_BUNDLE_BIN =
  "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex";
const VIEWER_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "viewer.mjs");

interface InspectorLaunch {
  executable: string;
  argv: string[];
  displayCommand: string;
}

interface InspectorParams {
  focus?: boolean;
}

interface InspectorContext {
  cwd: string;
  env: Record<string, string | undefined>;
  target: { runId: string; asyncDir: string; index?: number; status: { cwd?: string } };
}

interface InspectorResult {
  content: Array<{ type: "text"; text: string }>;
  details: { mode: "management"; results: never[] };
  isError?: boolean;
}

interface InspectorPlugin {
  name: string;
  available(context: InspectorContext): boolean;
  owns(context: InspectorContext): boolean;
  open(context: InspectorContext, launch: InspectorLaunch, params: InspectorParams): InspectorResult;
}

function rexBinary(): string {
  const dir = process.env.REX_BIN_DIR;
  if (dir) {
    const local = join(dir, "rex");
    if (existsSync(local)) return local;
  }
  const bundle = join(homedir(), REX_BUNDLE_BIN);
  if (existsSync(bundle)) return bundle;
  return "rex";
}

function runRex(args: string[]): string | undefined {
  const argv = ["--autostart=false"];
  const server = process.env.REX_SERVER;
  if (server) argv.push("-S", server);
  argv.push(...args);
  const result = spawnSync(rexBinary(), argv, { encoding: "utf8", timeout: 15000 });
  if (result.error || result.status !== 0) return undefined;
  return result.stdout;
}

function result(text: string, isError = false): InspectorResult {
  const response: InspectorResult = {
    content: [{ type: "text", text }],
    details: { mode: "management", results: [] },
  };
  if (isError) response.isError = true;
  return response;
}

export function parseSplitBlockId(stdout: string): string | undefined {
  try {
    const parsed = JSON.parse(stdout) as { block_ids?: unknown };
    const block = Array.isArray(parsed.block_ids) ? parsed.block_ids[0] : undefined;
    return typeof block === "string" && block ? block : undefined;
  } catch {
    return undefined;
  }
}

const rexInspectorPlugin: InspectorPlugin = {
  name: "rex",
  available(context) {
    if (context.env.TERM_PROGRAM?.toLowerCase() !== "rex") return false;
    return Boolean(context.env.REX_BLOCK || context.env.REX_SESSION);
  },
  owns() {
    return false;
  },
  open(context, _launch, params) {
    const cwd = context.target.status.cwd ?? context.cwd;
    const args = [
      "split",
      "--json",
      `--focus=${params.focus === true}`,
      "--cwd",
      cwd,
      "--split=right",
      "--ratio",
      "50",
    ];
    const anchor = context.env.REX_BLOCK;
    if (anchor) args.push("-b", anchor);
    const session = context.env.REX_SESSION;
    if (session) args.push("-s", session);
    const viewerArgs = [
      VIEWER_SCRIPT,
      "--async-dir",
      context.target.asyncDir,
      "--run-id",
      context.target.runId,
    ];
    if (context.target.index !== undefined) viewerArgs.push("--index", String(context.target.index));
    args.push("--", process.execPath, ...viewerArgs);

    const stdout = runRex(args);
    const block = stdout ? parseSplitBlockId(stdout) : undefined;
    if (!block) {
      return result(`Rex inspector error: rex split failed to open a viewer pane for async run ${context.target.runId}.`, true);
    }
    return result(
      `Opened live subagent viewer pane ${block} for async run ${context.target.runId}. Status and close are unavailable because this plugin writes no binding.`,
    );
  },
};

export default function (pi: ExtensionAPI) {
  let registration: { dispose(): void } | undefined;

  const register = () => {
    if (registration) return;
    const request: {
      version: 1;
      plugin: InspectorPlugin;
      result?: { ok: true; registration: { dispose(): void } } | { ok: false; error: Error };
    } = { version: 1, plugin: rexInspectorPlugin };
    pi.events.emit(INSPECTOR_REGISTER_EVENT, request);
    if (request.result?.ok) registration = request.result.registration;
  };

  pi.on("session_start", () => {
    registration?.dispose();
    registration = undefined;
    register();
  });

  // pi-subagents may attach its event listener after this extension's session_start.
  pi.on("before_agent_start", () => {
    register();
  });

  pi.on("session_shutdown", () => {
    registration?.dispose();
    registration = undefined;
  });
}
