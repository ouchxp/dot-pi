import assert from "node:assert/strict";
import { test } from "node:test";

const { default: skillRulesExtension } = await import("../extensions/skill-rules.ts");

function load() {
  const handlers = {};
  const messages = [];
  skillRulesExtension({
    on(event, fn) {
      handlers[event] = fn;
    },
    sendMessage(message, options) {
      messages.push({ ...message, options });
    },
  });
  const finish = (toolName, input = {}, extra = {}) => {
    const before = messages.length;
    const patch = handlers.tool_result({ toolName, input, ...extra }, { hasUI: false });
    assert.equal(patch, undefined, "tool results must stay unchanged");
    return messages.slice(before).map((message) => message.content);
  };
  return { handlers, messages, finish };
}

const bash = (command) => ["bash", { command }];

// These run against the real skill files, so a renamed heading fails here.
test("each trigger sends its own sections once", () => {
  const cases = [
    [["codemode", { code: "return 1" }], ["## Tool calls and execution"]],
    [["subagent", { agent: "scout" }], ["## Subagent and workflow details"]],
    [["edit", { path: "a.ts" }], ["## Edits and tests"]],
    [bash("pnpm test"), ["## Node and test runners"]],
    [
      bash("twg jira workitem get X-1 -o json"),
      ["## Fetch, parse, and display", "## Redact before emitting", "## TWG failures and retries"],
    ],
  ];
  const { finish, messages } = load();
  for (const [call, headings] of cases) {
    const sent = finish(...call);
    assert.equal(sent.length, 1, call[0]);
    assert.deepEqual(sent[0].match(/^## .+$/gm), headings);
    assert.match(sent[0], /not a user request/);
    assert.deepEqual(finish(...call), [], "second call sends nothing");
  }
  for (const message of messages) {
    assert.equal(message.display, false);
    assert.deepEqual(message.options, { triggerTurn: false });
  }
});

test("package managers and twg are found inside real command shapes", () => {
  for (const command of [
    "npm test",
    "yarn",
    'eval "$(nodenv init -)" && pnpm lint',
    "cd x\nnpm run build",
    "CI=1 npm test",
    "/usr/bin/sandbox-exec -p '(version 1)' /bin/bash -c 'npm test'",
  ]) {
    assert.equal(load().finish(...bash(command)).length, 1, command);
  }
  for (const command of ["ls", "cat pnpm-lock.yaml yarn.lock", "ls node_modules/.bin/npm-run", "ls ~/twg-notes"]) {
    assert.equal(load().finish(...bash(command)).length, 0, command);
  }
  assert.equal(load().finish(...bash("twg jira get X-1 && npm test")).length, 2);
});

test("a full read of the skill file counts as sent, a partial or nested read does not", () => {
  const file = "/Users/me/.agents/skills/agent-tool-procedures/SKILL.md";
  const full = load();
  full.finish("read", { path: file });
  assert.equal(full.finish("codemode").length, 0);
  assert.equal(full.finish(...bash("twg x")).length, 1, "other file still sent");

  const partial = load();
  partial.finish("read", { path: file, limit: 20 });
  partial.finish("read", { path: file }, { parentToolCallId: "call-1" });
  partial.finish("read", { path: file }, { isError: true });
  assert.equal(partial.finish("codemode").length, 1);
});

test("rules are sent again after compaction and in a new session", () => {
  const { handlers, finish } = load();
  assert.equal(finish("codemode").length, 1);
  handlers.session_compact();
  assert.equal(finish("codemode").length, 1);
  handlers.session_start();
  assert.equal(finish("codemode").length, 1);
});

test("very long commands are matched quickly", () => {
  const start = performance.now();
  for (const text of [" ", "\n", "npm-", "'", "a/"]) load().finish(...bash(text.repeat(100000)));
  assert.ok(performance.now() - start < 1000);
});
