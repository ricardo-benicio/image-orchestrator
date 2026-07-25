# Melhoria de throughput do image-worker

## Contexto

O teste de performance de 25/07/2026 (`POST /api/v1/image-jobs`) mostrou que a API
de enfileiramento aguenta ~530 req/s sem erro, mas o `image-worker` processa
apenas ~10 imagens/segundo (`WORKER_CONCURRENCY=4`, ~400ms/imagem). Em um lote de
10.000 fotos, a fila chegou a acumular ~18.600 jobs pendentes, com tempo estimado
de esgotamento de ~31 minutos.

O caso de uso real é um CRM imobiliário: múltiplas imobiliárias podem enviar lotes
de centenas a dezenas de milhares de fotos (imóveis, condomínios) de forma
concorrente, esperando a marca d'água ser aplicada em tempo razoável.

Esta rodada de mudanças é para ambiente **local/staging apenas** — não é destinada
a produção nesta iteração, o que permite testar configurações mais agressivas de
concorrência sem o peso de impacto real.

## Objetivo

Aumentar o throughput real de processamento (imagens/segundo) do sistema,
atacando tanto a subutilização de paralelismo quanto ineficiências identificadas
no código de processamento, e instrumentar o worker para medir onde o tempo é
gasto por job — permitindo decisões futuras baseadas em dados.

Não há uma meta numérica de tempo definida a priori; o objetivo desta rodada é
medir o ganho real das mudanças propostas e reportar os números, para que a meta
de SLA seja definida com dados em mãos.

## Fora de escopo

- Trocar Postgres/Redis/BullMQ por outra tecnologia de fila.
- Autoscaling automático de workers.
- Mudanças destinadas a produção (env de produção, `docker-compose.yml` principal
  permanece inalterado; mudanças de concorrência/réplicas ficam no
  `docker-compose.local.yml`).
- Aumentar o pool de conexões do Postgres (`orchestrator-api/src/db/client.js`
  usa o default do `pg.Pool`, 10 conexões). **Anotado como ponto de atenção**
  para uma rodada futura — pode ser parte do teto de ~530 req/s observado, mas
  não será alterado nesta rodada por decisão do usuário.
- Investigar a race condition de `URL_NOT_ALLOWED` encontrada no teste anterior
  (falha intermitente na checagem de SSRF sob concorrência alta) — fica para
  investigação separada.

## Mudanças propostas

### 1. Configuração: concorrência e réplicas

- Subir `WORKER_CONCURRENCY` no `.env` / `docker-compose.local.yml` de 4 para um
  valor testado empiricamente (ponto de partida: 12), observando uso de CPU/RAM
  do container `image-worker` durante os testes de carga.
- Adicionar `deploy.replicas` para o serviço `image-worker` no
  `docker-compose.local.yml` (ex.: 2-3 réplicas), espelhando o padrão já usado no
  `docker-compose.yml` de produção (`replicas: 2`).
- Reportar nos resultados o ponto em que o ganho de concorrência para de
  compensar (saturação de CPU do container/host).

### 2. Cache em memória do logo do watermark

Hoje `downloadLogoBuffer` (`image-worker/src/worker.js`) baixa o arquivo do logo
via HTTP em **todo job**, mesmo quando o mesmo logo se repete em milhares de fotos
de um mesmo imóvel/imobiliária no mesmo lote — desperdício direto de I/O de rede
e tempo por job.

Novo módulo `image-worker/src/processor/logoCache.js`:
- Cache em memória (`Map`), chave = `logo_url`.
- TTL curto (5 minutos) para não servir um logo desatualizado indefinidamente.
- Limite de entradas (50) com política LRU simples (evicção da entrada menos
  recentemente usada ao exceder o limite).
- Cache vive por processo do worker (não compartilhado entre réplicas — cada
  réplica tem seu próprio cache; aceitável porque o custo de cache miss é apenas
  1 download por réplica, não por job).

`downloadLogoBuffer` passa a consultar o cache antes de chamar `downloadWithLimit`
e grava no cache após um download bem-sucedido.

### 3. Otimização do pipeline de processamento (`imageProcessor.js`)

Ineficiências identificadas no código atual:

- `processImage` chama `sharp(baseBuffer).metadata()` para obter `baseWidth`
  quando o pipeline já decodificou o buffer antes — pode reaproveitar
  `pipeline.metadata()` sem recriar a instância.
- `worker.js` faz um `import('sharp')` dinâmico redundante ao final do job só
  para reobter metadata do buffer processado — o pipeline já expõe essa
  informação ao gerar o buffer final; eliminar a segunda decodificação.

**Descartado por investigação:** a spec original cogitava substituir o loop
manual de `applyOpacity` (que decodifica o watermark para pixels raw e ajusta o
canal alfa byte a byte) por uma API nativa do sharp. Um teste isolado mostrou
que a alternativa óbvia (`ensureAlpha(opacity)`) define um alpha *default* para
pixels sem canal alfa — não multiplica o canal alfa existente — o que geraria
opacidade incorreta no watermark (bug, não otimização). Além disso, um
benchmark mostrou que `applyOpacity` custa ~8ms por job em um logo de 400x400,
~2% do tempo total (~400ms/job) — não é o gargalo. Por decisão do usuário,
essa otimização foi removida do escopo: `applyOpacity` permanece inalterado.

Critério de validação: a suíte existente em
`image-worker/tests/unit/imageProcessor.test.js` deve continuar passando, e será
gerada uma comparação visual (antes/depois) de uma imagem processada com
watermark para confirmar que posição/opacidade/qualidade do resultado não
mudaram.

### 4. Profiling por fase

Em `worker.js`, instrumentar o processamento de cada job com marcações de tempo
(`performance.now()`) entre as fases:

- `download_source_ms`
- `download_logo_ms` (0 quando houver cache hit)
- `decode_validate_ms`
- `process_ms` (resize + watermark + encode)
- `upload_ms`
- `total_ms`

Essas durações são adicionadas como campos estruturados no log já existente
`job_completed` (Pino/JSON) — sem necessidade de ferramenta de observabilidade
nova. Permite agregação posterior (ex.: `jq`/grep nos logs do container) para
identificar qual fase domina o tempo de cada job.

### 5. Re-teste comparativo

Após aplicar as mudanças, repetir os mesmos cenários do relatório de 25/07/2026
(1.000 / 2.000 / 10.000 fotos, variando concorrência, incluindo o cenário de
múltiplas imobiliárias simultâneas) e comparar:

- Vazão real do worker (imagens/segundo) antes vs. depois.
- Tempo estimado para esgotar um lote de 10.000 fotos antes vs. depois.
- Breakdown de tempo por fase (via profiling) para embasar decisões futuras.

Resultado consolidado em um relatório atualizado (mesmo formato do anterior).

## Testes

- Suíte unitária existente do `image-worker` (`npm test`) deve passar sem
  regressões após as mudanças no processor.
- Novo teste unitário para `logoCache.js`: cache hit evita segunda chamada de
  download; expiração por TTL; evicção LRU ao exceder limite de entradas.
- Comparação visual manual de uma imagem processada antes/depois da otimização
  do pipeline (não é teste automatizado, é validação humana pontual).
- Reexecução dos cenários de carga do relatório anterior para validar o ganho
  de throughput.

## Riscos e observações

- Aumentar `WORKER_CONCURRENCY` além da capacidade real de CPU do container
  pode gerar contenção e piorar a latência por job (mesmo padrão observado na
  API quando a concorrência de requests HTTP ultrapassou o teto de CPU). O
  valor final será escolhido com base no profiling, não fixado a priori.
- O cache do logo por processo (não compartilhado entre réplicas) é uma
  limitação aceita nesta iteração — se o número de réplicas crescer muito no
  futuro, uma camada de cache compartilhada (ex.: Redis) pode valer a pena,
  mas está fora de escopo aqui.
- O pool de conexões do Postgres (10 conexões default) permanece como um ponto
  de atenção não resolvido nesta rodada — pode voltar a ser o teto de
  throughput da API mesmo após as mudanças no worker.
