# Melhoria de Throughput do image-worker — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-ruby:subagent-driven-development (recommended) or superpowers-ruby:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Elevar o throughput real de processamento do `image-worker` (imagens/segundo) via cache do logo de watermark, remoção de decodificações redundantes, mais concorrência/réplicas, e profiling por fase — sem tocar em produção nem no algoritmo de opacidade do watermark.

**Architecture:** Mudanças isoladas em `image-worker/src/processor/logoCache.js` (novo), `image-worker/src/worker.js` (integra cache + profiling), `image-worker/src/processor/imageProcessor.js` (remove `metadata()` duplicado), e `docker-compose.local.yml` (concorrência/réplicas). Cada mudança é testável isoladamente antes de ir para o teste de carga final.

**Tech Stack:** Node.js 22, Jest (ESM via `NODE_OPTIONS=--experimental-vm-modules`), sharp, BullMQ, Docker Compose.

---

## Referência: spec

`docs/superpowers/specs/2026-07-25-worker-throughput-design.md`

Nota importante herdada da spec: a otimização de `applyOpacity` foi **descartada** após investigação (risco de bug de opacidade, ganho de só ~2% do tempo por job). Não incluir essa mudança em nenhuma task.

---

### Task 1: Cache de logo do watermark

**Files:**
- Create: `image-worker/src/processor/logoCache.js`
- Test: `image-worker/tests/unit/logoCache.test.js`

- [ ] **Step 1: Write the failing tests**

```javascript
// image-worker/tests/unit/logoCache.test.js
import { getCachedLogo, setCachedLogo, __resetLogoCacheForTests } from '../../src/processor/logoCache.js'

describe('logoCache', () => {
  beforeEach(() => {
    __resetLogoCacheForTests()
  })

  it('returns undefined for a URL not yet cached', () => {
    expect(getCachedLogo('http://minio:9000/orchestrator-images/logo-a.png')).toBeUndefined()
  })

  it('returns the cached buffer after setCachedLogo', () => {
    const url = 'http://minio:9000/orchestrator-images/logo-a.png'
    const buffer = Buffer.from('fake-logo-bytes')
    setCachedLogo(url, buffer)
    expect(getCachedLogo(url)).toBe(buffer)
  })

  it('expires an entry after the TTL has passed', () => {
    const url = 'http://minio:9000/orchestrator-images/logo-b.png'
    const buffer = Buffer.from('fake-logo-bytes')
    const realNow = Date.now
    let fakeNow = 1_000_000
    Date.now = () => fakeNow

    setCachedLogo(url, buffer)
    expect(getCachedLogo(url)).toBe(buffer)

    fakeNow += 5 * 60 * 1000 + 1 // TTL (5 min) + 1ms
    expect(getCachedLogo(url)).toBeUndefined()

    Date.now = realNow
  })

  it('evicts the least recently used entry when over capacity', () => {
    for (let i = 0; i < 50; i++) {
      setCachedLogo(`http://minio:9000/logo-${i}.png`, Buffer.from(`buf-${i}`))
    }
    // logo-0 ainda esta no cache (capacidade exata)
    expect(getCachedLogo('http://minio:9000/logo-0.png')).toBeDefined()

    // insere a 51a entrada, deve evictar a menos recentemente usada (logo-0,
    // pois nao foi acessada desde a insercao)
    setCachedLogo('http://minio:9000/logo-50.png', Buffer.from('buf-50'))
    expect(getCachedLogo('http://minio:9000/logo-0.png')).toBeUndefined()
    expect(getCachedLogo('http://minio:9000/logo-50.png')).toBeDefined()
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd image-worker && npm run test:unit -- logoCache`
Expected: FAIL with "Cannot find module '../../src/processor/logoCache.js'"

- [ ] **Step 3: Write the implementation**

```javascript
// image-worker/src/processor/logoCache.js
const TTL_MS = 5 * 60 * 1000
const MAX_ENTRIES = 50

let cache = new Map()

export function getCachedLogo(url) {
  const entry = cache.get(url)
  if (!entry) return undefined

  if (Date.now() - entry.cachedAt > TTL_MS) {
    cache.delete(url)
    return undefined
  }

  // reinsere para marcar como recentemente usado (ordem de insercao do Map = ordem de uso)
  cache.delete(url)
  cache.set(url, entry)
  return entry.buffer
}

export function setCachedLogo(url, buffer) {
  cache.delete(url)
  cache.set(url, { buffer, cachedAt: Date.now() })

  if (cache.size > MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value
    cache.delete(oldestKey)
  }
}

export function __resetLogoCacheForTests() {
  cache = new Map()
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd image-worker && npm run test:unit -- logoCache`
Expected: PASS, 4 tests passing

- [ ] **Step 5: Commit**

```bash
git add image-worker/src/processor/logoCache.js image-worker/tests/unit/logoCache.test.js
git commit -m "feat: add in-memory logo cache with TTL and LRU eviction"
```

---

### Task 2: Integrar o cache no worker

**Files:**
- Modify: `image-worker/src/worker.js:39-43`

O `worker.js` atual (função `downloadLogoBuffer`, linhas 39-43):

```javascript
async function downloadLogoBuffer(watermark) {
  if (!watermark?.enabled || !watermark.logo_url) return null
  await assertSafeUrl(watermark.logo_url)
  return downloadWithLimit(watermark.logo_url, MAX_FILE_BYTES)
}
```

- [ ] **Step 1: Modify `downloadLogoBuffer` to consult and populate the cache**

Em `image-worker/src/worker.js`, adicionar o import no topo (junto aos outros imports de `./processor/`):

```javascript
import { getCachedLogo, setCachedLogo } from './processor/logoCache.js'
```

Substituir a função `downloadLogoBuffer` (linhas 39-43) por:

```javascript
async function downloadLogoBuffer(watermark) {
  if (!watermark?.enabled || !watermark.logo_url) return null

  const cached = getCachedLogo(watermark.logo_url)
  if (cached) return cached

  await assertSafeUrl(watermark.logo_url)
  const buffer = await downloadWithLimit(watermark.logo_url, MAX_FILE_BYTES)
  setCachedLogo(watermark.logo_url, buffer)
  return buffer
}
```

- [ ] **Step 2: Run the full unit suite to confirm no regressions**

Run: `cd image-worker && npm run test:unit`
Expected: PASS, all suites green (as tarefas de worker.js nao tem teste unitario dedicado hoje — este passo garante que nada mais quebrou)

- [ ] **Step 3: Commit**

```bash
git add image-worker/src/worker.js
git commit -m "feat: reuse cached watermark logo instead of re-downloading per job"
```

---

### Task 3: Remover metadata() duplicado e import dinâmico redundante

**Files:**
- Modify: `image-worker/src/processor/imageProcessor.js:17-50`
- Modify: `image-worker/src/worker.js:45-92`

O `imageProcessor.js` atual (linhas 17-42) chama `sharp(baseBuffer).metadata()` numa
instância nova mesmo já tendo decodificado o buffer em `pipeline`:

```javascript
export async function processImage(sourceBuffer, { output, watermark }) {
  let pipeline = sharp(sourceBuffer)

  if (output.max_width) {
    pipeline = pipeline.resize(output.max_width, null, { withoutEnlargement: output.without_enlargement ?? true })
  }

  if (watermark?.enabled && watermark.logoBuffer) {
    const baseBuffer = await pipeline.toBuffer()
    pipeline = sharp(baseBuffer)
    const { width: baseWidth } = await sharp(baseBuffer).metadata()
    ...
```

- [ ] **Step 1: Write a test asserting the exported buffer's watermark width still scales to 20% of base width (regression guard for the refactor)**

Este comportamento já é coberto pelo teste existente `'scales the watermark to 20% of the base image width by default'` em `image-worker/tests/unit/imageProcessor.test.js` — nenhum teste novo é necessário aqui; o teste existente falhará se a refatoração calcular `baseWidth` errado.

Run: `cd image-worker && npm run test:unit -- imageProcessor`
Expected (baseline antes da mudança): PASS, 6 tests passing

- [ ] **Step 2: Refactor `processImage` to reuse the already-decoded buffer's metadata instead of creating a second sharp instance**

Substituir em `image-worker/src/processor/imageProcessor.js`:

```javascript
  if (watermark?.enabled && watermark.logoBuffer) {
    const baseBuffer = await pipeline.toBuffer()
    pipeline = sharp(baseBuffer)
    const { width: baseWidth } = await sharp(baseBuffer).metadata()
```

por:

```javascript
  if (watermark?.enabled && watermark.logoBuffer) {
    const baseBuffer = await pipeline.toBuffer()
    pipeline = sharp(baseBuffer)
    const { width: baseWidth } = await pipeline.metadata()
```

(`pipeline` agora aponta para a instância recem-criada a partir de `baseBuffer`, entao `pipeline.metadata()` decodifica o mesmo buffer sem instanciar `sharp(baseBuffer)` uma segunda vez.)

- [ ] **Step 3: Run tests to verify no regression**

Run: `cd image-worker && npm run test:unit -- imageProcessor`
Expected: PASS, 6 tests passing (mesmo resultado do baseline)

- [ ] **Step 4: Remove the redundant dynamic `sharp` import and second metadata decode in worker.js**

O `worker.js` atual (linhas 56-60):

```javascript
  const processedBuffer = await processImage(sourceBuffer, { output, watermark: { ...watermark, logoBuffer } })

  const processedUrl = await uploadProcessed(output.path, processedBuffer, `image/${output.format}`)
  const { default: sharp } = await import('sharp')
  const meta = await sharp(processedBuffer).metadata()
```

`sharp` já é importado estaticamente em `imageProcessor.js` mas não em `worker.js` — precisamos do import estático no topo do arquivo em vez do dinâmico no meio da função. Adicionar ao topo de `image-worker/src/worker.js` (junto aos demais imports):

```javascript
import sharp from 'sharp'
```

E substituir as linhas 56-60 por:

```javascript
  const processedBuffer = await processImage(sourceBuffer, { output, watermark: { ...watermark, logoBuffer } })

  const processedUrl = await uploadProcessed(output.path, processedBuffer, `image/${output.format}`)
  const meta = await sharp(processedBuffer).metadata()
```

(Isso elimina o `import()` dinâmico, mas mantém uma decodificação de metadata do buffer final — necessária porque é a única forma de obter `width`/`height`/`format` do resultado já codificado em WebP/JPEG/PNG; não há como evitar essa chamada sem alterar a assinatura de retorno de `processImage`, o que está fora de escopo desta rodada.)

- [ ] **Step 5: Run the full unit suite**

Run: `cd image-worker && npm run test:unit`
Expected: PASS, all 6 suites, 38 tests passing

- [ ] **Step 6: Commit**

```bash
git add image-worker/src/processor/imageProcessor.js image-worker/src/worker.js
git commit -m "refactor: eliminate redundant sharp metadata decode and dynamic import"
```

---

### Task 4: Profiling por fase

**Files:**
- Modify: `image-worker/src/worker.js:45-88`

O bloco atual do processor (dentro de `new Worker('image-processing', async (job) => { ... })`):

```javascript
const worker = new Worker('image-processing', async (job) => {
  const { jobId, source, output, watermark, callbackUrl } = job.data
  const startedAt = Date.now()

  await reportStatus(jobId, { status: 'processing' })

  await assertSafeUrl(source.original_url)
  const sourceBuffer = await downloadWithLimit(source.original_url, MAX_FILE_BYTES)
  const originalMeta = await validateImageBuffer(sourceBuffer)

  const logoBuffer = await downloadLogoBuffer(watermark)
  const processedBuffer = await processImage(sourceBuffer, { output, watermark: { ...watermark, logoBuffer } })

  const processedUrl = await uploadProcessed(output.path, processedBuffer, `image/${output.format}`)
  const meta = await sharp(processedBuffer).metadata()

  const duration = Date.now() - startedAt
  logger.info({ event: 'job_completed', job_id: jobId, duration_ms: duration, size_bytes: processedBuffer.length })
```

- [ ] **Step 1: Add phase timestamps and include them in the existing `job_completed` log**

Substituir o corpo da worker function por:

```javascript
const worker = new Worker('image-processing', async (job) => {
  const { jobId, source, output, watermark, callbackUrl } = job.data
  const startedAt = Date.now()
  const phaseMs = {}
  const markPhase = (name, phaseStartedAt) => { phaseMs[name] = Date.now() - phaseStartedAt }

  await reportStatus(jobId, { status: 'processing' })

  let phaseStart = Date.now()
  await assertSafeUrl(source.original_url)
  const sourceBuffer = await downloadWithLimit(source.original_url, MAX_FILE_BYTES)
  markPhase('download_source_ms', phaseStart)

  phaseStart = Date.now()
  const originalMeta = await validateImageBuffer(sourceBuffer)
  markPhase('decode_validate_ms', phaseStart)

  phaseStart = Date.now()
  const logoBuffer = await downloadLogoBuffer(watermark)
  markPhase('download_logo_ms', phaseStart)

  phaseStart = Date.now()
  const processedBuffer = await processImage(sourceBuffer, { output, watermark: { ...watermark, logoBuffer } })
  markPhase('process_ms', phaseStart)

  phaseStart = Date.now()
  const processedUrl = await uploadProcessed(output.path, processedBuffer, `image/${output.format}`)
  markPhase('upload_ms', phaseStart)

  const meta = await sharp(processedBuffer).metadata()

  const duration = Date.now() - startedAt
  logger.info({ event: 'job_completed', job_id: jobId, duration_ms: duration, size_bytes: processedBuffer.length, ...phaseMs })
```

(`download_logo_ms` será próximo de 0ms em cache hits, permitindo confirmar o efeito da Task 1 diretamente nos logs.)

- [ ] **Step 2: Run the full unit suite to confirm no regressions**

Run: `cd image-worker && npm run test:unit`
Expected: PASS, all 6 suites, 38 tests passing

- [ ] **Step 3: Rebuild and smoke-test in the running stack**

Run:
```bash
cd /home/dev/vscode/image-orchestrator
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build image-worker
docker compose -f docker-compose.yml -f docker-compose.local.yml logs image-worker --tail 5 -f
```

Em outro terminal, disparar um job de teste (ajustar a URL do MinIO conforme o ambiente já rodando):

```bash
curl -s -X POST http://localhost:3000/api/v1/image-jobs \
  -H "authorization: Bearer secret" \
  -H "content-type: application/json" \
  -H "idempotency-key: profiling-smoke-test-1" \
  -d '{
    "source": {"system": "c2s-crm", "image_id": "profiling-smoke-1", "entity_type": "property", "entity_id": "prop-smoke", "original_url": "http://minio:9000/orchestrator-images/foto-imovel.png"},
    "output": {"path": "watermarked/smoke/profiling-1.webp", "format": "webp", "quality": 80},
    "watermark": {"enabled": true, "logo_url": "http://minio:9000/orchestrator-images/logo-watermark.png", "position": "bottom_right", "opacity": 0.7},
    "callback": {"url": "http://orchestrator-api:3000/internal/noop-callback"}
  }'
```

Expected: o log `job_completed` no `image-worker` mostra os campos `download_source_ms`, `decode_validate_ms`, `download_logo_ms`, `process_ms`, `upload_ms` junto com `duration_ms`.

- [ ] **Step 4: Commit**

```bash
git add image-worker/src/worker.js
git commit -m "feat: add per-phase timing to job_completed log for profiling"
```

---

### Task 5: Concorrência e réplicas no ambiente local

**Files:**
- Modify: `docker-compose.local.yml`

O bloco atual do `image-worker` em `docker-compose.local.yml`:

```yaml
  image-worker:
    depends_on:
      - minio-init
    environment:
      STORAGE_ENDPOINT: http://minio:9000
      STORAGE_FORCE_PATH_STYLE: "true"
      NODE_ENV: development
    deploy:
      replicas: 1
```

O host de testes tem 4 CPUs / 15GB RAM disponíveis para todo o stack (postgres, redis, minio, nginx, orchestrator-api, image-worker). Ponto de partida: `WORKER_CONCURRENCY=12` com `replicas: 2` (24 jobs concorrentes no total), deixando margem de CPU para os demais serviços. Esse valor será validado/ajustado no teste de carga da Task 6 — se saturar CPU antes de ganhar throughput proporcional, reduzir; se sobrar CPU, é possível subir mais.

- [ ] **Step 1: Update `docker-compose.local.yml`**

Substituir o bloco `image-worker` por:

```yaml
  image-worker:
    depends_on:
      - minio-init
    environment:
      STORAGE_ENDPOINT: http://minio:9000
      STORAGE_FORCE_PATH_STYLE: "true"
      NODE_ENV: development
      WORKER_CONCURRENCY: "12"
    deploy:
      replicas: 2
```

- [ ] **Step 2: Recreate the stack with the new config**

Run:
```bash
cd /home/dev/vscode/image-orchestrator
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
docker compose -f docker-compose.yml -f docker-compose.local.yml ps
```

Expected: duas linhas para `image-worker` (ex.: `image-orchestrator-image-worker-1`, `image-orchestrator-image-worker-2`), ambas `Up`.

- [ ] **Step 3: Confirm both replicas picked up the new concurrency**

Run: `docker compose -f docker-compose.yml -f docker-compose.local.yml logs image-worker --tail 20 | grep worker_started`
Expected: duas linhas de log `"event":"worker_started","concurrency":"12"`, uma por réplica.

- [ ] **Step 4: Commit**

```bash
git add docker-compose.local.yml
git commit -m "chore: raise worker concurrency to 12 and run 2 replicas locally"
```

---

### Task 6: Re-teste de carga comparativo

**Files:**
- Reuse: script de carga já existente do teste anterior (recriar se não estiver disponível na sessão)
- Create: `docs/superpowers/plans/results/2026-07-25-worker-throughput-results.md` (registro dos números, não é código de produto)

- [ ] **Step 1: Recreate the load generator script if not already present**

Se o script `load.js` do teste de performance anterior não estiver mais disponível no scratchpad, recriar em `/tmp/loadtest/load.js`:

```javascript
#!/usr/bin/env node
import { randomUUID } from 'node:crypto'

const total = parseInt(process.argv[2] ?? '1000', 10)
const concurrency = parseInt(process.argv[3] ?? '50', 10)
const baseUrl = process.argv[4] ?? 'http://localhost:3000'
const token = process.env.API_BEARER_TOKEN ?? 'secret'

function buildPayload(n) {
  const propId = `prop-${Math.ceil(n / 10)}`
  return JSON.stringify({
    source: {
      system: 'c2s-crm',
      image_id: `img-${n}-${randomUUID()}`,
      entity_type: 'property',
      entity_id: propId,
      original_url: 'http://minio:9000/orchestrator-images/foto-imovel.png'
    },
    output: { path: `watermarked/${propId}/img-${n}.webp`, format: 'webp', quality: 80 },
    watermark: {
      enabled: true,
      logo_url: 'http://minio:9000/orchestrator-images/logo-watermark.png',
      position: 'bottom_right',
      opacity: 0.7
    },
    callback: { url: 'http://orchestrator-api:3000/internal/noop-callback' }
  })
}

async function sendOne(n) {
  const start = performance.now()
  try {
    const res = await fetch(`${baseUrl}/api/v1/image-jobs`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${token}`,
        'idempotency-key': randomUUID()
      },
      body: buildPayload(n)
    })
    await res.text()
    return { status: res.status, ms: performance.now() - start }
  } catch (err) {
    return { status: 0, ms: performance.now() - start, error: err.message }
  }
}

async function worker(queue, results) {
  while (queue.length > 0) {
    const n = queue.pop()
    results.push(await sendOne(n))
  }
}

async function main() {
  const queue = []
  for (let i = 1; i <= total; i++) queue.push(i)
  const results = []
  const startedAt = performance.now()
  await Promise.all(Array.from({ length: concurrency }, () => worker(queue, results)))
  const elapsedMs = performance.now() - startedAt

  const latencies = results.map(r => r.ms).sort((a, b) => a - b)
  const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))]
  const statusCounts = results.reduce((acc, r) => { acc[r.status] = (acc[r.status] ?? 0) + 1; return acc }, {})

  console.log(`\n=== Resultado: ${total} requests, concorrencia ${concurrency} ===`)
  console.log(`Tempo total: ${(elapsedMs / 1000).toFixed(2)}s`)
  console.log(`Throughput: ${(total / (elapsedMs / 1000)).toFixed(2)} req/s`)
  console.log(`Status codes:`, statusCounts)
}

main()
```

- [ ] **Step 2: Reset job data so the comparison is measured from an empty queue**

Run:
```bash
docker exec image-orchestrator-postgres-1 psql -U orchestrator -d orchestrator -c "TRUNCATE image_jobs;"
docker exec image-orchestrator-redis-1 redis-cli FLUSHDB
```

- [ ] **Step 3: Run the 10.000-photo scenario (same shape as the previous report) and track drain rate**

Run:
```bash
cd /tmp/loadtest
node load.js 10000 200 http://localhost:3000
```

Depois, medir a taxa de drenagem da fila a cada 10s por 1 minuto:

```bash
for i in 1 2 3 4 5 6; do
  docker exec image-orchestrator-postgres-1 psql -U orchestrator -d orchestrator -t -c "SELECT status, count(*) FROM image_jobs GROUP BY status ORDER BY status;"
  echo "--- $(date +%T) ---"
  sleep 10
done
```

Expected: a contagem de `completed` deve crescer a uma taxa visivelmente maior que os ~10/s (100 a cada 10s) observados no teste anterior — o novo teto esperado é `WORKER_CONCURRENCY (12) × replicas (2) ÷ tempo médio por job`, a validar com os números reais.

- [ ] **Step 4: Extract phase breakdown from the worker logs**

Run:
```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml logs image-worker --tail 500 2>&1 | grep job_completed | tail -20
```

Anotar médias aproximadas de `download_source_ms`, `download_logo_ms`, `decode_validate_ms`, `process_ms`, `upload_ms` para confirmar que `download_logo_ms` cai para perto de 0 na maioria dos jobs (cache funcionando).

- [ ] **Step 5: Record the results**

Criar `docs/superpowers/plans/results/2026-07-25-worker-throughput-results.md` com os números obtidos nos steps 3 e 4, comparando lado a lado com os números do relatório de 25/07/2026 anterior (throughput do worker antes: ~10 imgs/s; tempo estimado para 10k fotos antes: ~31min). Não escrever este arquivo com valores fictícios — preencher somente após rodar os comandos acima e observar os números reais.

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/plans/results/2026-07-25-worker-throughput-results.md
git commit -m "docs: record worker throughput comparison after optimization"
```

---

## Notas para quem for executar

- Este plano assume que o stack já está rodando via `docker compose -f docker-compose.yml -f docker-compose.local.yml up -d` (ambiente local/staging, conforme a spec) e que o bucket `orchestrator-images` no MinIO já contém `foto-imovel.png` e `logo-watermark.png` (populados manualmente em sessão anterior).
- Nenhuma task altera `docker-compose.yml` (produção) — todas as mudanças de concorrência ficam isoladas no `docker-compose.local.yml`, conforme a spec.
- A Task 6 é de medição, não de código — o objetivo é reportar números reais, não uma meta de SLA pré-definida (o usuário optou por "ver o que dá pra alcançar" antes de fixar uma meta).
- Pontos deliberadamente fora de escopo (herdados da spec, não implementar aqui): pool de conexões do Postgres, otimização de `applyOpacity`, investigação da race condition de `URL_NOT_ALLOWED`, autoscaling, troca de tecnologia de fila.
