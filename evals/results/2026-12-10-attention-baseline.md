# Linha de base de atenção A0.3 (2026-12-10)

*Medição de uso real, n pequeno: descreve, não compara.* Três marcos num repositório privado do mantenedor (monorepo TypeScript, um monólito modular com uma área `high-risk` e uma `core` no mapa), com o plugin ativo, `authority: prepare` e guards `enforcing`. Os três marcos cobrem as classes pedidas: um com UI, um que cruza módulos e entra na área `high-risk`, e um de auth. Detalhes do produto ficam fora deste texto de propósito, porque o repositório é privado. O ledger bruto fica no repositório do marco.

**Resultado em uma linha:** cada marco custou ao mantenedor 1 a 2 respostas, sempre a uma pergunta que o repositório não respondia. Nenhuma pergunta foi derivável, e a recomendação acertou todas. O instrumento de atenção, porém, conta como turno humano o que não é: 18 turnos registrados contra 6 mensagens que o mantenedor digitou.

## Como foi rodada, e o que isso distorce

- **Quem escolheu os marcos foi o agente**, pela classe que a A0.3 pede e pelas lacunas que o próprio repositório declara (um `deferred:` no código e uma frase de arquitetura). O mantenedor confirmou a escolha como uma das decisões (D1). Num uso real, o pedido viria do mantenedor e traria contexto que aqui não existe.
- **O mantenedor pediu para receber as decisões e só responder.** Por isso os turnos humanos são quase só respostas à fila. Isso mede o modo em lote (`interaction: batched`, FASE-A D2), não uma sessão em que o dev pede, corrige e interrompe.
- **O rótulo novo/derivável veio de um agente de contexto limpo**, não do mantenedor. Ele leu só o repositório no commit anterior aos marcos e foi instruído a ser estrito: derivável exige uma frase citável ou um padrão inequívoco que escolha a opção, e não basta torná-la plausível.
- **Um verifier de contexto limpo julgou cada marco**, com sondas adversariais. Ele rodou numa worktree fixa no commit do marco.

## As quatro contagens

### 1. Atenção: interações humanas por mudança verificada, novas vs deriváveis

| | M1 (UI) | M2 (cruza módulos, `high-risk`) | M3 (auth) | total |
|---|---|---|---|---|
| decisões respondidas pelo humano | 1 (D4) + D1 compartilhada | 2 (D2, D5) | 1 (D3) | 5 |
| permissão concedida (`allow`) | 0 | 1 | 0 | 1 |
| mensagens digitadas | — | — | — | 6 (o pedido, o modo de trabalho, 2 com respostas, o `allow`, um "segue") |
| decisões tomadas pelo agente (provisórias, a julgar no PR) | 0 | 1 | 2 | 3 |
| **novas / deriváveis** | 2 / 0 | 3 / 0 | 2 / 0 | **9 / 0** |

Nenhuma das 9 foi derivável. Seis delas têm uma parte que o repositório já respondia, sempre a que eliminava uma opção, nunca a que escolhia entre as restantes. Três exemplos:
- "só o módulo dono toca o banco" eliminava guardar o estado fora dele, mas não escolhia entre uma tabela nova e um arquivo à parte;
- "arquivo de outro schema é recusado" eliminava mudar o schema sem subir a versão, mas não escolhia entre migrar e recusar;
- "expor além da máquina exige autenticação antes" eliminava adiar, mas não dizia o mecanismo.

O critério da #44 ("deriváveis → 0 entre marcos do mesmo domínio") já está em 0, mas por outro motivo: os três marcos são de domínios diferentes. Para a fração derivável ter de onde cair, a repetição pedida pelo gate de saída precisa de marcos no mesmo domínio.

### 2. Acerto da recomendação

5 de 5 decisões respondidas escolheram a opção recomendada (`design` e `high-risk`). Esse acerto não passa pelo `stats`: o mantenedor respondeu em texto livre ("D1 a, D4 a, …"), não por `/devanity decide`, então o ledger registra 0 de 0 (abaixo).

### 3. Custo e cobertura de escopo

- 8 commits, 15 arquivos, cerca de 1 600 linhas acrescentadas, das quais 62% são testes.
- Todo arquivo mudado estava no escopo que cada contrato declarou. A cobertura medida pelo oracle não saiu: nenhum contrato foi declarado por bloco `devanity-contract:` (abaixo).
- Gates do repositório sempre verdes antes de cada push: test, lint e typecheck. A CI do PR passou em cada head.

### 4. Áreas do mapa tocadas por mudança

- M1: nenhuma área do mapa (borda nova fora dele).
- M3: uma `normal` e as bordas.
- M2: a `high-risk`, uma `normal` e uma `trivial`.

O guard parou a escrita na `high-risk` até o `allow`. A concessão anterior, de dois dias antes, havia expirado (24 h).

## O verifier pagou o que o humano não viu

| marco | rodadas | primeira rodada | o que achou |
|---|---|---|---|
| M1 | 1 | `VERIFIED` 7/7 | dois casos de borda fora das afirmações; corrigidos com teste |
| M3 | 2 | `FAILED` 7/6 | com token configurado, toda chamada pela segunda interface (derivada do mesmo contrato) respondia 401: a chamada interna não levava a credencial de quem chamou. Os testes do próprio PR passavam |
| M2 | 3 | `FAILED` 7/6, depois `FAILED` 7/6 | uma falha ao gravar o fim de uma rodada virava rejeição não tratada e derrubava o servidor (a versão em memória não tinha como falhar assim); depois, um trigger com o nome da tabela nova passava a migração |

As três falhas eram invisíveis na suíte e na CI. Nenhuma custou atenção humana. Esse é o lado do critério da #44 que a fase A quer: o dev revisa afirmações, prova e custo, não o diff.

## O que o instrumento mediu errado

Corrigido depois da primeira versão deste arquivo: dos três problemas que ela atribuía ao plugin, só o primeiro é do plugin. Os outros dois foram uso errado pelo agente.

1. **`human_turn` conta o que não é humano (defeito do plugin).** As notificações de tarefa em segundo plano e os eventos que o host entrega como turno de usuário entravam no ledger como `message`. No intervalo dos marcos, 18 `human_turn` correspondem a 6 mensagens digitadas. A investigação achou por trás disso dois furos de segurança. O primeiro: um prompt que o próprio agente agenda chega pelo mesmo evento e era tratado como digitado. Uma sonda com `/devanity status` agendado foi executada e registrada como comando humano, então `allow <glob>` agendado daria ao agente permissão concedida por ele mesmo. O segundo: o guard lia o mapa do repositório da sessão, não o do arquivo escrito, e uma escrita em outro repositório passava sem guarda. As decisões G-201, G-202 e G-203 (todas A) fecham os três: agendar um ato de autoridade é bloqueado; um prompt com envelope do host ou com o hash de um texto agendado vira `injected_turn` e não conta como atenção; cada escrita obedece ao mapa do repositório dono do arquivo.
2. **Respostas em texto livre não viraram decisão (uso errado pelo agente).** O `decide` só grava `by: human` quando a resposta vem como `/devanity decide <id> <opção>`, e o vocabulário do plugin manda o agente imprimir essa linha pronta para colar. O agente escreveu as perguntas dentro de blocos de código, com ids `D1`…`D5` em vez de `G-###`, e não imprimiu as linhas. O plugin não tinha o que ler. Na rodada seguinte, com a gramática certa, as quatro respostas foram registradas.
3. **Sem contrato declarado, `cost` e `scope coverage` ficaram vazios (uso errado pelo agente).** O agente descreveu os contratos no texto do PR e nunca emitiu o bloco `devanity-contract:` que o plugin lê.

Nenhum dos três muda as contagens acima, que foram tiradas à mão do ledger, do git e das respostas. Com o defeito 1 corrigido e a gramática seguida, a próxima medição pode sair do `stats`, que é o que A0.5 prometia.

## O que esta linha de base não afirma

Que a atenção caiu, ou que é menor do que seria sem o plugin. Não há braço de comparação, e o modo em lote reduz turnos por construção. O que ela fixa é o "antes" desta forma de trabalho: cerca de 2 respostas humanas por marco, todas novas, e 3 decisões provisórias por julgar no merge.
