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
  providers/   uma atividade de medição de fora em lote de observações (balance: uma avaliação do Balance)
  packs/       padrões prontos de scorecard, como dados (software-architecture: topologia e arquitetura)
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
| o registro cresce além da dobra em memória | partição por ano e mês | o tempo de leitura | índice adiado (§4) |

A primeira rodada do verifier de contexto limpo (7 sondas, 1 resistiu) achou: um operador aposentava o critério que o julgava, ou reversionava a medida e virava um veredito no meio do período; um arquivo `null` derrubava leitura e `verify`; uma leitura "como estava em" um instante ainda aberto mudava depois de um merge aceito; `CLAUDECODE` vazio escrevia como pessoa; um nível perdido pela medida contava como o menor; anos abaixo de 100 viravam 19xx; três entradas malformadas da CLI davam pilha. Cada um entrou como teste que falhou antes da correção.

A segunda rodada (7 sondas, 1 resistiu) achou que o operador ainda movia a própria régua: levando a chave do critério para outro sujeito, ou tirando-se da lista de operadores. Agora uma chave nomeia uma coisa só (o critério guarda sujeito e medida, o elemento o scorecard, o scorecard o sujeito, o vínculo o tipo); quem opera um sujeito opera tudo abaixo dele e não versiona o sujeito; um valor observado sob uma versão da medida que mudou de significado depois do início do período não é julgado; `verify` recusa registro novo no mesmo instante do último da base; um registro aninhado além do que qualquer registro precisa, um arquivo ilegível e entradas malformadas da CLI viram mensagem.

A terceira rodada (7 sondas, 2 resistiram) achou que um item sem versão da medida, admitido sob a versão vigente, escapava da comparação de significado; agora ele é lido sob a versão em vigor quando foi escrito. Também: um nome de registro que o git cita, `records` como arquivo, um `--registry` que é arquivo e um pacote com `scorecard: null` viram mensagem, nunca pilha.

A quarta rodada (7 sondas, 2 resistiram) achou: um link em `records` seguido até `/dev/zero` ou em ciclo; uma hipótese revista que, redesenhada com o sinal oposto, herdava o status e a evidência; duas medidas sobre o mesmo indicador do Balance, só uma observada; um elemento vivo sob um pai aposentado sumindo da leitura com seu `missed`; uma leitura sobre arquivos ilegíveis em silêncio. Agora um link nunca é seguido; uma revisão julga a seta que viu (de, para, sinal, defasagem); toda medida de um indicador é observada; um elemento desligado é lido como raiz que diz de quem se desligou; a leitura nomeia o que não contou.

A quinta rodada (7 sondas, 2 resistiram) achou: um objetivo reversionado como iniciativa escondia seu `missed`; `records` como link era seguido; `--as-of 5` virava 2001; um `scope` malformado do Balance fundia medições; um pacote sem chave ou com critério de outro sujeito passava. Também: um operador julgava o próprio sujeito, e alguém podia fixar a régua e depois se fazer operador. Agora o elemento guarda o tipo; o próprio `records` nunca é seguido; um instante é data ou data e hora; `scope` e chaves de pacote são conferidos; o critério sugerido julga só o sujeito nomeado; quem opera não julga; ninguém se faz operador de um sujeito que já existe; uma lista que falha no meio diz o que já gravou.

A sexta rodada (7 sondas, 3 resistiram) achou: uma revisão gravada num ramo era creditada à seta redesenhada em outro; `pack apply` falhava no meio sem dizer o que gravou; `write` seguia um `records` que é link; um argumento a mais era ignorado; um critério com operação de ordem julgava uma medida que virou nominal. Agora a revisão nomeia a versão da seta que viu; o pacote diz o que gravou; a escrita só cai onde a leitura a acharia; a CLI recusa argumento a mais; um critério que a medida do período não sabe ler não julga; um `scope` de repositório não tem id.

A sétima rodada (7 sondas, 2 resistiram) achou: um link no ano ou no mês de `records` desviava a escrita para fora do registro; um `kind` dentro de um item de pacote virava critério de outro sujeito; uma flag com erro de digitação era ignorada e a escrita caía no registro padrão; `analyzer` e `commit` malformados viravam texto; `--registry ''` gravava na pasta de trabalho. Agora todo diretório no caminho da escrita é do registro; um item de pacote não nomeia o próprio tipo; a CLI só aceita flags que lê, nunca com valor vazio; o Balance precisa de `analyzer` e `commit` bem formados.

A oitava rodada (7 sondas, 5 resistiram; autoridade, bifurcação, revisão entre ramos e fronteiras de período resistiram) achou: um objetivo sob uma iniciativa aninhada era lido duas vezes, seu `missed` contado em dobro; `loadAt` contava um link guardado no git como registro. Agora uma iniciativa nunca é filha na árvore, e o que fica sob ela é raiz desligada, lida uma vez; `loadAt` lê pelo modo do git e confere o caminho pelo id, como `load`.

A nona rodada (7 sondas, 5 resistiram) achou que o mesmo veredito podia contar duas vezes: dois vínculos `measures` iguais, ou uma medida sob dois objetivos somada no nó que os contém. Agora um vínculo igual a outro vivo é recusado, e cada nó conta cada veredito (medida, instância) uma vez, por quantos caminhos chegue a ele. O diretório do registro é o que quem chama nomeia; dentro dele, a escrita nunca segue um link.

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

Depois, em ordem: uma superfície MCP; o ato digitado `/devanity accept`; o ledger do Devanity como provedor (o scorecard de governança de agentes: provas medidas, alegações não sustentadas, escritas retidas); regras de controle estatístico como novo tipo de comparação no critério.
