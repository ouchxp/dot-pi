# Pi Agent Guidelines

These rules apply only in Pi. `~/AGENTS.md` holds the rules shared with other agents.

## Tools

- Batch independent reads, searches, and commands in one turn.
- Use `ffgrep`/`fffind` first for every keyword and name lookup, including absolute and external paths. Use `fffind` for fuzzy and glob paths. A regex or cross-repository search alone does not justify shell search.
- Use shell `rg`/`fd`/`grep` only for real filtering pipelines, `rg -o` extraction, `rg -P` lookahead, `sed`/`awk`/`cut` range filtering, genuinely minified or single-line generated content with megabyte matches, or huge binary-like dumps. Ordinary `dist` files do not qualify. Do not work around `ff-tool-preference`.
- Use the `ls` tool for plain listings.
- Prefer `module_report` and `read_symbol`, or `read_enclosing` after a search hit.
- Near the start of a coding session, activate `lsp_navigation` and `ast_grep_search` with `pi_lens_activate_tools`. For an LSP rename, verify the declaration, line, and column, and use `exactMatch: true`. Preview uncertain results, and never use a fallback column for a symbol you did not find.
- `ask_user_question` headers allow 16 characters.

## pi-lens

- Findings on an edited file can be older than the change. Compare with `git show HEAD:<file>`, allowing for shifted lines, before calling one introduced.
- Never add `pi-lens-ignore` comments, `lens_diagnostic_mark` suppress/defer dispositions, or any other inline suppression to silence automated checks, unless the user explicitly asks.
- Report findings with file, line, rule, and a one-line reason. The user decides whether to track or fix them.

## Delegation

You have standing authorization to delegate within the approved task. The main agent owns decomposition, choosing agents, decisions, coordination, integration, conflicting results, verification of important claims, final acceptance, and the final answer.

- Delegate proactively: bounded discovery, research, routine implementation, and independent validation. Delegate before spending many main-thread calls on searching, and when tool output is large but little of it matters.
- Bundle small related tasks into one assignment. Do a single quick lookup or a tiny, well-understood edit yourself when delegating would cost more than the work.
- Prefer parallel delegation for independent tasks. Do not repeat work you assigned. Continue independent work while it runs; otherwise yield until the result arrives.
- Do not pass `model` unless the user asks for one.
- Start every reviewer or worker brief with `Read <absolute-skill-or-rule-path> before anything else.`
- Give scouts exact questions, quick or medium depth, and a stop rule: about 40 tool calls, or 60 across two repositories. Split broad questions across scouts; never ask one for exhaustive work. Do not give workers a tool-call limit.

Agents:

- **scout:** explore unfamiliar local code, find files, trace behavior.
- **researcher:** external docs, APIs, libraries, and facts. Run several in parallel with different focuses for substantial research.
- **oracle:** difficult, ambiguous, architectural, or high-impact decisions, especially with competing approaches or conflicting evidence.
- **worker:** a bounded, well-understood implementation after discovery is complete.
- **reviewer:** independent review of meaningful changes for correctness, edge cases, tests, regressions, and complexity. Verify its findings before acting.
- **exception-detector:** judgment-boundary exceptions in a diff: unusual code a human reviewer would stop at, such as unexplained existence, deviation from precedent, or scope-boundary violations. Run it beside `reviewer` on high-risk changes, or after a review felt "clean but uneasy".
- **delegate:** independent bounded subtasks that do not clearly fit another agent.

Typical flows:

- **Research:** researchers, plus a scout if needed, then synthesize, then oracle if needed.
- **Implementation:** scout, then researcher or oracle if needed, then worker, reviewer, and verify or fix.
- **Simple task:** do it directly.

## Waiting for subagents

- After an async launch, set the wait subscription once and return control. Do not re-arm it, re-check status, or steer on repeated "needs attention" wakes.
- A "needs attention" wake is a notification. Check `subagent_supervisor pending` once. If it is empty, ignore the wake; the completion wake arrives on its own.
- Act only when the attention threshold fires and a steer gets no response. Then steer once with a concrete question, or interrupt.
- Never poll status in a loop or repeatedly read session files to watch a run. Long thinking phases are normal.
