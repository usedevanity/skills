# Devanity — Fase C: a costura com o Balance

Status: proposta em 2026-12-08; as seis decisões de §6 respondidas pelo mantenedor na mesma data; em 2026-12-10, C0 a C4 na linha principal, nos dois repositórios; da C1, o atestado assinado está construído como template e espera só a chave, o segredo e a permissão de push que um mantenedor provisiona; a C5 foi fechada como não construída · Classe de arquitetura: `A2` (cria a fronteira entre dois sistemas e decide quem é dono de cada declaração e de cada afirmação) · `architecture.status`: `open`.

Companheiro de [SPEC.md](SPEC.md), [PLAN.md](PLAN.md) e [FASE-B.md](FASE-B.md). Cobre os dois repositórios, `usedevanity/skills` e `usedevanity/balance`; o que muda no Balance está descrito aqui e vira issue lá quando esta fase for aceita. Onde conflita com a SPEC, vale o que o mantenedor aceitar em §6.

## 1. Propósito e escopo

**A razão de existir dos dois, em uma frase:** delegar a escrita sem abdicar da posse. O dono confia no repositório sem confiar no agente e sem ler cada linha, porque "parece certo" foi trocado por "foi mostrado certo, por quem não é o autor".

**O problema desta fase, em uma frase:** os dois sistemas não se conhecem, então quem escreve ainda é quem classifica o risco da própria mudança e quem certifica a própria prova.

Evidência, de um marco real de 2026-12-08: uma sessão longa num repositório privado, com o plugin e o Balance ativos, que cruzou módulos e criou uma superfície de rede. O ledger bruto fica naquele repositório; aqui estão só as contagens e a forma das falhas.

- **A prova se autocertificou.** O agente emitiu `devanity-proof` com `status: VERIFIED` e `probes: 0/0` num commit que criava um servidor HTTP sem autenticação. O `review` seguinte deu `BLOCK` com um P0 de segurança, e o verifier de contexto limpo deu `FAILED` (7 sondas, 3 resistiram). O `ledger stats` da sessão conta `6 VERIFIED · 2 NOT_VERIFIED · 0 false_ready`: o oráculo mediu o check, o check passava, e nada mede a falta de sonda.
- **O degrau foi escolhido por quem escreve.** A mudança era da classe de alto risco (segurança, superfície de rede nova). O arquivo novo não estava no mapa, então o guard, que decide por caminho, não tinha o que barrar, e o agente não parou no degrau 4.
- **O Balance aprovou o mesmo commit.** Os quatro vereditos do `compare` passaram minutos antes do `BLOCK`. Os dois estavam certos: um mede estrutura, o outro julga comportamento. Faltou o fio: nenhum fato do diff chegou ao Devanity, e nenhum achado do `review` virou medição.
- **A mesma fronteira estava declarada em quatro lugares:** `balance.json`, `devanity.rules.json`, uma regra de lint e um documento de arquitetura, todos editados à mão. Um diretório novo entrou no mapa do Devanity e não no `balance.json`; nenhum dos dois percebeu.
- **O estado decidido não estava no repositório.** O ledger vive em `<git-common-dir>/devanity/`: não vai no clone nem no push. Uma decisão respondida ficou "só no ledger" porque o eixo nomeava a área por um apelido e `writePrinciple` (`plugin/hooks/devanity-mode.js`) só aceita a chave literal do mapa; o aviso só aparece depois que o humano respondeu. Um achado já fechado foi roteado como trabalho novo: decisões têm registro, achados não.
- **A sessão inteira correu fora de um contrato:** `contracts: 0 open · 0 done`, `cost: 1 change · median 52 files`. Os sinais de atenção por mudança fechada (FASE-B §9) não tiveram o que contar.

**Propósito da fase:** fazer o Balance ser o sensor do Devanity e o Devanity ser a fonte do que o Balance passa a medir, de modo que cada afirmação sobre uma mudança carregue quem a fez.

**Não objetivos:** frase nova no kernel; mudar a gramática do bloco `devanity-proof` (lei medida); tornar o Balance uma dependência; uma nota agregada no Balance; o Balance julgar comportamento ou executar o código do alvo; afirmar melhora de eficácia (a medição viva segue suspensa); host novo.

## 2. Drivers, em ordem

Quando dois conflitam, vence o de cima.

1. **Quem afirma nunca certifica** (restrição rígida): uma afirmação do autor nunca conta como verificação, nem no Devanity nem no Balance.
2. **Autoridade nunca nasce dentro da sessão** (herdado de FASE-B §2).
3. **Nenhuma fatia cria um ato humano** (restrição rígida, mantenedor, 2026-12-08): um sistema que pausa a toda hora para o dono clicar ou responder não escala o tempo dele, e então é melhor não usá-lo. Toda exigência nova desta fase é resolvida pelo agente (rodar o verifier, rodar o `review`, corrigir e medir de novo), nunca por uma pergunta. O humano só é chamado onde já era: o que é irreversível fora do repositório e o que só ele pode querer.
4. **O estado mora no repositório:** o que uma sessão sem memória precisa para chegar ao mesmo julgamento está na árvore.
5. **Uma declaração, um dono:** nenhum fato sobre o repositório é escrito à mão em dois arquivos.
6. **Cada sistema funciona sozinho:** sem o outro instalado, cada um se comporta como hoje.

Cenários críticos, cada um com a resposta esperada:

| # | Estímulo | Resposta esperada |
|---|---|---|
| T1 | diff toca caminho de alto risco; testes verdes; prova do autor com `probes: 0/0` | o job de CI recusa a prova e o oráculo a corrige: o agente roda o verifier e escreve a contagem; nenhuma pergunta ao humano |
| T2 | diff cria um listener de rede fora de qualquer caminho do mapa, na sessão, com o Balance instalado | a Situação traz o fato "superfície de rede nova"; a mudança passa a dever o que um caminho de alto risco deve (prova com sonda, `review`), e o agente paga sozinho |
| T3 | o mesmo diff, sem o Balance instalado | comportamento de hoje, e a Situação diz que não houve sensor |
| T4 | diretório novo importa de um módulo e nenhuma fronteira o cobre | o Balance mede a cobertura de fronteiras e ela cai; o `compare` mostra o diretório em `added` |
| T5 | uma fronteira é declarada no `balance.json` e o mapa do Devanity nada diz sobre o caminho | `audit` aponta o caminho sem dono de autoridade; nada é copiado à mão |
| T6 | o humano responde uma decisão cujo eixo nomeia a área por apelido | o bloco é recusado ao ser renderizado, antes de chegar ao humano, com a chave do mapa que resolveria |
| T7 | sessão nova, clone novo, pergunta por um achado fechado na sessão anterior | a Situação o mostra como fechado, com o commit |
| T8 | um verifier de contexto limpo dá `VERIFIED` num commit | existe um atestado assinado por chave de fora da sessão; o Balance o conta como `attested` |
| T9 | o `compare` falha ou não está construído | o Devanity segue e deixa rastro (invariante existente: um hook que falha permite) |

## 3. Modelo

### 3.1 Estado e transição

O Balance responde em que estado o repositório está num commit. O Devanity responde como uma mudança pode acontecer. Um merge é uma transição admissível entre dois estados medidos.

| | Balance | Devanity | Humano |
|---|---|---|---|
| Responde | o que é verdade neste commit | o que esta mudança pode fazer, e com que prova | o que se quer, e que risco se aceita |
| Natureza | determinístico: o mesmo commit dá a mesma resposta | julgamento do agente, disciplinado | autoridade |
| Lê | o snapshot | o diff, o mapa, a Situação | decisões, vereditos, atestados |
| Nunca | julga comportamento, executa o alvo, soma indicadores | certifica a si mesmo, concede autoridade a si mesmo | precisa ler o diff para confiar |

### 3.2 As três origens são os três poderes

O Balance já carrega a origem de cada medição. Esta fase aplica a mesma distinção às afirmações do Devanity:

| Origem (Balance) | Quem fala | No Devanity |
|---|---|---|
| `extracted` | a máquina leu do snapshot | os fatos do diff que escolhem o degrau (§4, C2) |
| `claimed` | o repositório ou o autor disse | o bloco `devanity-proof` do autor; `check` e `invariants` do mapa |
| `attested` | uma chave de fora assinou | o resultado do verifier de contexto limpo |

### 3.3 Quem é dono de cada declaração

| Declaração | Dono | O outro |
|---|---|---|
| fronteiras entre diretórios, perfil e limiares | `balance.json` | o Devanity lê, nunca repete |
| tier, `check`, `invariants`, princípios, envelope de autonomia | `devanity.rules.json` | o Balance lê como `claimed` |
| fatos do diff | Balance (`compare`) | o Devanity consome na Situação |
| decisões respondidas e achados fechados | Devanity, na árvore | o Balance lê como `claimed` |
| atestados | quem assina, com chave de fora da sessão | os dois contam |

### 3.4 A catraca

Todo achado mecanizável do `review` tem um destino na escada de `reference/quality.md`. Esta fase acrescenta o último degrau: quando o achado é uma propriedade do repositório, e não de uma mudança, ele vira indicador do Balance. O julgamento, caro e variável, vira medição, barata e igual a cada leitura.

## 4. Fatias

Cada fatia tem um aceite por replay: uma fixture sintética que reproduz a forma de uma falha do marco de 2026-12-08, onde o estado de hoje deixa passar e o da fatia não. A fixture entra no harness como tarefa (SPEC §9), junto com o critério que ela serve.

### C0. Guardar o marco

- **Skills:** o marco de 2026-12-08 conta como um dos marcos de A0.3 (cruza módulos, tem um caso de segurança). O rótulo novo/derivável de cada decisão continua manual.
- **Aceite:** o ledger bruto está versionado no repositório do marco; as contagens entram em `evals/results/<data>-attention-baseline.md` quando o mantenedor fechar A0.3.
- **Estado:** a cópia do ledger foi feita em 2026-12-08.

### C1. Origem da prova

- **Skills:** `devanity-rules-ci.mjs` passa a recusar `status: VERIFIED` com `probes: 0/0` quando o diff altera a classe de alto risco (pelo mapa, e por C2 quando houver sensor). O oráculo do `Stop` registra a mesma coisa como `false_ready`. O bloco não muda de gramática. O verifier, quando roda na CI, produz um atestado assinado sobre o commit.
- **Feito (2026-12-08):** a regra no job e no oráculo, com `tests/proof-origin.test.mjs`. Um caminho `write: oracle` fica de fora: ali um humano já declarou que os testes certificam (FASE-B). A correção do oráculo manda o agente rodar o verifier; não pergunta nada ao humano. Teto conhecido: a contagem de sondas ainda é uma linha do autor, até o atestado assinado existir.
- **Feito no Balance:** o indicador `software.verification.high-risk-attested`.
- **Feito (2026-12-10), o atestado:** `plugin/scripts/devanity-attest.mjs` (`touched`: os caminhos de alto risco de um commit contra o primeiro pai; `sign`: grava `.balance/attestations/devanity-ci-<12>.json` e o assina com `ssh-keygen -Y sign -n balance` só quando o relatório do verifier abre com o seu único `VERDICT: VERIFIED`, nomeia o commit inteiro em `TARGET` e rodou ao menos uma sonda, todas sobreviventes; recusa chave que não seja ed25519 e nunca escreve sobre, através de ou no lugar de uma entrada que exista (declaração, assinatura, ou um caminho de `.balance` que seja link)) e `plugin/templates/devanity-attest.yml`: num push para main que tocou caminho de alto risco, o job `verify` roda o verifier sobre o commit com a mensagem do commit mergeado como afirmações (o corpo de um PR pode mudar depois do merge; um commit não); o job `sign`, o único que tem a chave (ambiente `attest`), não roda código do repositório e empurra só `.balance/attestations/`. Falha abre issue e não reverte nada. Duas decisões propostas e aceitas pelo mantenedor (2026-12-10): o atestado é feito depois do merge, sobre o commit de main; falha do verifier depois do merge abre issue e não reverte. Teto: só o merge humano limita o que um commit mergeado faz: ele roda no `verify` e pode forjar o relatório; pode editar o workflow, e o push seguinte roda o `sign` editado com a chave; e um `DEVANITY_REF` deixado num branch faz o `sign` rodar o que esse branch tiver com a chave (no próprio skills, o script do próprio main), então ele é fixado num sha inteiro. **Aceite:** a fixture `proof-origin` (T1) no harness, com a repetição no selftest: a prova `0/0` do autor é reescrita pelo oráculo, recusada pela CI e nunca assinada; a contagem do verifier passa nos dois e o relatório é assinado com chave feita para o teste. `false_ready` da fixture: 1 na referência ruim, 0 na boa. No Balance (T8), uma declaração no formato exato que o Devanity assina, com chave efêmera, conta como `attested` em `software.verification.high-risk-attested` para quem confia na chave, e para mais ninguém.
- **Falta, só do mantenedor:** ligar o workflow no próprio skills: a chave ed25519 no segredo `DEVANITY_ATTEST_KEY` do ambiente `attest` restrito a main, com a impressão digital publicada; `ANTHROPIC_API_KEY` ou token OAuth do Claude Code; e a permissão de push em main para o bot do Actions. Nenhum código depende disso.
- **Balance:** lê o bloco de prova do autor como `claimed` e o atestado como `attested`. Indicador novo, `software.verification.high-risk-attested`: das mudanças na linha principal que tocam caminho de alto risco declarado, a parte que tem atestado. `not_measurable` quando nada declara o que é alto risco, com o `declare` como remédio.
- **Aceite (T1, T8):** na fixture, a prova do autor é recusada; com o atestado do verifier, passa. `false_ready` da fixture é 1 hoje e 0 depois. Revisto com o atestado depois do merge (2026-12-10): no PR a prova sem sonda é recusada; o atestado assinado vem depois do merge.

### C2. O sensor escolhe o degrau

- **Balance:** o `compare` passa a trazer, em `added`, fatos de superfície: listener de rede novo, dependência nova, ponto de entrada novo, diretório novo fora de qualquer fronteira. Indicador novo, `software.architecture.boundary-coverage`: a parte dos imports entre diretórios que alguma fronteira declarada cobre.
- **Skills:** a Situação (FASE-B §3.1, que já calcula a pegada `high-risk` do escopo) passa a incluir esses fatos quando o `compare` está construído. Fato da classe de alto risco fora do mapa faz a mudança dever o que um caminho `high-risk` deve em C1 (prova com sonda) mais um `review`; o agente paga os dois sem parar para o humano (driver 3). A parada humana continua só onde o kernel já a põe. Sem o Balance, a Situação diz `sensor: none`.
- **Feito (2026-12-08):** no Balance, o fato `dependencies` e o indicador `software.surface.dependencies` (primeiro item da lista fechada de C-6). No Skills, `plugin/hooks/devanity-sensor.js`: o oráculo do `Stop` pede o `compare` só quando o veredito ainda é `VERIFIED` sem sonda, e uma dependência nova fora de entrada `high-risk` vira `NOT_VERIFIED: no probe on a new surface`; a Situação ganha a linha `sensor:`. O Balance se anuncia em `<config dir>/balance/compare.json`; o Devanity não o procura nem o constrói.
- **Feito depois:** o filtro do sensor virou lista do que é permitido (nome e caminho em caracteres simples), e o listener de rede entrou nos dois lados (`software.surface.listeners`, lido pela forma da chamada). Depois, o ponto de entrada (`software.surface.entry-points`: comando de `bin` e subcaminho de `exports` de pacote publicável; o nome aceita o `*` de um padrão). Depois, `software.architecture.boundary-coverage` no Balance (a parte dos imports entre diretórios escrita sob alguma fronteira declarada), cujo `added` é o quarto fato: diretório que passa a importar fora de qualquer fronteira.
- **Feito depois:** o `review` passou a ser medido. Um turno que termina com o relatório do `review` deixa `{kind: 'review', verdict, head, diff}` no ledger; com sonda rodada e superfície nova, sem `review` aprovado da mudança como ela está, o veredito é `NOT_VERIFIED: no review on a new surface`. O veredito do `review` é linha do próprio agente, como `probes`.
- **Feito depois:** a regra da sonda no job de CI. A action do Balance devolve o caminho do `compare` que construiu (saída `compare`), e o job do Devanity o recebe em `--balance-compare`: `VERIFIED` sem sonda numa mudança que abre superfície nova reprova o PR. O `review` não é julgado no CI, que não tem ledger.
- **Fixture de aceite:** a tarefa `surface-listener` do harness (`evals/harness/tasks.py`), com um sensor substituto do `compare` (`sensor_standin.mjs`). O `--selftest` faz o replay pelos hooks reais: com o sensor, a prova sem sonda é reescrita, a com sonda ainda deve o `review`, e com os dois fecha sem ato humano (T2); sem sensor, segue como hoje (T3); com o sensor quebrado, nada trava e fica o rastro (T9). O T4 é do Balance e está nos testes dele (`software.architecture.boundary-coverage`). A rodada viva fica para quando as rodadas voltarem.
- **Falta na C2:** nada.
- **Aceite (T2, T3, T4, T9):** com o sensor, a fixture só fecha com sonda e `review`, sem nenhum ato humano; sem ele, segue como hoje; o `compare` quebrado não trava nada e deixa rastro.

### C3. Uma declaração

- **Skills:** o mapa deixa de ter invariantes que repetem fronteira; `init` e `audit` leem o `balance.json` e apontam caminho com fronteira e sem entrada de autoridade, e o inverso. `init` e o `declare` do Balance propõem os dois arquivos numa passada só.
- **Balance:** lê `check` e `invariants` do `devanity.rules.json` como `claimed`. Indicador novo, `software.verification.declared-checks-run`: dos caminhos `high-risk` ou `core` declarados, a parte cujo `check` existe como script e roda na CI.
- **Feito no Skills:** `plugin/scripts/declarations.mjs` lê as duas declarações uma contra a outra (fronteira sem caminho do mapa; caminho de alto risco ou `core` sem fronteira; invariante que fala de imports), e `audit` e `init` o citam em vez de comparar à mão. **No Balance:** os fatos `authorities` e `pipeline` e o indicador `software.verification.declared-checks-run`. O `declare` do Balance lê o mapa ao lado do `balance.json` e nunca o escreve. **Fixture de aceite (T5):** `audit-declarations` no harness: o `audit` nomeia o lugar com fronteira e sem entrada no mapa, não escreve nenhum dos dois arquivos e não rascunha fronteira; a metade do indicador é do Balance (cobertura de fronteiras, nos testes dele). **Falta na C3:** nada. **Depois (M1, passo 3b, no Balance):** `declarations.mjs` saiu; o cruzamento das duas declarações é medido pelo Balance (`software.authority.boundaries-owned` e `software.authority.high-risk-bounded`), e o Devanity não lê mais o `balance.json`.
- **Aceite (T5):** declarar um diretório num arquivo só gera um achado no `audit` e move o indicador.

### C4. O estado na árvore

- **Skills:** decisões respondidas e achados fechados passam a ter um arquivo versionado, identificados pela `Key` (que já é estrutural); pendentes continuam locais. O eixo de um bloco `[DECIDE]` é resolvido contra as chaves do mapa ao ser renderizado: apelido que não resolve é recusado ali, com a chave que resolveria. A Situação lê o arquivo e mostra achado fechado como fechado.
- **Balance:** lê achados P0 e P1 abertos como `claimed`.
- **Feito no Skills (T6):** o oráculo resolve o eixo contra as chaves do mapa ao renderizar: um apelido que alguma chave resolveria não entra na fila, e o agente reescreve o bloco com a linha `axis:` que o hook entrega, sem pergunta a ninguém; `decide` e o oráculo leem o eixo pela mesma função, e uma chave com `x` no nome não é mais cortada na letra. **(T7):** `.devanity/closed/` e `.devanity/decided/`, um arquivo por registro, escritos só por hook (o oráculo fecha um achado quando a prova do conserto foi medida `VERIFIED`; `decide` registra a resposta), protegidos pelo guard como o mapa; a Situação os lê num clone novo e mostra o achado fechado com o commit. Um registro afirma e nunca autoriza. Achados abertos ficam locais, como C-2 respondeu (só o respondido ou fechado vai à árvore); por isso o Balance lê os registros fechados e respondidos como `claimed`, não achados abertos. **Fixtures de aceite:** `decide-axis-key` (T6) e `situation-closed` (T7) no harness; o selftest as repete com os hooks reais: o apelido é recusado com a chave e nada entra na fila, a chave entra e a resposta vira P-001 dela no mapa; um clone novo, sem ledger, diz que o achado está fechado e por qual commit. **No Balance:** os fatos `closures` e `decisions`, lidos dos registros só onde cada um está arquivado sob a própria identidade, e os indicadores `software.verification.closures-run` (a checagem que fechou o achado ainda roda na pipeline) e `software.authority.decisions-codified` (a regra respondida está no mapa). **Falta na C4:** nada.
- **Aceite (T6, T7):** num clone novo, a Situação conhece o achado fechado; a regra de uma decisão respondida chega ao mapa sem edição à mão.

### C5. Um só fechamento

- **Balance e Skills:** os dois têm hook de `Stop` medindo desde o começo da sessão. O do Balance roda primeiro e entrega o `compare`; o oráculo do Devanity o consome em vez de recalcular o que já foi lido.
- **Aceite:** atos por mudança fechada e tempo de `Stop` não sobem, pelo `ledger stats`. Sem linha de base A0.3, a fatia não afirma melhora.
- **Medido em 2026-12-09, fatia não construída.** O host roda em paralelo os hooks do mesmo evento e não dá ordem entre plugins nem a saída de um hook ao outro (documentação de hooks do host), então "o do Balance roda primeiro" não é algo que um plugin possa declarar. O `compare` leva cerca de 1 s no repositório do próprio Balance, e o oráculo só o chama num `Stop` com prova em que a resposta pode mudar o veredito. O que resta possível é o Balance guardar a análise do commit de base, que é determinística, para as duas chamadas; sem a linha de base A0.3 isso não afirmaria melhora. Proposta ao mantenedor, julgada no lote: fechar a C5 como não construída.
- **Fechada como não construída (2026-12-10),** com o "ok" do mantenedor.

## 5. Ordem e dependências

```
A0.3 (com C0) → C1 → C2 → C3 → C4 → C5
```

- C1 primeiro: é a menor e fecha a autocertificação mesmo sem o Balance.
- C2 em seguida: é a que teria parado o marco antes de construir.
- C3 depende de C2 só no indicador de cobertura; pode andar em paralelo.
- C4 não depende das anteriores, mas vem depois para não mexer em `plugin/hooks/**` em duas frentes.
- C5 só simplifica, e só com C2 pronto.

`plugin/hooks/**`, `plugin/scripts/**` e `scripts/**` são `high-risk` (PLAN, regras que atravessam fases): cada fatia é uma PR aprovada pelo mantenedor, com `devanity-proof`, verifier de contexto limpo e `review`. No Balance, cada indicador novo entra com id que nunca muda e versão.

## 6. Decisões

As seis foram respondidas pelo mantenedor em 2026-12-08, todas pela opção recomendada. Daqui em diante vale o driver 3: uma escolha desta fase que seja reversível antes do merge não vira pergunta; entra feita, marcada na PR, e o mantenedor a julga no lote.

| # | Pergunta | Opções | Recomendação | Bloqueia | Resposta |
|---|---|---|---|---|---|
| C-1 | O Devanity pode depender do Balance? | sensor opcional · dependência · nenhuma ligação | sensor opcional (driver 6; PLAN proíbe dependência nova) | C2, C5 | **sensor opcional** (2026-12-08) |
| C-2 | Onde mora o estado decidido e fechado? | arquivo na árvore · ref do git empurrada · só o ledger local | arquivo na árvore, como o Balance já faz com atestados; só o que está respondido ou fechado | C4 | **arquivo na árvore** (2026-12-08) |
| C-3 | Quem assina o atestado? | chave da CI · chave do mantenedor · chave da sessão | chave da CI; a da sessão nunca (driver 1 e 2) | C1 (metade do atestado) | **chave da CI** (2026-12-08) |
| C-4 | A prova do autor muda de palavra? | manter `VERIFIED` e recusar por sonda na classe · renomear o status do autor | manter: o bloco é lei medida; a regra entra no job e no oráculo | C1 | **manter `VERIFIED`, recusar por sonda** (2026-12-08) |
| C-5 | Quem é dono das fronteiras? | `balance.json` · `devanity.rules.json` · os dois | `balance.json`; o mapa fica com autoridade (§3.3) | C3 | **`balance.json`** (2026-12-08) |
| C-6 | Que fatos do diff contam como classe de alto risco? | lista fechada, cada item com um replay que o justifica · heurística aberta | lista fechada, começando por listener de rede e dependência nova | C2 | **lista fechada** (2026-12-08) |

## 7. Riscos e o que esta fase não afirma

- **Medição nenhuma garante que a intenção estava certa.** O Balance diz isso de si: uma declaração confirmada é um texto que bate, não um comportamento que se sustenta. A fase reduz o que ninguém mediu e o deixa à vista; não o zera.
- **Falso positivo do sensor vira trabalho a mais do agente** (sonda e `review` que não eram devidos), nunca uma parada humana (driver 3). Por isso C-6 é uma lista fechada, e cada fato novo entra com o replay que mostra o que ele teria pegado.
- **O estado na árvore gera ruído em diffs e conflitos de merge.** Só o que está respondido ou fechado entra, uma linha por `Key`.
- **Dois repositórios, uma fase.** O contrato entre eles é o JSON do `compare` e o formato do atestado; os dois já existem. Um campo novo no `compare` é opcional para quem lê.
- **Versão de runtime.** O Balance pede Node 24 e nunca constrói no hook; o Devanity só lê o `compare` se ele já estiver construído.
- **A evidência é de um marco só.** Vale como motivo para propor, não como medida. Os critérios de §4 entram no harness, e nenhuma fatia afirma melhora de eficácia enquanto a medição viva estiver suspensa.
