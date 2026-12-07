# Bypass de regra — pedido, autorização e registro

> **Dono:** Tech Lead · **Revisão:** semestral, ou a cada mudança de trava · **Última revisão:** 2026-11-28
> Regra na lei: `GOVERNANCE.md` §2.7 e §6.5 (patch pendente em `docs/patches/GOVERNANCE.proposto.md`).

**Bypass** é uma exceção pontual a uma regra do playbook, pedida por quem conduz a sessão e autorizada pelo Tech Lead. A regra de fundo: **agente nunca se autoriza** e **nada é feito sem registro de quem pediu e de quem autorizou**. O caso de partida é o **merge de PR feito pelo Claude** — por padrão merge é decisão humana (`ONBOARDING.md` §4), e o agente só o executa com bypass aprovado.

## O que pode e o que não pode ser bypass

| Tipo | Exemplos | Como funciona |
|---|---|---|
| **Bypass por registro** (a trava libera com autorização válida) | Merge de PR pelo agente (`gh pr merge`, `gh api …/merge`) | Pedido → aprovação do Tech Lead → o hook `bypass-gate.mjs` confere e consome a aprovação (uso único) |
| **Sem bypass dentro da sessão** | Push em `main`, force push, `rm -rf`, `git reset --hard`, escrita em `GOVERNANCE.md` / `.claude/settings.json` / hooks / workflows / agents, leitura de `.env`, `done` sem veredito do Reviewer ou do Security-SRE | O agente não executa, nem com autorização: o **Tech Lead faz à mão, no próprio terminal**, e registra o ocorrido neste mesmo formato (campo `executado_por: tech-lead`), depois do fato |
| **Nunca** | Dado Restrito em contexto de modelo (`GOVERNANCE.md` §7.1) | Nem o Tech Lead autoriza |

Dúvida sobre em qual tipo cai um pedido: é do segundo tipo até o Tech Lead dizer o contrário.

## Fluxo (bypass por registro)

1. **Pedido.** O **executor** — o dev humano que conduz a sessão — copia `_TEMPLATE-pedido.md` para `pedidos/BYP-AAAA-MM-DD-NN.md` e preenche: regra, ação exata, alvo (nº do PR), por que, risco, quem pediu (executor **e** agente). O agente pode redigir o pedido; **o executor responde por ele**.
2. **Autorização.** O **Tech Lead** lê o pedido e, se aprovar, cria `aprovados/BYP-AAAA-MM-DD-NN.md` a partir de `_TEMPLATE-aprovacao.md`, com `status: aprovado`, `autorizado_em`, `expira_em` e o próprio nome em `autorizador`. Recusa: `status: rejeitado` no pedido, com a razão. Se o executor é o próprio Tech Lead, o registro leva `autoautorizado: sim` e a linha aparece marcada no `REGISTRO.md` — vale, mas é auditável.
3. **Uso.** O agente roda o comando (ex.: `gh pr merge 42 --squash`). O hook confere a aprovação, **grava o uso em `USOS.jsonl` antes de liberar** e libera uma vez. Sem registro gravável, bloqueia.
4. **Fechamento.** O executor anota o resultado no pedido (`resultado:`) e o Tech Lead acrescenta a linha ao `REGISTRO.md`.

Cada aprovação vale **um uso, um alvo, até a data de expiração** (padrão: 1 dia). Outro PR, outro pedido.

## Estrutura

```
docs/bypass/
├── README.md                  # este arquivo
├── REGISTRO.md                # índice append-only: um bypass por linha (Tech Lead)
├── _TEMPLATE-pedido.md
├── _TEMPLATE-aprovacao.md
├── pedidos/                   # escrito pelo executor / agente
├── aprovados/                 # escrito SÓ pelo Tech Lead (deny + protect-guardrails)
└── USOS.jsonl                 # gerado pelo hook: um registro por uso consumido
```

`USOS.jsonl` e `aprovados/` são evidência de auditoria (ISO 27001 A.5.15/A.8.2, ISO 42001 A.6): **versionados e retidos por 3 anos**, como o resto de `tasks/` (`GOVERNANCE.md` §7.5).

## Limites conhecidos (não corrigidos, de propósito)

- **O hook lê o texto do comando.** Merge pelo servidor (botão do GitHub, outra ferramenta) e merge feito pelo próprio dev no terminal não passam por ele — é o caso normal do fluxo humano. A trava que não se contorna é a **branch protection** (`GOVERNANCE.md` §2.6); com um só mantenedor ela fica em 0 aprovações e o PR obrigatório, então o registro deste diretório é o que mantém a trilha de quem mandou o agente mergear.
- **Escrita em `aprovados/` por shell** (`cp`, `echo >`) não é interceptada, só por ferramenta de edição (mesma classe dos limites de `docs/patches/README.md`). O PR mostra a mudança, e uma aprovação sem o nome do Tech Lead no histórico do git é achado de revisão.
- **`gh pr merge` sem número, ou por nome de branch, é bloqueado** mesmo com aprovação: o hook exige o número ou a URL do PR para casar com o registro.
