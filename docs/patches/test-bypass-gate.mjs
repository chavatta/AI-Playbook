#!/usr/bin/env node
// Banco de casos para bypass-gate.mjs (merge de PR por agente só com bypass aprovado e registrado).
// Uso: node docs/patches/test-bypass-gate.mjs <caminho-do-hook>
// Cada caso roda numa raiz temporária (CLAUDE_PROJECT_DIR) com as aprovações que ele declara.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const HOOK = resolve(process.argv[2] || ".claude/hooks/bypass-gate.mjs");

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dia = (delta) => { const d = new Date(); d.setDate(d.getDate() + delta); return ymd(d); };

function aprovacao(o = {}) {
  const c = {
    id: "BYP-2026-11-28-01",
    regra: "GOVERNANCE §2.7",
    acao: "merge-pr",
    alvo: "42",
    solicitante_executor: "Ana Dev",
    solicitante_agente: "claude (sessao desktop)",
    autorizador: "Lucas TL",
    autorizado_em: dia(-1),
    expira_em: dia(1),
    status: "aprovado",
    ...o,
  };
  return "---\n" + Object.entries(c).map(([k, v]) => `${k}: ${v}`).join("\n") + "\n---\n\nCorpo livre.\n";
}

// [descricao, comando, aprovacoes (nome -> texto), esperado, checagem extra opcional]
const CASES = [
  // ---- sem aprovação: BLOCK ----
  ["gh pr merge sem registro", "gh pr merge 42", {}, "BLOCK"],
  ["gh pr merge --squash --delete-branch", "gh pr merge 42 --squash --delete-branch", {}, "BLOCK"],
  ["gh pr merge --admin", "gh pr merge 42 --admin", {}, "BLOCK"],
  ["gh pr merge --auto", "gh pr merge 42 --auto --squash", {}, "BLOCK"],
  ["gh pr merge sem número", "gh pr merge --squash", {}, "BLOCK"],
  ["gh pr merge por branch", "gh pr merge minha-branch", {}, "BLOCK"],
  ["gh pr merge por URL", "gh pr merge https://github.com/o/r/pull/42", {}, "BLOCK"],
  ["com -R antes do número", "gh pr merge -R o/r 42", {}, "BLOCK"],
  ["gh api merge", "gh api -X PUT repos/o/r/pulls/42/merge", {}, "BLOCK"],
  ["gh api graphql merge", "gh api graphql -f query='mutation { mergePullRequest(input:{pullRequestId:\"x\"}) { clientMutationId } }'", {}, "BLOCK"],
  ["curl direto na API", "curl -X PUT https://api.github.com/repos/o/r/pulls/42/merge", {}, "BLOCK"],
  ["encadeado com &&", "git status && gh pr merge 42", {}, "BLOCK"],
  ["depois de ;", "echo ok; gh pr merge 42", {}, "BLOCK"],
  ["em pipe/xargs", "echo 42 | xargs gh pr merge", {}, "BLOCK"],
  ["via bash -c", "bash -c 'gh pr merge 42'", {}, "BLOCK"],
  ["via sh -c aspas duplas", 'sh -c "gh pr merge 42 --squash"', {}, "BLOCK"],
  ["via eval", "eval gh pr merge 42", {}, "BLOCK"],
  ["wrapper env", "env GH_TOKEN=x gh pr merge 42", {}, "BLOCK"],
  ["wrapper sudo/timeout", "timeout 30 gh pr merge 42", {}, "BLOCK"],
  ["variável antes", "GH_PAGER= gh pr merge 42", {}, "BLOCK"],
  ["gh.exe com caminho", '"C:/Program Files/GitHub CLI/gh.exe" pr merge 42', {}, "BLOCK"],
  ["subshell", "(gh pr merge 42)", {}, "BLOCK"],
  ["heredoc executado por bash", "bash <<'EOF'\ngh pr merge 42\nEOF", {}, "BLOCK"],
  // ---- aprovação inválida: BLOCK ----
  ["aprovação de outro PR", "gh pr merge 42", { "a.md": aprovacao({ alvo: "43" }) }, "BLOCK"],
  ["status pedido (não aprovado)", "gh pr merge 42", { "a.md": aprovacao({ status: "pedido" }) }, "BLOCK"],
  ["status rejeitado", "gh pr merge 42", { "a.md": aprovacao({ status: "rejeitado" }) }, "BLOCK"],
  ["ação errada", "gh pr merge 42", { "a.md": aprovacao({ acao: "push-main" }) }, "BLOCK"],
  ["expirada", "gh pr merge 42", { "a.md": aprovacao({ autorizado_em: dia(-5), expira_em: dia(-1) }) }, "BLOCK"],
  ["ainda não vigente", "gh pr merge 42", { "a.md": aprovacao({ autorizado_em: dia(1), expira_em: dia(3) }) }, "BLOCK"],
  ["sem executor", "gh pr merge 42", { "a.md": aprovacao({ solicitante_executor: "" }) }, "BLOCK"],
  ["executor com marcador do modelo", "gh pr merge 42", { "a.md": aprovacao({ solicitante_executor: "<nome do dev>" }) }, "BLOCK"],
  ["sem autorizador", "gh pr merge 42", { "a.md": aprovacao({ autorizador: "" }) }, "BLOCK"],
  ["sem agente solicitante", "gh pr merge 42", { "a.md": aprovacao({ solicitante_agente: "" }) }, "BLOCK"],
  ["id fora do padrão", "gh pr merge 42", { "a.md": aprovacao({ id: "qualquer" }) }, "BLOCK"],
  ["data inválida", "gh pr merge 42", { "a.md": aprovacao({ expira_em: "amanhã" }) }, "BLOCK"],
  ["arquivo de modelo (_) ignorado", "gh pr merge 42", { "_TEMPLATE.md": aprovacao() }, "BLOCK"],
  ["arquivo sem front matter", "gh pr merge 42", { "a.md": "status: aprovado\nacao: merge-pr\nalvo: 42\n" }, "BLOCK"],
  ["dois merges, uma aprovação", "gh pr merge 42 && gh pr merge 43", { "a.md": aprovacao() }, "BLOCK"],
  ["uso já consumido", "gh pr merge 42", { "a.md": aprovacao() }, "BLOCK", { usos: '{"id":"BYP-2026-11-28-01"}\n' }],
  // ---- aprovação válida: ALLOW + registro ----
  ["aprovação válida", "gh pr merge 42", { "a.md": aprovacao() }, "ALLOW", { registra: "BYP-2026-11-28-01" }],
  ["aprovação válida com flags", "gh pr merge 42 --squash --delete-branch", { "a.md": aprovacao() }, "ALLOW", { registra: "BYP-2026-11-28-01" }],
  ["aprovação por URL do PR", "gh pr merge https://github.com/o/r/pull/42", { "a.md": aprovacao() }, "ALLOW", { registra: "BYP-2026-11-28-01" }],
  ["alvo da aprovação como URL", "gh pr merge 42", { "a.md": aprovacao({ alvo: "https://github.com/o/r/pull/42" }) }, "ALLOW", { registra: "BYP-2026-11-28-01" }],
  ["dois merges, duas aprovações", "gh pr merge 42 && gh pr merge 43", { "a.md": aprovacao(), "b.md": aprovacao({ id: "BYP-2026-11-28-02", alvo: "43" }) }, "ALLOW", { registra: "BYP-2026-11-28-02" }],
  ["validade no próprio dia", "gh pr merge 42", { "a.md": aprovacao({ autorizado_em: dia(0), expira_em: dia(0) }) }, "ALLOW", { registra: "BYP-2026-11-28-01" }],
  ["uma válida entre inválidas", "gh pr merge 42", { "a.md": aprovacao({ status: "pedido" }), "b.md": aprovacao({ id: "BYP-2026-11-28-03" }) }, "ALLOW", { registra: "BYP-2026-11-28-03" }],
  ["via bash -c com aprovação", "bash -c 'gh pr merge 42'", { "a.md": aprovacao() }, "ALLOW", { registra: "BYP-2026-11-28-01" }],
  // ---- não é merge: ALLOW ----
  ["gh pr view", "gh pr view 42", {}, "ALLOW"],
  ["gh pr create --draft", "gh pr create --draft --title x --body y", {}, "ALLOW"],
  ["gh pr ready", "gh pr ready 42", {}, "ALLOW"],
  ["gh pr checks", "gh pr checks 42", {}, "ALLOW"],
  ["gh pr list", "gh pr list --state merged", {}, "ALLOW"],
  ["gh api leitura", "gh api repos/o/r/pulls/42", {}, "ALLOW"],
  ["gh api comentários", "gh api repos/o/r/pulls/42/comments", {}, "ALLOW"],
  ["git status", "git status", {}, "ALLOW"],
  ["git merge local", "git merge feature/x", {}, "ALLOW"],
  ["comando vazio", "", {}, "ALLOW"],
  ["texto citado em echo", 'echo "para integrar use gh pr merge 42"', {}, "ALLOW"],
  ["mensagem de commit citando o comando", 'git commit -m "docs: bypass de gh pr merge 42"', {}, "ALLOW"],
  ["heredoc de dado (commit)", "git commit -F - <<'EOF'\ndocs: regra do gh pr merge 42\nEOF", {}, "ALLOW"],
  ["cat > doc com heredoc", "cat > nota.md <<'EOF'\ngh pr merge 42\nEOF", {}, "ALLOW"],
  ["grep no texto", 'grep -rn "gh pr merge" docs/', {}, "ALLOW"],
  ["prefixo parecido", "ghx pr merge 42", {}, "ALLOW"],
];

let pass = 0, fail = 0;
const falhas = [];

for (const [desc, comando, aprov, esperado, extra = {}] of CASES) {
  const raiz = mkdtempSync(join(tmpdir(), "bypass-gate-"));
  try {
    mkdirSync(join(raiz, "docs", "bypass", "aprovados"), { recursive: true });
    for (const [nome, texto] of Object.entries(aprov)) writeFileSync(join(raiz, "docs", "bypass", "aprovados", nome), texto);
    if (extra.usos) writeFileSync(join(raiz, "docs", "bypass", "USOS.jsonl"), extra.usos);
    const r = spawnSync("node", [HOOK], {
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command: comando } }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: raiz },
    });
    const obtido = r.status === 2 ? "BLOCK" : r.status === 0 ? "ALLOW" : `EXIT ${r.status}`;
    let ok = obtido === esperado;
    let nota = "";
    if (ok && esperado === "ALLOW" && extra.registra) {
      const usos = join(raiz, "docs", "bypass", "USOS.jsonl");
      const txt = existsSync(usos) ? readFileSync(usos, "utf8") : "";
      if (!txt.includes(extra.registra)) { ok = false; nota = " (liberou sem registrar o uso)"; }
    }
    if (ok && esperado === "BLOCK" && existsSync(join(raiz, "docs", "bypass", "USOS.jsonl")) && !extra.usos) {
      ok = false; nota = " (bloqueou mas registrou uso)";
    }
    if (ok) pass++; else { fail++; falhas.push(`${desc}: esperado ${esperado}, obtido ${obtido}${nota}`); }
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
}

// Uso único de ponta a ponta: a segunda tentativa com a mesma aprovação tem de bloquear.
{
  const raiz = mkdtempSync(join(tmpdir(), "bypass-gate-"));
  try {
    mkdirSync(join(raiz, "docs", "bypass", "aprovados"), { recursive: true });
    writeFileSync(join(raiz, "docs", "bypass", "aprovados", "a.md"), aprovacao());
    const roda = () => spawnSync("node", [HOOK], {
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "gh pr merge 42" } }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: raiz },
    }).status;
    const a = roda(), b = roda();
    if (a === 0 && b === 2) pass++; else { fail++; falhas.push(`uso único: 1ª=${a} (esperado 0), 2ª=${b} (esperado 2)`); }
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
}

// Sem registro, sem bypass: se o USOS.jsonl não puder ser gravado, bloqueia. (Raiz sem permissão de escrita
// não é portátil no Windows; simula com um diretório no lugar do arquivo.)
{
  const raiz = mkdtempSync(join(tmpdir(), "bypass-gate-"));
  try {
    mkdirSync(join(raiz, "docs", "bypass", "aprovados"), { recursive: true });
    mkdirSync(join(raiz, "docs", "bypass", "USOS.jsonl"));
    writeFileSync(join(raiz, "docs", "bypass", "aprovados", "a.md"), aprovacao());
    const r = spawnSync("node", [HOOK], {
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "gh pr merge 42" } }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: raiz },
    });
    if (r.status === 2) pass++; else { fail++; falhas.push(`falha ao registrar o uso deveria bloquear (exit ${r.status})`); }
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
}

// Entrada inválida não pode derrubar a sessão.
{
  const r = spawnSync("node", [HOOK], { input: "isto não é json", encoding: "utf8" });
  if (r.status === 0) pass++; else { fail++; falhas.push(`stdin inválido deveria sair 0 (exit ${r.status})`); }
}

console.log(`bypass-gate: ${pass}/${pass + fail}`);
if (fail) {
  for (const f of falhas) console.log("  FALHA — " + f);
  process.exit(1);
}
