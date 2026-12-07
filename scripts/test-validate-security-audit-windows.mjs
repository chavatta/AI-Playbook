#!/usr/bin/env node
// Testes do wrapper Windows dos validators da skill security-audit.
// Uso: node --test scripts/test-validate-security-audit-windows.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const WRAPPER = fileURLToPath(new URL("./validate-security-audit-windows.mjs", import.meta.url));
const SKILL_DIR = fileURLToPath(new URL("../.claude/skills/security-audit/", import.meta.url));
const { canonicalCoverageId } = require(path.join(SKILL_DIR, "validate-coverage-ledger.cjs"));
const WINDOWS_ONLY = { skip: process.platform !== "win32" };

// Se o upstream mudar, reveja o wrapper contra o run() e o readFileWithinLimit novos
// antes de atualizar estes hashes (ver UPSTREAM.md). CRLF é normalizado por causa do autocrlf.
const PINNED_SHA256 = {
  "validate-findings.cjs": "e85f232e36bfac0f866f244da50376692d6b45c690beadcb00608b0e6c8b5283",
  "validate-coverage-ledger.cjs": "2eb280bd2e33c002916f86db9b29f9edfedb6454e5db973c766290465b868ac8",
  "report-schema.json": "6575c9de4a62255699ea052ebf9a49ebfb373a32891bcd89af6f55cc84b35519",
};

function invoke(...args) {
  const result = spawnSync(process.execPath, [WRAPPER, ...args], { encoding: "utf8", timeout: 15000 });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function withTempDir(callback) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "validate-security-audit-"));
  try {
    return callback(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function runOn(kind, contents) {
  return withTempDir((directory) => {
    const file = path.join(directory, "input.json");
    fs.writeFileSync(file, contents);
    return invoke(kind, file);
  });
}

function assertRejected(result, pattern) {
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, pattern);
  assert.doesNotMatch(result.output, /\bat .*:\d+:\d+|TypeError|RangeError/);
}

function source(kind = "entrypoint", file = "src/handler.c", line = 10) {
  return { kind, file, line, scope: "handle", description: "Attacker data reaches the operation." };
}

function evidence() {
  return { file: "src/handler.c", line: 10, description: "The source performs the operation without the required check." };
}

function findings() {
  return [
    {
      verdict: "confirmed",
      fingerprint: "src-handler-missing-check",
      title: "Missing ownership check",
      description: "An attacker can reach an operation without the intended ownership check.",
      root_cause: "handle omits the ownership check before changing the object.",
      intended_behavior: "Only the object's owner can change it.",
      trace: [source("entrypoint"), source("propagation", "src/model.c", 20), source("sink", "src/store.c", 30)],
      evidence: [evidence()],
      conditions: [],
      execution: {
        attacker_perspective: "An unprivileged remote user with their own account.",
        payloads: ["", "\u0000\u001f\u007f", "\ud800", "[{,}]\\\""],
        instructions: ["Submit the identifier through the public operation."],
        observed_result: "The other user's object changes.",
      },
      remediation: { strategy: "Check ownership before the state change." },
      severity: {
        likelihood: { score: "medium", reason: "The operation is directly reachable." },
        impact: { score: "medium", reason: "The attacker changes one protected object." },
        overall_severity: "medium",
      },
      confidence: { score: "high", reason: "The source path and result were reproduced." },
    },
    {
      verdict: "needs_validation",
      fingerprint: "src-parser-size-hypothesis",
      title: "Unchecked parsed size",
      description: "A parsed size may reach an allocation without a limit.",
      claimed_root_cause: "parse_size may pass an unbounded value to allocate.",
      trace: [source()],
      evidence: [evidence()],
      blockers: ["The generated parser source is absent from this checkout."],
      validation_plan: { local: "Generate the parser and submit the smallest input that exceeds the documented limit." },
    },
    {
      verdict: "rejected",
      fingerprint: "src-router-auth-bypass",
      title: "Authorization bypass in router",
      description: "The candidate claimed a route bypassed authorization.",
      claimed_root_cause: "dispatch was claimed to skip the authorization wrapper.",
      trace: [source("sink")],
      evidence: [evidence()],
      reason: "All routes pass through the authorization wrapper before dispatch.",
    },
  ];
}

function ledgerUnit() {
  const canonicalRefs = {
    surface: "src/router.ts#POST /users/:id",
    boundary: "src/authz.ts#requireOwner",
    subsystem: "packages/api",
    attack_class: "ATTACK-CLASSES.md#Access control",
  };
  return {
    coverage_id: canonicalCoverageId(canonicalRefs),
    canonical_refs: canonicalRefs,
    surface: "Update-user route",
    boundary: "Object ownership",
    subsystem: "API",
    attack_class: "Access control",
    starting_paths: ["src/router.ts", "src/authz.ts"],
    ordinary_attack_class_block: "ATTACK-CLASSES.md#Access control",
    selected_companion_blocks: [],
    excluded_blocks: [{ block: "WEB-PROTOCOL-AND-AUTH.md#Cache behavior", reason: "The route is not cached." }],
    prior_status: "new",
    attempts: [],
    wave: 1,
    status: "planned",
    agent_id: null,
    reviewed_paths: [],
    local_checks: [],
    result_fingerprints: [],
    unresolved: [],
  };
}

test("upstream files match the versions this wrapper was reviewed against", () => {
  for (const [name, expected] of Object.entries(PINNED_SHA256)) {
    const text = fs.readFileSync(path.join(SKILL_DIR, name), "utf8").replace(/\r\n/g, "\n");
    assert.equal(createHash("sha256").update(text).digest("hex"), expected, `${name} mudou: revise o wrapper`);
  }
});

test("refuses to run outside Windows", { skip: process.platform === "win32" }, () => {
  const result = runOn("findings", "[]");
  assertRejected(result, /Windows-only/);
});

test("rejects unknown kinds and missing arguments", WINDOWS_ONLY, () => {
  assertRejected(invoke(), /Usage/);
  assertRejected(invoke("findings"), /Usage/);
  assertRejected(runOn("constructor", "[]"), /Usage/);
});

test("accepts valid documents", WINDOWS_ONLY, () => {
  for (const [kind, contents, expected] of [
    ["findings", "[]", /PASS: 0 findings valid/],
    ["findings", JSON.stringify(findings()), /PASS: 3 findings valid/],
    ["ledger", "[]", /PASS: 0 coverage units valid/],
    ["ledger", JSON.stringify([ledgerUnit()]), /PASS: 1 coverage units valid/],
  ]) {
    const result = runOn(kind, contents);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, expected);
  }
});

test("rejects documents the validators reject", WINDOWS_ONLY, () => {
  const surrogate = findings();
  surrogate[0].title = "\ud800";
  assertRejected(runOn("findings", JSON.stringify(surrogate)), /must contain only valid Unicode scalar values/);

  const formatControl = findings();
  formatControl[0].trace[0].file = "src/file‮name.c";
  assertRejected(runOn("findings", JSON.stringify(formatControl)), /must be a safe repository-relative source path/);

  const unsorted = findings().reverse();
  assertRejected(runOn("findings", JSON.stringify(unsorted)), /FAIL: /);

  const badLedger = ledgerUnit();
  badLedger.coverage_id = "wrong";
  assertRejected(runOn("ledger", JSON.stringify([badLedger])), /FAIL: /);
});

test("enforces input limits on both kinds", WINDOWS_ONLY, () => {
  for (const kind of ["findings", "ledger"]) {
    assertRejected(runOn(kind, Buffer.alloc(5 * 1024 * 1024 + 1, 0x20)), /input exceeds 5242880 byte limit/);
    assertRejected(runOn(kind, Buffer.from([0x5b, 0xff, 0x5d])), /input is not valid UTF-8/);
    assertRejected(runOn(kind, "[".repeat(65)), /nesting depth limit/);
    assertRejected(runOn(kind, "[".repeat(2 * 1024 * 1024)), /nesting depth limit/);
    assertRejected(runOn(kind, "[1,"), /Failed to parse|invalid JSON/);
    assertRejected(runOn(kind, Buffer.from([0xef, 0xbb, 0xbf, 0x5b, 0x5d])), /Failed to parse/);
  }
  const overLimit = `[${Array(1001).fill("null").join(",")}]`;
  assertRejected(runOn("findings", overLimit), /1000 item array limit/);
});

test("does not print raw terminal controls from the input", WINDOWS_ONLY, () => {
  const document = findings();
  document[0].verdict = "\u001b[31m\u0007‮";
  const result = runOn("findings", JSON.stringify(document));
  assert.equal(result.status, 1, result.output);
  for (const raw of ["\u001b", "\u0007", "‮"]) assert.equal(result.output.includes(raw), false);
});

test("rejects paths that are not regular local files, without opening them", WINDOWS_ONLY, () => {
  withTempDir((directory) => {
    const file = path.join(directory, "input.json");
    fs.writeFileSync(file, "[]");
    for (const candidate of [
      "NUL",
      "con",
      path.join(directory, "COM1.json"),
      "\\\\.\\pipe\\validate-security-audit-test",
      "//./pipe/validate-security-audit-test",
      `\\\\?\\${file}`,
      "\\\\localhost\\c$\\input.json",
      `${file}:stream`,
    ]) {
      assertRejected(invoke("findings", candidate), /must be a regular file on a local drive/);
    }
    assertRejected(invoke("findings", directory), /must be a regular file/);
    assertRejected(invoke("findings", path.join(directory, "missing.json")), /could not be opened or read safely/);
  });
});

test("rejects a junction", WINDOWS_ONLY, () => {
  withTempDir((directory) => {
    const target = path.join(directory, "target");
    const junction = path.join(directory, "junction");
    fs.mkdirSync(target);
    fs.symlinkSync(target, junction, "junction");
    assertRejected(invoke("findings", junction), /must not be a symlink/);
  });
});

test("rejects a file symlink", WINDOWS_ONLY, (t) => {
  withTempDir((directory) => {
    const target = path.join(directory, "target.json");
    const link = path.join(directory, "link.json");
    fs.writeFileSync(target, "[]");
    try {
      fs.symlinkSync(target, link, "file");
    } catch (error) {
      if (error.code === "EPERM") return t.skip("criar symlink exige privilégio ou Modo de Desenvolvedor");
      throw error;
    }
    assertRejected(invoke("findings", link), /must not be a symlink/);
  });
});
