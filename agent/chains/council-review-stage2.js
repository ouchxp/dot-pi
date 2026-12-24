// Council review, stage 2 of 3: dedupe + independent verification.
// Merges repeats so each issue is checked once. Rejected and unsure verdicts
// stay in the ledger only; the chairman only sees confirmed (UPHELD) issues.
// No issue codes are shown to the reader; ids live in JSON only.
// Compose this stage body into the single async workflow described by the
// council-review skill. Native runs.all needs no injected retry helpers.
// Replace the stage2Payload placeholder with stage1Result.stage2Payload.
// `VERIFIER_MODEL` is the single customization point for the verifier model;
// the chairman model is chosen at its single-child launch.
// Findings raised by the verifier's own model are not verified here. They return
// in `uncheckedFindings` for the main agent to check against the code.
// Convergence counts P1/P2 signal only: P3 findings are still verified for the
// memo low notes, but never enter the convergence tuple or the converged decision.
// In the composed workflow, assign the final return object to stage2Result,
// then await the chairman inside that same workflow using stage2Result.chairmanTask.
// The parent records the returned stage results and chairman decision in the ledger.

const stage2Payload = "__STAGE1_OUTPUT__";
const VERIFIER_MODEL = "magpie/group/muse-ember";

let payload;
try {
  payload = JSON.parse(stage2Payload);
} catch {
  throw new Error(
    "stage2Payload is not valid JSON — embed stage 1 result.stage2Payload verbatim before launch.",
  );
}
const task = payload.task;
const ticket = payload.ticket || "";
const round = payload.round;
const reviewerModel = payload.reviewerModel || "";
const priorCount = payload.priorCount || 0;
const incoming = Array.isArray(payload.findings) ? payload.findings : [];

function normClaim(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Fingerprints ignore the `[Pn] [<tag>]` claim prefix so a re-tagged repeat
// of the same claim still dedupes instead of looking new.
function fpClaim(s) {
  return normClaim(s)
    .replace(/^\[p[0123]\]\s*/, "")
    .replace(/^\[(in-scope|regression|pre-existing|preexisting|surfaced)\]\s*/, "")
    .replace(/^\[p[0123]\]\s*/, "");
}

const seen = {};
const unique = [];
let duplicateCount = 0;
for (let i = 0; i < incoming.length; i++) {
  const f = incoming[i];
  const key = (f.file || "") + "|" + (f.lines || "") + "|" + fpClaim(f.claim);
  if (seen[key]) {
    seen[key].sources = seen[key].sources.concat(f.sources || []);
    seen[key].isNew = seen[key].isNew && f.isNew;
    duplicateCount++;
  } else {
    seen[key] = f;
    unique.push(f);
  }
}

const isOwnFinding = (f) =>
  String(f.reviewerModel || "").split(":")[0] === VERIFIER_MODEL;
const unchecked = unique.filter(isOwnFinding);
const toVerify = unique.filter((f) => !isOwnFinding(f));

const jobs = [];
for (let i = 0; i < toVerify.length; i++) {
  const f = toVerify[i];
  const slim = {
    id: f.id,
    aspect: f.aspect,
    file: f.file,
    lines: f.lines,
    claim: f.claim,
    evidence: f.evidence,
    recommendation: f.recommendation,
    how_to_verify: f.how_to_verify,
    severity: f.severity,
    confidence: f.confidence,
    classification: f.classification,
    kind: f.kind,
  };
  jobs.push({
    key: "verify-" + (i + 1),
    agent: "council-verifier",
    label:
      "verify finding " +
      (i + 1) +
      "/" +
      toVerify.length +
      ": " +
      (f.file || "") +
      " " +
      (f.lines || ""),
    model: VERIFIER_MODEL,
    task:
      "Change scope: " +
      task +
      ". Round: " +
      round +
      ".\nVerify this ONE finding independently against the actual code:\n" +
      JSON.stringify(slim) +
      "\nTrace the claimed consequence to the code that produces or prevents it, even outside the cited files. " +
      "Comments, tests and the finding's own evidence are not proof." +
      "\nReturn ONLY the single JSON verdict object.",
    // The default acceptance contract asks for a second report, which breaks JSON parsing.
    acceptance: { level: "none", reason: "JSON-only output" },
    timeoutMs: 3600000,
    toolTimeoutMs: 300000,
  });
}

const verdicts = jobs.length ? await runs.all(jobs) : [];

function tryParseObject(s) {
  try {
    const parsed = JSON.parse(s);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed;
  } catch {
    return null;
  }
  return null;
}

// Returns { verdict, reason, evidence, unparseable }: unparseable=true keeps the
// finding visible as INCONCLUSIVE but says why, instead of an empty reason.
function parseVerdict(text) {
  const raw = String(text || "");
  if (!raw.trim())
    return {
      verdict: "INCONCLUSIVE",
      reason: "verifier output unparseable: empty output",
      evidence: "",
      unparseable: true,
    };
  const direct = tryParseObject(raw.trim());
  if (direct && direct.verdict)
    return {
      verdict: direct.verdict,
      reason: direct.reason || "",
      evidence: direct.evidence || "",
      unparseable: false,
    };
  const fences = [];
  const re = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = re.exec(raw)) !== null) fences.push(m[1]);
  for (let i = fences.length - 1; i >= 0; i--) {
    const hit = tryParseObject(fences[i].trim());
    if (hit && hit.verdict)
      return {
        verdict: hit.verdict,
        reason: hit.reason || "",
        evidence: hit.evidence || "",
        unparseable: false,
      };
  }
  const clean = raw
    .replace(/```json\s*/gi, "")
    .replace(/```\s*/g, "")
    .trim();
  const end = clean.lastIndexOf("}");
  if (end > 0) {
    let start = clean.indexOf("{");
    while (start >= 0 && start < end) {
      const hit = tryParseObject(clean.slice(start, end + 1));
      if (hit && hit.verdict)
        return {
          verdict: hit.verdict,
          reason: hit.reason || "",
          evidence: hit.evidence || "",
          unparseable: false,
        };
      start = clean.indexOf("{", start + 1);
    }
  }
  return {
    verdict: "INCONCLUSIVE",
    reason:
      "verifier output unparseable: no JSON object extracted — manual recovery needed",
    evidence: "",
    unparseable: true,
  };
}

const results = [];
const unparseableVerdicts = [];
for (let i = 0; i < jobs.length; i++) {
  const f = toVerify[i];
  const res = verdicts[i];
  if (!res.ok) {
    results.push({
      finding: f,
      verifierModel: VERIFIER_MODEL,
      verdict: "INCONCLUSIVE",
      reason: "verifier failed: " + (res.error || "no output"),
      evidence: "",
    });
    continue;
  }
  const v = parseVerdict(res.output);
  const verdict =
    v.verdict === "UPHELD" ||
    v.verdict === "REFUTED" ||
    v.verdict === "INCONCLUSIVE"
      ? v.verdict
      : "INCONCLUSIVE";
  const unparseable = v.unparseable === true;
  if (unparseable) unparseableVerdicts.push(f.id);
  results.push({
    finding: f,
    verifierModel: VERIFIER_MODEL,
    verdict: verdict,
    reason: v.reason || "",
    evidence: v.evidence || "",
  });
}

function isSignal(f) {
  return String((f && f.severity) || "").toUpperCase() !== "P3";
}
const signalIncoming = incoming.filter(isSignal);
const signalUnique = unique.filter(isSignal);
const newUnique = signalUnique.filter((f) => f.isNew).length;
const newUnchecked = unchecked.filter((f) => f.isNew && isSignal(f)).length;

const upheld = results.filter((r) => r.verdict === "UPHELD");
const lines = [];
lines.push(
  "Act as the council chairman for round " + round + " of: " + task + ".",
);
lines.push(
  "Ticket scope: " +
    (ticket || "(none)") +
    ". Out-of-scope findings stand only when they break correctness of the in-scope change.",
);
lines.push(
  "Below are the confirmed issues. Each one was found by a reviewer and checked against the code. Rejected and unsure items are already removed and must not appear in your review.",
);
lines.push(
  "Never list test/lint/build runs or coverage gaps as fixes. Cleanliness follows ponytail rules: shortest diff that works.",
);
lines.push(
  "Give: FINAL VERDICT (APPROVE / REQUEST_CHANGES / NEEDS_DISCUSSION),",
);
lines.push("MANDATORY FIXES (P1 only, with file, lines, smallest fix),");
lines.push(
  "RECOMMENDED IMPROVEMENTS (P2), and LOW NOTES (P3, cap 5, non-blocking).",
);
lines.push(
  "Marking rule: reproduce each issue's three tags verbatim in every section, in the form `[Pn] [<classification>] [<kind>] file lines — claim` (e.g. `[P2] [in-scope] [bug] gogo/models/Ride.ts 6799-6812 — ...`). Never show finding IDs; this task has none. The parent quotes these lines directly into chat and the memo.",
);
lines.push("Be decisive. Do not edit files.");
lines.push("");
if (upheld.length === 0) {
  lines.push("No confirmed issues this round.");
  lines.push("");
}
for (let i = 0; i < upheld.length; i++) {
  const r = upheld[i];
  lines.push(
    "[" +
      r.finding.severity +
      "] " +
      r.finding.classification +
      " [" +
      r.finding.kind +
      "] " +
      r.finding.file +
      " " +
      r.finding.lines +
      " — " +
      r.finding.claim.replace(
        /^\[p[0123]\]\s*\[(?:in-scope|regression|pre-existing|surfaced)\]\s*/i,
        "",
      ) +
      (r.finding.isNew ? " (new)" : " (previous round)"),
  );
  lines.push("Reviewer evidence: " + r.finding.evidence);
  lines.push("Why it stands: " + r.reason);
  lines.push("Check evidence: " + r.evidence);
  lines.push("");
}
if (unchecked.length > 0) {
  lines.push(
    unchecked.length +
      " more finding(s) are not checked yet and not listed here. The main agent checks them after you. Say in one line that your verdict covers only the issues above.",
  );
  lines.push("");
}
if (duplicateCount > 0) {
  lines.push(
    "Merged " + duplicateCount + " repeat report(s) into the issues above.",
  );
  lines.push("");
}

let newUpheld = 0;
let newUpheldP1 = 0;
let newUpheldP2 = 0;
let newUpheldP3 = 0;
for (let i = 0; i < results.length; i++) {
  const r = results[i];
  if (r.finding.isNew && r.verdict === "UPHELD") {
    if (r.finding.severity === "P1") {
      newUpheld++;
      newUpheldP1++;
    } else if (r.finding.severity === "P3") {
      newUpheldP3++;
    } else {
      newUpheld++;
      newUpheldP2++;
    }
  }
}
const converged =
  round > 1 && newUpheldP1 === 0 && newUpheldP2 === 0 && newUnchecked === 0;
lines.push("CONVERGENCE (report verbatim, then one-line reading):");
lines.push(
  "prior=" +
    priorCount +
    " raised=" +
    signalIncoming.length +
    " unique=" +
    signalUnique.length +
    " newUnique=" +
    newUnique +
    " newUpheld=" +
    newUpheld +
    " newUpheldP1=" +
    newUpheldP1 +
    " newUpheldP2=" +
    newUpheldP2 +
    " newUnchecked=" +
    newUnchecked +
    " converged=" +
    converged,
);
lines.push(
  "Reading rule: counts are P1/P2 signal only (P3 excluded from this line); converged=true means no new upheld or unchecked P1/P2 this round — the review is near exhaustive. A P3-only round converges. First round converged=false always (no baseline).",
);
lines.push("");

return {
  round: round,
  reviewerModel: reviewerModel,
  verifierModel: VERIFIER_MODEL,
  uniqueCount: unique.length,
  duplicateCount: duplicateCount,
  upheldCount: upheld.length,
  unparseableVerdicts: unparseableVerdicts,
  newUpheldP3: newUpheldP3,
  convergence: {
    prior: priorCount,
    raised: signalIncoming.length,
    unique: signalUnique.length,
    newUnique: newUnique,
    newUpheld: newUpheld,
    newUpheldP1: newUpheldP1,
    newUpheldP2: newUpheldP2,
    newUnchecked: newUnchecked,
    converged: converged,
  },
  results: results,
  uncheckedFindings: unchecked,
  chairmanTask: lines.join("\n"),
};
