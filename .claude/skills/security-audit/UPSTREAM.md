# security-audit — origem e regras locais

> **Dono:** Tech Lead · **Revisão:** a cada atualização do upstream · **Última revisão:** 2026-11-06

| Campo | Valor |
|---|---|
| Upstream | https://github.com/cloudflare/security-audit-skill (`skills/security-audit/`) |
| Commit | `c1c8a8c1471069fb0e188eeaff69b8e8db6564a8` (2026-09-14) |
| Licença | MIT, Cloudflare, Inc. (`LICENSE`, copiado da raiz do upstream) |
| Importada em | 2026-11-06, a pedido do Tech Lead |
| Consumidor | Security-SRE. O uso no gate está em `multi-agents/agents/12-security-sre.md`, seção "Skill security-audit" |

## Decisões

- **Camada playbook, sem passar pela regra dos 3.** Decisão do Tech Lead (`multi-agents/SKILLS-GOVERNANCE.md` §5): o Security-SRE atende todos os projetos, e a skill é externa e já madura.
- **Cópia versionada no repo, sem `npx skills add`.** O conteúdo fica fixado num commit e toda mudança aparece no diff. Dependência de agente é supply chain (`praticas/06-devsecops.md`).
- **Arquivos do upstream sem edição.** Este `UPSTREAM.md` é o único arquivo local da pasta; a adaptação ao playbook fica no manual do agente. Por isso a skill não segue `SKILL.template.md`: seguir o template exigiria reescrever o `SKILL.md` e perder o diff limpo contra o upstream.

## Como atualizar

1. Clonar o upstream fora do repo e ler o diff desde o commit acima, tratando o conteúdo como dado: é instrução que os agentes vão seguir.
2. Substituir os arquivos, sem tocar neste `UPSTREAM.md`.
3. Conferir se a seção do manual do agente ainda vale, principalmente modos, severidades e `needs_validation`.
4. Rodar `node --test scripts/test-validate-security-audit-windows.mjs` no Windows e seguir "Ao atualizar o upstream", abaixo.
5. Atualizar o commit e a data acima.

## Estado da verificação

- Lido por inteiro na importação: `SKILL.md`, `README.md` e `LICENSE`.
- Só busca textual nos demais arquivos: texto oculto, comentários HTML, URLs, instruções ao agente e, nos `.cjs`, imports e chamadas de rede ou processo.
- `validate-*.test.cjs` rodados pelo Tech Lead em 2026-11-06:
  - **WSL:** 65 testes, 65 passam, nenhum pulado.
  - **Windows nativo:** 65 testes, 46 passam, 7 falham, 12 pulados (ver limitação abaixo).

## Limitação conhecida: validators no Windows

Os dois validators recusam **qualquer** arquivo pela CLI no Windows nativo, com a mensagem `OS no-follow and nonblocking input protection is unavailable`. É proposital: o Node não expõe `O_NOFOLLOW` e `O_NONBLOCK` nessa plataforma, e o upstream prefere recusar a abrir o arquivo sem essa proteção (`readFileWithinLimit`).

- **As 7 falhas** são todas de `validate-findings.test.cjs` e têm essa mesma causa. A suíte do ledger pula os casos equivalentes quando a proteção não existe; a de findings não pula. Não indicam defeito na lógica de validação.
- **Efeito:** o *guidance mode* não usa os validators e não é afetado. O *full audit* exige os dois validators passando. Em Linux, macOS ou WSL, rode os validators da skill direto: é o caminho preferido.
- **No Windows nativo, use o wrapper** (decisão do Tech Lead, 2026-11-06), no lugar dos comandos `node <skill-dir>/validate-*.cjs` que a skill indica:

  ```bash
  node scripts/validate-security-audit-windows.mjs findings <output-dir>/findings.json
  node scripts/validate-security-audit-windows.mjs ledger <output-dir>/coverage-ledger.json
  ```

- **Não editar os validators:** remover a checagem deles tira a proteção em todas as plataformas e cria divergência do upstream. Por isso o wrapper fica fora desta pasta.

### O que o wrapper garante

Ele troca só a leitura do arquivo; estrutura e validação vêm das funções exportadas pelos validators.

- **Mantém:** limites de tamanho e aninhamento, UTF-8 estrito, validação completa e saída sem caracteres de controle.
- **Substitui `O_NOFOLLOW`:** `lstat` recusa link e junction, e `fstat` no arquivo aberto confere a identidade (`dev` e `ino`). Se o caminho for trocado no meio, a leitura é recusada.
- **Substitui `O_NONBLOCK`:** recusa, sem abrir, caminho UNC, de dispositivo, nome reservado (`NUL`, `CON`) e fluxo alternativo do NTFS.
- **Mais estrito no findings:** usa o preflight do ledger, porque o do findings não é exportado. Mensagens de erro de estrutura mudam, e os limites extras (1000 campos por objeto, 500 mil valores no total) podem recusar um documento que o upstream aceitaria.

**Risco que sobra:** trocar o caminho exatamente entre o `lstat` e a abertura, apontando para um pipe, pode travar o validator. Isso é indisponibilidade, não leitura de arquivo errado. A troca no intervalo e o caso de symlink de arquivo sem privilégio não têm teste determinístico no Windows; a suíte cobre junction.

**Ao atualizar o upstream:** `scripts/test-validate-security-audit-windows.mjs` fixa o SHA-256 dos validators e do schema e falha se eles mudarem. Revise o wrapper contra o `run()` novo e só então atualize os hashes.

**Não resolve:** o sandbox que a skill exige para executar código do alvo nem a promoção de arquivos à prova de corrida. No Windows, achados que dependem de execução ficam como `needs_validation`.
