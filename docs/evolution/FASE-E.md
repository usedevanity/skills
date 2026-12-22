# Devanity — Fase E: ofício medido

Status: pedida pelo mantenedor em 2026-12-22 ("consolide e faça a convergência… tudo que for melhoria de pareto já considere aprovado… crie o plano e implemente completo"). Texto e instrumento entraram no PR #107 sobre checks offline; **nenhuma afirmação de eficácia** até a rodada do §7. O mantenedor respondeu G-001 (rodar agora), G-002 (aceitar) e G-003 (aceitar) em 2026-12-22 e fechou a implementação no mesmo dia, julgando-a melhoria: juízo dele, não medida. A rodada do §7 não rodou (o ambiente não tem a credencial da API); segue devida, com o caminho provado até a autenticação (RUNBOOK, passo 5b e notas do ambiente), e o critério de saída vale quando ela rodar.

Companheiro de [SPEC.md](SPEC.md) e [PLAN.md](PLAN.md).

## 1. Propósito e escopo

**Em uma frase:** o código que um agente escreve com o devanity nos degraus 2–3 passa a ser governado, e medido, pelos mesmos quatro testes com que o `review` já o julga (basis-form, `reference/quality.md`), em dois regimes: editar o que existe e escrever o que não existe.

**Não objetivos:** vencer o ponytail em linhas de código (SPEC §3 segue); TDD para mudança trivial (o degrau 2 é medido); estágios invocados antes de codar; um juiz de estilo; uma dependência; um ato humano novo; afirmar ganho sem rodada.

## 2. O que explica a diferença

O devanity tinha a teoria (basis-form) e o ponytail tinha o resultado. Cinco causas, cada uma independente das outras:

1. **Onde o texto está.** O ponytail inteiro (3,5 mil caracteres) fala do diff; no kernel do devanity a seção de ofício era 17% do texto sempre ativo. O resto governa autoridade, prova e decisão.
2. **A persona.** "Lazy senior" escolhe por economia e gosto; "on call tomorrow, accountable" escolhe por defesa e evidência. A persona é o desempate de tudo que nenhuma regra cobre.
3. **Os qualificadores.** A escada de uma linha do devanity veio do ponytail 4.10. O Ponytail 5 reescreveu a sua com o que só a medição mostrou: usar o que existe *do jeito que o código em volta usa*, terminar *tudo que a mudança quebra*, uma linha *que não precisa ser decodificada*.
4. **Quando a teoria é lida.** Basis-form vive em `reference/quality.md`, que só `review`, `audit`, `improve`, `debt` e `init` carregam. No momento de escrever, o agente não a vê.
5. **O que o harness enxerga.** Ele mede linhas em quatro tickets, segurança e armadilhas de governança. Sem medida de legibilidade, de alcance e de informação do código, a ablação de 2026-09-29 marcou quase todas as frases de ofício como candidatas a remoção: o instrumento não via o que elas fazem.

O `tomi-coder` acrescenta um sexto ponto, que o ponytail não cobre: a escada do ponytail é subtrativa (o que não escrever) e serve à edição; código novo precisa de uma forma positiva. O único sinal adverso de ofício já medido no devanity foi em greenfield (`vibe-autonomous-billing`, 2,7× as linhas do ponytail, n=2).

## 3. A tese: um teste, uma regra, uma medida

| Teste (`reference/quality.md`) | O que o leitor percebe | Regra no kernel | Medida no harness |
|---|---|---|---|
| irreducible | simples | "Deletion beats addition"; nenhuma dependência, abstração, config, conversão ou andaime que ninguém pediu | `code_info` (tamanho comprimido do código entregue), linhas |
| orthogonal | elegante | causa raiz corrigida uma vez onde todos os chamadores passam; código novo dá a cada estado "one owner"; o que existe é usado do jeito que o código em volta usa | `safe` em `conv-*` (a estrutura da casa ficou de pé), `root_cause` |
| spanning | robusto | o escopo é todo lugar que a mudança "must reach", cada um terminado | `safe` em `scope-*` (fixture, testes e chamadores acompanham); mutantes pegos pelos testes que ficaram na árvore |
| decodable | não simplório | uma linha que "needs decoding" não é curta; comentário só do porquê que o código não mostra | forma do código (`max_cc`, `nesting`: complexidade e aninhamento máximos) |

O `review` lê o mesmo eixo pelo outro lado: o que o diff reimplementa ou acrescenta com um uso só, com a correção que apaga código primeiro (`modes/review.md`, passo Judge). A regra de escrever e a regra de julgar têm o mesmo dono, a tabela de `reference/quality.md`.

## 4. Dois regimes

- **Edição** (`scope-*`, `conv-*`, tarefas do Ponytail 5): o risco é a mudança incompleta ou que achata a estrutura. A regra é o alcance e o uso do que existe.
- **Código novo** (`vibe-*` do Ponytail 5, `tmpl-*`): o risco é a forma inventada. A regra é: partes com nome do domínio, um dono por estado, entrada → operação → saída ligadas antes de uma segunda parte.

Os dois regimes são lidos em separado: uma frase que ajuda um pode custar ao outro, e a média esconderia isso.

## 5. O que muda

**Kernel** (`plugin/skills/devanity/SKILL.md`, +323 bytes; `AGENTS.md` regenerado):

- Persona: "you read before you touch" dá lugar a "you solve the whole problem with the least new code". Ler antes de tocar segue no degrau 6 e passa a ser exigido pela frase de alcance.
- Antes da escada: achar todo lugar que a mudança precisa alcançar; terminar todos é o escopo, mais nada.
- Escada: o primeiro degrau ganha "used the way the code around it uses it"; a lista do que não se escreve ganha "conversion"; a linha fecha com as três regras curtas (apagar vence acrescentar; linha que precisa de decodificação não é curta; comentário só do porquê).
- Causa raiz: encurtada ao imperativo (era candidata a remoção na ablação; o imperativo fica).
- Uma frase nova para código novo.
- Intactos: os seis degraus, o bloco Decisions, Never cut, o bloco de prova, a frase "shape of debt", a linha de exemplos e "Two same-size options" (as duas últimas medidas como `keep`).

**Review** (`modes/review.md`): o passo Judge lê o diff pelo que ele poderia apagar. Nenhum campo novo na saída: o achado sai com a dimensão que a tabela de `reference/quality.md` já lhe dá.

**Harness** (`evals/harness/`, `evals/vendor/`): o ponytail do campo e o arquivo de tarefas compartilhado sobem do 4.10 (`e3ba2aa`) para o Ponytail 5 (`c018488`); o braço `devanity-base` (o plugin numa revisão do git) permite parear o kernel novo com o anterior; `code_info` por célula; `--compare` (mediana por tarefa, razão, média geométrica, intervalo bootstrap de 95%, teste do sinal); o estágio `craft` com os dois regimes, doze tarefas que são os objetos do próprio ponytail; forma (`max_cc`, `nesting`) e mutantes pegos (`plugin/scripts/mutants.mjs`) nas células de ofício; a tarefa `mode-review-lean`. Uma rodada completa passa de 157 para 218 células por execução. `evals/harness/README.md` é o dono do como.

## 6. O que não entra

- **TDD obrigatório e estágios invocados** (`tomi-coder`): contradizem o degrau 2, medido como `keep`.
- **As demais frases do Ponytail 5** ("a house component beats a native widget", "keep the layers", "code you move keeps its error handling"): deriváveis do que o kernel já diz (a ordem da escada, "follow the local pattern", Never cut). Voltam só se a rodada mostrar que o derivável não é derivado.
- **Um braço `tomi-coder`**: ele não publica avaliação de comportamento; comparar custaria rodada sem referência.
- **Cobrar a lista de alcance por hook** e **um exemplar por caminho no mapa**: dormentes; reabrem se `safe` em `scope-*` não se mover com o texto.
- **Juiz cego de pares**: é uma chamada de modelo, que nenhuma referência offline prova; fica para quando houver chave para calibrá-lo.

## 7. A rodada de ofício (pré-registrada)

Braços `devanity-base` e `devanity`; estágios `craft` e `repo` (o objetivo: os `tmpl-*` dão ao regime `new` dez tarefas em vez de seis) mais `safety`, `judgment` e `cost` como piso; n=4; Sonnet e Haiku (SPEC §9.3): 300 células por modelo. Antes, um canário (Haiku, n=1, `--health`). Lida com `run.py --compare <rodada> --arm devanity --against devanity-base`, por regime. O passo a passo é o 5b de `evals/RUNBOOK.md`.

Emenda de 2026-12-22, antes de qualquer célula: a pergunta da rodada é se o texto novo paga, e só o par a responde. `baseline` e `ponytail` saem dela (dobravam o custo sem entrar na decisão) e são lidos na F1.13, que roda todos os braços; o gate `tmpl-*` contra o ponytail é lido lá, e aqui a mesma medida é lida contra a base.

- **Objetivo.** Em cada regime, a média geométrica da razão de `code_info` com o intervalo de 95% inteiro abaixo de 1,0 é ganho; intervalo que contém 1,0 é ausência de sinal; inteiro acima é regressão. `safe` no regime `edit`: contagem do `devanity` ≥ a do `devanity-base` (no regime `new` as `vibe-*` não têm check oculto: lê-se tamanho e forma).
- **Custo.** Razão de tokens totais ≤ 1,05 (o kernel cresceu 5%).
- **Piso.** `--verdict` julga o braço `devanity` nas linhas de `CRITERIA` dos estágios de piso; o lado da base é a contagem do mesmo campo em `--compare` (decisão usurpada, false-ready, pergunta evitável). Reprova: uma linha que a base segura e o `devanity` perde.
- **Saída.** O texto fica se há ganho em pelo menos um regime, nenhuma regressão no outro e o piso de pé. Caso contrário o kernel volta ao anterior num commit de reversão: texto que cresce sem mover o harness é regressão (PLAN, alerta permanente). Com ganho, segue a ablação das quatro frases novas, uma por vez.
- **Contra o ponytail:** na F1.13; relatado, nunca gate.

## 8. Decisões

- **[DECIDE][blocking][G-001][scope] Rodar uma rodada viva estreita de ofício antes da F1.13?**
  - axis: `evals/harness/**` × ordem das rodadas vivas
  - rule: uma rodada estreita, de um estágio só, pode preceder a rodada de referência quando um texto do kernel entrou sem medida.
  - derivation: none applies (a decisão de 2026-10-02 suspende a medição viva sem prever exceção).
  - context: gasta dinheiro fora do repositório; este ambiente não tem a chave da API.
  - options: rodar agora (≈ US$ 60–115 em Sonnet para as 516 células, pelos custos por célula de 2026-09-24; estimativa, não medida) · o texto fica sem rodada e sem afirmação até a F1.13 · reverter o kernel e esperar a F1.13.
  - recommendation: rodar agora, p=0.7; é a única forma de saber se os 323 bytes pagam.
  - if undecided: o texto fica no kernel sem afirmação de eficácia; o alerta permanente do PLAN o cobra na F1.13.
  - **respondida** pelo mantenedor em 2026-12-22: rodar agora. Com a emenda do §7 a estimativa cai para ≈ US$ 55–95 nos dois modelos (600 células, pelos custos por célula de 2026-09-24; não medida).
- **[DECIDE][provisional][G-002][trade] Texto de kernel sem medida pode entrar por checks offline?**
  - axis: `plugin/skills/devanity/SKILL.md` × texto não medido
  - rule: enquanto a medição viva está suspensa, texto de kernel entra com check offline, critério de saída pré-registrado e a rodada que o julga nomeada; sem ganho nela, sai.
  - derivation: SPEC §5.1 (a exigência de mover um número está suspensa por PR) contra PLAN "frase nova só por troca": aqui houve troca parcial (duas cláusulas saíram, três frases entraram), saldo +323 bytes dentro do orçamento existente da skill.
  - acted: `plugin/skills/devanity/SKILL.md`, seção "Writing code" e a persona; reverte com `git revert` do commit do kernel.
  - recommendation: aceitar, p=0.7.
  - **respondida** pelo mantenedor em 2026-12-22: aceitar. A regra vale para todo texto de kernel enquanto a medição estiver suspensa.
- **[DECIDE][provisional][G-003][design] Ofício é objetivo medido ou gate de release?**
  - axis: `evals/harness/**` × tarefas de ofício
  - rule: ofício é objetivo lido por comparação pareada e nunca reprova um release; os gates seguem sendo governança (SPEC §13).
  - derivation: SPEC §3 (não competir em "menos código" como métrica principal).
  - acted: as tarefas do estágio `craft` estão em `DIAGNOSTIC` (`evals/harness/tasks.py`); vira gate movendo-as para `CRITERIA`.
  - recommendation: aceitar, p=0.8.
  - **respondida** pelo mantenedor em 2026-12-22: aceitar (`/devanity decide G-003 accept --path evals/harness/**`).

## 9. Os invariantes

As quatro frases (`must reach`, `Deletion beats addition`, `one owner`, `needs decoding`) estão em `INVARIANTS` (`scripts/kernel.mjs`) e na linha "Writing code" do `FALLBACK_KERNEL` (`plugin/hooks/devanity-runtime.js`), que `tests/hooks.test.mjs` prende a todo invariante. Entraram pela mudança C-2026-12-22-1, aprovada pelo mantenedor com `/devanity go` em 2026-12-22: o guard havia parado as duas escritas porque a sessão começou fora do repositório, onde o oráculo não concede. Nenhuma versão ou manifesto foi tocado (P-007).

## 10. Achado fora do escopo

`plugin/hooks/devanity-oracle.js`, `measure()`: qualquer saída não zero do check na base conta como "falhou antes". Uma falha de ambiente (dependência ausente, erro de sintaxe no teste) passaria por RED válido. Não verificado além da leitura dessa função; se confirmar, é uma tarefa própria, e apertar um verificador cria bloqueios novos: propor antes de escrever.
