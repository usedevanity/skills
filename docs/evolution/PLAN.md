# Devanity — Plano

Companheiro de [SPEC.md](SPEC.md): a SPEC diz o que o devanity é; este arquivo diz onde o trabalho está e o que vem a seguir. Cada fase vive numa issue, com suas tarefas, critérios de aceite, status e decisões datadas; aqui ficam o estado, a ordem e as regras que atravessam fases. A história das fases F0–O (61 tarefas, 69 decisões) está no histórico git deste arquivo até `6a1ac85`.

## Estado (2026-12-10)

- **v1 convergida** (SPEC §0): kernel, modos, guards, oracle, ledger, job de CI de referência, harness.
- **Fase O** (operabilidade por IA, [#40](https://github.com/usedevanity/skills/issues/40)): `done`; O5 (medição `operability-uplift`) adiada para a rodada viva.
- **Fase A** (atenção como recurso, [#44](https://github.com/usedevanity/skills/issues/44)): implementação em `main` (#45–#50). A linha de base A0.3 saiu em 2026-12-10 ([resultado](../../evals/results/2026-12-10-attention-baseline.md)): três marcos (UI, cruza módulos, auth), 9 decisões, todas novas, 5 de 5 recomendações aceitas. Ela fixa o "antes", não afirma queda. O julgamento da fase pede repetir marcos no mesmo domínio. A medição achou três defeitos de captura no ledger (turnos não humanos contados como humanos, respostas em texto livre que não viram decisão, `cost` vazio sem contrato declarado).
- **Fase B** (uma entrada, três atos, autonomia pelo oráculo, [FASE-B.md](FASE-B.md)): proposta em 2026-12-04; segue sem a linha de base A0.3 por decisão do mantenedor na mesma data (B-9), então não afirmará melhora de atenção. A decisão bloqueante G-001 foi respondida na mesma data (`P-001` no mapa, B-4); B-5 e B-9 aceitas. Implementada inteira em 2026-12-05, a pedido do mantenedor, num PR só (#57): as sete fatias, cada uma com o check que falha antes, oito rodadas do verifier de contexto limpo (a última `VERIFIED`, 7/7 probes) e um `review`. A decisão bloqueante G-011 (de onde o git concede escrita) foi respondida `session-start` (`P-003` no mapa, B-10); o achado G-009 do `review` também entrou (o `rule:` de uma `acceptance` nomeia o risco aceito e quando acaba). B-1, B-2, B-3, B-6, B-7 e B-8 foram aceitas no merge. Uma revisão completa contra o FASE-B (rodada 9, 19 itens) entrou no mesmo PR: a prova passou a ser medida desde o commit de início da sessão (commitar antes do `Stop` não esvazia mais a medição), o oráculo responde antes do `go`, uma aceitação de risco nunca vira princípio nem entra no `accept` em lote, o `stats` dá os sinais de §9 (atos por mudança fechada, permissões repetidas, escopo declarado e não tocado) e o `debt` os promove; os dois itens que mudam regra de permissão e o opt-in `write: oracle` deste repositório foram respondidos em 2026-12-06 (FASE-B §12: G-012 `merge-base`, G-013 `cap`, G-014 recusado).
- **Fase C** (a costura com o Balance, [FASE-C.md](FASE-C.md)): proposta em 2026-12-08, a partir de um marco real com o plugin e o Balance ativos; As seis decisões foram respondidas na mesma data, todas pela opção recomendada (FASE-C §6), e o mantenedor acrescentou uma restrição rígida: nenhuma fatia cria um ato humano (FASE-C §2, driver 3). Em 2026-12-10, C0 a C4 estão em `main` nos dois repositórios. Da C1, o atestado assinado está construído como template (#87) e espera só a chave, o segredo e a permissão de push que um mantenedor provisiona. A C5 foi fechada como não construída. O marco conta como um dos de A0.3 (C0).
- **Lente de testes** ([#43](https://github.com/usedevanity/skills/issues/43)): `audit tests <escopo>`, `reference/testing.md` (a escada de métodos saiu do `plan`) e o verifier obrigatório para oráculo novo no `improve`; sem modo novo. Três tarefas no harness (`audit-tests-priority`, `audit-tests-sufficient`, `improve-new-oracle`) com selftest; diagnósticas até a rodada viva.
- **Medição viva suspensa** (decisão de 2026-10-02): nenhuma tarefa afirma melhora de eficácia até a reativação; o que a prova é o verifier de contexto limpo, os testes e o `review`.

## Próximo, nesta ordem

1. **Consertar a captura do ledger** que a A0.3 expôs, para a próxima medição sair do `stats`: só mensagem digitada conta como `human_turn`; uma resposta em texto livre a um `[DECIDE]` pendente vira decisão; e o contrato do PR conta como contrato declarado.
2. **Repetir marcos no mesmo domínio** da linha de base, com a fase ativa: é o que o gate de saída da #44 compara (a fração derivável cai).
3. **Reativar a rodada viva** (F1.13): destrava O5 e volta a ler o alerta permanente (abaixo). Gate: SPEC §13.
4. **F4, calibração e compressão**, só com SPEC §13 verde: F4.1 calibração no install (3 sondas; em Haiku `false_ready` cai, senão remover); F4.2 compressão medida das referências (gramática inalterada, tokens −30% sem regressão); F4.3 outros hosts só com `AGENTS.md` gerado e nenhum hook sem medição no host.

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
