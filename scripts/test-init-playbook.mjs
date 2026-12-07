#!/usr/bin/env node
// Suíte do scripts/init-playbook.mjs. Cada caso roda numa raiz temporária (os.tmpdir(), git init local) apontada por
// PLAYBOOK_ROOT: não toca o repositório real, não usa rede e não chama claude/gh reais (PLAYBOOK_INIT_CLAUDE_BIN e
// PLAYBOOK_INIT_GH_BIN apontam para inexistentes ou para scripts fake rodados pelo node).
// Uso: node scripts/test-init-playbook.mjs
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const INIT = resolve("scripts/init-playbook.mjs");
const base = mkdtempSync(join(tmpdir(), "init-playbook-"));
let n = 0;

const DENY = [
  "Bash(git push origin main:*)", "Bash(git push --force:*)", "Bash(rm -rf:*)",
  "Write(GOVERNANCE.md)", "Write(.claude/settings.json)", "Write(.claude/hooks/**)", "Read(./.env)",
];
const GITIGNORE_LINHAS = ["tasks/*/telemetry.jsonl*", ".claude/telemetry-spool.jsonl*", ".claude/context-budget.jsonl", ".playbook-update/", ".claude/settings.local.json"];
const hookCmd = (nome) => ({ hooks: [{ type: "command", command: `node .claude/hooks/${nome}.mjs` }] });
const settingsBase = (extra = {}) => ({
  permissions: { deny: DENY },
  hooks: { PreToolUse: [{ matcher: "Bash", ...hookCmd("block-dangerous-git") }] },
  ...extra,
});
const praticas = (quiet = { teste: "npm test", lint: "npm run lint", analise: "npm run analyze" }, cru) => {
  const bloco = cru ?? JSON.stringify({ paralelismo_max_agentes: 4, comandos_quiet: quiet }, null, 2);
  return `# Stack\n\n<!-- orcamento-contexto:inicio -->\n\`\`\`json\n${bloco}\n\`\`\`\n<!-- orcamento-contexto:fim -->\n`;
};
const gravar = (raiz, rel, conteudo) => { const p = join(raiz, rel); mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, conteudo); };

// Raiz saudável; o parâmetro o remove ou troca partes.
function criaRaiz(o = {}) {
  const raiz = join(base, `r${++n}`);
  mkdirSync(raiz, { recursive: true });
  if (!o.semGit) {
    spawnSync("git", ["init", "-q"], { cwd: raiz });
    spawnSync("git", ["symbolic-ref", "HEAD", `refs/heads/${o.branch || "trabalho"}`], { cwd: raiz });
    if (o.origin) spawnSync("git", ["remote", "add", "origin", o.origin], { cwd: raiz });
  }
  if (!o.semSettings) gravar(raiz, ".claude/settings.json", typeof o.settings === "string" ? o.settings : JSON.stringify(o.settings || settingsBase()));
  if (!o.semHook) gravar(raiz, ".claude/hooks/block-dangerous-git.mjs", "// hook\n");
  if (!o.semGovernance) gravar(raiz, "GOVERNANCE.md", "# G\n");
  mkdirSync(join(raiz, "multi-agents"), { recursive: true });
  mkdirSync(join(raiz, "tasks", "_TEMPLATE"), { recursive: true });
  if (!o.semPraticas) gravar(raiz, "praticas/00-stack-e-defaults.md", o.praticas ?? praticas());
  if (o.gitignore !== null) gravar(raiz, ".gitignore", o.gitignore ?? `${GITIGNORE_LINHAS.join("\n")}\n`);
  if (o.semTasks) rmSync(join(raiz, "tasks"), { recursive: true, force: true });
  for (const [rel, c] of Object.entries(o.arquivos || {})) gravar(raiz, rel, c);
  return raiz;
}

const NAO_EXISTE = join(base, "nao-existe", process.platform === "win32" ? "bin.exe" : "bin");

function roda(raiz, args = ["--verificar"], env = {}) {
  const limpo = { ...process.env };
  delete limpo.PLAYBOOK_PLANO;
  const r = spawnSync(process.execPath, [INIT, ...args], {
    cwd: tmpdir(), encoding: "utf8", timeout: 120000,
    env: { ...limpo, PLAYBOOK_ROOT: raiz, PLAYBOOK_INIT_CLAUDE_BIN: NAO_EXISTE, PLAYBOOK_INIT_GH_BIN: NAO_EXISTE, ...env },
  });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* saída não JSON */ }
  const p = (id) => json && json.passos.find((x) => x.id === id);
  return { code: r.status, out: r.stdout + r.stderr, json, p, st: (id) => (p(id) ? p(id).status : undefined) };
}
const modoCheck = ["--verificar", "--rapido", "--sem-rede", "--json"];
const modoAplica = ["--rapido", "--sem-rede", "--json"];

function arvore(dir, rel = "") {
  const out = [];
  for (const nome of readdirSync(join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${nome}` : nome;
    if (nome === ".git") continue;
    out.push(r);
    if (statSync(join(dir, r)).isDirectory()) out.push(...arvore(dir, r));
  }
  return out;
}

// Scripts fake usados nos casos de integração.
const fakeExit = (codigo, texto) => `console.log(${JSON.stringify(texto)}); process.exit(${codigo});\n`;
const fakePlano = (verificar, gerar = 0) => `import { writeFileSync } from "node:fs";
const a = process.argv.slice(2);
if (a.includes("--verificar")) { console.log("fake plano verificar"); process.exit(${verificar}); }
writeFileSync("plano-chamado.json", JSON.stringify(a));
console.log("Plano: pro (fake)"); process.exit(${gerar});\n`;
const FAKE_GH = `const a = process.argv.slice(2).join(" ");
const caso = process.env.FAKE_GH_CASO || "protegida";
if (a === "--version") { console.log("gh version 9.9.9"); process.exit(0); }
if (a === "auth status") process.exit(caso === "sem-auth" ? 1 : 0);
if (/^api repos\\/acme\\/app --jq/.test(a)) { console.log("main"); process.exit(0); }
if (a === "api repos/acme/app/branches/main/protection") {
  if (caso === "desprotegida") { console.error("gh: Branch not protected (HTTP 404)"); process.exit(1); }
  if (caso === "sem-revisao") { console.log(JSON.stringify({ required_status_checks: {} })); process.exit(0); }
  console.log(JSON.stringify({ required_pull_request_reviews: { required_approving_review_count: 2 } })); process.exit(0);
}
console.error("fake gh: chamada inesperada: " + a); process.exit(1);\n`;
const FAKE_CLAUDE = `console.log("9.9.9 (Claude Code)");\n`;
const ghFake = (raiz, caso = "protegida") => {
  gravar(raiz, "fake-gh.mjs", FAKE_GH);
  return { PLAYBOOK_INIT_GH_BIN: process.execPath, PLAYBOOK_INIT_GH_ARGS: JSON.stringify([join(raiz, "fake-gh.mjs")]), FAKE_GH_CASO: caso };
};

const todos = (r) => r.json && r.json.passos;
const semFalha = (r) => r.json && r.json.passos.every((p) => p.status !== "FALHA");

const CASES = [
  // ---- raiz saudável e formato
  ["raiz saudável: sem FALHA, saída 0, JSON com passos e resumo", () => roda(criaRaiz(), modoCheck),
    (r) => r.code === 0 && semFalha(r) && r.json.resumo.falha === 0 && r.json.resumo.total === r.json.passos.length && Array.isArray(r.json.lembretes)],
  ["todo passo tem id, status válido e detalhe", () => roda(criaRaiz(), modoCheck),
    (r) => todos(r).every((p) => p.id && ["OK", "AVISO", "FALHA", "PULADO"].includes(p.status) && typeof p.detalhe === "string" && p.detalhe)],
  ["AVISO e FALHA trazem a ação corretiva", () => roda(criaRaiz({ settings: "{ quebrado" }), modoCheck),
    (r) => todos(r).filter((p) => p.status === "FALHA" || p.status === "AVISO").every((p) => p.acao)],
  ["modo texto: tabela, contagem e os 3 lembretes fixos", () => roda(criaRaiz(), ["--verificar", "--rapido", "--sem-rede"]),
    (r) => r.code === 0 && /Resumo: \d+ OK/.test(r.out) && /Abra o Claude Code na raiz do repo/.test(r.out) && /Reinicie as sessões/.test(r.out) && /não perguntar de novo para playbook-task/.test(r.out)],

  // ---- travas
  ["settings.json inválido → FALHA e saída 1", () => roda(criaRaiz({ settings: "{ quebrado" }), modoCheck),
    (r) => r.code === 1 && r.st("travas.json") === "FALHA" && r.st("travas.hooks") === "PULADO"],
  ["hook registrado sem arquivo → FALHA", () => roda(criaRaiz({ semHook: true }), modoCheck),
    (r) => r.code === 1 && r.st("travas.hooks") === "FALHA" && /block-dangerous-git/.test(r.p("travas.hooks").detalhe)],
  ["deny faltando → FALHA citando o padrão", () => roda(criaRaiz({ settings: settingsBase({ permissions: { deny: DENY.filter((d) => d !== "Bash(rm -rf:*)") } }) }), modoCheck),
    (r) => r.code === 1 && r.st("travas.deny") === "FALHA" && r.p("travas.deny").detalhe.includes("Bash(rm -rf:*)")],
  ["sem permissions.deny nenhum → FALHA", () => roda(criaRaiz({ settings: { hooks: settingsBase().hooks } }), modoCheck),
    (r) => r.st("travas.deny") === "FALHA"],
  ["hook .sh duplicado de .mjs → AVISO informativo e nada removido", () => {
    const raiz = criaRaiz({ arquivos: { ".claude/hooks/block-dangerous-git.sh": "#!/bin/sh\n" } });
    const r = roda(raiz, modoCheck); r.existe = existsSync(join(raiz, ".claude/hooks/block-dangerous-git.sh")); return r;
  }, (r) => r.code === 0 && r.st("travas.legado") === "AVISO" && /legado/i.test(r.p("travas.legado").acao) && r.existe],
  ["hook .sh sem par .mjs não conta como legado", () => roda(criaRaiz({ arquivos: { ".claude/hooks/so-sh.sh": "#!/bin/sh\n" } }), modoCheck),
    (r) => r.st("travas.legado") === "OK"],

  // ---- estrutura do repositório
  ["sem settings.json → FALHA em repo.estrutura", () => roda(criaRaiz({ semSettings: true }), modoCheck),
    (r) => r.code === 1 && r.st("repo.estrutura") === "FALHA" && r.st("travas.json") === "PULADO"],
  ["sem GOVERNANCE.md → FALHA", () => roda(criaRaiz({ semGovernance: true }), modoCheck),
    (r) => r.code === 1 && r.st("repo.estrutura") === "FALHA"],
  ["raiz que não é repo git → FALHA", () => roda(criaRaiz({ semGit: true }), modoCheck),
    (r) => r.code === 1 && r.st("repo.git") === "FALHA" && r.st("repo.origin") === "PULADO"],
  ["sem remote origin → AVISO; com origin → OK", () => ({ a: roda(criaRaiz(), modoCheck), b: roda(criaRaiz({ origin: "https://github.com/acme/app.git" }), modoCheck) }),
    (r) => r.a.st("repo.origin") === "AVISO" && r.b.st("repo.origin") === "OK"],
  ["branch main → AVISO (trabalho nasce em branch); branch de trabalho → OK", () => ({ a: roda(criaRaiz({ branch: "main" }), modoCheck), b: roda(criaRaiz({ branch: "feat/x" }), modoCheck) }),
    (r) => r.a.st("repo.branch") === "AVISO" && /GOVERNANCE §2\.1/.test(r.a.p("repo.branch").detalhe) && r.b.st("repo.branch") === "OK"],

  // ---- orçamento de contexto (praticas/00)
  ["comandos_quiet vazio → AVISO listando os três", () => roda(criaRaiz({ praticas: praticas({ teste: "", lint: "", analise: "" }) }), modoCheck),
    (r) => r.code === 0 && r.st("praticas.orcamento") === "AVISO" && /teste, lint, analise/.test(r.p("praticas.orcamento").detalhe) && /ONBOARDING §2 passo 6/.test(r.p("praticas.orcamento").acao)],
  ["comandos_quiet parcial → AVISO só com os vazios", () => roda(criaRaiz({ praticas: praticas({ teste: "npm test", lint: "", analise: "  " }) }), modoCheck),
    (r) => r.st("praticas.orcamento") === "AVISO" && /lint, analise/.test(r.p("praticas.orcamento").detalhe) && !/teste/.test(r.p("praticas.orcamento").detalhe.split(":")[1])],
  ["comandos_quiet preenchido → OK", () => roda(criaRaiz(), modoCheck),
    (r) => r.st("praticas.orcamento") === "OK"],
  ["bloco JSON inválido → FALHA", () => roda(criaRaiz({ praticas: praticas(undefined, "{ \"a\": ") }), modoCheck),
    (r) => r.code === 1 && r.st("praticas.orcamento") === "FALHA"],
  ["praticas/00 com CRLF é lido", () => roda(criaRaiz({ praticas: praticas().replace(/\n/g, "\r\n") }), modoCheck),
    (r) => r.st("praticas.orcamento") === "OK"],
  ["praticas/00 sem os marcadores → AVISO", () => roda(criaRaiz({ praticas: "# sem bloco\n" }), modoCheck),
    (r) => r.st("praticas.orcamento") === "AVISO"],

  // ---- .gitignore
  [".gitignore sem as linhas + --verificar → AVISO e arquivo intacto", () => {
    const raiz = criaRaiz({ gitignore: "node_modules/\n" });
    const r = roda(raiz, modoCheck); r.depois = readFileSync(join(raiz, ".gitignore"), "utf8"); return r;
  }, (r) => r.st("trabalho.gitignore") === "AVISO" && r.depois === "node_modules/\n"],
  [".gitignore sem as linhas, sem --verificar → acrescenta com o comentário; 2ª execução não duplica", () => {
    const raiz = criaRaiz({ gitignore: "node_modules/\n" });
    const a = roda(raiz, modoAplica); const t1 = readFileSync(join(raiz, ".gitignore"), "utf8");
    const b = roda(raiz, modoAplica); const t2 = readFileSync(join(raiz, ".gitignore"), "utf8");
    return { a, b, t1, t2 };
  }, (r) => r.a.st("trabalho.gitignore") === "OK" && GITIGNORE_LINHAS.every((l) => r.t1.split("\n").filter((x) => x === l).length === 1)
      && r.t1.startsWith("node_modules/\n") && r.t1.includes("# Spool da telemetria do playbook (docs/ADR-008)") && r.b.st("trabalho.gitignore") === "OK" && r.t1 === r.t2],
  [".gitignore com CRLF → CRLF preservado, sem LF solto", () => {
    const raiz = criaRaiz({ gitignore: "node_modules/\r\ndist/\r\n" });
    roda(raiz, modoAplica); return { t: readFileSync(join(raiz, ".gitignore"), "utf8") };
  }, (r) => r.t.startsWith("node_modules/\r\ndist/\r\n") && r.t.includes("\r\n.playbook-update/\r\n") && !/[^\r]\n/.test(r.t)],
  [".gitignore com LF → continua sem CR", () => {
    const raiz = criaRaiz({ gitignore: "node_modules/\n" });
    roda(raiz, modoAplica); return { t: readFileSync(join(raiz, ".gitignore"), "utf8") };
  }, (r) => !r.t.includes("\r")],
  [".gitignore parcial → acrescenta só as que faltam", () => {
    const raiz = criaRaiz({ gitignore: `.playbook-update/\n${GITIGNORE_LINHAS[0]}\n` });
    roda(raiz, modoAplica); return { t: readFileSync(join(raiz, ".gitignore"), "utf8") };
  }, (r) => r.t.split("\n").filter((x) => x === ".playbook-update/").length === 1 && r.t.includes(".claude/context-budget.jsonl") && r.t.includes(".claude/telemetry-spool.jsonl*")],
  [".gitignore sem quebra de linha final → não cola na última linha", () => {
    const raiz = criaRaiz({ gitignore: "node_modules/" });
    roda(raiz, modoAplica); return { t: readFileSync(join(raiz, ".gitignore"), "utf8") };
  }, (r) => r.t.startsWith("node_modules/\n") && r.t.split("\n").includes(".playbook-update/")],
  [".gitignore ausente → criado fora de --verificar, não criado em --verificar", () => {
    const a = criaRaiz({ gitignore: null }); const b = criaRaiz({ gitignore: null });
    roda(a, modoCheck); roda(b, modoAplica);
    return { criadoVerificar: existsSync(join(a, ".gitignore")), criadoAplica: existsSync(join(b, ".gitignore")) };
  }, (r) => !r.criadoVerificar && r.criadoAplica],

  // ---- tasks/ e docs/bypass/
  ["tasks/ criada fora de --verificar", () => { const raiz = criaRaiz({ semTasks: true }); const r = roda(raiz, modoAplica); r.existe = existsSync(join(raiz, "tasks")); return r; },
    (r) => r.existe && r.st("trabalho.tasks") === "OK"],
  ["tasks/ NÃO criada em --verificar (AVISO)", () => { const raiz = criaRaiz({ semTasks: true }); const r = roda(raiz, modoCheck); r.existe = existsSync(join(raiz, "tasks")); return r; },
    (r) => !r.existe && r.st("trabalho.tasks") === "AVISO"],
  ["--verificar não grava nada na raiz", () => {
    const raiz = criaRaiz({ semTasks: true, gitignore: "x\n", arquivos: { "docs/patches/bypass-gate.mjs": "//\n" } });
    const antes = arvore(raiz).join("|"), gi = readFileSync(join(raiz, ".gitignore"), "utf8");
    roda(raiz, modoCheck);
    return { antes, depois: arvore(raiz).join("|"), gi, giDepois: readFileSync(join(raiz, ".gitignore"), "utf8") };
  }, (r) => r.antes === r.depois && r.gi === r.giDepois],

  // ---- bypass (ADR-011)
  ["patch de bypass sem o hook → AVISO pendente", () => roda(criaRaiz({ arquivos: { "docs/patches/bypass-gate.mjs": "//\n", "docs/bypass/pedidos/.gitkeep": "", "docs/bypass/aprovados/.gitkeep": "" } }), modoCheck),
    (r) => r.code === 0 && r.st("bypass") === "AVISO" && /pendente de aplicação pelo Tech Lead/.test(r.p("bypass").detalhe) && /docs\/patches\/README\.md/.test(r.p("bypass").detalhe)],
  ["hook de bypass existente mas não registrado → FALHA", () => roda(criaRaiz({ arquivos: { ".claude/hooks/bypass-gate.mjs": "//\n", "docs/bypass/pedidos/.gitkeep": "", "docs/bypass/aprovados/.gitkeep": "" } }), modoCheck),
    (r) => r.code === 1 && r.st("bypass") === "FALHA" && /não está registrado/.test(r.p("bypass").detalhe)],
  ["hook de bypass existente e registrado → OK", () => {
    const s = settingsBase(); s.hooks.PreToolUse.push({ matcher: "Bash", ...hookCmd("bypass-gate") });
    return roda(criaRaiz({ settings: s, arquivos: { ".claude/hooks/bypass-gate.mjs": "//\n", "docs/bypass/pedidos/.gitkeep": "", "docs/bypass/aprovados/.gitkeep": "" } }), modoCheck);
  }, (r) => r.code === 0 && r.st("bypass") === "OK"],
  ["sem ADR-011 no repositório → PULADO", () => roda(criaRaiz(), modoCheck),
    (r) => r.st("bypass") === "PULADO"],
  ["docs/bypass/{pedidos,aprovados} criadas com .gitkeep fora de --verificar; não em --verificar", () => {
    const arqs = { "docs/patches/bypass-gate.mjs": "//\n" };
    const a = criaRaiz({ arquivos: arqs }), b = criaRaiz({ arquivos: arqs });
    const ra = roda(a, modoCheck), rb = roda(b, modoAplica);
    return { ra, rb, vA: existsSync(join(a, "docs/bypass/pedidos")), vB: existsSync(join(b, "docs/bypass/pedidos/.gitkeep")) && existsSync(join(b, "docs/bypass/aprovados/.gitkeep")) };
  }, (r) => !r.vA && r.vB && r.ra.st("bypass") === "AVISO"],
  ["diretório de bypass existente não é tocado (arquivo dentro preservado)", () => {
    const raiz = criaRaiz({ arquivos: { "docs/patches/bypass-gate.mjs": "//\n", "docs/bypass/pedidos/BYP-1.md": "meu pedido\n" } });
    roda(raiz, modoAplica); return { t: readFileSync(join(raiz, "docs/bypass/pedidos/BYP-1.md"), "utf8"), tem: existsSync(join(raiz, "docs/bypass/aprovados/.gitkeep")) };
  }, (r) => r.t === "meu pedido\n" && r.tem],

  // ---- --otel, --ajuda, uso inválido
  ["--otel imprime as variáveis e não grava nada", () => {
    const raiz = criaRaiz({ semTasks: true, gitignore: null }); const antes = arvore(raiz).join("|");
    const r = roda(raiz, ["--otel"]); r.igual = arvore(raiz).join("|") === antes; return r;
  }, (r) => r.code === 0 && r.igual && /CLAUDE_CODE_ENABLE_TELEMETRY/.test(r.out) && /OTEL_METRICS_EXPORTER/.test(r.out) && /OTEL_LOGS_EXPORTER/.test(r.out) && /OTEL_EXPORTER_OTLP_ENDPOINT/.test(r.out)],
  ["--otel --json devolve as variáveis em JSON", () => roda(criaRaiz(), ["--otel", "--json"]),
    (r) => r.code === 0 && r.json && r.json.variaveis.CLAUDE_CODE_ENABLE_TELEMETRY === "1"],
  ["--ajuda sai 0 com o uso", () => roda(criaRaiz(), ["--ajuda"]),
    (r) => r.code === 0 && /Uso: node scripts\/init-playbook\.mjs/.test(r.out)],
  ["flag desconhecida sai 2", () => roda(criaRaiz(), ["--nao-existe"]),
    (r) => r.code === 2 && /desconhecida/.test(r.out)],
  ["--assento inválido sai 2; --plano sem valor sai 2", () => ({ a: roda(criaRaiz(), ["--assento", "gold"]), b: roda(criaRaiz(), ["--plano"]) }),
    (r) => r.a.code === 2 && r.b.code === 2],

  // ---- plano de assinatura (script fake em scripts/)
  ["plano: verificar 0 → OK", () => roda(criaRaiz({ arquivos: { "scripts/plano-assinatura.mjs": fakePlano(0) } }), modoCheck),
    (r) => r.st("plano") === "OK"],
  ["plano: verificar 3 → AVISO pedindo reinício", () => roda(criaRaiz({ arquivos: { "scripts/plano-assinatura.mjs": fakePlano(3) } }), modoCheck),
    (r) => r.st("plano") === "AVISO" && /Reinicie o Claude Code/.test(r.p("plano").acao)],
  ["plano: verificar 1 em --verificar → AVISO com o comando e nada gravado", () => {
    const raiz = criaRaiz({ arquivos: { "scripts/plano-assinatura.mjs": fakePlano(1) } });
    const r = roda(raiz, [...modoCheck, "--plano", "pro"]); r.chamou = existsSync(join(raiz, "plano-chamado.json")); return r;
  }, (r) => r.st("plano") === "AVISO" && /node scripts\/plano-assinatura\.mjs --plano pro/.test(r.p("plano").acao) && !r.chamou],
  ["plano: verificar 1 sem --verificar → roda o script repassando --plano/--assento", () => {
    const raiz = criaRaiz({ arquivos: { "scripts/plano-assinatura.mjs": fakePlano(1) } });
    const r = roda(raiz, [...modoAplica, "--plano", "team-standard", "--assento", "standard"]);
    r.args = existsSync(join(raiz, "plano-chamado.json")) ? JSON.parse(readFileSync(join(raiz, "plano-chamado.json"), "utf8")) : null; return r;
  }, (r) => r.st("plano") === "OK" && JSON.stringify(r.args) === JSON.stringify(["--plano", "team-standard", "--assento", "standard"])],
  ["plano: verificar 2 (ou 4) → AVISO com a mensagem do script", () => roda(criaRaiz({ arquivos: { "scripts/plano-assinatura.mjs": fakeExit(4, "ERRO: settings.local.json inválido") } }), modoCheck),
    (r) => r.st("plano") === "AVISO" && /settings\.local\.json inválido/.test(r.p("plano").detalhe)],
  ["plano: script ausente → PULADO", () => roda(criaRaiz(), modoCheck),
    (r) => r.st("plano") === "PULADO"],

  // ---- suítes (passo 8)
  ["--rapido pula as suítes", () => roda(criaRaiz({ arquivos: { "scripts/test-playbook-task.mjs": fakeExit(1, "x") } }), modoCheck),
    (r) => r.st("testes") === "PULADO" && r.code === 0],
  ["suíte que falha → FALHA com as últimas linhas da saída", () => {
    const linhas = Array.from({ length: 12 }, (_, i) => `linha ${i + 1}`).join("\n");
    return roda(criaRaiz({ arquivos: { "scripts/test-playbook-task.mjs": fakeExit(1, linhas) } }), ["--verificar", "--sem-rede", "--json"]);
  }, (r) => r.code === 1 && r.st("teste.test-playbook-task") === "FALHA" && r.p("teste.test-playbook-task").saida.includes("linha 12") && !r.p("teste.test-playbook-task").saida.includes("linha 1")],
  ["suítes que passam → OK; ausentes → PULADO", () => roda(criaRaiz({ arquivos: { "scripts/test-playbook-task.mjs": fakeExit(0, "ok") } }), ["--verificar", "--sem-rede", "--json"]),
    (r) => r.code === 0 && r.st("teste.test-playbook-task") === "OK" && r.st("teste.test-plano-assinatura") === "PULADO" && r.st("teste.hooks") === "PULADO"],
  ["suíte de hook roda com o hook como argumento; bypass-gate entra se par existe", () => {
    const eco = `import { writeFileSync } from "node:fs"; writeFileSync("hook-arg.txt", process.argv.slice(2).join("|")); process.exit(0);\n`;
    const raiz = criaRaiz({ arquivos: { "docs/patches/test-block-dangerous-git.mjs": eco, "docs/patches/test-bypass-gate.mjs": fakeExit(0, "ok"), ".claude/hooks/bypass-gate.mjs": "//\n" } });
    const r = roda(raiz, ["--verificar", "--sem-rede", "--json"]);
    r.arg = existsSync(join(raiz, "hook-arg.txt")) ? readFileSync(join(raiz, "hook-arg.txt"), "utf8") : null; return r;
  }, (r) => r.arg === ".claude/hooks/block-dangerous-git.mjs" && r.st("teste.block-dangerous-git") === "OK" && r.st("teste.bypass-gate") === "OK" && r.st("teste.check-reviewer-gate") === "PULADO"],
  ["suíte que sai 0 mas imprime 'falhou: N' → FALHA (as suítes de hook não saem com código ≠ 0)", () => {
    const t = `console.log("  passou: 3/5   falhou: 2"); process.exit(0);\n`;
    return roda(criaRaiz({ arquivos: { "docs/patches/test-block-dangerous-git.mjs": t } }), ["--verificar", "--sem-rede", "--json"]);
  }, (r) => r.code === 1 && r.st("teste.block-dangerous-git") === "FALHA" && /2 caso\(s\) falhando/.test(r.p("teste.block-dangerous-git").detalhe)],
  ["suíte de hook falha na produção mas o patch pendente passa 100% → AVISO (não FALHA)", () => {
    const t = `const h = process.argv[2]; console.log(h.includes("patches") ? "  passou: 5/5   falhou: 0" : "  passou: 3/5   falhou: 2"); process.exit(0);\n`;
    return roda(criaRaiz({ arquivos: { "docs/patches/test-block-dangerous-git.mjs": t, "docs/patches/block-dangerous-git.mjs": "// patch\n" } }), ["--verificar", "--sem-rede", "--json"]);
  }, (r) => r.code === 0 && r.st("teste.block-dangerous-git") === "AVISO" && /patch pendente/.test(r.p("teste.block-dangerous-git").detalhe) && /Tech Lead/.test(r.p("teste.block-dangerous-git").acao)],
  ["suíte de hook falha na produção e no patch pendente → FALHA", () => {
    const t = `console.log("  passou: 3/5   falhou: 2"); process.exit(0);\n`;
    return roda(criaRaiz({ arquivos: { "docs/patches/test-block-dangerous-git.mjs": t, "docs/patches/block-dangerous-git.mjs": "// patch\n" } }), ["--verificar", "--sem-rede", "--json"]);
  }, (r) => r.code === 1 && r.st("teste.block-dangerous-git") === "FALHA"],
  ["suíte de hook falha e o patch é idêntico à produção (nada pendente) → FALHA", () => {
    const t = `console.log("  passou: 3/5   falhou: 2"); process.exit(0);\n`;
    return roda(criaRaiz({ arquivos: { "docs/patches/test-block-dangerous-git.mjs": t, "docs/patches/block-dangerous-git.mjs": "// hook\n" } }), ["--verificar", "--sem-rede", "--json"]);
  }, (r) => r.code === 1 && r.st("teste.block-dangerous-git") === "FALHA"],
  ["suíte que passa mostra o resumo passou X/Y", () => {
    const t = `console.log("  passou: 7/7   falhou: 0"); process.exit(0);\n`;
    return roda(criaRaiz({ arquivos: { "docs/patches/test-block-dangerous-git.mjs": t } }), ["--verificar", "--sem-rede", "--json"]);
  }, (r) => r.st("teste.block-dangerous-git") === "OK" && /7\/7/.test(r.p("teste.block-dangerous-git").detalhe)],
  ["test-telemetry-emit nunca é executado", () => {
    const raiz = criaRaiz({ arquivos: { "docs/patches/test-telemetry-emit.mjs": `process.exit(1);\n`, ".claude/hooks/telemetry-emit.mjs": "//\n" } });
    return roda(raiz, ["--verificar", "--sem-rede", "--json"]);
  }, (r) => r.code === 0 && !todos(r).some((p) => /telemetry/.test(p.id))],

  // ---- claude / gh fakes e branch protection
  ["claude presente → OK com a versão; ausente → AVISO", () => {
    const a = criaRaiz(); gravar(a, "fake-claude.mjs", FAKE_CLAUDE);
    return { a: roda(a, modoCheck, { PLAYBOOK_INIT_CLAUDE_BIN: process.execPath, PLAYBOOK_INIT_CLAUDE_ARGS: JSON.stringify([join(a, "fake-claude.mjs")]) }), b: roda(criaRaiz(), modoCheck) };
  }, (r) => r.a.st("prereq.claude") === "OK" && /9\.9\.9/.test(r.a.p("prereq.claude").detalhe) && r.b.st("prereq.claude") === "AVISO"],
  ["--sem-rede pula gh, proteção e versão", () => roda(criaRaiz({ origin: "https://github.com/acme/app.git" }), modoCheck),
    (r) => r.st("prereq.gh") === "PULADO" && r.st("protecao") === "PULADO" && r.st("versao") === "PULADO"],
  ["gh ausente (sem --sem-rede) → AVISO e proteção PULADO", () => roda(criaRaiz({ origin: "https://github.com/acme/app.git" }), ["--verificar", "--rapido", "--json"]),
    (r) => r.code === 0 && r.st("prereq.gh") === "AVISO" && r.st("protecao") === "PULADO"],
  ["gh sem autenticação → AVISO", () => { const raiz = criaRaiz({ origin: "https://github.com/acme/app.git" }); return roda(raiz, ["--verificar", "--rapido", "--protecao", "--json"], ghFake(raiz, "sem-auth")); },
    (r) => r.st("prereq.gh") === "AVISO" && /gh auth login/.test(r.p("prereq.gh").acao) && r.st("protecao") === "PULADO"],
  ["branch protection ativa → OK com required_approving_review_count", () => { const raiz = criaRaiz({ origin: "git@github.com:acme/app.git" }); return roda(raiz, ["--verificar", "--rapido", "--protecao", "--json"], ghFake(raiz)); },
    (r) => r.st("protecao") === "OK" && /required_approving_review_count=2/.test(r.p("protecao").detalhe)],
  ["branch sem proteção (404) → AVISO apontando ONBOARDING §2 passo 5", () => { const raiz = criaRaiz({ origin: "https://github.com/acme/app.git" }); return roda(raiz, ["--verificar", "--rapido", "--protecao", "--json"], ghFake(raiz, "desprotegida")); },
    (r) => r.code === 0 && r.st("protecao") === "AVISO" && /ONBOARDING §2 passo 5/.test(r.p("protecao").acao) && /GOVERNANCE §2\.6/.test(r.p("protecao").acao)],
  ["proteção sem revisão obrigatória → AVISO", () => { const raiz = criaRaiz({ origin: "https://github.com/acme/app.git" }); return roda(raiz, ["--verificar", "--rapido", "--protecao", "--json"], ghFake(raiz, "sem-revisao")); },
    (r) => r.st("protecao") === "AVISO" && /sem aprovação obrigatória/.test(r.p("protecao").detalhe)],
  ["origin fora do github.com → proteção PULADO", () => { const raiz = criaRaiz({ origin: "https://gitlab.com/acme/app.git" }); return roda(raiz, ["--verificar", "--rapido", "--protecao", "--json"], ghFake(raiz)); },
    (r) => r.st("protecao") === "PULADO"],

  // ---- painel de gestão (gestao/projeto.json)
  ["sem gestao/ → gestao.projeto PULADO", () => roda(criaRaiz(), modoAplica),
    (r) => r.st("gestao.projeto") === "PULADO"],
  ["gestao/ sem projeto.json, --verificar → AVISO e não cria", () => {
    const raiz = criaRaiz({ origin: "https://github.com/acme/RagnarokIdle.git", arquivos: { "gestao/serve.mjs": "// painel\n" } });
    return { r: roda(raiz, modoCheck), existe: existsSync(join(raiz, "gestao", "projeto.json")) };
  }, ({ r, existe }) => r.st("gestao.projeto") === "AVISO" && !existe && /nome=RagnarokIdle/.test(r.p("gestao.projeto").detalhe) && /adr_prefixo=RI/.test(r.p("gestao.projeto").detalhe)],
  ["gestao/ sem projeto.json → cria com nome do origin, prefixo das iniciais e data", () => {
    const raiz = criaRaiz({ origin: "https://github.com/acme/RagnarokIdle.git", arquivos: { "gestao/serve.mjs": "// painel\n" } });
    const r = roda(raiz, modoAplica);
    return { r, j: JSON.parse(readFileSync(join(raiz, "gestao", "projeto.json"), "utf8")) };
  }, ({ r, j }) => r.st("gestao.projeto") === "OK" && j.nome === "RagnarokIdle" && j.adr_prefixo === "RI"
      && /^\d{4}-\d{2}-\d{2}$/.test(j.atualizado) && Array.isArray(j.fases) && j.fases.length > 0 && Array.isArray(j.pendencias_manuais)],
  ["package.json vence o origin; template preserva fases e troca nome", () => {
    const tpl = JSON.stringify({ nome: "NomeDoProjeto", adr_prefixo: "XX", atualizado: "AAAA-MM-DD", fases: [{ id: 0, nome: "F0", status: "pendente", itens: [] }], aprovacoes: [], pendencias_manuais: [] });
    const raiz = criaRaiz({ origin: "https://github.com/acme/outro.git", arquivos: { "gestao/serve.mjs": "//\n", "gestao/projeto.template.json": tpl, "package.json": JSON.stringify({ name: "@acme/meu-app-legal" }) } });
    roda(raiz, modoAplica);
    return JSON.parse(readFileSync(join(raiz, "gestao", "projeto.json"), "utf8"));
  }, (j) => j.nome === "meu-app-legal" && j.adr_prefixo === "MAL" && j.fases[0].nome === "F0"],
  ["--nome e --prefixo-adr vencem a detecção; nome de uma palavra vira até 4 letras", () => {
    const a = criaRaiz({ arquivos: { "gestao/serve.mjs": "//\n" } });
    roda(a, [...modoAplica, "--nome", "Acme", "--prefixo-adr", "ac"]);
    const b = criaRaiz({ arquivos: { "gestao/serve.mjs": "//\n", "package.json": JSON.stringify({ name: "acme" }) } });
    roda(b, modoAplica);
    const ler = (raiz) => JSON.parse(readFileSync(join(raiz, "gestao", "projeto.json"), "utf8"));
    return { a: ler(a), b: ler(b) };
  }, ({ a, b }) => a.nome === "Acme" && a.adr_prefixo === "AC" && b.nome === "acme" && b.adr_prefixo === "ACME"],
  ["projeto.json existente não é sobrescrito", () => {
    const conteudo = JSON.stringify({ nome: "Meu", adr_prefixo: "MY", fases: [] });
    const raiz = criaRaiz({ arquivos: { "gestao/serve.mjs": "//\n", "gestao/projeto.json": conteudo } });
    const r = roda(raiz, modoAplica);
    return { r, igual: readFileSync(join(raiz, "gestao", "projeto.json"), "utf8") === conteudo };
  }, ({ r, igual }) => r.st("gestao.projeto") === "OK" && igual],
  ["projeto.json inválido → FALHA · ainda com nome do template → AVISO", () => ({
    a: roda(criaRaiz({ arquivos: { "gestao/serve.mjs": "//\n", "gestao/projeto.json": "{ quebrado" } }), modoCheck),
    b: roda(criaRaiz({ arquivos: { "gestao/serve.mjs": "//\n", "gestao/projeto.json": JSON.stringify({ nome: "NomeDoProjeto", adr_prefixo: "XX", fases: [] }) } }), modoCheck),
  }), (r) => r.a.st("gestao.projeto") === "FALHA" && r.a.code === 1 && r.b.st("gestao.projeto") === "AVISO"],
  ["repo do próprio playbook (docs/COMPETENCIA.md) → gestao.projeto PULADO e nada criado", () => {
    const raiz = criaRaiz({ arquivos: { "gestao/serve.mjs": "//\n", "docs/COMPETENCIA.md": "# C\n" } });
    return { r: roda(raiz, modoAplica), existe: existsSync(join(raiz, "gestao", "projeto.json")) };
  }, ({ r, existe }) => r.st("gestao.projeto") === "PULADO" && !existe],
  ["--prefixo-adr inválido → saída 2", () => roda(criaRaiz(), [...modoCheck, "--prefixo-adr", "1-x"]),
    (r) => r.code === 2],

  ["sem --protecao → proteção PULADO, mesmo com gh e origin no GitHub", () => { const raiz = criaRaiz({ origin: "https://github.com/acme/app.git" }); return roda(raiz, ["--verificar", "--rapido", "--json"], ghFake(raiz, "desprotegida")); },
    (r) => r.st("protecao") === "PULADO" && /só sob pedido/.test(r.p("protecao").detalhe)],

  // ---- versão do playbook (playbook-update fake)
  ["versão: 0 → OK · 10 → AVISO · 11 → AVISO · 12 → PULADO", () => {
    const f = (c, t) => roda(criaRaiz({ arquivos: { "scripts/playbook-update.mjs": fakeExit(c, t) } }), ["--verificar", "--rapido", "--json"]);
    return { a: f(0, "em dia"), b: f(10, "versão diferente"), c: f(11, "sem registro"), d: f(12, "sem rede") };
  }, (r) => r.a.st("versao") === "OK" && r.b.st("versao") === "AVISO" && /--baixar/.test(r.b.p("versao").acao)
      && r.c.st("versao") === "AVISO" && /--registrar/.test(r.c.p("versao").acao) && r.d.st("versao") === "PULADO" && r.d.code === 0],
];

let falhas = 0;
for (const [nome, executa, confere] of CASES) {
  let ok = false, extra = "";
  try { const r = executa(); ok = !!confere(r); if (!ok) extra = ` -> ${String((r && r.out) || JSON.stringify(r) || "").slice(0, 600)}`; }
  catch (e) { extra = ` -> exceção: ${e.message}`; }
  if (!ok) falhas++;
  console.log(`${ok ? "OK    " : "FALHA "} ${nome}${ok ? "" : extra}`);
}
rmSync(base, { recursive: true, force: true });
console.log(`\n${CASES.length - falhas}/${CASES.length} casos passaram.`);
process.exit(falhas ? 1 : 0);
