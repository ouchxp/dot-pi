#!/usr/bin/env node
// Live transcript viewer for a pi-subagents async run, meant to run in a Rex pane.
// Follows the child session JSONL and renders every message and tool call as it
// arrives with Pi's own TUI library (@earendil-works/pi-tui): Pi dark theme colors,
// boxed user/tool blocks, markdown text, scrollable viewport, and collapsible tool
// blocks that expand on click.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const args = parseArgs(process.argv.slice(2));
if (!args.asyncDir || !args.runId) {
  process.stderr.write(
    "usage: rex-subagent-viewer.mjs --async-dir DIR --run-id ID [--index N] [--thinking]\n",
  );
  process.exit(2);
}
if (!process.stdout.isTTY) {
  process.stderr.write("rex-subagent-viewer needs a TTY (run it in a Rex pane).\n");
  process.exit(1);
}

const RESULT_LIMIT = 4000;
const ARGS_LIMIT = 2000;
const POLL_MS = 300;
const ANSI = /\x1b\[[0-9;]*m/g;

// Pi dark theme colors (dist/modes/interactive/theme/dark.json).
const HEX = {
  text: "#dee0e1",
  muted: "#9da5a9",
  dim: "#7e888e",
  thinking: "#96a0a4",
  userBg: "#213b49",
  toolPendingBg: "#34383a",
  toolSuccessBg: "#254131",
  toolErrorBg: "#5b282a",
  toolOutput: "#9da5a9",
  mdHeading: "#cd9a22",
  mdCode: "#a798d7",
  mdCodeBlock: "#68b78d",
  mdBullet: "#a798d7",
  error: "#ea7f81",
  success: "#68b78d",
  warning: "#cd9a22",
};

function parseArgs(argv) {
  const out = { thinking: false };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--thinking") out.thinking = true;
    else if (key === "--async-dir") out.asyncDir = argv[++i];
    else if (key === "--run-id") out.runId = argv[++i];
    else if (key === "--index") out.index = Number(argv[++i]);
  }
  return out;
}

function loadPiTui() {
  const versionFile = path.join(os.homedir(), ".pi", "agent", "install", "current-version");
  const version = fs.readFileSync(versionFile, "utf8").trim();
  const entry = path.join(
    os.homedir(),
    ".pi",
    "agent",
    "install",
    "releases",
    version,
    "node_modules",
    "@earendil-works",
    "pi-tui",
    "dist",
    "index.js",
  );
  return import(pathToFileURL(entry).href);
}

const piTui = await loadPiTui();
const {
  Container,
  Markdown,
  ProcessTerminal,
  ScrollView,
  Spacer,
  Text,
  TuiAltScreen,
  VStack,
  matchesKey,
  parseColor,
  styleText,
  visibleWidth,
  wrapTextWithAnsi,
} = piTui;

function T(text, { color, bg, bold, italic } = {}) {
  return styleText(
    text,
    {
      ...(color ? { fg: parseColor(HEX[color] ?? color) } : {}),
      ...(bg ? { bg: parseColor(HEX[bg] ?? bg) } : {}),
      ...(bold ? { bold: true } : {}),
      ...(italic ? { italic: true } : {}),
    },
    "truecolor",
  );
}

function truncate(text, limit) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}… (+${text.length - limit} chars)`;
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

const mdTheme = {
  heading: (t) => T(t, { color: "mdHeading", bold: true }),
  link: (t) => T(t, { color: "mdCode" }),
  linkUrl: (t) => T(t, { color: "muted" }),
  code: (t) => T(t, { color: "mdCode" }),
  codeBlock: (t) => T(t, { color: "mdCodeBlock" }),
  codeBlockBorder: (t) => T(t, { color: "muted" }),
  quote: (t) => T(t, { color: "muted" }),
  quoteBorder: (t) => T(t, { color: "muted" }),
  hr: (t) => T(t, { color: "muted" }),
  listBullet: (t) => T(t, { color: "mdBullet" }),
  bold: (t) => `\x1b[1m${t}\x1b[22m`,
  italic: (t) => `\x1b[3m${t}\x1b[23m`,
  strikethrough: (t) => `\x1b[9m${t}\x1b[29m`,
  underline: (t) => `\x1b[4m${t}\x1b[24m`,
};

class ToolBlock {
  constructor(callId, name, callArgs) {
    this.callId = callId;
    this.name = name;
    this.args = callArgs ?? {};
    this.result = undefined;
    this.expanded = false;
  }

  setResult(message) {
    this.result = {
      text: truncate(textOf(message.content).trim(), RESULT_LIMIT),
      isError: message.isError === true,
      durationMs: typeof message.durationMs === "number" ? message.durationMs : undefined,
    };
  }

  headerRow() {
    const caret = T(this.expanded ? "▾" : "▸", { color: "muted" });
    let title;
    if (this.name === "bash") {
      const command = String(this.args.command ?? "");
      const first = command.split("\n")[0] || "...";
      const timeout = this.args.timeout;
      title =
        caret +
        " " +
        T(`$ ${first}`, { bold: true, color: "text" }) +
        (timeout ? T(` (timeout ${timeout}s)`, { color: "muted" }) : "");
    } else {
      const preview = truncate(JSON.stringify(this.args), 60);
      title = `${caret} ${T(this.name, { bold: true, color: "text" })} ${T(preview, { color: "muted" })}`;
    }
    let status;
    if (!this.result) status = T("…", { color: "warning" });
    else if (this.result.isError) status = T("✗", { color: "error", bold: true });
    else status = T("✓", { color: "success", bold: true });
    const timing =
      this.result?.durationMs !== undefined && this.expanded
        ? T(` ${this.result.durationMs}ms`, { color: "muted" })
        : "";
    return `${title} ${status}${timing}`;
  }

  detailRows(inner) {
    const rows = [];
    if (this.name === "bash") {
      const lines = String(this.args.command ?? "").split("\n").slice(1);
      for (const line of lines) {
        for (const part of wrapTextWithAnsi(T(line, { bold: true, color: "text" }), inner)) rows.push(part);
      }
    } else {
      const json = truncate(JSON.stringify(this.args, null, 2), ARGS_LIMIT);
      for (const line of json.split("\n")) {
        for (const part of wrapTextWithAnsi(T(line, { color: "muted" }), inner)) rows.push(part);
      }
    }
    rows.push("");
    if (!this.result) {
      rows.push(T("running…", { color: "dim", italic: true }));
    } else if (!this.result.text) {
      rows.push(T("(no output)", { color: "dim" }));
    } else {
      for (const line of this.result.text.split("\n")) {
        if (!line) {
          rows.push("");
          continue;
        }
        for (const part of wrapTextWithAnsi(T(line, { color: "toolOutput" }), inner)) rows.push(part);
      }
    }
    return rows;
  }

  render(width) {
    const inner = Math.max(20, width - 2);
    const bgColor = this.result ? (this.result.isError ? "toolErrorBg" : "toolSuccessBg") : "toolPendingBg";
    const rows = [];
    for (const part of wrapTextWithAnsi(this.headerRow(), inner)) rows.push(part);
    if (this.expanded) rows.push(...this.detailRows(inner));
    return rows.map((row) => {
      const pad = Math.max(0, inner - visibleWidth(row));
      return T(" " + row + " ".repeat(pad) + " ", { bg: bgColor });
    });
  }

  // Click anywhere on the block toggles expansion (same pattern compact-bash-call uses).
  handleMouse(event) {
    if (event.type !== "click" || event.button !== "left") return undefined;
    this.expanded = !this.expanded;
    return { handled: true, render: true };
  }

  invalidate() {}
}

function readStatus() {
  try {
    return JSON.parse(fs.readFileSync(path.join(args.asyncDir, "status.json"), "utf8"));
  } catch {
    return undefined;
  }
}

function sessionFileFor(status) {
  if (!status) return undefined;
  if (args.index !== undefined) {
    const step = status.steps?.[args.index];
    return step?.sessionFile ?? step?.transcriptPath;
  }
  return status.sessionFile ?? status.steps?.[0]?.sessionFile;
}

// --- TUI setup ---

const terminal = new ProcessTerminal();
const tui = new TuiAltScreen(terminal);
const transcript = new Container();
const scroll = new ScrollView(transcript, {
  follow: "end",
  primary: true,
  overscroll: "chain",
  scrollbar: "auto",
});
const header = new Text("", 1, 0);
const footer = new Text("", 1, 0);
tui.setLayoutRoot(
  new VStack([
    { component: header, basis: "auto", shrink: 1, minSize: 1 },
    { component: scroll, basis: 0, grow: 1, minSize: 3 },
    { component: footer, basis: "auto", shrink: 1, minSize: 1 },
  ]),
);

let addedAny = false;
function appendComponent(component) {
  if (addedAny) transcript.addChild(new Spacer(1));
  transcript.addChild(component);
  addedAny = true;
}

const toolBlocks = new Map();

function renderEntry(entry) {
  if (entry?.type === "model_change") {
    appendComponent(new Text(T(`model: ${entry.provider}/${entry.modelId}`, { color: "muted" }), 1, 0));
    return;
  }
  if (entry?.type === "session_info") {
    appendComponent(new Text(T(`session: ${entry.name}`, { color: "dim" }), 1, 0));
    return;
  }
  if (entry?.type !== "message") return;
  const message = entry.message;
  if (!message || message.role === "system") return;

  if (message.role === "user") {
    const text = textOf(message.content);
    if (!text.trim()) return;
    const md = new Markdown(text, 1, 1, mdTheme, {
      color: (t) => T(t, { color: "text" }),
      bgColor: (t) => T(t, { bg: "userBg" }),
    });
    appendComponent(md);
    return;
  }

  if (message.role === "assistant") {
    for (const block of message.content ?? []) {
      if (block.type === "thinking") {
        if (!args.thinking) continue;
        const thinking = String(block.thinking ?? "").replace(ANSI, "").trim();
        if (!thinking) continue;
        appendComponent(new Text(T(thinking, { color: "thinking", italic: true }), 1, 0));
      } else if (block.type === "text") {
        if (!block.text?.trim()) continue;
        appendComponent(
          new Markdown(block.text, 1, 0, mdTheme, { color: (t) => T(t, { color: "text" }) }),
        );
      } else if (block.type === "toolCall") {
        const tool = new ToolBlock(block.id, block.name, block.arguments);
        if (block.id) toolBlocks.set(block.id, tool);
        appendComponent(tool);
      }
    }
    return;
  }

  if (message.role === "toolResult") {
    const tool = message.toolCallId ? toolBlocks.get(message.toolCallId) : undefined;
    if (tool) tool.setResult(message);
  }
}

// --- header/footer ---

let headerSignature;
let footerSignatureSet = false;
let finalPrinted = false;

function updateHeader(status) {
  const step = args.index !== undefined ? status?.steps?.[args.index] : status?.steps?.[0];
  const agent = step?.agent ?? "subagent";
  const resolved = step?.resolvedModel;
  const model =
    typeof step?.model === "string"
      ? step.model
      : resolved && typeof resolved === "object"
        ? `${resolved.provider}/${resolved.model}`
        : undefined;
  const state = status?.state ?? "starting";
  const stateColor = state === "running" || state === "queued" ? "warning" : "success";
  const signature = `${agent}|${model}|${state}|${status?.cwd}|${status?.runId}`;
  if (signature === headerSignature) return false;
  headerSignature = signature;
  header.setText(
    T("subagent viewer", { color: "text", bold: true }) +
      T(` · run ${args.runId}`, { color: "dim" }) +
      "\n" +
      T(agent, { bold: true, color: "text" }) +
      (model ? T(` · ${model}`, { color: "muted" }) : "") +
      T(` · ${state}`, { color: stateColor }) +
      (status?.cwd ? T(` · ${status.cwd}`, { color: "dim" }) : ""),
  );
  return true;
}

function updateFooter(status) {
  if (status && !finalPrinted && status.state !== "queued" && status.state !== "running") {
    const step = args.index !== undefined ? status.steps?.[args.index] : status.steps?.[0];
    const parts = [`[run ${status.state}]`];
    if (step?.toolCount !== undefined) parts.push(`tools=${step.toolCount}`);
    if (step?.turnCount !== undefined) parts.push(`turns=${step.turnCount}`);
    const costUsd = status.totalCost?.costUsd;
    if (typeof costUsd === "number" && Number.isFinite(costUsd)) parts.push(`cost=$${costUsd.toFixed(4)}`);
    footer.setText(
      T(parts.join(" "), { bold: true, color: "text" }) +
        "\n" +
        T("click a tool block to expand · q or Esc to exit", { color: "dim" }),
    );
    finalPrinted = true;
    return true;
  }
  if (!footerSignatureSet) {
    footer.setText(T("click a tool block to expand · q or Esc to exit", { color: "dim" }));
    footerSignatureSet = true;
    return true;
  }
  return false;
}

// --- session tail ---

let sessionFile;
let fd;
let offset = 0;
let partial = "";

function openSessionFile(file) {
  if (fd !== undefined) return;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return;
  }
}

function drain() {
  if (fd === undefined) return false;
  const size = fs.fstatSync(fd).size;
  if (size <= offset) return false;
  const buffer = Buffer.alloc(size - offset);
  const read = fs.readSync(fd, buffer, 0, buffer.length, offset);
  offset += read;
  partial += buffer.subarray(0, read).toString("utf8");
  const lines = partial.split("\n");
  partial = lines.pop() ?? "";
  let changed = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    renderEntry(entry);
    changed = true;
  }
  return changed;
}

function tick() {
  const status = readStatus();
  if (!sessionFile) sessionFile = sessionFileFor(status);
  if (sessionFile) openSessionFile(sessionFile);
  let changed = false;
  if (status) changed = updateHeader(status) || changed;
  changed = updateFooter(status) || changed;
  changed = drain() || changed;
  if (changed) tui.requestRender();
}

// --- lifecycle ---

let stopped = false;
function shutdown() {
  if (stopped) return;
  stopped = true;
  try {
    tui.stop();
  } catch {
    // Terminal restore is best effort on exit.
  }
  process.exit(0);
}

tui.addInputListener((data) => {
  if (matchesKey(data, "q") || matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
    shutdown();
    return { consume: true };
  }
  return undefined;
});

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

updateFooter(undefined);
tui.start();
tick();
setInterval(tick, POLL_MS);
