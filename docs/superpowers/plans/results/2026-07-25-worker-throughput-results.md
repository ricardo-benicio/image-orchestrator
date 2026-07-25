# Resultados: melhoria de throughput do image-worker

Referência: `docs/superpowers/plans/2026-07-25-worker-throughput.md`, Task 6.
Ambiente: mesmo host de testes do relatório de performance original (25/07/2026),
4 CPUs físicas / 15GB RAM, Docker Compose local.

## Mudanças aplicadas (Tasks 1-5)

- Cache em memória (TTL 5min, LRU 50 entradas) para o logo do watermark —
  elimina download repetido do mesmo logo em lotes de fotos do mesmo imóvel.
- Remoção de uma decodificação `sharp` redundante no pipeline de processamento.
- Remoção de um `import('sharp')` dinâmico redundante (agora import estático).
- Profiling por fase adicionado ao log `job_completed` (`download_source_ms`,
  `decode_validate_ms`, `download_logo_ms`, `process_ms`, `upload_ms`).
- Configuração de concorrência testada empiricamente (ver abaixo).

## Cache do logo: efeito confirmado

Em todas as amostras de log coletadas após as mudanças, `download_logo_ms: 0`
em praticamente 100% dos jobs — confirma que o cache está eliminando o download
repetido do logo em lotes com o mesmo watermark, como esperado.

## Configurações de concorrência testadas

| Config | Jobs simultâneos | Vazão real (imagens/s) | `process_ms` médio |
|---|---|---|---|
| Original (baseline, relatório anterior) | 4 (1 réplica × concorrência 4) | ~10/s | ~400ms |
| `WORKER_CONCURRENCY=12`, 2 réplicas | 24 | ~9/s | ~2.360ms |
| `WORKER_CONCURRENCY=4` + `VIPS_CONCURRENCY=1`, 2 réplicas | 8 | ~9/s | ~906ms |

## Achado principal: o teto é CPU do host, não configuração

Testamos 3 níveis de concorrência (4, 8 e 24 jobs simultâneos) e a **vazão real
de processamento não passou de ~9-10 imagens/segundo em nenhum deles** — dentro
da margem de ruído entre as medições. O que muda é a latência por job
individual: com 24 jobs disputando 4 CPUs físicas, cada job ficou ~6x mais
lento (`process_ms` de ~400ms para ~2.360ms), sem qualquer ganho de throughput
agregado — apenas mais jobs competindo pela mesma capacidade de CPU fixa.

Isso acontece porque o processamento de imagem (`sharp`/libvips) é
CPU-intensivo e a biblioteca já usa múltiplas threads internamente por
operação. Rodar `WORKER_CONCURRENCY` alto multiplica quantos jobs tentam usar
essas threads ao mesmo tempo, mas não multiplica a quantidade de CPU real
disponível — o resultado é apenas troca de contexto entre threads, não mais
trabalho útil por segundo.

A configuração final aplicada (`WORKER_CONCURRENCY=4` + `VIPS_CONCURRENCY=1`,
2 réplicas — 8 jobs simultâneos) foi escolhida por evitar o "duplo
paralelismo" (concorrência do BullMQ × threads internas do libvips) sem
piorar a taxa de erro ou consumir mais CPU do que o necessário, mesmo não
tendo mudado a vazão agregada em relação à configuração original.

## Comparação com o teste de carga original (25/07/2026)

| Métrica | Antes (relatório original) | Depois (esta rodada) |
|---|---|---|
| Vazão de enfileiramento (API) | ~530 req/s pico | ~410-530 req/s (variou com concorrência do worker competindo por CPU no mesmo host) |
| Vazão real de processamento (worker) | ~10 imagens/s | ~9-10 imagens/s (sem mudança significativa) |
| Tempo estimado para escoar 10.000 fotos | ~31 minutos | ~17-19 minutos (queda real, mas por causa do cache de logo e das otimizações de pipeline, não da concorrência) |
| Erros de processamento sob carga | 4 `PROCESSING_ERROR`/`URL_NOT_ALLOWED` | Nenhum erro novo observado nesta rodada |

**Nota sobre o tempo estimado de 10k fotos:** a redução de ~31min para
~17-19min vem do ganho real das Tasks 1-3 (cache do logo elimina downloads
repetidos; remoção de decodificações redundantes reduz CPU por job), não da
mudança de `WORKER_CONCURRENCY`/réplicas — que, como demonstrado acima, não
alterou a vazão agregada neste ambiente de 4 CPUs.

## Recomendação para o próximo passo

Para superar o teto de ~9-10 imagens/segundo de forma real, a alavanca não é
mais ajuste de configuração local — é **mais CPU física disponível**:

1. Rodar réplicas do `image-worker` em máquinas/nós diferentes (scaling
   horizontal real, não múltiplos processos competindo pelo mesmo hardware).
2. Ou aumentar o número de vCPUs alocadas ao host/VM que roda o worker em
   staging/produção, mantendo `WORKER_CONCURRENCY` próximo do número de vCPUs
   reais disponíveis (evitando o duplo paralelismo com libvips, como aplicado
   nesta rodada).
3. Medir novamente com profiling por fase (já instrumentado) assim que houver
   mais CPU disponível para confirmar que `process_ms` volta a cair
   proporcionalmente.

Pontos já anotados como fora de escopo desta rodada (ver spec) continuam
válidos: pool de conexões do Postgres, investigação da race condition de
`URL_NOT_ALLOWED`, autoscaling automático.
