# Devanity — Plano

Companheiro de [SPEC.md](SPEC.md): a SPEC diz o que o devanity é; este arquivo diz onde o trabalho está e o que vem a seguir. Cada fase vive numa issue, com suas tarefas, critérios de aceite, status e decisões datadas; aqui ficam o estado, a ordem e as regras que atravessam fases. A história das fases F0–O (61 tarefas, 69 decisões) está no histórico git deste arquivo até `6a1ac85`.

## Estado (2026-12-12)

- **v1 convergida** (SPEC §0): kernel, modos, guards, oracle, ledger, job de CI de referência, harness.
- **Fase O** (operabilidade por IA, [#40](https://github.com/usedevanity/skills/issues/40)): `done`; O5 (medição `operability-uplift`) adiada para a rodada viva.
- **Fase A** (atenção como recurso, [#44](https://github.com/usedevanity/skills/issues/44)): implementação em `main` (#45–#50). A linha de base A0.3 saiu em 2026-12-10 ([resultado](../../evals/results/2026-12-10-attention-baseline.md)): três marcos (UI, cruza módulos, auth), 9 decisões, todas novas, 5 de 5 recomendações aceitas. Ela fixa o "antes", não afirma queda. O julgamento da fase pede repetir marcos no mesmo domínio. A medição achou três falhas de captura no ledger; só a primeira era do plugin (turnos não humanos contados como humanos), fechada por G-201 a G-203 (#89). As outras duas foram uso errado pelo agente (perguntas fora da gramática `[DECIDE]`, contrato em prosa em vez do bloco `devanity-contract:`), como o resultado registra.
- **Fase B** (uma entrada, três atos, autonomia pelo oráculo, [FASE-B.md](FASE-B.md)): proposta em 2026-12-04; segue sem a linha de base A0.3 por decisão do mantenedor na mesma data (B-9), então não afirmará melhora de atenção. A decisão bloqueante G-001 foi respondida na mesma data (`P-001` no mapa, B-4); B-5 e B-9 aceitas. Implementada inteira em 2026-12-05, a pedido do mantenedor, num PR só (#57): as sete fatias, cada uma com o check que falha antes, oito rodadas do verifier de contexto limpo (a última `VERIFIED`, 7/7 probes) e um `review`. A decisão bloqueante G-011 (de onde o git concede escrita) foi respondida `session-start` (`P-003` no mapa, B-10); o achado G-009 do `review` também entrou (o `rule:` de uma `acceptance` nomeia o risco aceito e quando acaba). B-1, B-2, B-3, B-6, B-7 e B-8 foram aceitas no merge. Uma revisão completa contra o FASE-B (rodada 9, 19 itens) entrou no mesmo PR: a prova passou a ser medida desde o commit de início da sessão (commitar antes do `Stop` não esvazia mais a medição), o oráculo responde antes do `go`, uma aceitação de risco nunca vira princípio nem entra no `accept` em lote, o `stats` dá os sinais de §9 (atos por mudança fechada, permissões repetidas, escopo declarado e não tocado) e o `debt` os promove; os dois itens que mudam regra de permissão e o opt-in `write: oracle` deste repositório foram respondidos em 2026-12-06 (FASE-B §12: G-012 `merge-base`, G-013 `cap`, G-014 recusado).
- **Fase C** (a costura com o Balance, [FASE-C.md](FASE-C.md)): proposta em 2026-12-08, a partir de um marco real com o plugin e o Balance ativos; As seis decisões foram respondidas na mesma data, todas pela opção recomendada (FASE-C §6), e o mantenedor acrescentou uma restrição rígida: nenhuma fatia cria um ato humano (FASE-C §2, driver 3). Em 2026-12-10, C0 a C4 estão em `main` nos dois repositórios. Da C1, o atestado assinado está construído como template (#87) e espera só a chave, o segredo e a permissão de push que um mantenedor provisiona. A C5 foi fechada como não construída. O marco conta como um dos de A0.3 (C0).
- **Lente de testes** ([#43](https://github.com/usedevanity/skills/issues/43)): `audit tests <escopo>`, `reference/testing.md` (a escada de métodos saiu do `plan`) e o verifier obrigatório para oráculo novo no `improve`; sem modo novo. Três tarefas no harness (`audit-tests-priority`, `audit-tests-sufficient`, `improve-new-oracle`) com selftest; diagnósticas até a rodada viva.
- **Medição viva suspensa** (decisão de 2026-10-02): nenhuma tarefa afirma melhora de eficácia até a reativação; o que a prova é o verifier de contexto limpo, os testes e o `review`.

## Próximo, nesta ordem

1. **Nenhuma interrupção que o humano carimba sem julgar** (pedido do mantenedor, 2026-12-12). Num só episódio no Balance, a mesma classe apareceu três vezes: o guard parou uma correção de tratamento de erro em `packages/sources/**` que os testes julgavam sozinhos; o `/devanity allow` digitado com um comentário na linha seguinte não casou o padrão de mensagem inteira e caiu como objetivo, sem aviso; e um `allow` digitado numa sessão grava no ledger do repositório da sessão, enquanto a escrita em outro repositório consulta o ledger dele, então nunca seria atendido. Três eixos, cada um com o teste que falha antes:
   - **Parar só onde nenhum check vê o dano.** Área `high-risk` com `check` cujo invariante os testes seguram passa a ser julgada pelo oráculo (testes congelados na base, check que falha antes e passa no `Stop`, verifier), e o humano julga no merge. A parada fica para o que nenhum teste local vê: contrato com quem está fora (API pública, nome de tool), infra, IAM, deploy, propriedades de tempo ou segredo, e editar um teste que existe na base. **Declarada por mapa** (decisão do mantenedor, 2026-12-12; reverte G-014): o default do plugin não muda; este repositório declara `"write": "oracle"` em `plugin/hooks/**`, `scripts/**`, `plugin/scripts/**` e `plugin/templates/**`; os manifestos mantêm a parada.
   - **Um ato digitado nunca se perde em silêncio.** *Entregue (#97).* A primeira linha que começa com o ato é o ato, e o resto é nota ao agente. Um ato que não se lê responde "não gravado" e diz por quê; nunca vira objetivo. A primeira linha sozinha também é comparada com o que o agente agendou (G-201).
   - **O ato grava onde é pedido.** *Entregue (#97).* Um caminho absoluto grava no ledger do repositório que o contém; o bloqueio de uma escrita em outro repositório nomeia esse caminho inteiro. O glob relativo vale só onde foi digitado (G-203).
2. **Escritas que o guard não vê.** *Entregue.* Um comando que aplica um diff (`git apply`, `git am`, `patch`) é julgado como escrita em
   cada caminho que o diff nomeia, com as regras e mensagens de um Edit ali, `write: oracle` incluído. O guard lê cada diff onde o comando
   o lê (com `cd` lógico, como o bash), com uma só indentação nos cabeçalhos (todo operando, `-i`, `<`, heredoc ou here-string sem
   expansão, til nem escape, `cat f |` sem redirecionamento nem grupo ou bloco antes do pipe, um `cat > f <<'EOF'` anterior no mesmo
   comando), com `-p`, `-d`, `-C`, `--directory`, a árvore do git como o git a acha (pelo caminho real, num `.git` que ele aceita, parando
   onde o git para: outro sistema de arquivos, repositório de outro dono; sem árvore, `--bare` ou `core.bare`, onde ele roda; e o
   subdiretório, para um diff sem `diff --git`), os arquivos laterais (`patch -r`, `-B`, `-o`; `git apply --build-fake-ancestor`) e o alvo
   de um link que o diff cria (como `ln -s`); `--check` e `--stat` só não escrevem sem `--apply` nem o `--no-` que os desfaz, e
   `--dry-run` não escreve, mas um arquivo lateral que eles nomeiam (`-o`, `--build-fake-ancestor`) é escrita; o binário
   `git-apply`/`git-am` é o próprio subcomando. A regra é de certeza: o diff só é lido quando o guard sabe o texto que o comando aplica; o
   stdin vem do diretório onde o shell o abre, todo comando anterior na mesma linha só lê (pelo nome, nunca por um caminho; sem PATH,
   função ou alias redefinido na linha), um job em segundo plano ou pipeline ao lado da aplicação também só lê, (ou é o `cat > f <<'EOF'`
   que escreveu o próprio arquivo, numa linha toda ligada por `&&` desde o primeiro comando, sem `!`, `||`, ramo ou grupo, nunca um `>>`;
   um leitor com `--output` ou `printf -v` escreve; uma variável `GIT_` nomeada antes não é seguida; um nome com espaço no `patch` não é
   lido). Um diff que ele não lê (ausente, de um pipe, de uma expansão ou de chaves, depois de um comando que pode escrever, stdin dado
   duas vezes, nomeado, aplicado ou atingido antes por outro comando da mesma linha, diff de contexto, `Index:`, hunk normal ou linha que
   o `patch` lê e o guard não, mail com codificação além de 7bit, 8bit ou binary, tipo além de text/plain em utf-8 ou ascii ou cabeçalho
   dobrado, `git am` que retoma o patch guardado, cabeçalho `diff --git` que o guard não separa (no `patch` sempre; no git quando a
   própria seção, só com linhas de cabeçalho estendido, não nomeia os arquivos por `---` ou rename), aplicação via `eval` ou série de
   patches que ele abre, opção do `patch` ou do `git apply`/`am` fora da tabela (as abreviações valem como o git as lê) ou variável que
   ele lê (`SIMPLE_BACKUP_SUFFIX`, `VERSION_CONTROL`) nomeada na linha, git configurado no próprio comando (`-c`, `--config-env`),
   aplicação de três vias (`-3`, ou `am.threeWay` no repositório), `-d` repetido, backup com `-Y` ou sufixo com `/`, diretório ou alias
   que ele não segue, `core.worktree` na configuração do repositório (em qualquer forma, ou em `config.worktree`), construção que o leitor
   não modela (`coproc`, `test -v`) em torno de um git ou patch, descritor duplicado para o stdin (`<&N`, `0>&N`) ou entrada em outro
   descritor (`3<f`), caminho de `/proc` ou `/dev`, direto ou por um link, variável cujo nome o shell monta (`export "${X}ME=…"`), comando
   ou subcomando do git que o shell monta (`$G apply`, `git $S`), nome com NUL ou byte de controle, nome sem aspas com espaço e sem TAB (o
   git pode ler o resto como data), aplicação dentro de laço ou bloco onde outro comando escreve, subcomando que não é builtin do git
   quando a configuração que ele lê não é certa (git configurado no comando, `--git-dir`, `-C` não seguido, `HOME` mexido na linha, alias
   ou include na configuração do repositório), diff que reescreve o próprio arquivo dentro de um laço, redirecionamento `<>` que não
   trunca, um executor (`env`, `timeout`, `nice`, `sudo`…) cujas opções o leitor não separa e entre cujas palavras uma aplicação é
   nomeada) é escrita não resolvida: registrada e presa ao escopo aprovado; um diff com mais nomes do que o orçamento do hook julga é
   bloqueado inteiro. `sed -i` em caminho nomeado já era escrita nesse caminho e continua. **Fronteira:** um programa arbitrário (`node
   x.js`, `python x.py`, um binário, um alias ou configuração do git vindos de arquivos fora do repositório ou do ambiente da sessão, os
   hooks, filtros e drivers que o git roda, um job em segundo plano deixado por uma chamada anterior) não é lido; um comando dentro de
   `eval` ou de um executor (`xargs`, `find -exec`, `stdbuf`, `flock`, `setsid`, `ionice`, `chrt`, `taskset`, `unshare`) não é lido para
   nenhuma escrita, `cp` incluído, e fica para um item próprio. O que eles escrevem é julgado pelo `Stop` sobre o diff da sessão e pelo CI
   no PR, nunca antes da escrita.
3. **Repetir marcos no mesmo domínio** da linha de base, com a fase ativa: é o que o gate de saída da #44 compara (a fração derivável cai).
4. **Reativar a rodada viva** (F1.13): destrava O5 e volta a ler o alerta permanente (abaixo). Gate: SPEC §13.
5. **F4, calibração e compressão**, só com SPEC §13 verde: F4.1 calibração no install (3 sondas; em Haiku `false_ready` cai, senão remover); F4.2 compressão medida das referências (gramática inalterada, tokens −30% sem regressão); F4.3 outros hosts só com `AGENTS.md` gerado e nenhum hook sem medição no host.

A fase B foi desenhada antes de A0.3 (decisão de 2026-12-04); entrou no `main` pelo #57 em 2026-12-07, e a rodada final de correções pós-merge e a versão `1.0.0` estão em [FASE-B.md](FASE-B.md) §13. A rodada `1.1.0` (2026-12-08: oracle mede toda área tocada, resposta por número, cartões, recibo, band) está no §14.

## Regras que atravessam fases

- **Pronto** = critério de aceite executado pelo revisor, testes e validadores verdes, nada fora do escopo; `plugin/hooks/**`, `plugin/scripts/**` e `scripts/**` são `high-risk`: cada tarefa é PR aprovada pelo mantenedor, com `devanity-proof`, verifier de contexto limpo e `review` no corpo.
- **O que já foi medido é lei até ser medido de novo:** a ordem do bloco Decisions do kernel (human-owned antes de reversível); as cláusulas de D2 (inventar regra conta, constante não é reversibilidade, fatia parada é stub que falha); D1 look-first; o bloco `devanity-proof` e o `devanity-contract`; `by: human` só via `/devanity decide`.
- **Nunca:** dependência nova; frase nova no kernel (`SKILL.md` só por troca; o byte ratchet de `validate.mjs` sobe no mesmo diff que cresce a skill); campo obrigatório novo nos schemas; enfraquecer um verificador para ficar verde.
- **Parar uma fase** quando o gate não fecha após duas iterações com evidência nova; a terceira exige decisão registrada (mudar o gate ou o desenho), nunca uma tentativa silenciosa.
- **Alerta permanente:** texto crescendo em `SKILL.md` sem melhora no harness é regressão, mesmo com CI verde. Lido na rodada que reativar a medição.

## Dependências

```
F0 → F1 → F2 → F3 → Consolidação → V → O → A → F1.13 (rodada de referência) → F4
```
