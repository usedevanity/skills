# Devanity — Fase D: o núcleo é um registro de scorecards

Status: proposta e aceita em 2026-12-12 por pedido do mantenedor ("quero no núcleo do devanity um sistema de balanced scorecard… um sistema abstraído pra registro… não precisa ser só de engenharia"; "evolua da melhor forma… sem parar, autônoma, auto-merge") · Classe de arquitetura: `A2` (cria um núcleo novo, move uma fronteira de estado entre Balance e Devanity e reescreve a D1 do ADR 0001 do Balance) · `architecture.status`: `resolved`.

Companheiro de [SPEC.md](SPEC.md) e [PLAN.md](PLAN.md). A evidência está no relatório "Núcleo de Balanced Scorecard para agentes" (2026-12-12, fora do repositório, no ambiente do mantenedor): o que segue cita dele só as conclusões que viram decisão.

## 1. Propósito e escopo

**Em uma frase:** o Devanity passa a ter no centro um registro de scorecards, agnóstico de domínio, em que o que se quer (estrutura e critérios), o que se observou (observações com origem) e o que se decidiu (revisões) são registros imutáveis, e em que quem opera um processo nunca escreve a régua que o julga.

**Por que no Devanity:** o Devanity já é a metade de governança (quem pode o quê, com que prova). Um scorecard é o lugar onde a governança declara o que quer e confronta com o que observou. O governo dos atos de um agente (guard, oráculo, ledger) vira a primeira aplicação do núcleo, não a única.

**Não objetivos:** medir (o núcleo nunca executa nada nem lê o código de ninguém); uma nota agregada como leitura padrão; desenhar a seta causal como fato; painel visual; frase nova no kernel do `devanity`; dependência nova; afirmar que o BSC melhora resultados (a evidência é observacional).

## 2. Drivers, em ordem

1. **Quem é medido nunca escreve a régua** (restrição rígida). Um agente, ou uma pessoa que opera um sujeito, não efetiva definição de medida, critério ou meta desse sujeito. O ImpossibleBench mostra que tirar do agente o acesso de escrita aos testes é a mitigação que mais funciona; o caso Campbell-Kerr é o mesmo erro com pessoas.
2. **O passado não muda em silêncio.** Toda avaliação passada é reprodutível a partir dos registros que existiam quando ela valeu. Editar estrutura ou critério nunca reescreve o significado de um período já julgado.
3. **Medida, critério e veredito são três coisas** (ISO/IEC/IEEE 15939). O mesmo histórico de observações pode ser julgado por critérios diferentes sem que nenhum valor mude.
4. **Agnóstico de domínio.** Um hospital, um processo operado por agentes e uma arquitetura de software cabem sem campo nem tipo de domínio no núcleo: o domínio é dado.
5. **Cada camada funciona sem a de cima.** O núcleo não nomeia provedor (Balance, CI, registro clínico), pacote de padrões, host nem agente.
6. **Mínimo.** Um mantenedor; sem dependência; nenhuma abstração antes do segundo uso.

| # | Estímulo | Resposta esperada |
|---|---|---|
| S1 | um agente tenta fixar a meta de uma medida de um processo que ele opera | recusa na escrita, com o motivo; ele pode propor, e a proposta fica aberta até um humano aceitar |
| S2 | o dono renomeia um objetivo e troca o critério de uma medida | as avaliações de períodos passados, lidas "como estavam em", não mudam; os períodos que começam depois usam o critério novo |
| S3 | um critério é fixado no meio de um período | aquele período fica sem julgamento, e a leitura diz por quê; nada é julgado por uma régua posterior a ele |
| S4 | um objetivo com dez medidas, uma delas `missed` | a leitura padrão mostra a distribuição (quantas `met`, `watch`, `missed`, sem medida) e a pior à vista, nunca uma média |
| S5 | uma medida não pode ser observada (falta o histórico, falta adotar algo) | a observação diz o que falta; nunca vira `missed` |
| S6 | duas sessões escrevem ao mesmo tempo no mesmo registro, em ramos diferentes | o merge do git não conflita; se as duas versionaram a mesma chave, `verify` aponta a bifurcação e o CI recusa até um humano resolver |
| S7 | alguém edita ou apaga um registro já gravado | `verify` contra a base recusa: o registro é só de acréscimo |
| S8 | um sujeito tem dados sensíveis (o oncobasis, com dados de pacientes) | o registro guarda valores de medidas (número, booleano, nível declarado), nunca um dado individual; o esquema não tem onde pô-lo |

## 3. Modelo

### 3.1 Um registro, dez tipos

Tudo é um **registro**: um objeto JSON imutável, num arquivo próprio, com envelope comum (`schema`, `id` ordenável por tempo, `kind`, `at`, `by` = `{kind: human|agent|tool, id}`, `digest` sha256 do resto). Não há estado mutável: o estado num instante é a dobra dos registros com `at` até ele.

| Tipo | Versionado por `key` | O que é |
|---|---|---|
| `subject` | sim | o que é avaliado (organização, sistema, processo, repositório), com `parent` para cascata e `operators`: quem o opera |
| `scorecard` | sim | a estrutura de um sujeito, com cadência de revisão e missão |
| `element` | sim | tipo fechado: `perspective`, `theme`, `objective`, `initiative`; `parent` é o único "contém" |
| `measure` | sim | definição: atributo, método (`objective`/`subjective`), escala, unidade, direção, níveis, fórmula em texto, fonte sugerida |
| `link` | sim | `measures` (medida → objetivo), `supports` (iniciativa → objetivo), `cascades` (objetivo → objetivo de outro scorecard), `hypothesis` (seta causal: sinal, defasagem, justificativa, status declarado) |
| `criterion` | sim | para um sujeito e uma medida, regras ordenadas `status ← comparação`, com um `else`; a primeira que casa decide |
| `observation` | não | um lote de uma atividade (quem mediu, com que versão, sobre o quê): sujeito, período, itens `medida[@instância] → valor`, ou "não mensurável: falta X", ou "não se aplica"; origem por lote, sobrescrita por item |
| `judgment` | não | o status que uma pessoa atribui a (sujeito, medida, período), com o motivo; convive com o da regra, não o apaga |
| `review` | não | revisão datada de um scorecard: períodos examinados, hipóteses com o status novo e a evidência, decisões (`reaffirm`, `adjust`, `replace`, `retire`) |
| `proposal` | não | um registro de definição que alguém sem autoridade propõe; um humano o aceita gravando a definição com `accepts` |

O que **não** é tipo: o período é um valor com gramática (`2026`, `2026-Q4`, `2026-12`, `2026-W50`, `2026-12-12`), não uma entidade; a avaliação é derivada, nunca gravada; o evento é o próprio registro.

### 3.2 As transições

- **Versionar:** um registro com a mesma `key` e `supersedes` igual à versão vigente. `supersedes` diferente da vigente é recusado na escrita (concorrência otimista); duas versões sobre a mesma base, vindas de ramos diferentes, são uma bifurcação que `verify` recusa. `retired: true` aposenta; uma chave nunca é reutilizada.
- **Julgar:** `avaliação(observação, critério)` é uma função pura. O critério que julga um período é a última versão gravada **antes do início** do período, e a medida também: reversionar uma medida no meio do período não muda como ele se lê. Sem critério, o item fica `unjudged`, e a leitura diz se havia um critério gravado depois; um critério que cita um nível que a medida perdeu também deixa o item `unjudged`, dizendo qual. O critério lê a medida no significado para o qual foi fixado: se a medida que julga o período mudou de significado (método, escala, unidade, direção, níveis, fórmula, fonte) depois do critério, o período fica `unjudged` até uma pessoa fixar a régua de novo; uma régua em minutos nunca julga horas.
- **Assentado:** o passado é imutável só até o último registro lido (`settled` na leitura). `verify --base` recusa registro novo datado antes do último da base, então um merge só acrescenta ao tempo depois dele; uma leitura "como estava em" um instante posterior a `settled` ainda pode mudar.
- **Status:** `met`, `watch`, `missed` (das regras ou de um julgamento); `unjudged`, `not-measurable`, `not-applicable`, `absent` (sem observação). Só os três primeiros são juízo; os outros quatro dizem o que falta.
- **Hipótese:** uma seta nasce com o status que o autor declara (`declared`); só uma revisão a muda (`testing`, `supported`, `refuted`), com a evidência anexada.
- **Agregar:** a leitura de um nó é a distribuição dos status dos filhos, com o pior primeiro. Um veredito único existe só como regra nomeada `floor` (qualquer `missed` reprova; qualquer `watch` alerta; tudo `met` passa; senão, sem juízo), pedida pelo leitor, nunca o padrão.

### 3.3 Autoridade por tipo de registro

| Escreve | `human` | `agent` | `tool` |
|---|---|---|---|
| `subject`, `scorecard`, `element`, `measure`, `link`, `criterion` | sim, exceto, para quem opera um sujeito, escrever ou aposentar um critério dele, ou versionar ou aposentar uma medida pela qual um critério vivo dele julga; e ninguém se torna operador de um sujeito que já existe | não: propõe | não |
| `observation` | sim | sim | sim |
| `judgment`, `review` | sim, exceto julgar um sujeito que opera | não | não |
| `proposal` | sim | sim | sim |

A origem diz como o valor foi obtido (`extracted`, `claimed`, `attested`, `observed`, `judged`, os mesmos nomes do Balance e da D5 do ADR 0001 dele); `by` diz quem gravou. As duas ficam visíveis; nenhuma leitura as mistura.

Quem é `human` na escrita: a superfície decide e o envelope registra. Uma sessão de agente (`CLAUDECODE` no ambiente) grava sempre como `agent`, seja qual for o argumento. O que garante que um registro `human` veio de uma pessoa é o mesmo que garante o resto do repositório: o merge revisado na linha principal (P-004). Risco residual na §6.

## 4. Composição e topologia

```text
plugin/scorecard/
  core/        o núcleo: registro, leitura, julgamento, autoridade, verificação; importa só node:*
  providers/   uma atividade de medição de fora em lote de observações (balance: uma avaliação; devanity: o ledger)
  packs/       padrões prontos de scorecard, como dados (software-architecture; agent-governance)
  signals.mjs  uma série lida como processo: gráfico XmR, limites naturais, sinais
  cli.mjs      a superfície: registrar, propor, observar, consultar, ler, verificar
plugin/skills/scorecard/  a segunda capacidade: como um agente usa o registro sem escrever a régua
```

- `core/` não importa `providers/`, `packs/` nem `cli.mjs` (um teste lê os imports). Um pacote é dado, nunca código: aplicá-lo grava propostas (agente) ou definições (humano) pelo mesmo caminho de qualquer escrita.
- O registro vive no repositório de quem o usa, por padrão em `.scorecard/` (fora de `.devanity/`, que guarda o que agente nunca grava: no registro o agente grava observações e propostas, e `admit` decide o que cada um pode acrescentar), um arquivo por registro em `records/AAAA/MM/<id>.json`, versionado pelo git. Um arquivo por registro faz o merge nunca conflitar e o "só acréscimo" ser verificável (`verify --base <ref>`).
- `deferred:` a leitura dobra todos os registros a cada chamada, O(registros); um índice por chave quando um registro passar de ~10⁵ registros ou a leitura passar de 1 s.

## 5. O que muda fora deste repositório

**Balance** (ADR 0003 lá): a D1 do ADR 0001 dizia "Devanity never measures state". Continua verdade: o núcleo registra, julga e revê, mas nunca mede. O que muda é o comparador: o perfil do `balance.json` segue julgando uma mudança contra a base (portão de PR); o critério de gestão de um sujeito, fixado por uma pessoa antes do período, passa a morar no registro do Devanity. O Balance continua sem estado e vira o primeiro provedor de observações `extracted` (e `claimed`, onde ele mede uma declaração).

## 6. Riscos e o que esta fase não afirma

| Perigo | Prevenção | Detecção | Resíduo |
|---|---|---|---|
| agente grava um registro `human` contornando a superfície (escrevendo o arquivo à mão, ou tirando `CLAUDECODE` do ambiente) | a superfície grava `agent` numa sessão de agente; o guard já barra escrita em caminho do mapa | o PR mostra o arquivo; `verify` confere digest e autoridade | aceito até um ato digitado (`/devanity accept`) gravar por hook, como o `decide` grava `by: human`; revisar quando um registro `human` for achado sem merge humano |
| relógio de quem grava mente (`at` no passado para julgar com régua antiga) | `verify --base` recusa registro novo com `at` anterior ao último da base | idem | um `at` falso mas posterior à base passa; o merge revisado é o controle |
| dado pessoal entra como valor | o esquema só aceita número, booleano ou um nível declarado; texto livre só em definições e notas | revisão do PR | uma nota de julgamento ou revisão pode conter texto sensível: a skill instrui a nunca pôr dado individual |
| um registro do ledger do Devanity escrito à mão com data dentro de um período já importado | `import devanity` grava a janela lida, e a parcela de provas, que pode trazer a palavra do agente, é `claimed` | reimportar o período muda o valor, e a observação nova fica ao lado da antiga | o ledger é local e não assinado: o que vem dele vale o que vale o repositório de quem o roda |
| o registro cresce além da dobra em memória | partição por ano e mês | o tempo de leitura | índice adiado (§4) |

Um verifier de contexto limpo (7 sondas por rodada) achou falhas em nove rodadas e nenhuma na décima; cada falha entrou como teste que falhou antes da correção. Por classe, o que ficou como invariante:

- **Régua**: quem opera um sujeito (ou um ancestral) não fixa, aposenta nem versiona o critério dele, não o julga, não versiona a medida que um critério vivo dele lê, e ninguém se faz operador de um sujeito que já existe. Uma chave nomeia uma coisa só: o critério guarda sujeito e medida, o elemento o scorecard e o tipo, o scorecard o sujeito, o vínculo o tipo.
- **Significado**: um período é lido pela medida e pelo critério anteriores ao seu início; um valor observado sob outro significado, um nível perdido ou uma operação que a escala não lê dão `unjudged`, nunca um veredito. Um item sem versão é lido sob a versão em vigor quando foi escrito.
- **Contagem**: cada nó conta cada veredito (medida, instância) uma vez; um vínculo igual a outro vivo é recusado; uma iniciativa nunca é filha, e o que fica sob ela, sob um pai aposentado ou num ciclo é raiz desligada que diz de quem. Uma revisão julga a versão da seta que viu.
- **Arquivo**: o diretório do registro é o que quem chama nomeia; dentro dele nenhum link é seguido, na leitura (`load`, `loadAt` pelo modo do git) ou na escrita; o caminho confere com o id; um arquivo ilegível ou um registro recusado é nomeado na leitura, nunca calado.
- **Superfície**: numa sessão de agente toda escrita é do agente (`CLAUDECODE` definido, mesmo vazio); a CLI só aceita flags que alguma de suas ordens lê, nunca vazias, e argumentos na conta; um instante é data ou data e hora reais; uma lista que falha no meio diz o que já gravou; pacotes e avaliações do Balance malformados viram mensagem, nunca pilha nem texto livre.

Esta fase **não afirma** que um scorecard melhora alguma coisa. Os testes T1 (o esquema é agnóstico: três domínios sem código de domínio) e T2 (a história é reprodutível) do relatório viram testes automatizados aqui; T3 a T7 (distribuição contra média com leitores, separação de escrita contra trapaça, setas que predizem, controle estatístico, revisões que mudam decisões) exigem dados reais e ficam para depois de dois ciclos de revisão do primeiro scorecard.

## 7. Fatias

Cada fatia entra com seu teste visto falhando antes e com o check do mapa verde.

| Fatia | Entrega | Teste |
|---|---|---|
| D0 | esta decisão, o PLAN e o ADR 0003 do Balance | — |
| D1 | `plugin/scorecard/core/`: registro, versão, leitura "como estava em", julgamento, autoridade, `verify` | S1–S8 como testes; T2 |
| D2 | `cli.mjs` e a skill `scorecard` | a CLI pelo processo, como um usuário a chama |
| D3 | T1: três scorecards de domínios diferentes (gestão de um sistema clínico, governança de agentes, um hospital publicado) só como dados | nenhum tipo novo no núcleo |
| D4 | `packs/software-architecture.json` (topologia e arquitetura) e `providers/balance.mjs` | uma avaliação real do Balance vira observações julgadas pelo pacote |
| D5 | o primeiro uso: o pacote aplicado ao próprio Balance, como propostas que o mantenedor aceita | — |
| D6 | `providers/devanity.mjs` e `packs/agent-governance.json`: os registros do ledger datados no período, quando quer que escritos, pois o ledger é local e não assinado, e, de cada fechamento datado nele que encerra uma abertura, os atos da abertura que ele fecha, por mais cedo que venham (`stats(cwd, now, { since })`; as áreas, pelo mapa do checkout), como observações; a parcela de provas, que pode trazer a palavra do agente, é `claimed`, o resto `extracted` | um ledger com registros dentro e fora do período, julgado pelo pacote |
| D7 | `signals.mjs`: a série como processo (média ± 2,66 · amplitude móvel média, com 6 valores ou mais; sinal num ponto além dos limites ou no oitavo seguido de um lado do centro, lido melhor ou pior pela direção) | séries com e sem sinal |

Controle estatístico é leitura, não critério: um limite natural sai dos próprios dados, e um critério que o usasse deixaria a série fixar a própria régua. O critério segue sendo o que uma pessoa fixou antes do período; o sinal diz quando o processo mudou, e a revisão decide o que fazer.

Encerrado sem construir: uma superfície MCP. Duplicaria a CLI sem capacidade nova (um agente já a chama pelo shell, com `--json`), e uma segunda superfície é uma segunda autoridade a manter igual à primeira.

Esperam fora desta fase: o ato digitado `/devanity accept`, que grava `by: human` por hook e depende da mudança dos hooks em curso (skills#99); e T3 a T7, que pedem dois ciclos de revisão de um scorecard real.
