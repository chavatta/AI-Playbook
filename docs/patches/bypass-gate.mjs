#!/usr/bin/env node
// PreToolUse/Bash — merge de PR feito por agente só passa com bypass aprovado e registrado
// (GOVERNANCE.md §2.7 e §6.5, docs/bypass/README.md).
//
// Bloqueia `gh pr merge` (inclui --auto e --admin), `gh api .../pulls/N/merge` e chamadas diretas à API
// de merge, a menos que exista em docs/bypass/aprovados/ um registro:
//   - status: aprovado, acao: merge-pr, alvo = o número do PR do comando;
//   - com solicitante_executor (o dev que conduz a sessão), solicitante_agente e autorizador (Tech Lead);
//   - dentro da validade (autorizado_em <= hoje <= expira_em);
//   - de uso único: o id ainda não consta em docs/bypass/USOS.jsonl.
// Ao liberar, o hook grava o uso em USOS.jsonl ANTES de devolver exit 0; se não conseguir gravar, bloqueia
// (sem registro, sem bypass). Multiplataforma (Node >= 18, sem dependência).
// exit 2 = bloqueia a ação e devolve o stderr ao agente.
//
// Limite conhecido: o hook enxerga o texto do comando, não a intenção. Merge por outro caminho que não cite o
// PR (ex.: `gh pr merge` sem número, branch por nome) é bloqueado de propósito; merge feito fora da sessão do
// agente (pelo próprio dev, no terminal) não passa por aqui. A trava que não se contorna é a branch protection
// do servidor (GOVERNANCE.md §2.6).

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

let cmd = "";
try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  cmd = input?.tool_input?.command ?? "";
} catch {
  process.exit(0);
}
if (typeof cmd !== "string" || cmd === "") process.exit(0);

const raiz = process.env.CLAUDE_PROJECT_DIR || ".";
const DIR_APROVADOS = join(raiz, "docs", "bypass", "aprovados");
const ARQ_USOS = join(raiz, "docs", "bypass", "USOS.jsonl");

const bloquear = (msg) => {
  process.stderr.write(msg + "\n");
  process.exit(2);
};

// ---------- heredoc ----------
// Corpo de heredoc é dado (mensagem de commit, documento) — a menos que o comando o execute.
const EXECUTA_STDIN = /\b(?:(?:ba|z|k|da|fi)?sh|python[\d.]*|node|deno|bun|perl|ruby|php|pwsh|powershell|ssh|eval|xargs|source)\b/;
function semHeredoc(texto) {
  const linhas = String(texto).split(/\r?\n/);
  const saida = [];
  for (let i = 0; i < linhas.length; i++) {
    saida.push(linhas[i]);
    const m = /<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/.exec(linhas[i]);
    if (!m) continue;
    let fim = -1;
    for (let j = i + 1; j < linhas.length; j++) {
      if (linhas[j].replace(/^\t+/, "") === m[2]) { fim = j; break; }
    }
    if (fim === -1) continue;               // sem fechamento: na dúvida, o corpo fica
    const antes = linhas[i].slice(0, m.index);
    if (EXECUTA_STDIN.test(antes)) continue; // o corpo vira código: fica na análise
    i = fim;                                  // corpo de dado: sai
  }
  return saida.join("\n");
}

// ---------- léxico: segmentos e tokens respeitando aspas ----------
function segmentos(texto) {
  const segs = [];
  let tokens = [];
  let atual = "";
  let temToken = false;
  let aspa = "";
  const fechaToken = () => { if (temToken) tokens.push(atual); atual = ""; temToken = false; };
  const fechaSeg = () => { fechaToken(); if (tokens.length) segs.push(tokens); tokens = []; };
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (aspa) {
      if (c === aspa) aspa = "";
      else if (c === "\\" && aspa === '"' && i + 1 < texto.length) { atual += texto[++i]; }
      else atual += c;
      continue;
    }
    if (c === "'" || c === '"') { aspa = c; temToken = true; continue; }
    if (c === "\\" && i + 1 < texto.length) { atual += texto[++i]; temToken = true; continue; }
    if (c === "`" && texto[i + 1] !== undefined) { fechaSeg(); continue; }
    if (";&|()\n\r{}".includes(c)) { fechaSeg(); continue; }
    if (/\s/.test(c)) { fechaToken(); continue; }
    atual += c; temToken = true;
  }
  fechaSeg();
  return segs;
}

const base = (t) => String(t).replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "pwsh", "powershell", "cmd"]);
const WRAPPERS = new Set(["env", "sudo", "doas", "command", "time", "nohup", "exec", "timeout", "nice", "ionice", "xargs", "stdbuf", "builtin"]);
const HTTP = new Set(["curl", "wget", "http", "https", "iwr", "irm", "invoke-restmethod", "invoke-webrequest"]);

// Devolve a lista de merges detectados: { alvo: número | null, rotulo }
function analisar(texto, prof = 0) {
  const merges = [];
  if (prof > 3) return merges;
  for (const toks of segmentos(texto)) {
    let i = 0;
    // atribuição de variável e wrappers antes do comando
    for (; i < toks.length; i++) {
      const t = toks[i];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) continue;
      if (WRAPPERS.has(base(t))) continue;
      if (t.startsWith("-") && i > 0 && WRAPPERS.has(base(toks[i - 1]))) continue;
      if (/^\d+[smhd]?$/.test(t) && i > 0 && base(toks[i - 1]) === "timeout") continue;
      break;
    }
    if (i >= toks.length) continue;
    const cmdBase = base(toks[i]);
    const resto = toks.slice(i + 1);

    if (SHELLS.has(cmdBase) || cmdBase === "eval") {
      for (const t of resto) if (/\s/.test(t)) merges.push(...analisar(t, prof + 1));
      if (cmdBase === "eval") merges.push(...analisar(resto.join(" "), prof + 1));
      continue;
    }
    if (cmdBase === "gh") {
      const pos = [];
      for (let k = 0; k < resto.length; k++) {
        const t = resto[k];
        if (t === "-R" || t === "--repo") { k++; continue; }
        if (t.startsWith("-")) continue;
        pos.push(t);
      }
      if (pos[0] === "pr" && pos[1] === "merge") {
        merges.push({ alvo: numeroDoPr(pos[2]), rotulo: "gh pr merge" });
      } else if (pos[0] === "api") {
        const ep = pos.slice(1).join(" ");
        const m = /\/?pulls\/(\d+)\/merge\b/.exec(ep);
        if (m) merges.push({ alvo: Number(m[1]), rotulo: "gh api …/merge" });
        else if (/\b(mergePullRequest|enablePullRequestAutoMerge)\b/.test(resto.join(" "))) {
          merges.push({ alvo: null, rotulo: "gh api graphql (merge)" });
        }
      }
      continue;
    }
    if (HTTP.has(cmdBase)) {
      const m = /\/pulls\/(\d+)\/merge\b/.exec(resto.join(" "));
      if (m) merges.push({ alvo: Number(m[1]), rotulo: "chamada direta à API de merge" });
    }
  }
  return merges;
}

function numeroDoPr(t) {
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t);
  const m = /\/pull\/(\d+)/.exec(t);
  return m ? Number(m[1]) : null;
}

// ---------- aprovações ----------
function lerCampos(texto) {
  const campos = {};
  let dentro = false;
  let abriu = false;
  for (const linha of texto.replace(/^﻿/, "").split(/\r?\n/)) {
    if (linha.trim() === "---") {
      if (!abriu) { abriu = true; dentro = true; continue; }
      break;
    }
    if (!dentro) continue;
    const m = /^([a-z_]+):\s*(.*?)\s*(?:#.*)?$/.exec(linha);
    if (m) campos[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return campos;
}

const hoje = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
})();
const ehData = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "") && !Number.isNaN(Date.parse(s));
const preenchido = (s) => typeof s === "string" && s.trim() !== "" && !/[<>]/.test(s);

function idsUsados() {
  const usados = new Set();
  if (!existsSync(ARQ_USOS)) return usados;
  for (const l of readFileSync(ARQ_USOS, "utf8").split(/\r?\n/)) {
    if (!l.trim()) continue;
    try { usados.add(JSON.parse(l).id); } catch { /* linha ruim é ignorada */ }
  }
  return usados;
}

function aprovacoes() {
  if (!existsSync(DIR_APROVADOS)) return [];
  const lista = [];
  for (const nome of readdirSync(DIR_APROVADOS)) {
    if (!/\.md$/i.test(nome) || nome.startsWith("_")) continue;
    let c;
    try { c = lerCampos(readFileSync(join(DIR_APROVADOS, nome), "utf8")); } catch { continue; }
    lista.push({ ...c, _arquivo: nome });
  }
  return lista;
}

function valida(a, alvo, usados, emUso) {
  if (a.status !== "aprovado") return "status diferente de 'aprovado'";
  if (a.acao !== "merge-pr") return "acao diferente de 'merge-pr'";
  if (!/^BYP-\d{4}-\d{2}-\d{2}-\d{2,}$/.test(a.id || "")) return "id fora do padrão BYP-AAAA-MM-DD-NN";
  if (numeroDoPr(a.alvo) !== alvo) return "alvo não é este PR";
  for (const campo of ["solicitante_executor", "solicitante_agente", "autorizador"]) {
    if (!preenchido(a[campo])) return `campo '${campo}' vazio ou com marcador do modelo`;
  }
  if (!ehData(a.autorizado_em) || !ehData(a.expira_em)) return "datas autorizado_em/expira_em inválidas";
  if (hoje < a.autorizado_em) return "autorização ainda não vigente";
  if (hoje > a.expira_em) return "autorização expirada";
  if (usados.has(a.id) || emUso.has(a.id)) return "uso único já consumido";
  return null;
}

// ---------- decisão ----------
const merges = analisar(semHeredoc(cmd));
if (merges.length === 0) process.exit(0);

const semAlvo = merges.find((m) => m.alvo === null);
if (semAlvo) {
  bloquear(
    `BLOQUEADO: merge de PR por agente (${semAlvo.rotulo}) sem número de PR identificável no comando. ` +
      "Merge é decisão humana (GOVERNANCE.md §2.7). Para um bypass autorizado, o comando precisa trazer o número ou a URL do PR " +
      "e existir registro aprovado em docs/bypass/aprovados/ (docs/bypass/README.md)."
  );
}

let usados;
try {
  usados = idsUsados();
} catch (e) {
  bloquear(`BLOQUEADO: não foi possível ler docs/bypass/USOS.jsonl (${e.code || e.message}). Sem o registro de usos não há como garantir uso único.`);
}
const emUso = new Set();
const liberados = [];
const motivos = [];
for (const m of merges) {
  let achou = null;
  const razoes = [];
  for (const a of aprovacoes()) {
    const r = valida(a, m.alvo, usados, emUso);
    if (r === null) { achou = a; break; }
    if (numeroDoPr(a.alvo) === m.alvo) razoes.push(`${a._arquivo}: ${r}`);
  }
  if (!achou) {
    motivos.push(`PR ${m.alvo}${razoes.length ? " — " + razoes.join("; ") : " — nenhum registro aprovado"}`);
  } else {
    emUso.add(achou.id);
    liberados.push({ a: achou, m });
  }
}

if (motivos.length) {
  bloquear(
    "BLOQUEADO: merge de PR por agente exige bypass autorizado pelo Tech Lead e registrado (GOVERNANCE.md §2.7 e §6.5).\n" +
      motivos.map((x) => "  - " + x).join("\n") +
      "\nComo pedir: o executor abre o pedido em docs/bypass/pedidos/ (modelo _TEMPLATE-pedido.md); o Tech Lead aprova " +
      "copiando para docs/bypass/aprovados/ com status: aprovado. Cada aprovação vale para um único uso. " +
      "Não contorne: trava que dispara não se reformula (GOVERNANCE.md §6.3)."
  );
}

// Registro do uso — sem ele, não há bypass.
try {
  mkdirSync(join(raiz, "docs", "bypass"), { recursive: true });
  const ts = new Date().toISOString();
  const linhas = liberados.map(({ a, m }) =>
    JSON.stringify({
      ts,
      id: a.id,
      acao: a.acao,
      alvo: m.alvo,
      executor: a.solicitante_executor,
      agente: a.solicitante_agente,
      autorizador: a.autorizador,
      regra: a.regra || "",
      comando: cmd.replace(/\s+/g, " ").slice(0, 200),
    })
  );
  appendFileSync(ARQ_USOS, linhas.join("\n") + "\n");
} catch (e) {
  bloquear(`BLOQUEADO: não foi possível gravar o uso do bypass em docs/bypass/USOS.jsonl (${e.code || e.message}). Sem registro, sem bypass.`);
}
process.exit(0);
