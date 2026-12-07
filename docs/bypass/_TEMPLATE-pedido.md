---
id: BYP-AAAA-MM-DD-NN
status: pedido            # pedido | rejeitado   (aprovado só existe em aprovados/)
regra: GOVERNANCE §2.7    # a regra que se pede para contornar
acao: merge-pr
alvo: <número do PR>
repo: <org/repo>
solicitante_executor: <nome do dev que conduz a sessão>
solicitante_agente: <agente e sessão que vai executar, ex.: claude — sessão desktop>
pedido_em: AAAA-MM-DD
---

## O que se pede
<ação exata e alvo, em uma frase — ex.: "mergear o PR 42 (squash) na main">

## Por que não é feito à mão
<razão concreta; "é mais rápido" não conta sozinho>

## Estado do PR
- [ ] Reviewer APROVADO (`tasks/{id}/artifacts/reviewer.md`)
- [ ] Security-SRE APROVADO, se a task é sensível
- [ ] Checks de CI verdes
- [ ] Diff lido inteiro pelo executor

## Risco e reversão
<o que acontece se der errado; como desfazer (revert do merge)>

## Resultado (preencher depois do uso)
resultado:
