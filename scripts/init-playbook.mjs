#!/usr/bin/env node
// Inicializa uma máquina/projeto para trabalhar com o playbook: confere pré-requisitos, integridade das travas,
// estrutura de trabalho, plano de assinatura, orçamento de contexto, suítes de regressão, branch protection e versão.
// Idempotente e nunca destrutivo: não sobrescreve arquivo existente, não remove nada, não altera a proteção do GitHub.
// Fora de --verificar só faz o que é seguro e aditivo: cria tasks/ e docs/bypass/{pedidos,aprovados}/ se faltarem,
// acrescenta ao .gitignore as linhas do spool de telemetria que faltam, sem plano declarado roda plano-assinatura.mjs
// e, se houver gestao/ sem projeto.json, cria o projeto.json do painel com os dados do projeto atual.
// Nunca toca a zona protegida (GOVERNANCE.md §6.2: settings.json, hooks, workflows, agents, GOVERNANCE.md).
//
// Uso:
//   node scripts/init-playbook.mjs                  roda tudo e aplica o que é seguro
//   node scripts/init-playbook.mjs --verificar      só confere: não grava nada, não instala
//   node scripts/init-playbook.mjs --rapido         pula as suítes de teste (passo 8)
//   node scripts/init-playbook.mjs --sem-rede       pula gh, branch protection e playbook-update (passos 1-gh, 9 e 10)
//   node scripts/init-playbook.mjs --protecao       confere a branch protection no GitHub (passo 9; só roda quando pedido)
//   node scripts/init-playbook.mjs --plano <p>      repassado a scripts/plano-assinatura.mjs
//   node scripts/init-playbook.mjs --assento <a>    premium | standard; repassado a scripts/plano-assinatura.mjs
//   node scripts/init-playbook.mjs --nome <n>       nome do projeto no painel de gestão (default: package.json, origin ou pasta)
//   node scripts/init-playbook.mjs --prefixo-adr <p> prefixo dos ADRs no painel (default: iniciais do nome, ex.: RagnarokIdle → RI)
//   node scripts/init-playbook.mjs --json           saída JSON { passos: [{ id, status, detalhe }], resumo }
//   node scripts/init-playbook.mjs --otel           só imprime as variáveis de ambiente do piloto OpenTelemetry; não grava nada
//   node scripts/init-playbook.mjs --ajuda
//
// Status por passo: OK · AVISO · FALHA · PULADO. Saída: 0 sem FALHA · 1 com FALHA · 2 uso inválido.
// Raiz: PLAYBOOK_ROOT (usado nos testes) ou o diretório atual.
// Para teste (não dependem de claude/gh reais): PLAYBOOK_INIT_CLAUDE_BIN e PLAYBOOK_INIT_GH_BIN trocam o executável;
// PLAYBOOK_INIT_CLAUDE_ARGS e PLAYBOOK_INIT_GH_ARGS (array JSON) são argumentos postos antes dos de sempre
// (ex.: bin = node, args = ["fake-gh.mjs"]).
//
// Passo 8: suíte que falha contra a produção, mas cujo patch pendente (docs/patches/<hook>.mjs) passa 100%, vira AVISO
// (esperado até o Tech Lead aplicar o patch); sem patch que a feche, é FALHA.
//
// Fora do passo 8 de propósito: scripts de teste do telemetry-emit (docs/patches/test-telemetry-emit.mjs). Há falha
// conhecida no Windows (casos 11 e 12), que não indica trava quebrada; rode-o à mão no Linux/macOS ao aplicar o patch.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const RAIZ = resolve(process.env.PLAYBOOK_ROOT || process.cwd());

const USO = `Uso: node scripts/init-playbook.mjs [--verificar] [--rapido] [--sem-rede] [--protecao] [--plano <p>] [--assento premium|standard] [--nome <n>] [--prefixo-adr <p>] [--json]
       node scripts/init-playbook.mjs --otel     imprime as variáveis do piloto OpenTelemetry (não grava nada)
       node scripts/init-playbook.mjs --ajuda
Saída: 0 sem FALHA · 1 com FALHA · 2 uso inválido.`;

function sair(codigo, msg) { if (msg) console.log(msg); process.exit(codigo); }

// ---------------------------------------------------------------- argumentos
const BOOLEANAS = new Set(["--verificar", "--rapido", "--sem-rede", "--protecao", "--json", "--otel", "--ajuda"]);
const COM_VALOR = new Set(["--plano", "--assento", "--nome", "--prefixo-adr"]);
const opcoes = {};
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opcoes["--ajuda"] = true;
    else if (BOOLEANAS.has(a)) opcoes[a] = true;
    else if (COM_VALOR.has(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) sair(2, `${a} exige um valor.\n${USO}`);
      opcoes[a] = v; i++;
    } else sair(2, `Flag desconhecida: ${a}\n${USO}`);
  }
  if (opcoes["--assento"] && !["premium", "standard"].includes(opcoes["--assento"])) {
    sair(2, `--assento inválido: ${opcoes["--assento"]}. Use premium ou standard.\n${USO}`);
  }
  if (opcoes["--prefixo-adr"] && !/^[A-Za-z][A-Za-z0-9]{0,7}$/.test(opcoes["--prefixo-adr"])) {
    sair(2, `--prefixo-adr inválido: ${opcoes["--prefixo-adr"]}. Use de 1 a 8 letras/dígitos, começando por letra.\n${USO}`);
  }
}
const VERIFICAR = !!opcoes["--verificar"];
const RAPIDO = !!opcoes["--rapido"];
const SEM_REDE = !!opcoes["--sem-rede"];
const JSON_OUT = !!opcoes["--json"];

if (opcoes["--ajuda"]) sair(0, USO);

if (opcoes["--otel"]) {
  const vars = {
    CLAUDE_CODE_ENABLE_TELEMETRY: "1",
    OTEL_METRICS_EXPORTER: "console",            // ou otlp
    OTEL_LOGS_EXPORTER: "console",               // ou otlp
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4317",   // só vale com otlp
  };
  if (JSON_OUT) sair(0, JSON.stringify({ variaveis: vars }, null, 2));
  sair(0, [
    "Piloto OpenTelemetry do Claude Code: variáveis de ambiente (nada foi gravado; defina no seu shell ou perfil).",
    "",
    "  bash/zsh:     export CLAUDE_CODE_ENABLE_TELEMETRY=1",
    "                export OTEL_METRICS_EXPORTER=console     # ou otlp",
    "                export OTEL_LOGS_EXPORTER=console        # ou otlp",
    "                export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317   # só com otlp",
    "  PowerShell:   $env:CLAUDE_CODE_ENABLE_TELEMETRY = \"1\"",
    "                $env:OTEL_METRICS_EXPORTER = \"console\"   # ou otlp",
    "                $env:OTEL_LOGS_EXPORTER = \"console\"      # ou otlp",
    "                $env:OTEL_EXPORTER_OTLP_ENDPOINT = \"http://localhost:4317\"   # só com otlp",
    "",
    "console imprime no terminal (bom para ver o que sai); otlp envia ao coletor do ENDPOINT. Opcional: OTEL_EXPORTER_OTLP_PROTOCOL (grpc | http/json | http/protobuf).",
    "Reinicie o Claude Code depois de definir: as variáveis são lidas no startup.",
  ].join("\n"));
}

// ---------------------------------------------------------------- execução de comandos (sem shell)
const TIMEOUT_PADRAO_MS = 30000;
const TIMEOUT_SUITE_MS = 120000;

function argsDeEnv(nome) {
  const bruto = process.env[nome];
  if (!bruto) return [];
  try {
    const v = JSON.parse(bruto);
    if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v;
  } catch { /* cai no erro abaixo */ }
  return sair(2, `${nome} deve ser um array JSON de strings.`);
}
const CLAUDE = { bin: process.env.PLAYBOOK_INIT_CLAUDE_BIN || "claude", prefixo: argsDeEnv("PLAYBOOK_INIT_CLAUDE_ARGS") };
const GH = { bin: process.env.PLAYBOOK_INIT_GH_BIN || "gh", prefixo: argsDeEnv("PLAYBOOK_INIT_GH_ARGS") };

function spawn(bin, args, { timeout = TIMEOUT_PADRAO_MS, cwd = RAIZ } = {}) {
  const r = spawnSync(bin, args, {
    cwd, encoding: "utf8", timeout, shell: false, windowsHide: true, maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, PLAYBOOK_ROOT: RAIZ },
  });
  return {
    codigo: r.status,
    saida: `${r.stdout || ""}${r.stderr || ""}`,
    ausente: !!r.error && (r.error.code === "ENOENT" || r.error.code === "EINVAL"),
    estouro: !!r.error && r.error.code === "ETIMEDOUT",
    erro: r.error ? r.error.message : null,
  };
}

// No Windows, `claude` instalado por npm é claude.cmd: sem shell o Node não o acha. Resolve com `where` e chama via
// cmd.exe, só com argumentos fixos deste script.
function rodar({ bin, prefixo }, args, opts) {
  const todos = [...prefixo, ...args];
  const r = spawn(bin, todos, opts);
  const nu = !/[\\/]/.test(bin) && !/\.\w+$/.test(bin);
  if (r.ausente && process.platform === "win32" && nu) {
    const w = spawn("where", [bin]);
    const achado = w.codigo === 0 ? w.saida.split(/\r?\n/).map((l) => l.trim()).find((l) => /\.(cmd|bat)$/i.test(l)) : null;
    if (achado) return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/c", achado, ...todos], opts);
  }
  return r;
}
const git = (args) => spawn("git", args);
const node = (args, opts) => spawn(process.execPath, args, opts);
const primeiraLinha = (s) => (String(s).split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "");
const ultimasLinhas = (s, n = 8) => String(s).split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).slice(-n);
const aqui = (...p) => join(RAIZ, ...p);

// ---------------------------------------------------------------- registro dos passos
const passos = [];
function passo(id, status, detalhe, { acao, saida } = {}) {
  const p = { id, status, detalhe };
  if (acao) p.acao = acao;
  if (saida && saida.length) p.saida = saida;
  passos.push(p);
  return p;
}
const ok = (id, d) => passo(id, "OK", d);
const aviso = (id, d, acao) => passo(id, "AVISO", d, { acao });
const falha = (id, d, acao, saida) => passo(id, "FALHA", d, { acao, saida });
const pulado = (id, d) => passo(id, "PULADO", d);
const progresso = (msg) => { if (!JSON_OUT) process.stderr.write(`  ... ${msg}\n`); };

const COMANDO_INIT = "node scripts/init-playbook.mjs";

// ---------------------------------------------------------------- 1. pré-requisitos
const estado = { gh: false };

function passoPrereq() {
  const major = Number(process.versions.node.split(".")[0]);
  if (major >= 18) ok("prereq.node", `Node v${process.versions.node}`);
  else falha("prereq.node", `Node v${process.versions.node} (< 18)`, "Instale o Node 18 ou superior (https://nodejs.org) e rode de novo.");

  const g = git(["--version"]);
  if (g.codigo === 0) ok("prereq.git", primeiraLinha(g.saida));
  else falha("prereq.git", "git não encontrado no PATH", "Instale o Git (https://git-scm.com) e reabra o terminal.");

  if (SEM_REDE) pulado("prereq.gh", "--sem-rede");
  else {
    const v = rodar(GH, ["--version"]);
    if (v.ausente || v.codigo !== 0) {
      aviso("prereq.gh", "gh (GitHub CLI) não encontrado", "Instale o GitHub CLI (https://cli.github.com) e rode: gh auth login");
    } else {
      const a = rodar(GH, ["auth", "status"]);
      if (a.codigo === 0) { estado.gh = true; ok("prereq.gh", `${primeiraLinha(v.saida)}; autenticado`); }
      else aviso("prereq.gh", "gh presente, mas sem autenticação", "Rode: gh auth login");
    }
  }

  const c = rodar(CLAUDE, ["--version"]);
  if (c.ausente || c.codigo !== 0) {
    aviso("prereq.claude", "claude (Claude Code) não encontrado", "Instale o Claude Code (npm install -g @anthropic-ai/claude-code) e confira com: claude --version");
  } else ok("prereq.claude", `claude ${primeiraLinha(c.saida)}`);
}

// ---------------------------------------------------------------- 2. repositório
function passoRepositorio() {
  const repo = existsSync(aqui(".git"));
  if (repo) ok("repo.git", `${RAIZ} é repositório git`);
  else falha("repo.git", `${RAIZ} não é a raiz de um repositório git`, "Rode na raiz do repositório (git clone <url>) ou, para projeto novo: git init");

  const faltaCritica = [".claude/settings.json", "GOVERNANCE.md"].filter((p) => !existsSync(aqui(p)));
  const faltaOutra = [".claude", "multi-agents", "tasks/_TEMPLATE"].filter((p) => !existsSync(aqui(p)));
  if (faltaCritica.length) {
    falha("repo.estrutura", `faltam arquivos essenciais: ${faltaCritica.join(", ")}`, "Este diretório não é um projeto com o playbook. Copie o playbook (node scripts/playbook-update.mjs --baixar) ou rode na raiz certa.");
  } else if (faltaOutra.length) {
    aviso("repo.estrutura", `faltam: ${faltaOutra.join(", ")}`, "Restaure do playbook: node scripts/playbook-update.mjs --baixar (staging; nada é aplicado sozinho)");
  } else ok("repo.estrutura", ".claude/, settings.json, GOVERNANCE.md, multi-agents/ e tasks/_TEMPLATE/ presentes");

  if (!repo) {
    pulado("repo.origin", "sem repositório git");
    pulado("repo.branch", "sem repositório git");
    return;
  }
  const o = git(["remote", "get-url", "origin"]);
  if (o.codigo === 0 && primeiraLinha(o.saida)) ok("repo.origin", `origin = ${primeiraLinha(o.saida)}`);
  else aviso("repo.origin", "remote origin não configurado", "Rode: git remote add origin <url-do-repositório>");

  const b = git(["symbolic-ref", "--short", "HEAD"]);
  const branch = b.codigo === 0 ? primeiraLinha(b.saida) : null;
  if (!branch) aviso("repo.branch", "HEAD destacado (sem branch)", "Crie a branch de trabalho: git switch -c <tipo>/<descricao>");
  else if (branch === "main" || branch === "master") {
    aviso("repo.branch", `branch atual é ${branch}: trabalho nasce em branch (GOVERNANCE §2.1)`, "Rode: git switch -c <tipo>/<descricao>");
  } else ok("repo.branch", `branch ${branch}`);
}

// ---------------------------------------------------------------- 3. integridade das travas
const DENY_ESSENCIAIS = [
  "Bash(git push origin main:*)", "Bash(git push --force:*)", "Bash(rm -rf:*)",
  "Write(GOVERNANCE.md)", "Write(.claude/settings.json)", "Write(.claude/hooks/**)",
];

function lerSettings() {
  const p = aqui(".claude", "settings.json");
  if (!existsSync(p)) return { ausente: true };
  try { return { json: JSON.parse(readFileSync(p, "utf8")) }; }
  catch (e) { return { erro: e.message }; }
}

function comandosRegistrados(json) {
  const cmds = [];
  (function anda(n) {
    if (Array.isArray(n)) n.forEach(anda);
    else if (n && typeof n === "object") {
      if (typeof n.command === "string") cmds.push(n.command);
      Object.values(n).forEach(anda);
    }
  })(json && json.hooks);
  return cmds;
}

function hooksDeComandos(cmds) {
  const set = new Set();
  for (const c of cmds) {
    const m = /\bnode\b.*?\.claude[\\/]hooks[\\/]([\w.-]+\.mjs)/.exec(c);
    if (m) set.add(m[1]);
  }
  return [...set].sort();
}

function passoTravas(s) {
  if (s.ausente) {
    pulado("travas.json", ".claude/settings.json ausente (ver repo.estrutura)");
    pulado("travas.hooks", "sem settings.json");
    pulado("travas.deny", "sem settings.json");
  } else if (s.erro) {
    falha("travas.json", `.claude/settings.json não é JSON válido (${s.erro})`, "Restaure o arquivo: git restore .claude/settings.json (ou compare com o playbook). Edição é do Tech Lead, fora do Claude Code.");
    pulado("travas.hooks", "settings.json inválido");
    pulado("travas.deny", "settings.json inválido");
  } else {
    ok("travas.json", ".claude/settings.json é JSON válido");
    const nomes = hooksDeComandos(comandosRegistrados(s.json));
    const inexistentes = nomes.filter((n) => !existsSync(aqui(".claude", "hooks", n)));
    if (inexistentes.length) {
      falha("travas.hooks", `hook registrado sem arquivo: ${inexistentes.map((n) => `.claude/hooks/${n}`).join(", ")}`, "Restaure o(s) arquivo(s): git restore .claude/hooks/ (ou desregistre no settings.json, pelo Tech Lead). Sem o arquivo, o hook falha a cada chamada.");
    } else if (!nomes.length) {
      aviso("travas.hooks", "nenhum hook .mjs registrado em settings.json", "Confira o settings.json contra o do playbook (git diff); sem hooks, as travas não disparam.");
    } else ok("travas.hooks", `${nomes.length} hook(s) registrado(s), todos com arquivo (${nomes.join(", ")})`);

    const deny = Array.isArray(s.json.permissions && s.json.permissions.deny) ? s.json.permissions.deny : [];
    const faltam = DENY_ESSENCIAIS.filter((d) => !deny.includes(d));
    if (faltam.length) {
      falha("travas.deny", `permissions.deny sem: ${faltam.join(", ")}`, "Restaure o settings.json do playbook (git restore .claude/settings.json). Afrouxar deny é decisão do Tech Lead (GOVERNANCE §6.2).");
    } else ok("travas.deny", `permissions.deny contém os ${DENY_ESSENCIAIS.length} padrões essenciais`);
  }

  const dirHooks = aqui(".claude", "hooks");
  const arquivos = existsSync(dirHooks) ? readdirSync(dirHooks) : [];
  const duplicados = arquivos.filter((f) => f.endsWith(".sh") && arquivos.includes(f.replace(/\.sh$/, ".mjs"))).sort();
  if (duplicados.length) {
    aviso("travas.legado", `hooks .sh legados duplicados de .mjs: ${duplicados.join(", ")} (informativo)`, "Legado: remover via patch do Tech Lead (docs/patches/). Não remova daqui.");
  } else ok("travas.legado", "sem hooks .sh legados duplicados");
}

// ---------------------------------------------------------------- 4. bypass (ADR-012)
const ORDEM = { PULADO: 0, OK: 1, AVISO: 2, FALHA: 3 };

function passoBypass(s) {
  const patch = existsSync(aqui("docs", "patches", "bypass-gate.mjs"));
  const hook = existsSync(aqui(".claude", "hooks", "bypass-gate.mjs"));
  const dirs = ["pedidos", "aprovados"];
  const dirBypass = existsSync(aqui("docs", "bypass"));
  const partes = [];
  let status = "PULADO", acao;
  const sobe = (st, a) => { if (ORDEM[st] > ORDEM[status]) { status = st; acao = a; } };

  if (hook) {
    const registrado = s.json ? comandosRegistrados(s.json).some((c) => /bypass-gate\.mjs/.test(c)) : false;
    if (registrado) { partes.push("hook bypass-gate.mjs aplicado e registrado"); sobe("OK"); }
    else {
      partes.push("hook bypass-gate.mjs existe, mas não está registrado em settings.json");
      sobe("FALHA", "Registre em PreToolUse/Bash (docs/patches/settings.proposto.json) pelo Tech Lead, fora do Claude Code (docs/patches/README.md). Sem o registro o hook não dispara.");
    }
  } else if (patch) {
    partes.push("patch de bypass pendente de aplicação pelo Tech Lead (docs/patches/README.md)");
    sobe("AVISO", "O Tech Lead aplica docs/patches/bypass-gate.mjs em .claude/hooks/ e registra no settings.json (docs/patches/README.md).");
  } else partes.push("ADR-012 (bypass) não presente neste repositório");

  if (patch || hook || dirBypass) {
    const faltam = dirs.filter((d) => !existsSync(aqui("docs", "bypass", d)));
    if (!faltam.length) partes.push("docs/bypass/pedidos e aprovados presentes");
    else if (VERIFICAR) {
      partes.push(`faltam docs/bypass/${faltam.join(", docs/bypass/")}`);
      sobe("AVISO", `Rode sem --verificar: ${COMANDO_INIT}`);
    } else {
      try {
        for (const d of faltam) {
          mkdirSync(aqui("docs", "bypass", d), { recursive: true });
          writeFileSync(aqui("docs", "bypass", d, ".gitkeep"), "");
        }
        partes.push(`criou docs/bypass/${faltam.join(", docs/bypass/")} (com .gitkeep)`);
        sobe("OK");
      } catch (e) {
        partes.push(`não consegui criar docs/bypass/ (${e.message})`);
        sobe("FALHA", "Crie à mão docs/bypass/pedidos/ e docs/bypass/aprovados/ (cada um com .gitkeep).");
      }
    }
  }
  passo("bypass", status, partes.join("; "), { acao });
}

// ---------------------------------------------------------------- 5. estrutura de trabalho
const LINHAS_GITIGNORE = [
  "tasks/*/telemetry.jsonl*",
  ".claude/telemetry-spool.jsonl*",
  ".claude/context-budget.jsonl",
  ".playbook-update/",
  ".claude/settings.local.json",
];
const COMENTARIO_GITIGNORE = "# Spool da telemetria do playbook (docs/ADR-008)";

function passoTasks() {
  if (existsSync(aqui("tasks"))) return ok("trabalho.tasks", "tasks/ existe");
  if (VERIFICAR) return aviso("trabalho.tasks", "tasks/ não existe", `Rode sem --verificar (${COMANDO_INIT}) ou: mkdir tasks`);
  try { mkdirSync(aqui("tasks"), { recursive: true }); return ok("trabalho.tasks", "criou tasks/"); }
  catch (e) { return falha("trabalho.tasks", `não consegui criar tasks/ (${e.message})`, "Crie à mão: mkdir tasks"); }
}

function passoGitignore() {
  const p = aqui(".gitignore");
  const texto = existsSync(p) ? readFileSync(p, "utf8") : "";
  const presentes = new Set(texto.split(/\r?\n/).map((l) => l.trim()));
  const faltam = LINHAS_GITIGNORE.filter((l) => !presentes.has(l));
  if (!faltam.length) return ok("trabalho.gitignore", ".gitignore já tem as linhas do spool de telemetria");
  if (VERIFICAR) {
    return aviso("trabalho.gitignore", `.gitignore sem ${faltam.length} linha(s) do spool: ${faltam.join(", ")}`, `Rode sem --verificar (${COMANDO_INIT}) ou acrescente essas linhas ao .gitignore`);
  }
  // Preserva o fim de linha do arquivo (CRLF/LF); arquivo novo ou sem quebra definida usa LF.
  const crlf = (texto.match(/\r\n/g) || []).length;
  const lf = (texto.match(/\n/g) || []).length - crlf;
  const eol = crlf > lf ? "\r\n" : "\n";
  const abre = texto === "" ? "" : (/\n$/.test(texto) ? "" : eol) + eol;
  try {
    appendFileSync(p, `${abre}${COMENTARIO_GITIGNORE}${eol}${faltam.join(eol)}${eol}`);
    return ok("trabalho.gitignore", `acrescentou ao .gitignore: ${faltam.join(", ")}`);
  } catch (e) {
    return falha("trabalho.gitignore", `não consegui gravar o .gitignore (${e.message})`, `Acrescente à mão:\n${COMENTARIO_GITIGNORE}\n${faltam.join("\n")}`);
  }
}

// ---------------------------------------------------------------- 6. plano de assinatura
function passoPlano() {
  const script = aqui("scripts", "plano-assinatura.mjs");
  if (!existsSync(script)) return pulado("plano", "scripts/plano-assinatura.mjs ausente");
  const repasse = [...(opcoes["--plano"] ? ["--plano", opcoes["--plano"]] : []), ...(opcoes["--assento"] ? ["--assento", opcoes["--assento"]] : [])];
  const comando = ["node scripts/plano-assinatura.mjs", ...repasse].join(" ");
  const v = node([script, "--verificar"]);
  if (v.codigo === 0) return ok("plano", primeiraLinha(v.saida));
  if (v.codigo === 3) return aviso("plano", primeiraLinha(v.saida), "Reinicie o Claude Code: o env do settings carrega no startup.");
  if (v.codigo === 1) {
    if (VERIFICAR) return aviso("plano", "plano de assinatura não declarado nesta máquina", `Rode: ${comando}`);
    const g = node([script, ...repasse]);
    if (g.codigo === 0) return ok("plano", `${primeiraLinha(g.saida)} Reinicie as sessões do Claude Code.`);
    const dica = opcoes["--plano"] ? "" : " Se a detecção falhar, declare: node scripts/plano-assinatura.mjs --plano <pro|max|team-standard|team-premium|enterprise-standard|enterprise-premium|api>";
    return aviso("plano", primeiraLinha(g.saida) || "plano-assinatura.mjs não gravou o plano", `Rode à mão: ${comando}.${dica}`);
  }
  return aviso("plano", primeiraLinha(v.saida) || `plano-assinatura.mjs --verificar saiu com código ${v.codigo ?? "?"}`, `Rode: ${comando}`);
}

// ---------------------------------------------------------------- 7. praticas/00: orçamento de contexto
function passoOrcamento() {
  const arq = aqui("praticas", "00-stack-e-defaults.md");
  if (!existsSync(arq)) return aviso("praticas.orcamento", "praticas/00-stack-e-defaults.md ausente", "Restaure do playbook (git restore praticas/00-stack-e-defaults.md ou node scripts/playbook-update.mjs --baixar).");
  const texto = readFileSync(arq, "utf8");
  const m = /<!--\s*orcamento-contexto:inicio\s*-->\s*```json\s*([\s\S]*?)```\s*<!--\s*orcamento-contexto:fim\s*-->/.exec(texto);
  if (!m) return aviso("praticas.orcamento", "bloco orcamento-contexto (marcadores + ```json) não encontrado em praticas/00", "Restaure o bloco do playbook: os hooks e wrappers leem os limiares dele.");
  let cfg;
  try { cfg = JSON.parse(m[1]); }
  catch (e) { return falha("praticas.orcamento", `JSON do bloco orcamento-contexto inválido (${e.message})`, "Corrija o JSON em praticas/00-stack-e-defaults.md (vírgula, aspas) sem mudar os marcadores; o hook context-budget.mjs lê este bloco."); }
  const q = (cfg && typeof cfg.comandos_quiet === "object" && cfg.comandos_quiet) || {};
  const vazios = ["teste", "lint", "analise"].filter((k) => typeof q[k] !== "string" || !q[k].trim());
  if (vazios.length) return aviso("praticas.orcamento", `comandos_quiet vazio(s): ${vazios.join(", ")}`, "Preencha antes da primeira task (ONBOARDING §2 passo 6): comandos_quiet.teste/lint/analise em praticas/00-stack-e-defaults.md (sem pipe, && ou redirecionamento).");
  return ok("praticas.orcamento", "bloco JSON válido; comandos_quiet.teste/lint/analise preenchidos");
}

// ---------------------------------------------------------------- 7b. painel de gestão (gestao/projeto.json)
const PLACEHOLDER_NOME = "NomeDoProjeto";

function nomeDoProjeto() {
  if (opcoes["--nome"]) return { nome: opcoes["--nome"].trim(), origem: "--nome" };
  try {
    const pkg = JSON.parse(readFileSync(aqui("package.json"), "utf8"));
    if (pkg && typeof pkg.name === "string" && pkg.name.trim()) return { nome: pkg.name.replace(/^@[^/]+\//, "").trim(), origem: "package.json" };
  } catch { /* sem package.json ou inválido */ }
  const o = git(["remote", "get-url", "origin"]);
  const alvo = o.codigo === 0 ? /([^/:\s]+?)(?:\.git)?\/?$/.exec(primeiraLinha(o.saida)) : null;
  if (alvo && alvo[1]) return { nome: alvo[1], origem: "remote origin" };
  return { nome: basename(RAIZ), origem: "nome da pasta" };
}

// RagnarokIdle → RI · ragnarok-idle → RI · acme → ACME · my_cool_app → MCA
function prefixoAdr(nome) {
  if (opcoes["--prefixo-adr"]) return opcoes["--prefixo-adr"].toUpperCase();
  const palavras = String(nome).replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!palavras.length) return "ADR";
  const p = palavras.length >= 2 ? palavras.map((w) => w[0]).join("").slice(0, 5) : palavras[0].slice(0, 4);
  const limpo = p.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-Z]/.test(limpo) ? limpo : `P${limpo}`.slice(0, 5);
}

function hojeLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const PROJETO_PADRAO = {
  fases: [{ id: 0, nome: "Fundação", status: "andamento", itens: [
    { t: "Playbook inicializado (node scripts/init-playbook.mjs)", s: "feito" },
    { t: "Preencher praticas/00-stack-e-defaults.md", s: "pendente" },
    { t: "Branch protection em main (ONBOARDING §2 passo 5)", s: "pendente" },
  ] }],
  aprovacoes: [],
  pendencias_manuais: [],
};

function passoGestao() {
  const id = "gestao.projeto";
  if (!existsSync(aqui("gestao", "serve.mjs"))) return pulado(id, "gestao/ ausente (painel de gestão é opcional)");
  // docs/COMPETENCIA.md só existe no repo do próprio playbook (ONBOARDING §2): lá gestao/ é modelo, sem projeto.json.
  if (existsSync(aqui("docs", "COMPETENCIA.md"))) return pulado(id, "repo do próprio playbook: gestao/ é modelo (projeto.template.json)");
  const arq = aqui("gestao", "projeto.json");
  if (existsSync(arq)) {
    let j;
    try { j = JSON.parse(readFileSync(arq, "utf8")); }
    catch (e) { return falha(id, `gestao/projeto.json não é JSON válido (${e.message})`, "Corrija o JSON: o painel não carrega sem ele."); }
    const faltam = ["nome", "adr_prefixo", "fases"].filter((k) => j[k] === undefined || j[k] === "");
    if (j.nome === PLACEHOLDER_NOME) faltam.unshift("nome (ainda é o do template)");
    if (faltam.length) return aviso(id, `gestao/projeto.json sem: ${faltam.join(", ")}`, `Preencha à mão ou apague o arquivo e rode ${COMANDO_INIT} --nome <nome> para recriar.`);
    return ok(id, `gestao/projeto.json do projeto ${j.nome} (ADRs ${j.adr_prefixo}-DNN)`);
  }
  const { nome, origem } = nomeDoProjeto();
  const prefixo = prefixoAdr(nome);
  if (VERIFICAR) {
    return aviso(id, `gestao/projeto.json ausente; seria criado com nome=${nome} (${origem}) e adr_prefixo=${prefixo}`, `Rode sem --verificar: ${COMANDO_INIT} (ou --nome/--prefixo-adr para escolher)`);
  }
  let base = PROJETO_PADRAO;
  const tpl = aqui("gestao", "projeto.template.json");
  if (existsSync(tpl)) {
    try { base = JSON.parse(readFileSync(tpl, "utf8")); }
    catch (e) { aviso("gestao.template", `gestao/projeto.template.json inválido (${e.message}); usei o padrão do script`, "Corrija o template."); }
  }
  const { nome: _n, adr_prefixo: _p, atualizado: _a, ...resto } = base;
  const projeto = { nome, adr_prefixo: prefixo, atualizado: hojeLocal(), ...PROJETO_PADRAO, ...resto };
  try {
    writeFileSync(arq, `${JSON.stringify(projeto, null, 2)}\n`);
    return ok(id, `criou gestao/projeto.json: nome=${nome} (${origem}), adr_prefixo=${prefixo} (ADRs em docs/adr/${prefixo}-DNN-*.md)`);
  } catch (e) {
    return falha(id, `não consegui gravar gestao/projeto.json (${e.message})`, "Copie gestao/projeto.template.json para gestao/projeto.json e preencha nome e adr_prefixo.");
  }
}

// ---------------------------------------------------------------- 8. suítes de regressão
const HOOKS_COM_SUITE = ["block-dangerous-git", "check-reviewer-gate", "protect-guardrails", "context-budget"];

// Algumas suítes (block-dangerous-git, check-reviewer-gate, protect-guardrails) saem 0 mesmo com caso falhando e só
// imprimem "passou: X/Y   falhou: N". Por isso o resultado olha o código de saída E esse resumo.
function executarSuite(args) {
  const r = node(args, { timeout: TIMEOUT_SUITE_MS });
  const m = /passou:\s*(\d+)\/(\d+)\s+falhou:\s*(\d+)/i.exec(r.saida);
  const casosFalhos = m ? Number(m[3]) : 0;
  const resumo = m ? `${m[1]}/${m[2]} casos` : "";
  return { ...r, casosFalhos, resumo, passou: !r.estouro && r.codigo === 0 && casosFalhos === 0 };
}

function suite(id, args, rotulo, { patch } = {}) {
  progresso(`rodando ${rotulo}`);
  const r = executarSuite(args);
  if (r.estouro) return falha(id, `${rotulo} excedeu ${TIMEOUT_SUITE_MS / 1000} s`, `Rode à mão: node ${args.join(" ")}`);
  if (r.passou) return ok(id, `${rotulo} passou${r.resumo ? ` (${r.resumo})` : ""}`);
  const motivo = r.casosFalhos ? `${r.casosFalhos} caso(s) falhando${r.resumo ? ` (${r.resumo})` : ""}` : `código ${r.codigo ?? "?"}`;
  // Suíte já atualizada para um patch pendente falha contra a produção de propósito (docs/patches/README.md):
  // só vira AVISO se o patch pendente fecha 100% a mesma suíte; senão segue FALHA.
  if (patch) {
    progresso(`conferindo ${patch} contra a suíte`);
    const p = executarSuite([args[0], patch]);
    if (p.passou) {
      return aviso(id, `${rotulo} falhou (${motivo}), mas o patch pendente ${patch} passa a suíte inteira${p.resumo ? ` (${p.resumo})` : ""}`, `Esperado até o Tech Lead aplicar ${patch} em .claude/hooks/ (docs/patches/README.md). Depois rode: node ${args.join(" ")}`);
    }
  }
  return falha(id, `${rotulo} falhou (${motivo})`, `Rode à mão e leia a saída completa: node ${args.join(" ")}`, ultimasLinhas(r.saida));
}

// Patch pendente = docs/patches/<hook>.mjs existe e difere da versão em produção.
function patchPendente(h) {
  const rel = `docs/patches/${h}.mjs`, prod = aqui(".claude", "hooks", `${h}.mjs`);
  if (!existsSync(aqui(rel)) || !existsSync(prod)) return undefined;
  return readFileSync(aqui(rel)).equals(readFileSync(prod)) ? undefined : rel;
}

function passoSuites() {
  if (RAPIDO) return pulado("testes", "--rapido");
  for (const nome of ["test-playbook-task", "test-plano-assinatura"]) {
    const rel = `scripts/${nome}.mjs`;
    if (existsSync(aqui(rel))) suite(`teste.${nome}`, [rel], rel);
    else pulado(`teste.${nome}`, `${rel} ausente`);
  }
  if (!existsSync(aqui("docs", "patches"))) return pulado("teste.hooks", "docs/patches/ não existe");
  for (const h of [...HOOKS_COM_SUITE, "bypass-gate"]) {
    const t = `docs/patches/test-${h}.mjs`, hook = `.claude/hooks/${h}.mjs`;
    const temT = existsSync(aqui(t)), temH = existsSync(aqui(hook));
    if (temT && temH) suite(`teste.${h}`, [t, hook], `${t} contra ${hook}`, { patch: patchPendente(h) });
    else if (h !== "bypass-gate") pulado(`teste.${h}`, `par ${t} + ${hook} incompleto`);
  }
}

// ---------------------------------------------------------------- 9. branch protection (somente leitura)
function donoRepo(url) {
  const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url);
  return m ? { dono: m[1], repo: m[2] } : null;
}

function passoProtecao() {
  const id = "protecao";
  // Só sob pedido: em repo privado sem plano pago o GitHub nem permite proteção (HTTP 403), e o aviso viraria ruído.
  if (!opcoes["--protecao"]) return pulado(id, "validação da branch protection só sob pedido (--protecao)");
  if (SEM_REDE) return pulado(id, "--sem-rede");
  if (!estado.gh) return pulado(id, "gh ausente ou sem autenticação (ver prereq.gh)");
  const o = git(["remote", "get-url", "origin"]);
  if (o.codigo !== 0) return pulado(id, "sem remote origin");
  const alvo = donoRepo(primeiraLinha(o.saida));
  if (!alvo) return pulado(id, `origin não é um repositório do github.com (${primeiraLinha(o.saida)})`);
  const slug = `${alvo.dono}/${alvo.repo}`;

  let padrao = null;
  const d = rodar(GH, ["api", `repos/${slug}`, "--jq", ".default_branch"]);
  if (d.codigo === 0 && primeiraLinha(d.saida)) padrao = primeiraLinha(d.saida);
  if (!padrao) {
    const h = git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    if (h.codigo === 0) padrao = primeiraLinha(h.saida).replace(/^origin\//, "");
  }
  padrao = padrao || "main";

  const r = rodar(GH, ["api", `repos/${slug}/branches/${padrao}/protection`]);
  const ativar = "Ative a branch protection (ONBOARDING §2 passo 5; trava primária do GOVERNANCE §2.6).";
  if (r.codigo !== 0) {
    if (/not protected|404|not found/i.test(r.saida)) return aviso(id, `${slug}: branch ${padrao} sem proteção`, ativar);
    return aviso(id, `não consegui consultar a proteção de ${slug}@${padrao} (${primeiraLinha(r.saida) || r.erro || "sem saída"})`, `Confira o acesso: gh api repos/${slug}/branches/${padrao}/protection. ${ativar}`);
  }
  let j;
  try { j = JSON.parse(r.saida); } catch { return aviso(id, `resposta do gh api não é JSON (${slug}@${padrao})`, `Confira à mão: gh api repos/${slug}/branches/${padrao}/protection`); }
  const n = j && j.required_pull_request_reviews ? j.required_pull_request_reviews.required_approving_review_count : undefined;
  if (typeof n === "number" && n >= 1) return ok(id, `${slug}@${padrao} protegida; required_approving_review_count=${n}`);
  return aviso(id, `${slug}@${padrao} protegida, mas sem aprovação obrigatória (required_approving_review_count=${n ?? "ausente"})`, "Exija ao menos 1 aprovação de revisão no PR (ONBOARDING §2 passo 5; GOVERNANCE §2.6).");
}

// ---------------------------------------------------------------- 10. versão do playbook
function passoVersao() {
  const id = "versao";
  if (SEM_REDE) return pulado(id, "--sem-rede");
  const script = aqui("scripts", "playbook-update.mjs");
  if (!existsSync(script)) return pulado(id, "scripts/playbook-update.mjs ausente");
  const r = node([script, "--verificar"]);
  const msg = primeiraLinha(r.saida);
  if (r.codigo === 0) return ok(id, msg || "playbook em dia");
  if (r.codigo === 10) return aviso(id, msg, "Rode: node scripts/playbook-update.mjs --baixar (baixa para staging; nada é aplicado sozinho)");
  if (r.codigo === 11) return aviso(id, msg, "Se o projeto já está atualizado, rode: node scripts/playbook-update.mjs --registrar");
  if (r.codigo === 12) return pulado(id, msg || "sem rede");
  return aviso(id, msg || `playbook-update.mjs saiu com código ${r.codigo ?? "?"}`, "Rode à mão: node scripts/playbook-update.mjs --verificar");
}

// ---------------------------------------------------------------- execução
passoPrereq();
passoRepositorio();
const settings = lerSettings();
passoTravas(settings);
passoBypass(settings);
passoTasks();
passoGitignore();
passoPlano();
passoOrcamento();
passoGestao();
passoSuites();
passoProtecao();
passoVersao();

// ---------------------------------------------------------------- 11. fecho
const contagem = { ok: 0, aviso: 0, falha: 0, pulado: 0 };
for (const p of passos) contagem[p.status.toLowerCase()]++;
const resumo = { raiz: RAIZ, modo: { verificar: VERIFICAR, rapido: RAPIDO, semRede: SEM_REDE }, total: passos.length, ...contagem };
const LEMBRETES = [
  "Abra o Claude Code na raiz do repo.",
  "Reinicie as sessões depois de mudar hooks/settings/plano.",
  "Na 1ª /task escolha 'não perguntar de novo para playbook-task'.",
];
const codigo = contagem.falha > 0 ? 1 : 0;

if (JSON_OUT) {
  console.log(JSON.stringify({ passos, resumo, lembretes: LEMBRETES }, null, 2));
} else {
  const largura = Math.max(...passos.map((p) => p.id.length));
  console.log(`\ninit-playbook${VERIFICAR ? " (--verificar: nada foi gravado)" : ""} · raiz: ${RAIZ}\n`);
  for (const p of passos) console.log(`${p.status.padEnd(7)} ${p.id.padEnd(largura)}  ${p.detalhe}`);
  const pend = passos.filter((p) => p.status === "AVISO" || p.status === "FALHA");
  if (pend.length) {
    console.log("\nAções corretivas:");
    for (const p of pend) {
      console.log(`  [${p.status}] ${p.id}: ${p.acao || "(sem ação definida)"}`);
      for (const l of p.saida || []) console.log(`      | ${l}`);
    }
  }
  console.log(`\nResumo: ${contagem.ok} OK · ${contagem.aviso} AVISO · ${contagem.falha} FALHA · ${contagem.pulado} PULADO (${passos.length} passos)`);
  console.log(contagem.falha ? "Resultado: FALHA — corrija os itens FALHA antes de começar." : "Resultado: sem FALHA.");
  console.log("\nLembretes:");
  for (const l of LEMBRETES) console.log(`  - ${l}`);
}
process.exit(codigo);
