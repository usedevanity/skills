# Devanity — Fase B: uma entrada, três atos, autonomia pelo oráculo

Status: implementado no PR #57, mergeado em 2026-12-07; B-4, B-5, B-9 e B-10 aceitas por decisão, as demais aceitas no merge; a rodada final (correções do `review` pós-merge) está em §13 · Data: 2026-12-04 · Classe de arquitetura: `A2` (altera a fronteira kernel/roteador, o que concede escrita em caminho `high-risk` e a gramática de decisão) · `architecture.status`: `resolved` (a decisão bloqueante de §8 foi respondida em 2026-12-04).

Companheiro de [SPEC.md](SPEC.md) e [PLAN.md](PLAN.md). É o pacote de decisão do `architect` para a fase B; onde conflita com a SPEC, vale o que o mantenedor aceitar aqui, registrado em §7. Vira issue quando aceito, como as fases O e A.

## 1. Propósito e escopo

**O problema, em uma frase:** o humano é o barramento entre os estágios do próprio sistema e o oráculo de último recurso de tudo que não tem teste.

Evidência lida no repositório:

- Os modos citam `/devanity <outro modo>` 32 vezes como próximo passo, 9 delas `improve`, que só aceita um identificador cunhado por outro modo.
- `/devanity` sozinho reporta `on`/`off` (`plugin/hooks/devanity-mode.js`, `respond`).
- O guard manda digitar `decide <id> <option> --path <glob>` para uma permissão, sem opções a escolher (`plugin/hooks/devanity-guard.js`, `pathMessage`); `allow` existe e nenhuma mensagem de bloqueio o cita.
- O guard para no toque em caminho `high-risk`; a SPEC §0.3 diz que o degrau 4 vale para quem altera o contrato.
- Permissão e escolha são o mesmo registro na mesma fila (`/devanity pending`).
- O exemplo do `improve` ensina `rule: a write under src/payments/** needs a recorded human decision`: a regra restata o guard e não deriva nada.

**Propósito da fase:** reduzir os atos humanos por mudança sem reduzir o que cada parada protege, e dar ao capability uma entrada só.

**Não objetivos:** host novo; mudar as escadas ou a ordem do bloco Decisions do kernel (lei medida); afrouxar o guard onde não há oráculo; afirmar melhora de eficácia (a medição viva segue suspensa); mapa de símbolos injetado, forma para capacidade nova e statusline (§10).

## 2. Drivers, em ordem

Quando dois conflitam, vence o de cima. A lista é o primeiro uso da regra de §5.4.

1. **Autoridade nunca nasce dentro da sessão** (restrição rígida): só de um ato digitado pelo humano ou do que está no `HEAD`, revisado por PR.
2. **Atenção:** atos humanos e paradas por mudança.
3. **Custo do kernel:** os tokens pagos em todo turno não crescem.
4. **Menor mudança em `plugin/hooks/**`** (`high-risk`).
5. **Descoberta:** o usuário acha o que fazer sem ler a documentação.

Cenários críticos, cada um com a resposta esperada:

| # | Estímulo | Resposta esperada |
|---|---|---|
| S1 | `/devanity` sozinho, com mudança aberta e dois provisórios pendentes | a resposta devida vem primeiro, com a linha exata a digitar; o estado veio do hook, sem coleta pelo modelo |
| S2 | `/devanity <objetivo>` de degrau 3, um arquivo, baixo risco | nenhuma parada; termina com o bloco `devanity-proof` |
| S3 | mudança que escreve em três áreas `high-risk` sem oráculo | um ato digitado antes da primeira escrita (hoje: três) |
| S4 | refactor em caminho `high-risk` com `write: oracle`, testes congelados intactos e verdes | nenhum ato; prova medida no `Stop` |
| S5 | o mesmo, mas um teste congelado precisa mudar | uma parada, mostrando o caso antes e depois |
| S6 | o agente escreve um teste na sessão e depois edita o caminho `high-risk` | o teste novo não concede nada: só conta o que está no `HEAD` |
| S7 | sessão sem humano encontra `high-risk` sem oráculo | a fatia vira stub que falha e um cartão de largada na fila; o resto segue |
| S8 | um hook falha | permite e deixa rastro (invariante existente) |
| S9 | instalação só da skill, sem hooks | o roteador coleta o estado ele mesmo e diz que nada é aplicado |

## 3. Modelo semântico

### 3.1 Três camadas, um dono cada

| Camada | Dono | Responsabilidade | Não faz |
|---|---|---|---|
| Situação | hook (`devanity-mode.js`) | calcula o resumo do estado: mudança aberta e fase, respostas devidas, permissões devidas, pegada `high-risk` do escopo, diff não revisado, mapa presente | nunca escolhe o que fazer |
| Rota | `modes/lead.md`, lido só sob `/devanity` | escolhe o procedimento e a profundidade | nunca executa ofício, nunca concede autoridade |
| Ofício | kernel (`SKILL.md`), sempre ativo | as duas escadas, decisões, prova | nunca roteia verbos do usuário |

A rota é uma terceira escada, que para no primeiro degrau que vale:

1. Há resposta ou permissão devida → mostra-a, com a linha a digitar.
2. Há mudança aberta → retoma na fase registrada.
3. Há trabalho não revisado (diff sujo, ou commits à frente da base sem prova) → `review`.
4. Há objetivo (as palavras depois de `/devanity`, ou o último pedido da conversa) → classifica na escada do kernel: degraus 2–3 de uma fatia, executa direto; mais de uma fatia, o ciclo do `plan`; degrau 5, a forma curta ou o `architect`; degrau 4, o cartão de largada (§3.3).
5. Nada disso → uma linha de estado e uma pergunta: qual é o objetivo. Sem mapa no repositório, uma linha oferece o `init`.

### 3.2 A superfície

Um comando existe só onde a intenção não pode ser inferida ou onde a digitação é a autoridade.

| Classe | O que o usuário digita | Quem trata |
|---|---|---|
| Intenção | `/devanity`, `/devanity <objetivo>` | roteador |
| Visão (só leitura) | `/devanity review [alvo]`, `/devanity audit [escopo]`, `/devanity status` | modo; `status` é do hook |
| Ato de autoridade (mensagem inteira) | `go`, `decide`, `accept`, `allow`, `on`, `off`, `reset` | hook, o único escritor de `by: human` |

`plan`, `architect`, `debt` e `init` continuam invocáveis como override de profundidade; o roteador chega a eles sozinho. `improve` deixa de ser passo digitado: o procedimento fica, e o pedido é "corrija G-001 e G-003". Nenhum alias de transição: o contrato ainda não é público (`1.0.0-candidate`).

### 3.3 Três atos, dois registros

| | Escolha | Permissão | Assinatura de risco |
|---|---|---|---|
| Responde | o que é certo | quem pode escrever onde | quem responde por um risco residual |
| Quando dá para saber | no primeiro conflito real | antes de começar: o escopo e o mapa já dizem | só no fim, com a evidência |
| Vida | permanente: vira princípio do mapa | morre com a mudança (ou é permanente, por ato explícito) | expira |
| O que a substitui | derivação de um princípio | oráculo no `HEAD`, ou o envelope | nada |
| Ato | `decide`, `accept` | `go`, `allow` | `decide` de tipo `acceptance` |
| Registro | decisão | concessão (`act: grant`) | decisão com validade |

O que cada um **não** significa: uma concessão não é resposta e nunca escreve princípio; uma resposta não autoriza escrita; `go` não é autoridade de merge; oráculo verde diz que o contrato se manteve, não que a mudança está certa (o `review` e o verifier continuam julgando).

**Largada e chegada.** Cada ato tem seu tempo, então uma mudança encontra o humano duas vezes.

- **Largada:** a mudança que precisa de concessão ou tem escolha-raiz visível declara seu contrato (`devanity-contract`: intenção, escopo, proibido, prova). O cartão mostra só o que excede o default: as áreas `high-risk` sem oráculo que serão escritas, os testes congelados que vão mudar (um teste no escopo é a alteração de contrato planejada) e as escolhas abertas. `/devanity go` aprova o contrato e o escopo declarado vira o teto de escrita. Sem nada a conceder nem a escolher, não há cartão.
- **Chegada:** o lote provisório (`accept`) e a assinatura de risco, junto do `review`.
- **No meio:** uma parada é sempre uma emenda do contrato ("combinamos X, preciso de X+Δ por esta evidência"), respondida com `allow <glob>` ou um `decide` bloqueante.

**Quem responde "posso escrever aqui?", nesta ordem:** `write: oracle` no mapa do `HEAD` → `allow --standing` → `go` da mudança aberta → `allow` de emenda → bloqueio. Cada bloqueio diz qual nível o teria evitado; o `debt` propõe a promoção quando o ledger mostra repetição.

### 3.4 Autonomia proporcional ao oráculo

Uma entrada do mapa pode declarar `"write": "oracle"` (opcional; o default é `"grant"`, o comportamento de hoje). É o mantenedor dizendo, por PR, que os testes daquele caminho são fortes o bastante para substituir a permissão digitada.

| | `write: oracle` | `write: grant` (default) |
|---|---|---|
| Baixo risco | segue | segue |
| `high-risk` | o guard permite; o `Stop` mede o check declarado; para só se um teste do `HEAD` mudar | para até uma concessão |

- **Forte** quer dizer dois lados: *sensível* (falha quando a decisão que codifica é violada; `plugin/scripts/mutants.mjs` mede) e *específico* (não falha quando a implementação muda sem violá-la). Teste acoplado à implementação aumenta as paradas, porque os testes do `HEAD` são congelados.
- A força é **declarada por humano sobre evidência**, não calculada em tempo de execução: o `audit` roda os mutantes do caminho e propõe o opt-in; mutação não cabe no orçamento do `Stop`.
- Uma escrita em caminho `write: oracle` obriga prova medida no mesmo turno; sem ela o `Stop` bloqueia uma vez e registra. O teto continua sendo o job de CI.

### 3.5 Decisões-raiz

- **Um trade é um conflito entre dois drivers.** A ordem dos drivers entra no mapa como princípio de `kind: order` (a estrutura de princípios já existe; nenhum campo novo). Com ela, um `trade` é derivado; o que sobe ao humano é o conflito que a ordem não ranqueia, e a resposta estende a ordem.
- **A pergunta chega como consequências.** Cada opção de um `[DECIDE]` nomeia ao menos um outro caso concreto que ela decide. O humano julga casos; a regra se valida pelo que prevê.
- **Especificação por exemplo.** Os casos confirmados viram os testes (o oráculo) e a regra vira o princípio: um ato humano produz os dois.
- **O teste de uma regra-raiz:** ela elimina perguntas futuras. Uma regra que restata o guard, ou que cria um ato humano futuro, é rejeitada; os exemplos de `modes/improve.md` e `modes/review.md` são corrigidos, porque é deles que o modelo copia.
- **Minerar antes de perguntar:** `init` e `audit` propõem a ordem e os princípios a partir de ADRs, padrões e histórico, com a evidência, para confirmação em lote.

### 3.6 O que o humano lê

Frases primeiro, um bloco de máquina no fim (o `devanity-proof` é o precedente). Um achado tem quatro partes: o que é, o problema, o fix, o que acontece se pular; sem caso concreto não há achado. O `review` ganha um passe de defeito antes das dimensões: o código conectado ao diff, a carga esperada, o caller que quebra fora dele.

## 4. Núcleo e pivots

O núcleo do devanity não muda: as escadas, a prova medida, a decisão humana e o envelope. Nenhuma frase do bloco Decisions é tocada, e o degrau 4 continua verdadeiro como está ("Authorization comes from outside this session"): fora é o ato digitado ou o mapa do `HEAD`.

Pivots que o desenho sobrevive: um host sem hooks (o kernel não depende do roteador); sessões sem humano (os cartões de largada viram a fila); outro host com hooks (a situação é um cálculo, a rota é um arquivo). **Recusa:** qualquer comando que o agente possa chamar por ferramenta e que conceda autoridade.

## 5. Fronteiras e contratos

| Unidade | Muda | Contrato |
|---|---|---|
| `SKILL.md` (`core`) | a tabela de modos troca quatro linhas por uma: ficam os procedimentos que a escada aciona sozinha (`plan`, `architect`, `review`); entra a linha que manda ler `modes/lead.md` sob `/devanity` | o kernel encolhe; `AGENTS.md` não muda (o gerador já remove `Modes`) |
| `modes/lead.md` (novo) | a escada de rota e a tabela de verbos | lê a situação; nunca restata o kernel |
| `devanity-mode.js` | `/devanity` sozinho ou com objetivo emite a situação; `go`; `status` passa a listar o que está devido | um só escritor de `by: human`; `go` passa pela mesma função |
| `devanity-guard.js` | permite `write: oracle`; o escopo aprovado por `go` é o teto; mensagens de permissão citam `go`/`allow`, nunca `decide <option>` | falha permite e deixa rastro |
| `devanity-oracle.js` | a obrigação de prova para escrita em `write: oracle` | só roda checks declarados no `HEAD` |
| `devanity-ledger.js` | `act: grant` nos registros de concessão; leitores inferem nos antigos (com `path`, sem `question`); `stats` conta por ato | campo opcional |
| `rules.schema.json` | `write` opcional por caminho | nenhum campo obrigatório novo |
| `reference/vocabulary.md` e modos | render humano primeiro; consequências como casos; exemplos corrigidos; sem `/devanity improve` como próximo passo | uma gramática, um arquivo |
| `scripts/validate.mjs` | o conjunto de modos ganha `lead.md`; a regra "modos = argument-hint" passa a aceitar verbo com arquivo ou com rota | sem dependência |

Dependência proibida: o roteador nunca é carregado por subagente; implementer, oracle-author, verifier e worker seguem com seus contratos.

## 6. Falha, segurança e operação

| Risco | Prevenção | Detecção | Contenção | Recuperação |
|---|---|---|---|---|
| Escopo inflado para evitar paradas | `go` recusa glob mais largo que uma entrada do mapa sobre `high-risk`; a pegada é calculada pelo hook, não escrita pelo modelo | cobertura de escopo que o oracle já mede (declarado e não tocado) | a concessão morre com a mudança (24 h se não fechar) | `/devanity reset` |
| Oráculo fraco libera `high-risk` | opt-in por caminho, por PR, sobre evidência de mutação | mutantes sobreviventes nas linhas tocadas viram achado do verifier e do `review`; eventos `false_ready` | o job de CI roda o check e exige o bloco de prova | voltar `write` para `grant`, uma linha |
| O agente escreve o teste que o autoriza | só conta o `HEAD`; testes congelados; o implementer nunca escreve teste | `old test changed` | fila de decisão | — |
| Otimização para o verde | verifier de contexto limpo continua exigido em `high-risk` | sondas do verifier | — | — |
| `go` aprovado sem ler | o cartão só mostra o que excede o default | concessões por mudança no `stats` | escopo e validade | `reset` |
| Rota errada | a rota só escolhe profundidade; a escada do kernel vale em qualquer procedimento e o guard não depende da rota | evals `route-*` | — | o nome do modo como override |
| Hook falha ou `go` não é lido | — | rastro em `events.jsonl` | permite e não grava nada, e diz que não gravou | redigitar |

Não coberto, por não se aplicar: privacidade e operações destrutivas (o desenho não toca dados de usuário), sobrecarga.

Descartado: o prompt de permissão nativo do host (`permissionDecision: "ask"`). Pergunta a cada escrita, o hook não enxerga a resposta e o comportamento sob `bypassPermissions` não é documentado; não serve de âncora para `by: human`.

## 7. Decisões

| id | Decisão | Alternativa real | Sacrifica | Rever quando | Autoridade | Status |
|---|---|---|---|---|---|---|
| B-1 | Uma entrada: `/devanity [objetivo]` roteia; verbos só para visões e atos de autoridade | manter os sete verbos como entrada | o usuário que queria escolher o procedimento à mão (fica o override) | a rota erra em mais de uma célula em quatro nos evals `route-*` | mantenedor | aceito no merge do #57 |
| B-2 | O roteador é `modes/lead.md`; o kernel continua sendo `SKILL.md` | separar o kernel do corpo da skill (remove a releitura do kernel a cada `/devanity`) | ~1,5k tokens relidos por invocação | esse custo aparecer numa medição, ou a v1 já estar medida | mantenedor | aceito no merge do #57 |
| B-3 | Permissão e escolha são atos e registros distintos; o guard nunca pede `decide` para permissão | manter um registro só | nada no invariante "only /devanity decide writes by: human": `allow`, `go` e `accept` gravam pelo handler do `decide`, que segue o único escritor | — | mantenedor | aceito no merge do #57 |
| B-4 | Largada e chegada: `go` aprova o contrato e o escopo declarado vira o teto | um ato por área `high-risk` | granularidade da permissão | escopo declarado e não tocado crescer no `stats` | mantenedor, `/devanity decide G-001` em 2026-12-04 | aceito (§8) |
| B-5 | Um oráculo revisado no `HEAD` (`write: oracle`) substitui a permissão digitada; o humano entra quando um teste congelado muda ou quando não há oráculo | permissão digitada sempre | o portão humano onde o oráculo é declarado forte | um defeito escapar num caminho `write: oracle`: o caminho volta a `grant` | mantenedor, na conversa de 2026-12-04 | aceito |
| B-6 | Decisões-raiz: ordem de drivers como princípio `kind: order`; opções mostram casos; exemplos corrigidos | perguntar caso a caso | — | a ordem não decidir nenhum `trade` em três mudanças | mantenedor | aceito no merge do #57 |
| B-7 | Render humano primeiro, bloco de máquina no fim; `improve` deixa de ser passo digitado | manter a gramática como leitura | densidade para quem lê o ledger a olho | — | mantenedor | aceito no merge do #57 |
| B-8 | `review` ganha o passe de defeito | deixar a correção só com o verifier | tempo do `review` | o passe não achar nada que o verifier não ache | mantenedor | aceito no merge do #57 |
| B-9 | A fase B segue sem a linha de base A0.3 | tirar A0.3 antes | o "antes" de atenção: nenhuma afirmação de melhora | — | mantenedor, na conversa de 2026-12-04 | aceito |
| B-10 | A autoridade de escrita lida do git vem do commit em que a sessão começou (`write: oracle`, testes congelados, check declarado); nada que a sessão commita alarga o que ela escreve | ler no `HEAD` | um opt-in commitado na própria sessão só vale na próxima | o `SessionStart` não registrar o início em alguma instalação: a sessão fica sem concessão por oráculo | mantenedor, `/devanity decide G-011 session-start` em 2026-12-05 | aceito (`P-003` no mapa) |

## 8. Decisão bloqueante (respondida)

**G-001 = escopo**, pelo mantenedor em 2026-12-04 (`/devanity decide G-001 recommendation`: a opção recomendada). O hook gravou a regra no mapa como `P-001`, sob `plugin/hooks/**`. Ela descreve o comportamento da fatia 2 de §9, entregue no PR #57. O bloco fica como registro do que foi perguntado.

- **[DECIDE][blocking][G-001][rule] `go` autoriza todo o escopo declarado, ou um ato por área?**
  - axis: plugin/hooks/** × launch-grant-breadth
  - rule: aprovar o contrato de uma mudança autoriza a escrita em todo o escopo que ele declara, inclusive `high-risk` sem oráculo, enquanto a mudança estiver aberta.
  - derivation: B-5 (aceita) cobre só caminho com oráculo; nenhum princípio do mapa decide a largura de uma concessão.
  - context: permissões são da classe de alto risco; hoje cada glob pede um `decide --path`.
  - options: escopo → uma mudança que toca `plugin/hooks/**`, `scripts/**` e `plugin/scripts/**` pede um `go`, e descobrir no meio que precisa de `plugin/templates/**` para como emenda · por-area → a mesma mudança pede três atos, com outro nome para a carga de hoje · adiar → `go` não é implementado; B-3 e B-5 seguem.
  - recommendation: escopo, p=0.8; a largura fica contida pela recusa de glob maior que uma entrada do mapa e pela validade da concessão.
  - if undecided: a fatia 2 de §9 fica parada; as demais não dependem dela.

## 9. Implementação

Ordem por dependência; o `plan` é dono do sequenciamento. As fatias 1 a 4 tocam caminhos `high-risk`: cada uma é PR aprovada pelo mantenedor, com `devanity-proof`, verifier de contexto limpo e `review`. Em toda fatia o check que falha vem antes.

**Como foi entregue (2026-12-05):** o mantenedor escolheu um PR só para as fatias 1–7 (#57), em vez de um por fatia; cada fatia é um commit com seu check, e o verifier e o `review` julgaram o conjunto. A rodada do `review` achou que `write: oracle` lido no `HEAD` deixava a sessão se conceder escrita commitando o opt-in; a resposta (G-011, `session-start`, `P-003`) ancora o opt-in, os testes congelados e o check declarado no commit em que a sessão começou.

| # | Fatia | Check que falha primeiro | Depende de |
|---|---|---|---|
| 1 | Mensagens do guard citam `go`/`allow`; `act: grant`; `status` e `pending` separam o que é pergunta do que é permissão | `tests/guard.test.mjs`, `tests/decide-rules.test.mjs` | — |
| 2 | `go`: o contrato aprovado vira o teto; recusa de glob largo | um caso com três áreas `high-risk`: bloqueado antes do `go`, livre depois, bloqueado fora do escopo | 1 (`P-001` decide a largura) |
| 3 | `write: oracle` no schema e no guard; obrigação de prova no `Stop` | S4, S5 e S6 como casos de `tests/guard.test.mjs` e `tests/oracle.test.mjs` | 1 |
| 4 | `modes/lead.md`, a troca na tabela do kernel, a situação no hook, o validador, o `argument-hint`, o README | evals `route-*` (estado de fixture e prompt → procedimento acionado, scorer determinístico); `KERNEL_TOKEN_CAP` desce no mesmo diff | 1 |
| 5 | Vocabulário e modos: render, consequências como casos, exemplos, sem `/devanity improve` como próximo passo | `scripts/validate.mjs` sobre os exemplos; `mode-review-rounds` | 4 |
| 6 | Passe de defeito no `review` | um eval com o defeito fora do diff | 5 |
| 7 | `kind: order`; `init` e `audit` propõem a ordem com evidência | `tests/decide-rules.test.mjs` | 5 |

As fatias 1 a 3 atacam a carga de paradas e não dependem do roteador; por isso vêm antes.

**Sinais depois de implementado** (`ledger stats`): atos humanos por mudança fechada, por tipo; concessões repetidas no mesmo caminho; decisões que um princípio existente já decidia.

## 10. Fora desta fase

- **Mapa de símbolos injetado** (o que já existe no código, para o look-first não custar busca): são tokens em toda sessão; entra só com número.
- **Forma para capacidade nova** (comportamento observável e dono do estado antes dos módulos): pede frase no kernel; espera a medição de greenfield.
- **Statusline** com mudança aberta, fase e pendências.
- **Comandos irmãos** para as visões, se a descoberta pedir.

## 11. Risco residual

- Nada aqui está medido: sem A0.3, a fase não poderá afirmar que a atenção caiu, só contar os atos depois.
- `write: oracle` troca um portão humano por um teste; a qualidade desse teste é julgada uma vez, no PR do opt-in.
- Detecção de escrita por Bash continua heurística; o teto é o job de CI.
- A regra do validador que recusa um `rule:` que cria ato humano futuro é uma lista de frases (`deferred:` em `scripts/validate.mjs`): uma paráfrase fora dela passa, e um termo de produto como "approved by the payment provider" é recusado; o `review` e o verifier julgam o resto. A regra de `acceptance` (G-009: o `rule:` nomeia o risco aceito e quando a aceitação acaba) também é lida por palavra (`accepted`, `until`).
- A situação calculada pelo hook depende de `git` responder dentro do orçamento do hook; fora dele o roteador recebe "estado indisponível" e coleta sozinho.
- A proteção do arquivo de regras contra escrita por Bash é heurística (`git update-index`, `git checkout -- .`, `node -e` passam pelo guard); somada à âncora no início da sessão, uma cadeia de sessões desassistidas poderia commitar um opt-in numa e usá-lo na seguinte; desde G-012 (`P-004`) o opt-in só vale depois do merge no ramo principal. O `main` é perguntado ao próprio remoto no `SessionStart` (`git ls-remote`), nunca a uma ref local, que qualquer sessão reescreve. Três tetos ficam: num repositório só local o `main` local conta como principal, e uma sessão que commita nele direto abre o caminho para a seguinte; uma sessão pode apontar o remoto para outro lugar pela configuração (`git remote set-url`, `remote add origin`, `url.<x>.insteadOf`); e pode reescrever o ledger, ou um arquivo `high-risk`, por um interpretador (`node -e`, `python3` com heredoc), que a detecção de escrita por Bash não vê. Este último não é teórico: em 2026-12-06 o agente deste repositório escreveu três commits em `plugin/hooks/**` por `python3`, com a permissão expirada, sem que o guard visse; o mantenedor ratificou depois com `allow`. O `merge-base` é lido só dos objetos (sem refs de replace, sem `info/grafts`, sem commit-graph); resta um quarto teto: o git não re-hasheia um objeto ao lê-lo, então uma entrada de pack forjada ainda mente sobre os pais de um commit. O teto dos quatro é o job de CI e a proteção do ramo no servidor.
- A âncora de uma sessão que começa num ramo ainda sem commit (repositório novo ou ramo órfão) é gravada só pelo `SessionStart`, e só com evidência positiva (o ramo de HEAD não existe): `head: null`, medida desde a árvore vazia, sem conceder nada. O guard não a infere ali, porque não escreve nada num repositório sem commit. Uma sessão que o `SessionStart` perdeu nesse caso, ou cujo git estourou o prazo, é medida desde o HEAD no `Stop`: o trabalho que ela commitou não é medido.
- Uma sessão que começou num ramo sem commit lê o check do mapa na árvore de trabalho, mesmo depois de commitar (o piso de greenfield): não há commit revisado de onde ler. O guard protege o arquivo de regras contra escrita direta; o teto é o job de CI.
- Um commit de início removido por `gc` depois de um amend deixa a prova não medida (registrada, não bloqueada), e o motivo dado é "nenhum check declarado" em vez de "sem linha de base".
- O custo de um rename feito com `mv` e não adicionado ao índice conta o arquivo novo inteiro, e o antigo apagado; `git mv` ou o commit dão o diff. O git só detecta rename pelo índice.

## 12. Decisões da revisão completa (respondidas em 2026-12-06)

A revisão completa contra este documento (rodada 9) achou 19 itens; os que implementam o que já está decidido aqui, ou só apertam, entraram no PR #57 com o teste que falha antes. Dois alteram uma regra de permissão que só o mantenedor muda, e o terceiro é o próprio opt-in deste repositório. As três foram respondidas em 2026-12-06 e implementadas no #57; ficam aqui como registro.

- **[DECIDE][blocking][G-012][design] O opt-in `write: oracle` vale de qualquer commit anterior à sessão, ou só do que já entrou no ramo principal?** Respondida em 2026-12-06: `merge-base` (`P-004` no mapa); o guard lê o opt-in no `merge-base` do início da sessão com o ramo principal.
  - axis: plugin/hooks/** × oracle-opt-in-review
  - rule: a autoridade de escrita lida do git vem só de um commit alcançável a partir do ramo principal do upstream no início da sessão; um commit de agente num ramo de trabalho não concede nada até o merge.
  - derivation: `P-003` (G-011) exige um commit anterior à sessão, e não decide se esse commit foi revisado; o driver 1 de §2 diz "revisado por PR".
  - context: a revisão mostrou que a sessão N commita o opt-in e a sessão N+1 escreve `high-risk` sem ato humano (item 11, P0).
  - options: merge-base → o opt-in conta a partir do `merge-base(início, upstream)`; also decides que testar um opt-in novo num ramo pede `allow` até o merge, e que uma cadeia desassistida nunca se concede de uma sessão para a outra · início da sessão → fica como hoje; also decides que a sessão seguinte herda um opt-in que nenhum humano revisou.
  - recommendation: merge-base, p=0.75; é o único que torna verdadeiro o "revisado por PR" do driver 1.
  - if undecided: a leitura segue no início da sessão, e o risco fica listado em §11.

- **[DECIDE][blocking][G-013][rule] Uma permissão dada para uma mudança dura enquanto ela estiver aberta, ou no máximo 24 h?** Respondida em 2026-12-06: `cap` (`P-005` no mapa); a permissão dada para uma mudança vale enquanto ela estiver aberta e nunca mais de 24 h depois de digitada, salvo `--standing`.
  - axis: plugin/hooks/** × grant-lifetime
  - rule: uma permissão dada para uma mudança vale enquanto ela estiver aberta e nunca mais de 24 h depois de digitada, salvo `--standing`.
  - derivation: §6 diz "a concessão morre com a mudança (24 h se não fechar)", que se lê dos dois jeitos; um teste do guard fixa hoje "enquanto a mudança estiver aberta".
  - context: o agente mantém a mudança aberta declarando fases, então hoje é ele quem controla quanto dura a permissão (item 13, P1).
  - options: teto de 24 h → uma mudança aberta por três dias pede `go` de novo a cada dia; also decides que um laço desassistido que declara fases não estende uma permissão · vida da mudança → fica como hoje; also decides que um `allow` digitado na segunda ainda escreve na sexta se a mudança seguiu aberta.
  - recommendation: teto de 24 h, p=0.6; o humano é quem deve controlar a validade do que concedeu.
  - if undecided: fica como hoje, e o teste do guard continua fixando a vida da mudança.

- **[DECIDE][blocking][G-014][rule] Este repositório declara `"write": "oracle"` em `plugin/hooks/**`?** Respondida em 2026-12-06: `decline` (recusada pelo mantenedor); nenhuma área declara `write`.
  - axis: plugin/hooks/** × oracle-opt-in-evidence
  - rule: uma área `high-risk` só declara `write: oracle` quando uma sondagem de mutantes sobre o diff que a mudou não deixa sobrevivente sem teste que o mate; antes disso, cada escrita ali pede `go` ou `allow`.
  - derivation: `audit` só propõe o opt-in com evidência de `mutants.mjs` (FASE-B S6); §11 diz que a qualidade do teste é julgada uma vez, no PR do opt-in.
  - context: `node plugin/scripts/mutants.mjs --base origin/main --check "node --test tests/*.test.mjs" --max 30 -- plugin/hooks` em 7feb0a2: 30 mutantes, 23 mortos, 7 sobreviventes, todos na resolução de caminho do guard (`devanity-guard.js` 87–91: o limite de laço de symlink; 104: o inode de um hard link ao arquivo protegido; 172: o `-t` do `ln`). O de inode, o único que abre uma escrita, ganhou teste neste PR e morre; os outros seis seguem vivos. 478 mutantes não rodaram (`--max 30`).
  - options: recusar por ora → `plugin/hooks/**` segue pedindo ato humano; also decides que o opt-in de qualquer área espera uma sondagem completa sem sobrevivente · declarar agora → o oráculo libera escrita na área do próprio guard com seis sobreviventes conhecidos; also decides que uma amostra de 30 basta como evidência.
  - recommendation: recusar por ora, p=0.8; a área é o guard que concede escrita, e a amostra ainda tem sobreviventes nele.
  - if undecided: nada muda; `devanity.rules.json` não tem `write` em área nenhuma.


## 13. Rodada final (2026-12-07, depois do merge do #57)

O `review` pós-merge (hooks, superfícies da skill, scripts, evals e docs, com passe de contexto limpo) achou um P0 e uma série de desvios; todos entraram, cada mudança de comportamento com o check que falha antes:

- **G-015 (P0):** a escrita concedida por `write: oracle` era medida com o check do mapa do commit de início, que um commit de ramo não mergeado pode enfraquecer; agora é medida com o check declarado na base revisada de onde a permissão foi lida (`P-004`). Pela decisão G-004 (`record-base`, `P-008`), o ledger guarda só o commit dessa base e o oráculo relê o check no git; nunca roda um texto do ledger, e uma base que o início da sessão não descende (um commit feito na sessão) não conta. Resíduo declarado: um início que não descende da base da permissão (checkout de um commit mais antigo, ou início sem commit num branch órfão) é medido só com o check do próprio início.
- **Respostas:** `decide` (e por ele `accept` e `--except`) recusa um placeholder `<…>` que não é opção da pergunta; `accept` só responde com uma recomendação que nomeia uma das opções; toda linha de comando que os hooks imprimem leva o id inteiro.
- **Atenção humana:** duas ou mais respostas devidas saem numa linha só (`/devanity decide G-1 a, G-2 b`), na situação, no `status` e no `pending`; um `fix G-…` segue com a árvore suja, porque aquele diff é o que o `review` julgou; um verbo do hook digitado é só repassado pelo roteador. Opções escritas como sub-itens passam a ser lidas, então a linha a digitar sai mesmo quando o agente não usa a forma de uma linha.
- **Mensagens e docs:** a duração de uma permissão diz o teto de 24 h (`P-005`); "início da sessão" virou "base revisada" onde o código lê a base; o README, o `hooks.md` e o vocabulário da skill dizem o que o hook faz.
- **Rastros:** falhas do `SessionStart` e do git no guard deixam evento; `ledger.read` ignora linha que não é objeto.
- **Versão `1.0.0`**, sem a rodada comparativa nem A0.3 (medição viva suspensa desde 2026-10-02): o README diz que não afirma ganho medido.

Fica de fora, por depender de uso real e não de código: A0.3, a rodada viva e F4 (PLAN.md).

Para o mantenedor: o invariante antigo de `plugin/hooks/**` em `devanity.rules.json` ("the oracle runs only checks declared at the session's start commit") ficou mais estreito que `P-008`, que o refina; só um humano edita o mapa.

## 14. Rodada 1.1.0 (2026-12-08): a prova que se enxerga

A avaliação do `1.0.0` como produto apontou três perdas para os plugins só-prompt: o humano não via o que foi imposto, responder custava digitação exata, e o oracle tinha um furo de medição. Cada mudança de comportamento entrou com o check que falha antes.

- **G-030 (`todas`, respondida em 2026-12-08):** toda área high-risk ou `core` tocada é medida pelo próprio check, cada um numa execução própria (um `cd`, `||` ou `;` de um não alcança o outro), áreas aninhadas incluídas quando o próprio mapa lê o caminho como high-risk ou `core` (um recorte `trivial` ou normal não herda check); a prova os nomeia unidos por `&&`. Antes, o check do glob mais específico julgava o diff inteiro: um diff em `plugin/hooks/**` e `plugin/.claude-plugin/**` era medido só pelo `validate.mjs`.
- **Responder custa um caractere:** `decide <id> <n>`, sozinho ou em lote; opções separadas por `·` ou ` | `; pergunta de teste congelado (`T-…`) some sob um `allow`/`go` humano que cobre o caminho; recap de pergunta sufixada (`asked_as`) não reenfileira; um `[DECIDE]` com id real fora da forma para o turno e mostra a forma (antes era descartado em silêncio, e aconteceu nesta própria rodada).
- **O que o humano lê:** `pending` com opções numeradas, a recomendada marcada e a linha que responde; diff de teste como contagem e linhas; `/devanity help`; `status` com o recibo (o que foi pego, retido, respondido e provado aqui); um VERIFIED falso chega ao humano por `systemMessage`.
- **Band** (experimental): módulo de hooks em arquivo próprio; lê `devanity-mode.js --band` e só preenche a caixa do prompt, então a mensagem digitada continua a única âncora humana. Validada e testada com `claude plugin validate|test`, fora do CI; não foi vista desenhada em toda superfície.
- **Ratchet de linhas** nos hooks (`HOOK_LONG_LINES` em `scripts/validate.mjs`): legado congelado em 160 colunas, só pode cair; arquivo novo começa em zero.
- **Versão `1.1.0`** `[DECIDE][provisional]`: derivada de `P-007` (a versão é declaração do mantenedor) e do plano aprovado com `go`; reverte em uma linha por arquivo (`plugin.json`, `SKILL.md`, os dois README, `kernel-sentences.md`).

A linha `allow` impressa só existe para caminho simples ou glob que o mapa declara no commit de início da sessão; rótulo ou caminho escrito pelo agente com flag nunca vira linha a enviar. O verificador de contexto novo rodou seis rodadas; cada quebra virou teste.

Risco residual novo: a âncora "mensagem digitada" vale contra o agente, não contra outro plugin instalado, que pode reescrever `prompt.submit`; é a fronteira de confiança do host. Continua fora: a rodada comparativa e A0.3. "Melhor que os plugins só-prompt" é afirmado como mecanismo (o que é imposto), não como eficácia medida.
