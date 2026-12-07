#!/usr/bin/env node
// Roda os validators da skill security-audit no Windows nativo, onde a CLI deles
// recusa toda entrada (o Node não expõe O_NOFOLLOW nem O_NONBLOCK nessa plataforma).
//
// Uso: node scripts/validate-security-audit-windows.mjs <findings|ledger> <arquivo.json>
//
// Só a leitura do arquivo é local. Checagem de estrutura e validação vêm das funções
// exportadas pelos validators, que ficam sem edição. Proteção é menor que a do upstream:
// ver "Limitação conhecida" em .claude/skills/security-audit/UPSTREAM.md.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { TextDecoder } from "node:util";

const require = createRequire(import.meta.url);
const SKILL_DIR = fileURLToPath(new URL("../.claude/skills/security-audit/", import.meta.url));
const findingsValidator = require(path.join(SKILL_DIR, "validate-findings.cjs"));
const ledgerValidator = require(path.join(SKILL_DIR, "validate-coverage-ledger.cjs"));

const MAX_INPUT_BYTES = Math.min(findingsValidator.LIMITS.inputBytes, ledgerValidator.LIMITS.inputBytes);
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

class SafeInputError extends Error {}

function escapeForTerminal(value) {
  return String(value).replace(findingsValidator.UNSAFE_DIAGNOSTIC_CHARACTER, (character) => {
    const codePoint = character.codePointAt(0);
    return codePoint <= 0xffff
      ? `\\u${codePoint.toString(16).padStart(4, "0")}`
      : `\\u{${codePoint.toString(16)}}`;
  });
}

// Recusa, sem abrir, o que não é arquivo comum em disco local. Sem O_NONBLOCK, abrir
// pipe ou dispositivo pode travar, e caminho UNC pode tocar a rede.
function resolveLocalFilePath(file) {
  const resolved = path.win32.resolve(file);
  const withoutDrive = resolved.replace(/^[A-Za-z]:/, "");
  const unsafe = resolved.startsWith("\\\\") ||
    withoutDrive.includes(":") || // fluxo alternativo do NTFS (arquivo.json:fluxo)
    withoutDrive.split("\\").some((component) => findingsValidator.WINDOWS_RESERVED_COMPONENT.test(component));
  if (unsafe) throw new SafeInputError("input must be a regular file on a local drive");
  return resolved;
}

function readFileWithinLimit(file) {
  const resolved = resolveLocalFilePath(file);

  const before = fs.lstatSync(resolved, { bigint: true });
  if (before.isSymbolicLink()) throw new SafeInputError("input must not be a symlink");
  if (!before.isFile()) throw new SafeInputError("input must be a regular file");

  const descriptor = fs.openSync(resolved, fs.constants.O_RDONLY);
  try {
    // Sem O_NOFOLLOW o caminho pode ter sido trocado depois do lstat. Conferir a
    // identidade no descritor aberto garante que os bytes lidos são do arquivo checado.
    const opened = fs.fstatSync(descriptor, { bigint: true });
    if (!opened.isFile()) throw new SafeInputError("input must be a regular file");
    if (opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new SafeInputError("input changed while it was being opened");
    }
    if (opened.size > BigInt(MAX_INPUT_BYTES)) {
      throw new SafeInputError(`input exceeds ${MAX_INPUT_BYTES} byte limit`);
    }

    const chunks = [];
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while (true) {
      const count = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (count === 0) break;
      bytesRead += count;
      if (bytesRead > MAX_INPUT_BYTES) throw new SafeInputError(`input exceeds ${MAX_INPUT_BYTES} byte limit`);
      chunks.push(Buffer.from(buffer.subarray(0, count)));
    }
    try {
      return UTF8_DECODER.decode(Buffer.concat(chunks, bytesRead));
    } catch {
      throw new SafeInputError("input is not valid UTF-8");
    }
  } finally {
    fs.closeSync(descriptor);
  }
}

const KINDS = {
  findings: {
    label: "findings JSON",
    noun: "findings",
    validate(document) {
      const schema = JSON.parse(fs.readFileSync(path.join(SKILL_DIR, "report-schema.json"), "utf8"));
      return findingsValidator.validateDocument(document, schema);
    },
    limit: findingsValidator.LIMITS.validationErrors,
  },
  ledger: {
    label: "coverage ledger",
    noun: "coverage units",
    validate: (document) => ledgerValidator.validateDocument(document),
    limit: ledgerValidator.LIMITS.validationErrors,
  },
};

function run(kindName, file) {
  if (process.platform !== "win32") {
    console.error("This wrapper is Windows-only. Use the skill's validators directly: they have stronger input protection.");
    return 1;
  }
  const kind = Object.hasOwn(KINDS, kindName ?? "") ? KINDS[kindName] : null;
  if (!kind || !file) {
    console.error("Usage: node scripts/validate-security-audit-windows.mjs <findings|ledger> <path-to-json>");
    return 1;
  }

  let contents;
  try {
    contents = readFileWithinLimit(file);
  } catch (error) {
    const reason = error instanceof SafeInputError ? error.message : "input could not be opened or read safely";
    console.error(`Failed to read ${kind.label}: ${reason}`);
    return 1;
  }

  // O preflight do ledger também serve para findings: nesting e arrays internos têm os
  // mesmos limites, e o teto de 1000 findings é cobrado depois pelo validateDocument.
  try {
    ledgerValidator.preflightJsonText(contents);
  } catch (error) {
    const reason = error?.constructor?.name === "JsonStructureError" ? error.message : "invalid JSON structure";
    console.error(`Failed to parse ${kind.label}: ${escapeForTerminal(reason)}`);
    return 1;
  }

  let document;
  try {
    document = JSON.parse(contents);
  } catch {
    console.error(`Failed to parse ${kind.label}: invalid JSON syntax`);
    return 1;
  }

  let errors;
  try {
    errors = kind.validate(document);
  } catch {
    console.error(`Failed to validate ${kind.label}: unexpected validation error`);
    return 1;
  }
  for (const message of errors) console.error("ERROR:", escapeForTerminal(message));
  if (errors.length > 0) {
    const cap = errors.length === kind.limit ? `; output capped at ${kind.limit}` : "";
    console.error(`FAIL: ${errors.length} validation error(s)${cap}`);
    return 1;
  }
  console.log(`PASS: ${document.length} ${kind.noun} valid`);
  return 0;
}

process.exitCode = run(process.argv[2], process.argv[3]);
