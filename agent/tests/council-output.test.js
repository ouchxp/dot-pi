const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const chains = path.join(__dirname, "..", "chains");
const stage1 = readFileSync(path.join(chains, "council-review-stage1.js"), "utf8");
const stage2 = readFileSync(path.join(chains, "council-review-stage2.js"), "utf8");

function run(script, all) {
  return runInNewContext(`(async () => { ${script} })()`, { runs: { all } });
}

function review(findings, angle = "callers") {
  return run(stage1, async (jobs) =>
    jobs.map((job) => ({ ok: true, output: job.key.includes(angle) ? JSON.stringify(findings) : "[]" })),
  );
}

test("council output keeps IDs internal and displays all three tags", async () => {
  const finding = {
    file: "models/Ride.ts",
    lines: "12-16",
    claim: "[P2] [in-scope] unpaid rides lose tips",
    severity: "P2",
    classification: "[in-scope]",
    kind: "bug",
  };
  const surfaced = {
    file: "grocery-list-utils.js",
    lines: "204",
    claim: "[P3] [surfaced] the new callback sends existing draft edits as saved items",
    severity: "P3",
    classification: "[surfaced]",
    kind: "req",
  };
  const repeat = {
    ...surfaced,
    classification: "[in-scope]",
    claim: surfaced.claim.replace("[surfaced]", "[in-scope]"),
  };
  const first = await review([finding, surfaced, repeat]);
  assert.equal(first.findings[1].classification, "[surfaced]");
  assert.equal(first.findings[1].claim, surfaced.claim);
  assert.equal(first.parseFailures.length, 0);
  assert.equal(first.findings[0].kind, "bug");
  assert.match(first.findings[0].id, /^R1-/);

  const embedded = stage2.replace(
    'const stage2Payload = "__STAGE1_OUTPUT__";',
    `const stage2Payload = ${JSON.stringify(first.stage2Payload)};`,
  );
  const second = await run(embedded, async (jobs) =>
    jobs.map(() => ({
      ok: true,
      output: JSON.stringify({ verdict: "UPHELD", reason: "confirmed", evidence: "models/Ride.ts:12" }),
    })),
  );
  assert.equal(second.results[0].finding.id, first.findings[0].id);
  assert.match(
    second.chairmanTask,
    /^\[P2\] \[in-scope\] \[bug\] models\/Ride\.ts 12-16 — unpaid rides lose tips \(new\)$/m,
  );
  assert.equal(second.duplicateCount, 1);
  assert.match(
    second.chairmanTask,
    /^\[P3\] \[surfaced\] \[req\] grocery-list-utils\.js 204 — the new callback sends existing draft edits as saved items \(new\)$/m,
  );
  assert.doesNotMatch(second.chairmanTask, /R1-r1-/);
  assert.equal(JSON.parse(first.stage2Payload).findings[0].kind, "bug");

  const invalid = await review([{ ...finding, kind: undefined }]);
  assert.equal(invalid.parseFailures.length, 1);
});

test("council children return JSON only", async () => {
  const jobs = [];
  const capture = async (batch) => {
    jobs.push(...batch);
    return batch.map(() => ({ ok: true, output: "[]" }));
  };
  await run(stage1, capture);
  const payload = JSON.stringify({ findings: [{ id: "finding", severity: "P2" }] });
  await run(stage2.replace('"__STAGE1_OUTPUT__"', () => JSON.stringify(payload)), capture);
  assert.equal(jobs.length, 4);
  for (const job of jobs) assert.equal(job.acceptance.level, "none", job.key);
});

test("a small change review runs one reviewer with all three angles", async () => {
  const launch = async (script) => {
    const jobs = [];
    await run(script, async (batch) => {
      jobs.push(...batch);
      return batch.map(() => ({ ok: true, output: "[]" }));
    });
    return jobs;
  };
  const skip = (script, angle) => script.replace(new RegExp(`  ${angle}: \\[.*\\],`), `  ${angle}: [],`);
  const small = skip(skip(stage1, "edge"), "simplify");
  const jobs = await launch(small);
  assert.equal(jobs.length, 1);
  assert.match(jobs[0].model, /gpt-terra:xhigh$/);
  for (const angle of ["angle A", "angle B", "angle C"]) assert.ok(jobs[0].task.includes(angle), angle);
  await assert.rejects(launch(skip(small, "callers")), /no reviewers/);
});

test("no model verifies its own findings and unchecked ones block convergence", async () => {
  const finding = (reviewerModel, id) => ({
    id,
    reviewerModel,
    claim: `[P1] [in-scope] ${id}`,
    severity: "P1",
    classification: "[in-scope]",
    kind: "bug",
    isNew: true,
  });
  const verify = async (findings) => {
    const verified = [];
    const payload = JSON.stringify({ round: 2, findings });
    const result = await run(
      stage2.replace('"__STAGE1_OUTPUT__"', () => JSON.stringify(payload)),
      async (jobs) => {
        assert.ok(jobs.length > 0);
        verified.push(...jobs);
        return jobs.map(() => ({ ok: true, output: '{"verdict":"REFUTED"}' }));
      },
    );
    return { result, verified };
  };
  const verifierModel = stage2.match(/VERIFIER_MODEL = "(.+)"/)[1];
  const own = finding(`${verifierModel}:max`, "own claim");
  const other = finding("magpie/group/other", "other claim");

  const mixed = await verify([own, other]);
  assert.equal(mixed.verified.length, 1);
  assert.match(mixed.verified[0].task, /other claim/);
  assert.equal(mixed.result.results[0].finding.id, "other claim");
  assert.equal(mixed.result.uncheckedFindings.length, 1);
  assert.equal(mixed.result.uncheckedFindings[0].id, "own claim");
  assert.equal(mixed.result.convergence.converged, false);
  assert.doesNotMatch(mixed.result.chairmanTask, /own claim/);
  assert.match(mixed.result.chairmanTask, /1 more finding\(s\) are not checked yet/);

  const onlyOwn = await verify([own]);
  assert.equal(onlyOwn.verified.length, 0);
  assert.equal(onlyOwn.result.uncheckedFindings.length, 1);

  const onlyOther = await verify([other]);
  assert.equal(onlyOther.result.convergence.converged, true);
});

test("native council batches report failures without automatically retrying", async () => {
  let calls = 0;
  const fail = async (jobs) => {
    calls++;
    return jobs.map(() => ({ ok: false, error: "interrupted", runId: "failed-run" }));
  };
  const first = await run(stage1, fail);
  assert.equal(calls, 1);
  assert.equal(first.parseFailures.length, 3);
  assert.equal(first.findings.length, 0);

  const payload = {
    task: "the current change",
    round: 1,
    findings: [{ id: "finding", severity: "P2", isNew: true }],
  };
  const embedded = stage2.replace(
    'const stage2Payload = "__STAGE1_OUTPUT__";',
    `const stage2Payload = ${JSON.stringify(JSON.stringify(payload))};`,
  );
  const second = await run(embedded, fail);
  assert.equal(calls, 2);
  assert.equal(second.results[0].verdict, "INCONCLUSIVE");
  assert.equal(second.results[0].reason, "verifier failed: interrupted");
});

test("deprecated retry extension is retained but excluded from loading", () => {
  const agentDir = path.join(__dirname, "..");
  const settings = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  assert.ok(settings.extensions.includes("-./extensions/resume-retry-guard.ts"));
  const source = readFileSync(path.join(agentDir, "extensions", "resume-retry-guard.ts"), "utf8");
  assert.match(source, /function retryRun\(/);
  assert.match(source, /function retryAll\(/);
});
