# ADR-011 — Recursos nativos do Claude Code × playbook, e a regra de bypass registrado

**Status:** Proposto — vale a partir do patch aplicado pelo Tech Lead (`docs/patches/README.md`); a parte de documentação (`docs/bypass/`, `scripts/init-playbook.mjs`) já vale
**Data:** 2026-11-28
**Decisores:** Tech Lead
**Revisão:** trimestral (junto com ADR-001, ADR-005 e ADR-010) e a cada versão do Claude Code que mude hooks, subagentes, workflows ou permissões
**Última revisão:** 2026-11-28
**Relacionado:** complementa o ADR-005 (o fluxo continua sendo o script nativo), o ADR-008 (candidato a convergir com a telemetria nativa) e o ADR-010 (campos de frontmatter). Altera `GOVERNANCE.md` §2, §6.2, §6.3 e §6.5 por patch (`docs/patches/GOVERNANCE.proposto.md`).
**Confiança:** média. O mapa vem das docs oficiais lidas em 2026-11-28; os itens marcados `[NÃO CONFIRMADO]` não foram achados nas páginas lidas e precisam de conferência antes de decidir.

## Contexto

Duas perguntas do Tech Lead em 2026-11-28: (1) o playbook continua válido, ou os recursos nativos novos do Claude Code fazem o mesmo melhor? (2) como formalizar o pedido de **bypass** de regra — por exemplo, o Claude mergear PR — com autorização e registro de quem pediu?

A auditoria comparou cada componente do playbook com a documentação oficial (`code.claude.com/docs`). O playbook já é construído sobre recursos nativos (subagentes, Workflow, hooks, permissions, skills); a pergunta real é **quais peças de código próprio competem com algo nativo**.

## Decisão

### 1. O playbook continua válido; nenhum recurso nativo o substitui

O nativo entrega **mecanismo**; o playbook entrega **política e prova**: papéis, gates, unanimidade de lentes com refutador cego, teto do loop, classificação de dado, evidência ISO 27001/42001 em `tasks/`. Nada disso existe como recurso do Claude Code.

### 2. Mapa componente × nativo

| Componente | O que o nativo oferece hoje | Decisão |
|---|---|---|
| Fluxo `playbook-task.js` | Workflows dinâmicos: `meta`, `agent()`, `parallel()`, `pipeline()`, `schema` (até 5 retentativas), salvos em `.claude/workflows/`, resume nativo, tokens por agente em `/workflows`, limites de 16 agentes concorrentes e 1.000 por run | **Manter.** Já é o nativo (ADR-005). |
| 13 agentes | Frontmatter com `model`, `effort`, `tools`, `disallowedTools`, `permissionMode`, `maxTurns`, `memory`, `isolation: worktree`, `skills`, `omitClaudeMd`, `hooks`, `mcpServers` | **Manter e enriquecer** (§3, itens A1–A3). |
| Agent teams | Experimentais, desligados por padrão (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`), sem resume de teammates, não funcionam em `-p`/Agent SDK | **Continuam descartados** (ADR-005, alternativa 4). |
| Guard de push em `main` | Hooks (34 eventos; handlers `command`, `http`, `mcp_tool`, `prompt`, `agent`). Não há regra nativa por branch; o filtro `if` dos hooks é "best-effort" segundo a doc | **Manter** `block-dangerous-git` e `permissions.deny`. |
| Proteção de `.claude/` contra escrita | O sandbox nega escrita em `.claude/settings*`, `skills`, `agents`, `commands`, `hooks`, mas **não existe nativo no Windows** (só macOS, Linux e WSL2) e é desligado por padrão. Hooks e ferramentas Read/Edit/Write ficam fora dele | **Manter** `deny` + `protect-guardrails`. |
| Guardrails por organização | Managed settings (server-managed em Team/Enterprise, ou `managed-settings.json` por MDM) com `permissions.disableBypassPermissionsMode`, `disableAutoMode`, `denyInsteadOfPrompting`, que não podem ser sobrescritos localmente | **Adotar se o plano permitir** (A4). |
| Telemetria (`telemetry-emit.mjs`, ~5.000 linhas, ADR-008) | OpenTelemetry nativo (`CLAUDE_CODE_ENABLE_TELEMETRY=1`): `claude_code.cost.usage`, `claude_code.token.usage` (input, output, cacheRead, cacheCreation), eventos `api_request` com `cost_usd` e tokens de cache, `tool_decision`, `tool_result`; `/usage` com atribuição por subagente, skill, plugin e MCP | **Piloto de convergência** (A5). É o candidato mais forte a aposentadoria parcial. |
| Distribuição por `cp -R` | Plugins (`.claude-plugin/plugin.json`, `skills/`, `agents/`, `hooks/hooks.json`, `workflows/`) e marketplace próprio (`marketplace.json`), com repositório privado e `claude plugin update` | **Avaliar migração** (A6). Ressalva: subagentes de plugin **ignoram** `permissionMode`, `hooks` e `mcpServers`. |
| Reviewer (gate de qualidade) | `/code-review` local; Code Review gerenciado (Team/Enterprise, GitHub, check run que **não** aprova nem bloqueia); `claude-code-action`; `/code-review ultra` | **Complementar, não substituir.** O gate do playbook produz evidência ISO e bloqueia. O nativo pode entrar como lente extra. |
| Memória e handoff | CLAUDE.md, auto-memory (`MEMORY.md`, 200 linhas / 25 KB), `.claude/rules/`, mensagens entre sessões | **Manter** a skill `/handoff` e `tasks/*/handoff/`; sem comando nativo equivalente confirmado. |

### 3. Ações

- **A1.** Avaliar `isolation: worktree` no frontmatter do Coder (hoje o paralelismo por worktree é regra em prosa, `GOVERNANCE.md` §4.2).
- **A2.** Avaliar `disallowedTools` nos revisores, em vez de listar só as `tools` permitidas.
- **A3.** Avaliar `omitClaudeMd` nos agentes que não precisam do CLAUDE.md do dev (menos contexto, ADR-009).
- **A4.** Se a organização é Team ou Enterprise: levar `disableBypassPermissionsMode` e as regras de `deny` para managed settings. Hoje o `settings.json` do repo é editável por qualquer dev. `[NÃO CONFIRMADO]`: o nome exato de `allowManagedHooksOnly`.
- **A5.** Piloto de telemetria: numa `/task` real, ligar OTel (`node scripts/init-playbook.mjs --otel` imprime as variáveis) **ao lado** do emissor e comparar custo, tokens e razão de cache com `scripts/telemetria/relatorio-custos.mjs`. Critério de aposentadoria do código próprio: o OTel cobrir o relatório de custos **e** carregar (ou deixar anexar por atributo de recurso) `task_id`, `run_id` e `agent_role`. `[NÃO CONFIRMADO]`: eventos OTel específicos de workflow e esses atributos.
- **A6.** Prova antes de empacotar como plugin: um subagente de plugin com os hooks no nível do plugin continua barrado pelo `bypass-gate` e pelo `block-dangerous-git`? E `permissions.deny` viaja no plugin? `[NÃO CONFIRMADO]`.
- **A7.** Limpeza barata, via patch do Tech Lead: remover os hooks `.sh` legados (`settings.json` só chama os `.mjs`) e podar a prosa de `multi-agents/00-orchestrator.md` que só repete o script.
- **A8.** Rodar a primeira `/task` real. Fecha as pendências 2, 3, 5, 8 e 10 de `docs/PENDENCIAS-TECH-LEAD.md` e é o maior risco em aberto do ADR-005.

### 4. Regra de bypass registrado

**Bypass** é a exceção pontual a uma regra do playbook. Só existe com **pedido do executor** (o dev que conduz a sessão, nomeando também o agente que vai executar), **autorização do Tech Lead** e **registro**. Agente nunca se autoriza nem cria aprovação.

1. **Por registro** — a trava libera com autorização válida. Primeiro caso: **merge de PR pelo agente**. O hook `bypass-gate.mjs` (PreToolUse/Bash) bloqueia `gh pr merge` (inclui `--auto` e `--admin`), `gh api …/pulls/N/merge`, mutations GraphQL de merge e chamada direta à API, a menos que exista `docs/bypass/aprovados/BYP-*.md` com `status: aprovado`, `acao: merge-pr`, alvo igual ao PR do comando, executor, agente e autorizador preenchidos, dentro da validade, e de **uso único**. O hook grava o uso em `docs/bypass/USOS.jsonl` antes de liberar; se não conseguir gravar, bloqueia.
2. **Sem bypass dentro da sessão** — as travas do `GOVERNANCE.md` §6.2: o Tech Lead faz à mão, no terminal, e registra depois.
3. **Nunca** — dado Restrito em contexto de modelo (`GOVERNANCE.md` §7.1).

Executor igual ao Tech Lead vale, mas o registro leva `autoautorizado: sim` e a linha é marcada no `docs/bypass/REGISTRO.md`.

Evidência: `pedidos/`, `aprovados/`, `USOS.jsonl` e `REGISTRO.md`, versionados e retidos por 3 anos (`GOVERNANCE.md` §7.5; ISO 27001 A.5.15/A.8.2).

## Alternativas consideradas

1. **Liberar `gh pr merge` por `permissions.allow`.** Descartado: libera para sempre, sem registro de quem pediu e sem vínculo com um PR.
2. **Bloquear por `permissions.deny` e fazer o merge só à mão.** Mais simples, e é o comportamento de fundo. Descartado como única regra porque o Tech Lead quer poder delegar o merge pontualmente, com trilha.
3. **Aprovação por comentário no PR ou label no GitHub.** Rastreável, mas fora do repo e fora da retenção de 3 anos, e o hook local não consegue conferi-la sem rede e credencial. Pode complementar no futuro.
4. **Aprovação assinada (HMAC com segredo do Tech Lead).** O agente roda como o mesmo usuário e leria o segredo; a assinatura não adiciona garantia real. Descartado.

## Consequências

**Positivas:** o merge pelo agente deixa de ser tudo-ou-nada e ganha trilha (quem pediu, quem autorizou, quando, qual PR); a decisão sobre o que é nativo e o que é política fica registrada, com critério de aposentadoria para o que competir; o `scripts/init-playbook.mjs` torna a preparação de uma máquina ou projeto repetível.

**Negativas / custos:** mais um hook na zona protegida, com suíte própria (66 casos) a manter; fricção deliberada no merge pelo agente; uma aprovação por PR.

**Riscos aceitos e limites:**
- O hook lê o texto do comando. Merge pelo botão do GitHub ou pelo dev no terminal não passa por ele (é o fluxo humano normal). A trava que não se contorna segue sendo a branch protection do servidor (`GOVERNANCE.md` §2.6).
- Escrita em `docs/bypass/aprovados/` por shell não é interceptada, só por ferramenta de edição (mesma classe dos limites de `docs/patches/README.md`). O histórico do git mostra quem criou a aprovação; aprovação sem o Tech Lead no histórico é achado de revisão.
- Com um só mantenedor, a branch protection fica em 0 aprovações (`GOVERNANCE.md` §2.6), então o registro de bypass é o que sustenta a trilha de quem mandou o agente mergear.

## Aplicação

Tudo o que toca a zona protegida está em `docs/patches/` e só o Tech Lead aplica (`docs/patches/README.md`): `bypass-gate.mjs` (+ suíte), `protect-guardrails.mjs` (bloqueia a escrita em `aprovados/` e `USOS.jsonl`), `settings.proposto.json` (registro do hook e deny) e `GOVERNANCE.proposto.md`. Documentos e modelos já estão em `docs/bypass/`.
