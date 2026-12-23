import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

const fakeCodingAgentUrl =
  "data:text/javascript," +
  encodeURIComponent(
    `export function isToolCallEventType(name, event) { return event?.toolName === name; }`,
  );

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@earendil-works/pi-coding-agent") {
      return { url: fakeCodingAgentUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

delete process.env.PI_SUBAGENT_CHILD;
delete process.env.PI_REMOTE_SANDBOX;

const { default: askModeExtension, EDIT_MODE_PREFIX } = await import("../extensions/ask-mode.ts");
const { default: enforcePermissionsExtension } = await import(
  "../extensions/enforce-permissions.ts"
);
const { default: ffToolPreferenceExtension } = await import("../extensions/ff-tool-preference.ts");

const steers = [];

function loadHandlers(extension) {
  const handlers = {};
  extension({
    on(event, fn) {
      handlers[event] = fn;
    },
    registerShortcut() {},
    registerCommand() {},
    appendEntry() {},
    sendMessage() {},
    sendUserMessage(text) {
      steers.push(text);
    },
  });
  return handlers;
}

function loadMode(enabled) {
  const handlers = loadHandlers(askModeExtension);
  const entry = { type: "custom", customType: "ask-mode", data: { enabled } };
  handlers.session_start(
    {},
    { hasUI: false, sessionManager: { getEntries: () => [entry] } },
  );
  return handlers.tool_call;
}

const modes = { edit: loadMode(false), ask: loadMode(true) };
const enforce = loadHandlers(enforcePermissionsExtension).tool_call;

// Pi runs ask-mode first, so every check sees the command as ask-mode rewrote it.
function wrap(mode, command) {
  const event = { toolName: "bash", input: { command } };
  modes[mode](event, { cwd: "/tmp" });
  return event;
}

function run(mode, command) {
  return spawnSync("/bin/bash", ["-c", wrap(mode, command).input.command], {
    encoding: "utf8",
    timeout: 20000,
  });
}

const BLOCKED = [
  "git push",
  "git -C /repo push",
  "git -c a=b --no-pager push",
  "cd x && git push",
  "echo 'a b' && git push",
  "git commit -m 'x y'",
  "git branch -d x",
  "git -C /repo branch -D x",
  "rm a",
  "rmdir a",
  "trash a",
  "git fetch origin main",
  "git stage .",
  "git update-index --refresh",
  "git write-tree",
  "git read-tree HEAD",
  "git gc --prune=now",
  "bash -c 'git push'",
  'bash -c "git push"',
  "bash -c $'git push'",
  "/bin/bash -lc 'git push origin main'",
  "bash -o pipefail -c 'git push'",
  "zsh -c 'rm a'",
  "bash -c \"bash -c 'git push'\"",
  "eval 'git push'",
  "/usr/bin/git push",
  "/opt/homebrew/bin/git -C /repo push",
  "/usr/bin/git branch -D x",
  "bash -c '/usr/bin/git push'",
  "env /usr/bin/git push",
  "/bin/rm a",
  "/bin/rmdir a",
  "/opt/homebrew/bin/trash a",
  "ls | xargs /bin/rm -f",
];

const ALLOWED = [
  "git status",
  "git diff HEAD",
  "git stash list",
  "git branch",
  "git log --grep='I am here'",
  "git log --grep='git push'",
  "git merge-base a b",
  "git show HEAD:fetch",
  "git show HEAD:gc",
  "git fetch-pack x",
  "git ls-tree HEAD",
  "/usr/bin/git log --oneline -3",
  "bash -c 'git status'",
  "rg 'git push' docs",
  "rg -c 'git push' docs",
  "cat src/git/push.ts",
  "ls src/rm/ docs/trash.md",
  "ls -la",
];

for (const mode of ["edit", "ask"]) {
  test(`${mode} mode blocks denied commands and hides the sandbox prefix`, () => {
    for (const command of BLOCKED) {
      const result = enforce(wrap(mode, command));
      assert.equal(result?.block, true, command);
      assert.ok(!result.reason.includes("PI_REMOTE_SANDBOX"), command);
    }
  });

  test(`${mode} mode allows read-only commands`, () => {
    for (const command of ALLOWED) {
      assert.equal(enforce(wrap(mode, command)), undefined, command);
    }
  });

  test(`${mode} mode checks worst-case commands without hanging`, () => {
    const cases = {
      "40 long flags": `git ${"--a ".repeat(40)}x`,
      "40 value flags": `git ${"-c ".repeat(40)}x`,
      "40 value flags with values": `git ${"-c a=b ".repeat(40)}x`,
      "20k spaces": `echo${" ".repeat(20000)}x`,
      "20k newlines": `echo${"\n".repeat(20000)}x`,
      "100 KB path": `ls ${"a/".repeat(50000)}`,
      "20k git words": "git ".repeat(20000),
      "20k sh words": "sh ".repeat(20000),
      "200 KB heredoc": `cat > a.md <<X\n${"run the build.sh script with git and bash then check it\n".repeat(3600)}X`,
    };
    for (const [name, command] of Object.entries(cases)) {
      const event = wrap(mode, command);
      globalThis.checkWorstCase = () => enforce(event);
      // vm can stop a stuck regex; a normal test timeout cannot, because the regex blocks the thread.
      assert.doesNotThrow(
        () => vm.runInThisContext("checkWorstCase()", { timeout: 1000 }),
        name,
      );
    }
    delete globalThis.checkWorstCase;
  });

  test(
    `${mode} mode stops scripts from reaching a git remote`,
    { skip: process.platform !== "darwin" },
    () => {
      const python = (args) =>
        `python3 -I -c 'import subprocess,sys; sys.exit(subprocess.run(${JSON.stringify(args)}).returncode)'`;
      for (const command of [
        python(["/usr/bin/ssh", "-V"]),
        python(["git", "ls-remote", "git@example.invalid:a/b"]),
        python(["git", "ls-remote", "https://example.invalid/a/b"]),
      ]) {
        const result = run(mode, command);
        assert.notEqual(result.status, 0, command);
        assert.match(result.stderr, /Operation not permitted/, command);
      }
    },
  );
}

test("edit mode adds its sandbox prefix once and runs the command once", () => {
  const once = wrap("edit", "echo ran").input.command;
  assert.ok(once.startsWith(EDIT_MODE_PREFIX));
  assert.equal(wrap("edit", once).input.command, once);
  if (process.platform === "darwin") assert.equal(run("edit", "echo ran").stdout, "ran\n");
});

test(
  "edit mode keeps quoting, stderr and exit codes, and still runs ps and sandbox-exec",
  { skip: process.platform !== "darwin" },
  () => {
    const result = run(
      "edit",
      "cat <<'X'\nit's $HOME\nX\necho \"a  b\" | tr a-z A-Z\necho err >&2\nexit 7",
    );
    assert.equal(result.stdout, "it's $HOME\nA  B\n");
    assert.equal(result.stderr, "err\n");
    assert.equal(result.status, 7);
    for (const command of [
      "ps -p $$ -o comm=",
      "/usr/bin/sandbox-exec -p '(version 1)(allow default)' /bin/echo ok",
    ]) {
      assert.equal(run("edit", command).status, 0, command);
    }
  },
);

test("ff-tool-preference still counts plain searches in edit mode", () => {
  const { tool_call: ffToolPreference } = loadHandlers(ffToolPreferenceExtension);
  steers.length = 0;
  for (let i = 0; i < 3; i += 1) ffToolPreference(wrap("edit", "rg foo src"));
  assert.equal(steers.length, 1);
});
