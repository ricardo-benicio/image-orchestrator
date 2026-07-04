# C2S Image Orchestrator MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir o MVP ponta-a-ponta do C2S Image Orchestrator — API Express que recebe jobs do CRM, Worker Node.js que processa imagens via Sharp (watermark + resize + WebP), e webhook HMAC de retorno ao CRM.

**Architecture:** Monorepo com dois pacotes Node.js independentes (`orchestrator-api` e `image-worker`) orquestrados via Docker Compose. A API persiste estado em PostgreSQL e enfileira jobs via BullMQ/Redis. O Worker consome a fila, processa com Sharp e reporta resultado à API via HTTP interno. A API despacha webhook assinado com HMAC-SHA256 ao CRM.

**Tech Stack:** Node.js 20, Express 4, BullMQ 5, pg (node-postgres), Sharp 0.33, @aws-sdk/client-s3, pino, Jest, Docker Compose, PostgreSQL 16, Redis 7, Nginx.

---

## Mapa de arquivos

### orchestrator-api

| Arquivo | Responsabilidade |
|---------|-----------------|
| `src/server.js` | Entrypoint — bind porta, graceful shutdown |
| `src/app.js` | Express app — middlewares globais + registro de rotas |
| `src/middleware/auth.js` | Bearer Token — valida `API_BEARER_TOKEN` (público) e `INTERNAL_TOKEN` (loopback) |
| `src/db/client.js` | Pool pg singleton |
| `src/db/migrations/001_create_image_jobs.sql` | DDL tabela `image_jobs` |
| `src/db/migrate.js` | Runner de migrations (executa SQLs em ordem) |
| `src/queue/producer.js` | BullMQ Queue — `addJob(jobData)` |
| `src/services/jobService.js` | Criação, consulta, retry, cancel, update de status; idempotência |
| `src/services/webhookService.js` | Disparo HMAC ao CRM + retry exponencial (6 tentativas) |
| `src/routes/imageJobs.js` | `POST /api/v1/image-jobs`, `GET /api/v1/image-jobs/:id`, `POST .../retry`, `POST .../cancel` |
| `src/routes/internal.js` | `POST /internal/jobs/:id/status` — atualização de estado pelo worker |
| `src/routes/health.js` | `GET /health`, `GET /ready` |
| `tests/integration/createJob.test.js` | Integração: criação de job |
| `tests/integration/getJob.test.js` | Integração: consulta |
| `tests/integration/retryJob.test.js` | Integração: retry |
| `tests/integration/cancelJob.test.js` | Integração: cancel |
| `tests/integration/internalStatus.test.js` | Integração: fluxo interno worker→API→webhook |
| `tests/unit/hmac.test.js` | Unit: geração e verificação de assinatura |
| `tests/unit/ssrf.test.js` | Unit: allowlist e bloqueio de IPs privados |

### image-worker

| Arquivo | Responsabilidade |
|---------|-----------------|
| `src/worker.js` | Entrypoint BullMQ Worker — consome fila, orquestra pipeline |
| `src/processor/imageProcessor.js` | Pipeline Sharp: download → MIME check → watermark → resize → WebP |
| `src/processor/ssrf.js` | Resolução DNS + bloqueio de IPs privados + allowlist |
| `src/processor/mimeValidator.js` | Magic bytes — aceita JPEG/PNG/WebP, rejeita resto |
| `src/storage/s3Client.js` | Upload para S3 via `@aws-sdk/client-s3` |
| `tests/unit/imageProcessor.test.js` | Unit: pipeline Sharp com fixtures |
| `tests/unit/mimeValidation.test.js` | Unit: magic bytes |

### raiz do monorepo

| Arquivo | Responsabilidade |
|---------|-----------------|
| `docker-compose.yml` | Todos os serviços (nginx, api, worker, redis, postgres) |
| `docker-compose.test.yml` | Override para testes de integração (portas mapeadas, sem nginx) |
| `.env.example` | Template de variáveis sem valores |
| `infra/nginx/default.conf` | Config Nginx (proxy + TLS) |

---

## Task 1: Scaffold do monorepo e infraestrutura Docker

**Files:**
- Create: `docker-compose.yml`
- Create: `docker-compose.test.yml`
- Create: `.env.example`
- Create: `infra/nginx/default.conf`
- Create: `orchestrator-api/package.json`
- Create: `orchestrator-api/Dockerfile`
- Create: `image-worker/package.json`
- Create: `image-worker/Dockerfile`

- [ ] **Step 1: Criar `.env.example`**

```bash
# .env.example
API_BEARER_TOKEN=changeme
INTERNAL_TOKEN=changeme-internal
IMAGE_WEBHOOK_SECRET=changeme-webhook

DATABASE_URL=postgres://orchestrator:orchestrator@postgres:5432/orchestrator
REDIS_URL=redis://redis:6379/0

STORAGE_ACCESS_KEY=
STORAGE_SECRET_KEY=
STORAGE_REGION=us-east-1
STORAGE_BUCKET=

ALLOWED_SOURCE_HOSTS=s3.amazonaws.com,s3.us-east-1.amazonaws.com
MAX_FILE_SIZE_MB=7
MAX_DIMENSION_PX=4096
OPTIMIZE_THRESHOLD_KB=2048
WORKER_CONCURRENCY=4

POSTGRES_USER=orchestrator
POSTGRES_PASSWORD=orchestrator
POSTGRES_DB=orchestrator
```

- [ ] **Step 2: Criar `docker-compose.yml`**

```yaml
services:
  nginx:
    image: nginx:alpine
    ports: ["80:80", "443:443"]
    volumes:
      - ./infra/nginx:/etc/nginx/conf.d
    depends_on: [orchestrator-api]

  orchestrator-api:
    build: ./orchestrator-api
    env_file: .env
    depends_on: [postgres, redis]
    restart: unless-stopped

  image-worker:
    build: ./image-worker
    env_file: .env
    depends_on: [redis, orchestrator-api]
    restart: unless-stopped
    deploy:
      replicas: 2

  redis:
    image: redis:7-alpine
    volumes: [redis-data:/data]

  postgres:
    image: postgres:16-alpine
    env_file: .env
    volumes: [pg-data:/var/lib/postgresql/data]

volumes:
  redis-data:
  pg-data:
```

- [ ] **Step 3: Criar `docker-compose.test.yml`**

```yaml
services:
  orchestrator-api:
    ports: ["3000:3000"]
    environment:
      NODE_ENV: test
    deploy:
      replicas: 1

  image-worker:
    deploy:
      replicas: 0

  postgres:
    ports: ["5433:5432"]

  redis:
    ports: ["6380:6379"]
```

- [ ] **Step 4: Criar `infra/nginx/default.conf`**

```nginx
server {
  listen 80;
  server_name _;
  client_max_body_size 8m;

  location / {
    proxy_pass http://orchestrator-api:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
}
```

- [ ] **Step 5: Criar `orchestrator-api/package.json`**

```json
{
  "name": "orchestrator-api",
  "version": "1.0.0",
  "type": "module",
  "main": "src/server.js",
  "scripts": {
    "start": "node src/server.js",
    "migrate": "node src/db/migrate.js",
    "test": "NODE_OPTIONS=--experimental-vm-modules jest --runInBand",
    "test:unit": "NODE_OPTIONS=--experimental-vm-modules jest tests/unit --runInBand",
    "test:integration": "NODE_OPTIONS=--experimental-vm-modules jest tests/integration --runInBand"
  },
  "dependencies": {
    "bullmq": "^5.0.0",
    "express": "^4.18.0",
    "pg": "^8.11.0",
    "pino": "^9.0.0",
    "pino-http": "^10.0.0",
    "ulid": "^2.3.0"
  },
  "devDependencies": {
    "jest": "^29.0.0"
  },
  "jest": {
    "extensionsToTreatAsEsm": [".js"],
    "testEnvironment": "node",
    "testMatch": ["**/tests/**/*.test.js"]
  }
}
```

- [ ] **Step 6: Criar `orchestrator-api/Dockerfile`**

```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package.json .
RUN npm install --omit=dev
COPY src ./src
EXPOSE 3000
CMD ["node", "src/server.js"]
```

- [ ] **Step 7: Criar `image-worker/package.json`**

```json
{
  "name": "image-worker",
  "version": "1.0.0",
  "type": "module",
  "main": "src/worker.js",
  "scripts": {
    "start": "node src/worker.js",
    "test": "NODE_OPTIONS=--experimental-vm-modules jest --runInBand",
    "test:unit": "NODE_OPTIONS=--experimental-vm-modules jest tests/unit --runInBand"
  },
  "dependencies": {
    "@aws-sdk/client-s3": "^3.0.0",
    "bullmq": "^5.0.0",
    "pino": "^9.0.0",
    "sharp": "^0.33.0"
  },
  "devDependencies": {
    "jest": "^29.0.0"
  },
  "jest": {
    "extensionsToTreatAsEsm": [".js"],
    "testEnvironment": "node",
    "testMatch": ["**/tests/**/*.test.js"]
  }
}
```

- [ ] **Step 8: Criar `image-worker/Dockerfile`**

```dockerfile
FROM node:20-alpine
RUN apk add --no-cache vips-dev python3 make g++
WORKDIR /app
COPY package.json .
RUN npm install --omit=dev
COPY src ./src
CMD ["node", "src/worker.js"]
```

- [ ] **Step 9: Instalar dependências**

```bash
cd orchestrator-api && npm install && cd ..
cd image-worker && npm install && cd ..
```

Esperado: `node_modules` criados nos dois pacotes, sem erros.

- [ ] **Step 10: Commit**

```bash
git init
git add docker-compose.yml docker-compose.test.yml .env.example infra/ orchestrator-api/package.json orchestrator-api/package-lock.json orchestrator-api/Dockerfile image-worker/package.json image-worker/package-lock.json image-worker/Dockerfile
git commit -m "chore: scaffold monorepo with Docker Compose and package definitions"
```

---

## Task 2: Banco de dados — migration e pool

**Files:**
- Create: `orchestrator-api/src/db/client.js`
- Create: `orchestrator-api/src/db/migrations/001_create_image_jobs.sql`
- Create: `orchestrator-api/src/db/migrate.js`

- [ ] **Step 1: Criar `src/db/migrations/001_create_image_jobs.sql`**

```sql
CREATE TABLE IF NOT EXISTS image_jobs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key  TEXT UNIQUE NOT NULL,
  status           TEXT NOT NULL DEFAULT 'queued',
  source_image_id  TEXT NOT NULL,
  source_system    TEXT NOT NULL,
  entity_type      TEXT NOT NULL,
  entity_id        TEXT NOT NULL,
  original_url     TEXT NOT NULL,
  output_path      TEXT NOT NULL,
  output_format    TEXT NOT NULL,
  watermark_json   JSONB,
  callback_url     TEXT NOT NULL,
  processed_url    TEXT,
  metadata_json    JSONB,
  error_code       TEXT,
  error_message    TEXT,
  attempts         INT NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at       TIMESTAMPTZ,
  completed_at     TIMESTAMPTZ
);
```

- [ ] **Step 2: Criar `src/db/migrate.js`**

```js
import { readdir, readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pool } from './client.js'

const dir = join(dirname(fileURLToPath(import.meta.url)), 'migrations')

const files = (await readdir(dir)).sort()
for (const file of files) {
  const sql = await readFile(join(dir, file), 'utf8')
  await pool.query(sql)
  console.log(`Migration applied: ${file}`)
}

await pool.end()
```

- [ ] **Step 3: Criar `src/db/client.js`**

```js
import pg from 'pg'

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
```

- [ ] **Step 4: Subir postgres localmente e rodar migration**

```bash
docker compose up -d postgres redis
sleep 3
cd orchestrator-api && DATABASE_URL=postgres://orchestrator:orchestrator@localhost:5433/orchestrator node src/db/migrate.js
```

Esperado:
```
Migration applied: 001_create_image_jobs.sql
```

- [ ] **Step 5: Commit**

```bash
git add orchestrator-api/src/db/
git commit -m "feat: add PostgreSQL pool and image_jobs migration"
```

---

## Task 3: Middleware de autenticação e rotas de saúde

**Files:**
- Create: `orchestrator-api/src/middleware/auth.js`
- Create: `orchestrator-api/src/routes/health.js`
- Create: `orchestrator-api/src/app.js`
- Create: `orchestrator-api/src/server.js`
- Create: `orchestrator-api/tests/unit/auth.test.js`

- [ ] **Step 1: Escrever teste de autenticação (falha primeiro)**

`orchestrator-api/tests/unit/auth.test.js`:

```js
import { bearerAuth, internalAuth } from '../../src/middleware/auth.js'

function mockRes() {
  const res = {}
  res.status = (code) => { res._status = code; return res }
  res.json = (body) => { res._body = body; return res }
  return res
}

describe('bearerAuth', () => {
  const OLD_ENV = process.env
  beforeEach(() => { process.env = { ...OLD_ENV, API_BEARER_TOKEN: 'secret' } })
  afterEach(() => { process.env = OLD_ENV })

  it('calls next when token is valid', () => {
    const req = { headers: { authorization: 'Bearer secret' } }
    const res = mockRes()
    const next = jest.fn()
    bearerAuth(req, res, next)
    expect(next).toHaveBeenCalled()
  })

  it('returns 401 when token is missing', () => {
    const req = { headers: {} }
    const res = mockRes()
    bearerAuth(req, res, jest.fn())
    expect(res._status).toBe(401)
  })

  it('returns 401 when token is wrong', () => {
    const req = { headers: { authorization: 'Bearer wrong' } }
    const res = mockRes()
    bearerAuth(req, res, jest.fn())
    expect(res._status).toBe(401)
  })
})

describe('internalAuth', () => {
  const OLD_ENV = process.env
  beforeEach(() => { process.env = { ...OLD_ENV, INTERNAL_TOKEN: 'internal-secret' } })
  afterEach(() => { process.env = OLD_ENV })

  it('calls next when internal token is valid', () => {
    const req = { headers: { authorization: 'Bearer internal-secret' } }
    const res = mockRes()
    const next = jest.fn()
    internalAuth(req, res, next)
    expect(next).toHaveBeenCalled()
  })

  it('returns 401 when internal token is wrong', () => {
    const req = { headers: { authorization: 'Bearer wrong' } }
    const res = mockRes()
    internalAuth(req, res, jest.fn())
    expect(res._status).toBe(401)
  })
})
```

- [ ] **Step 2: Rodar teste — confirmar falha**

```bash
cd orchestrator-api && npm run test:unit -- tests/unit/auth.test.js
```

Esperado: `Cannot find module '../../src/middleware/auth.js'`

- [ ] **Step 3: Implementar `src/middleware/auth.js`**

```js
function makeTokenMiddleware(envVar) {
  return (req, res, next) => {
    const token = req.headers.authorization?.replace('Bearer ', '')
    if (!token || token !== process.env[envVar]) {
      return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Invalid or missing token' } })
    }
    next()
  }
}

export const bearerAuth = makeTokenMiddleware('API_BEARER_TOKEN')
export const internalAuth = makeTokenMiddleware('INTERNAL_TOKEN')
```

- [ ] **Step 4: Rodar teste — confirmar que passa**

```bash
cd orchestrator-api && npm run test:unit -- tests/unit/auth.test.js
```

Esperado: `3 passed` para `bearerAuth`, `2 passed` para `internalAuth`.

- [ ] **Step 5: Criar `src/routes/health.js`**

```js
import { Router } from 'express'
import { pool } from '../db/client.js'
import { createClient } from 'bullmq'

const router = Router()

router.get('/health', (_req, res) => res.json({ status: 'ok' }))

router.get('/ready', async (_req, res) => {
  try {
    await pool.query('SELECT 1')
    res.json({ status: 'ok', postgres: true })
  } catch {
    res.status(503).json({ status: 'error', postgres: false })
  }
})

export default router
```

- [ ] **Step 6: Criar `src/app.js`**

```js
import express from 'express'
import { pinoHttp } from 'pino-http'
import logger from './logger.js'
import healthRouter from './routes/health.js'

const app = express()
app.use(express.json())
app.use(pinoHttp({ logger }))
app.use(healthRouter)

export default app
```

- [ ] **Step 7: Criar `src/logger.js`**

```js
import pino from 'pino'

const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' })

export default logger
```

- [ ] **Step 8: Criar `src/server.js`**

```js
import app from './app.js'
import logger from './logger.js'
import { pool } from './db/client.js'

const PORT = process.env.PORT ?? 3000

const server = app.listen(PORT, () => {
  logger.info({ event: 'server_started', port: PORT }, 'Server listening')
})

async function shutdown() {
  logger.info('Shutting down...')
  server.close()
  await pool.end()
  process.exit(0)
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
```

- [ ] **Step 9: Testar health endpoint manualmente**

```bash
cd orchestrator-api && DATABASE_URL=postgres://orchestrator:orchestrator@localhost:5433/orchestrator API_BEARER_TOKEN=secret INTERNAL_TOKEN=internal node src/server.js &
sleep 1
curl http://localhost:3000/health
curl http://localhost:3000/ready
kill %1
```

Esperado:
```json
{"status":"ok"}
{"status":"ok","postgres":true}
```

- [ ] **Step 10: Commit**

```bash
git add orchestrator-api/src/
git commit -m "feat: add Express app, auth middleware, and health endpoints"
```

---

## Task 4: BullMQ producer e jobService

**Files:**
- Create: `orchestrator-api/src/queue/producer.js`
- Create: `orchestrator-api/src/services/jobService.js`
- Create: `orchestrator-api/tests/unit/jobService.test.js`

- [ ] **Step 1: Criar `src/queue/producer.js`**

```js
import { Queue } from 'bullmq'

let queue

export function getQueue() {
  if (!queue) {
    queue = new Queue('image-processing', {
      connection: { url: process.env.REDIS_URL }
    })
  }
  return queue
}

export async function addJob(jobId, jobData) {
  await getQueue().add('process', jobData, {
    jobId,
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 }
  })
}
```

- [ ] **Step 2: Escrever testes de jobService (falha primeiro)**

`orchestrator-api/tests/unit/jobService.test.js`:

```js
import { jest } from '@jest/globals'

// mock db e queue antes do import
const mockQuery = jest.fn()
jest.unstable_mockModule('../../src/db/client.js', () => ({ pool: { query: mockQuery } }))

const mockAddJob = jest.fn()
jest.unstable_mockModule('../../src/queue/producer.js', () => ({ addJob: mockAddJob }))

const { createJob, getJob } = await import('../../src/services/jobService.js')

describe('createJob', () => {
  beforeEach(() => jest.clearAllMocks())

  it('returns existing job when idempotency key already exists', async () => {
    const existing = { id: 'existing-id', status: 'queued', idempotency_key: 'key-1' }
    mockQuery
      .mockResolvedValueOnce({ rows: [existing] }) // SELECT por idempotency_key
    const result = await createJob({ idempotencyKey: 'key-1', source: {}, output: {}, watermark: {}, callback: {} })
    expect(result.id).toBe('existing-id')
    expect(result.isExisting).toBe(true)
    expect(mockAddJob).not.toHaveBeenCalled()
  })

  it('creates new job and enqueues when key is new', async () => {
    const newJob = { id: 'new-id', status: 'queued', idempotency_key: 'key-2' }
    mockQuery
      .mockResolvedValueOnce({ rows: [] })     // SELECT — não encontrado
      .mockResolvedValueOnce({ rows: [newJob] }) // INSERT
    const result = await createJob({
      idempotencyKey: 'key-2',
      source: { system: 'c2s-crm', image_id: '1', entity_type: 'property', entity_id: '2', original_url: 'https://s3.example.com/photo.jpg' },
      output: { path: 'processed/photo.webp', format: 'webp' },
      watermark: { enabled: false },
      callback: { url: 'https://crm.example.com/webhooks/image-processing' }
    })
    expect(result.id).toBe('new-id')
    expect(result.isExisting).toBe(false)
    expect(mockAddJob).toHaveBeenCalledWith('new-id', expect.any(Object))
  })
})

describe('getJob', () => {
  it('returns null when job not found', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] })
    const result = await getJob('non-existent-id')
    expect(result).toBeNull()
  })

  it('returns job when found', async () => {
    const job = { id: 'some-id', status: 'completed' }
    mockQuery.mockResolvedValueOnce({ rows: [job] })
    const result = await getJob('some-id')
    expect(result.id).toBe('some-id')
  })
})
```

- [ ] **Step 3: Rodar teste — confirmar falha**

```bash
cd orchestrator-api && npm run test:unit -- tests/unit/jobService.test.js
```

Esperado: `Cannot find module '../../src/services/jobService.js'`

- [ ] **Step 4: Implementar `src/services/jobService.js`**

```js
import { pool } from '../db/client.js'
import { addJob } from '../queue/producer.js'

export async function createJob({ idempotencyKey, source, output, watermark, callback }) {
  const existing = await pool.query(
    'SELECT * FROM image_jobs WHERE idempotency_key = $1',
    [idempotencyKey]
  )
  if (existing.rows.length > 0) {
    return { ...existing.rows[0], isExisting: true }
  }

  const result = await pool.query(
    `INSERT INTO image_jobs
      (idempotency_key, status, source_image_id, source_system, entity_type, entity_id,
       original_url, output_path, output_format, watermark_json, callback_url)
     VALUES ($1,'queued',$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      idempotencyKey,
      source.image_id, source.system, source.entity_type, source.entity_id,
      source.original_url, output.path, output.format,
      JSON.stringify(watermark), callback.url
    ]
  )
  const job = result.rows[0]
  await addJob(job.id, { jobId: job.id, source, output, watermark, callbackUrl: callback.url })
  return { ...job, isExisting: false }
}

export async function getJob(id) {
  const result = await pool.query('SELECT * FROM image_jobs WHERE id = $1', [id])
  return result.rows[0] ?? null
}

export async function updateJobStatus(id, { status, processedUrl, metadata, errorCode, errorMessage }) {
  const now = new Date().toISOString()
  await pool.query(
    `UPDATE image_jobs SET
       status = $1,
       processed_url = COALESCE($2, processed_url),
       metadata_json = COALESCE($3, metadata_json),
       error_code = COALESCE($4, error_code),
       error_message = COALESCE($5, error_message),
       started_at = CASE WHEN $1 = 'processing' THEN $6 ELSE started_at END,
       completed_at = CASE WHEN $1 IN ('completed','failed','cancelled') THEN $6 ELSE completed_at END,
       attempts = attempts + CASE WHEN $1 = 'processing' THEN 1 ELSE 0 END
     WHERE id = $7`,
    [status, processedUrl ?? null, metadata ? JSON.stringify(metadata) : null,
     errorCode ?? null, errorMessage ?? null, now, id]
  )
  return getJob(id)
}

export async function retryJob(id) {
  const job = await getJob(id)
  if (!job) return null
  if (job.status !== 'failed') return { error: 'not_failed' }
  await pool.query("UPDATE image_jobs SET status='queued', error_code=NULL, error_message=NULL WHERE id=$1", [id])
  const updated = await getJob(id)
  await addJob(id, {
    jobId: id,
    source: { image_id: job.source_image_id, system: job.source_system, entity_type: job.entity_type, entity_id: job.entity_id, original_url: job.original_url },
    output: { path: job.output_path, format: job.output_format },
    watermark: job.watermark_json,
    callbackUrl: job.callback_url
  })
  return updated
}

export async function cancelJob(id) {
  const job = await getJob(id)
  if (!job) return null
  if (['completed', 'failed', 'cancelled'].includes(job.status)) return { error: 'not_cancellable' }
  await pool.query("UPDATE image_jobs SET status='cancelled' WHERE id=$1", [id])
  return getJob(id)
}
```

- [ ] **Step 5: Rodar testes — confirmar que passam**

```bash
cd orchestrator-api && npm run test:unit -- tests/unit/jobService.test.js
```

Esperado: `4 passed`.

- [ ] **Step 6: Commit**

```bash
git add orchestrator-api/src/queue/ orchestrator-api/src/services/jobService.js orchestrator-api/tests/unit/jobService.test.js
git commit -m "feat: add BullMQ producer and jobService with idempotency"
```

---

## Task 5: webhookService (HMAC + retry exponencial)

**Files:**
- Create: `orchestrator-api/src/services/webhookService.js`
- Create: `orchestrator-api/tests/unit/hmac.test.js`

- [ ] **Step 1: Escrever teste HMAC (falha primeiro)**

`orchestrator-api/tests/unit/hmac.test.js`:

```js
import { signPayload, verifySignature } from '../../src/services/webhookService.js'

describe('signPayload', () => {
  it('returns sha256=<hex> string', () => {
    const sig = signPayload('secret', '{"hello":"world"}')
    expect(sig).toMatch(/^sha256=[a-f0-9]{64}$/)
  })

  it('same input always produces same signature', () => {
    const a = signPayload('secret', 'body')
    const b = signPayload('secret', 'body')
    expect(a).toBe(b)
  })

  it('different secret produces different signature', () => {
    const a = signPayload('secret1', 'body')
    const b = signPayload('secret2', 'body')
    expect(a).not.toBe(b)
  })
})

describe('verifySignature', () => {
  it('returns true when signature matches', () => {
    const sig = signPayload('secret', 'body')
    expect(verifySignature('secret', 'body', sig)).toBe(true)
  })

  it('returns false when signature does not match', () => {
    expect(verifySignature('secret', 'body', 'sha256=wrong')).toBe(false)
  })
})
```

- [ ] **Step 2: Rodar teste — confirmar falha**

```bash
cd orchestrator-api && npm run test:unit -- tests/unit/hmac.test.js
```

Esperado: `Cannot find module '../../src/services/webhookService.js'`

- [ ] **Step 3: Implementar `src/services/webhookService.js`**

```js
import { createHmac, timingSafeEqual } from 'node:crypto'
import { ulid } from 'ulid'
import logger from '../logger.js'
import { pool } from '../db/client.js'

export function signPayload(secret, rawBody) {
  return 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex')
}

export function verifySignature(secret, rawBody, header) {
  const expected = signPayload(secret, rawBody)
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(header))
  } catch {
    return false
  }
}

const BACKOFF_MS = [10_000, 30_000, 120_000, 600_000, 3_600_000, 21_600_000]

export async function dispatchWebhook(job, eventType) {
  const payload = buildPayload(job, eventType)
  const body = JSON.stringify(payload)
  const secret = process.env.IMAGE_WEBHOOK_SECRET

  for (let attempt = 0; attempt < BACKOFF_MS.length; attempt++) {
    const deliveryId = ulid()
    const timestamp = Math.floor(Date.now() / 1000).toString()
    const signature = signPayload(secret, body)

    try {
      const res = await fetch(job.callback_url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-C2S-Signature': signature,
          'X-C2S-Event': eventType,
          'X-C2S-Delivery': deliveryId,
          'X-C2S-Timestamp': timestamp
        },
        body,
        signal: AbortSignal.timeout(10_000)
      })

      if (res.ok) {
        logger.info({ event: 'webhook_delivered', job_id: job.id, attempt: attempt + 1 })
        return
      }

      logger.warn({ event: 'webhook_retry', job_id: job.id, attempt: attempt + 1, status: res.status })
    } catch (err) {
      logger.warn({ event: 'webhook_retry', job_id: job.id, attempt: attempt + 1, err: err.message })
    }

    if (attempt < BACKOFF_MS.length - 1) {
      await new Promise(r => setTimeout(r, BACKOFF_MS[attempt]))
    }
  }

  logger.error({ event: 'callback_failed', job_id: job.id, attempts: BACKOFF_MS.length })
  await pool.query("UPDATE image_jobs SET status='callback_failed' WHERE id=$1", [job.id])
}

function buildPayload(job, eventType) {
  if (eventType === 'image.processing.completed') {
    return {
      event: eventType,
      job_id: job.id,
      source_image_id: job.source_image_id,
      entity_type: job.entity_type,
      entity_id: job.entity_id,
      status: 'completed',
      processed_url: job.processed_url,
      metadata: job.metadata_json,
      processed_at: job.completed_at
    }
  }
  return {
    event: eventType,
    job_id: job.id,
    source_image_id: job.source_image_id,
    entity_type: job.entity_type,
    entity_id: job.entity_id,
    status: 'failed',
    error: { code: job.error_code, message: job.error_message },
    attempts: job.attempts,
    processed_at: job.completed_at
  }
}
```

- [ ] **Step 4: Rodar testes — confirmar que passam**

```bash
cd orchestrator-api && npm run test:unit -- tests/unit/hmac.test.js
```

Esperado: `5 passed`.

- [ ] **Step 5: Commit**

```bash
git add orchestrator-api/src/services/webhookService.js orchestrator-api/tests/unit/hmac.test.js
git commit -m "feat: add webhookService with HMAC signing and exponential retry"
```

---

## Task 6: Rotas públicas e rota interna

**Files:**
- Create: `orchestrator-api/src/routes/imageJobs.js`
- Create: `orchestrator-api/src/routes/internal.js`
- Modify: `orchestrator-api/src/app.js`

- [ ] **Step 1: Implementar `src/routes/imageJobs.js`**

```js
import { Router } from 'express'
import { bearerAuth } from '../middleware/auth.js'
import { createJob, getJob, retryJob, cancelJob } from '../services/jobService.js'

const router = Router()
router.use(bearerAuth)

router.post('/api/v1/image-jobs', async (req, res) => {
  const key = req.headers['idempotency-key']
  if (!key) return res.status(400).json({ error: { code: 'MISSING_IDEMPOTENCY_KEY', message: 'Idempotency-Key header is required' } })

  const { source, output, watermark, callback } = req.body
  if (!source?.original_url || !source?.image_id || !output?.path || !output?.format || !callback?.url) {
    return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'Missing required fields' } })
  }

  const job = await createJob({ idempotencyKey: key, source, output, watermark: watermark ?? {}, callback })
  const status = job.isExisting ? 200 : 201
  const message = job.isExisting ? 'Existing job returned (idempotent request)' : 'Image processing job queued successfully'
  res.status(status).json({ job_id: job.id, status: job.status, message })
})

router.get('/api/v1/image-jobs/:id', async (req, res) => {
  const job = await getJob(req.params.id)
  if (!job) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Job not found' } })
  res.json({
    job_id: job.id,
    status: job.status,
    source_image_id: job.source_image_id,
    processed_url: job.processed_url ?? null,
    metadata: job.metadata_json ?? null,
    attempts: job.attempts,
    created_at: job.created_at,
    started_at: job.started_at ?? null,
    completed_at: job.completed_at ?? null,
    error: job.error_code ? { code: job.error_code, message: job.error_message } : null
  })
})

router.post('/api/v1/image-jobs/:id/retry', async (req, res) => {
  const result = await retryJob(req.params.id)
  if (!result) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Job not found' } })
  if (result.error === 'not_failed') return res.status(409).json({ error: { code: 'CONFLICT', message: 'Only failed jobs can be retried' } })
  res.json({ job_id: result.id, status: result.status, message: 'Image processing job requeued successfully' })
})

router.post('/api/v1/image-jobs/:id/cancel', async (req, res) => {
  const result = await cancelJob(req.params.id)
  if (!result) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Job not found' } })
  if (result.error === 'not_cancellable') return res.status(409).json({ error: { code: 'CONFLICT', message: 'Job cannot be cancelled in its current state' } })
  res.json({ job_id: result.id, status: result.status, message: 'Image processing job cancelled' })
})

export default router
```

- [ ] **Step 2: Implementar `src/routes/internal.js`**

```js
import { Router } from 'express'
import { internalAuth } from '../middleware/auth.js'
import { updateJobStatus, getJob } from '../services/jobService.js'
import { dispatchWebhook } from '../services/webhookService.js'

const router = Router()
router.use(internalAuth)

router.post('/internal/jobs/:id/status', async (req, res) => {
  const { status, processed_url, metadata, error } = req.body
  if (!status) return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'status is required' } })

  const job = await updateJobStatus(req.params.id, {
    status,
    processedUrl: processed_url,
    metadata,
    errorCode: error?.code,
    errorMessage: error?.message
  })

  if (!job) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Job not found' } })

  if (status === 'completed') {
    dispatchWebhook(job, 'image.processing.completed').catch(() => {})
  } else if (status === 'failed') {
    dispatchWebhook(job, 'image.processing.failed').catch(() => {})
  }

  res.json({ job_id: job.id, status: job.status })
})

export default router
```

- [ ] **Step 3: Atualizar `src/app.js` para registrar as novas rotas**

```js
import express from 'express'
import { pinoHttp } from 'pino-http'
import logger from './logger.js'
import healthRouter from './routes/health.js'
import imageJobsRouter from './routes/imageJobs.js'
import internalRouter from './routes/internal.js'

const app = express()
app.use(express.json())
app.use(pinoHttp({ logger }))
app.use(healthRouter)
app.use(imageJobsRouter)
app.use(internalRouter)

export default app
```

- [ ] **Step 4: Commit**

```bash
git add orchestrator-api/src/routes/ orchestrator-api/src/app.js
git commit -m "feat: add public image-jobs routes and internal status route"
```

---

## Task 7: Testes de integração da API

**Files:**
- Create: `orchestrator-api/tests/integration/createJob.test.js`
- Create: `orchestrator-api/tests/integration/getJob.test.js`
- Create: `orchestrator-api/tests/integration/retryJob.test.js`
- Create: `orchestrator-api/tests/integration/cancelJob.test.js`
- Create: `orchestrator-api/tests/integration/internalStatus.test.js`
- Create: `orchestrator-api/tests/integration/setup.js`

> **Pré-requisito:** PostgreSQL e Redis rodando via `docker compose up -d postgres redis`.
> As variáveis de ambiente para os testes devem estar definidas no shell ou em `.env.test`.

- [ ] **Step 1: Criar `tests/integration/setup.js`**

```js
import { pool } from '../../src/db/client.js'

export async function clearJobs() {
  await pool.query('DELETE FROM image_jobs')
}

export const API_URL = 'http://localhost:3000'
export const AUTH = { authorization: `Bearer ${process.env.API_BEARER_TOKEN ?? 'secret'}` }
export const INTERNAL_AUTH = { authorization: `Bearer ${process.env.INTERNAL_TOKEN ?? 'internal'}` }

export function validPayload(overrides = {}) {
  return {
    source: { system: 'c2s-crm', image_id: '123', entity_type: 'property', entity_id: '456', original_url: 'https://s3.example.com/photo.jpg' },
    output: { path: 'processed/photo.webp', format: 'webp', quality: 82, max_width: 1600 },
    watermark: { enabled: false },
    callback: { url: 'https://crm.example.com/webhooks/image-processing' },
    ...overrides
  }
}
```

- [ ] **Step 2: Criar `tests/integration/createJob.test.js`**

```js
import { clearJobs, API_URL, AUTH, validPayload } from './setup.js'

beforeEach(clearJobs)

it('returns 401 without token', async () => {
  const res = await fetch(`${API_URL}/api/v1/image-jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-1' }, body: JSON.stringify(validPayload()) })
  expect(res.status).toBe(401)
})

it('returns 400 without Idempotency-Key', async () => {
  const res = await fetch(`${API_URL}/api/v1/image-jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...AUTH }, body: JSON.stringify(validPayload()) })
  expect(res.status).toBe(400)
})

it('creates job and returns 201', async () => {
  const res = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-new', ...AUTH },
    body: JSON.stringify(validPayload())
  })
  expect(res.status).toBe(201)
  const body = await res.json()
  expect(body.status).toBe('queued')
  expect(body.job_id).toBeDefined()
})

it('returns 200 with existing job on duplicate key', async () => {
  const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-dup', ...AUTH }
  const payload = JSON.stringify(validPayload())
  await fetch(`${API_URL}/api/v1/image-jobs`, { method: 'POST', headers, body: payload })
  const res = await fetch(`${API_URL}/api/v1/image-jobs`, { method: 'POST', headers, body: payload })
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.message).toMatch(/idempotent/i)
})
```

- [ ] **Step 3: Criar `tests/integration/getJob.test.js`**

```js
import { clearJobs, API_URL, AUTH, validPayload } from './setup.js'

beforeEach(clearJobs)

it('returns 404 for unknown job', async () => {
  const res = await fetch(`${API_URL}/api/v1/image-jobs/00000000-0000-0000-0000-000000000000`, { headers: AUTH })
  expect(res.status).toBe(404)
})

it('returns job after creation', async () => {
  const create = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-get', ...AUTH },
    body: JSON.stringify(validPayload())
  })
  const { job_id } = await create.json()
  const res = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}`, { headers: AUTH })
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.job_id).toBe(job_id)
  expect(body.status).toBe('queued')
})
```

- [ ] **Step 4: Criar `tests/integration/retryJob.test.js`**

```js
import { pool } from '../../src/db/client.js'
import { clearJobs, API_URL, AUTH, validPayload } from './setup.js'

beforeEach(clearJobs)

it('returns 409 when job is not failed', async () => {
  const create = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-retry-409', ...AUTH },
    body: JSON.stringify(validPayload())
  })
  const { job_id } = await create.json()
  const res = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}/retry`, { method: 'POST', headers: AUTH })
  expect(res.status).toBe(409)
})

it('requeues a failed job', async () => {
  const create = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-retry-ok', ...AUTH },
    body: JSON.stringify(validPayload())
  })
  const { job_id } = await create.json()
  await pool.query("UPDATE image_jobs SET status='failed', error_code='INVALID_IMAGE' WHERE id=$1", [job_id])
  const res = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}/retry`, { method: 'POST', headers: AUTH })
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.status).toBe('queued')
})
```

- [ ] **Step 5: Criar `tests/integration/cancelJob.test.js`**

```js
import { pool } from '../../src/db/client.js'
import { clearJobs, API_URL, AUTH, validPayload } from './setup.js'

beforeEach(clearJobs)

it('cancels a queued job', async () => {
  const create = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-cancel-ok', ...AUTH },
    body: JSON.stringify(validPayload())
  })
  const { job_id } = await create.json()
  const res = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}/cancel`, { method: 'POST', headers: AUTH })
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.status).toBe('cancelled')
})

it('returns 409 when cancelling a completed job', async () => {
  const create = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-cancel-409', ...AUTH },
    body: JSON.stringify(validPayload())
  })
  const { job_id } = await create.json()
  await pool.query("UPDATE image_jobs SET status='completed' WHERE id=$1", [job_id])
  const res = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}/cancel`, { method: 'POST', headers: AUTH })
  expect(res.status).toBe(409)
})
```

- [ ] **Step 6: Criar `tests/integration/internalStatus.test.js`**

```js
import { clearJobs, API_URL, AUTH, INTERNAL_AUTH, validPayload } from './setup.js'

beforeEach(clearJobs)

async function createJob(key = 'key-internal') {
  const res = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, ...AUTH },
    body: JSON.stringify(validPayload())
  })
  return res.json()
}

it('updates status to processing', async () => {
  const { job_id } = await createJob('key-proc')
  const res = await fetch(`${API_URL}/internal/jobs/${job_id}/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...INTERNAL_AUTH },
    body: JSON.stringify({ status: 'processing' })
  })
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.status).toBe('processing')
})

it('updates status to failed', async () => {
  const { job_id } = await createJob('key-fail')
  const res = await fetch(`${API_URL}/internal/jobs/${job_id}/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...INTERNAL_AUTH },
    body: JSON.stringify({ status: 'failed', error: { code: 'INVALID_IMAGE', message: 'Not a valid image' } })
  })
  expect(res.status).toBe(200)
  const check = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}`, { headers: AUTH })
  const body = await check.json()
  expect(body.status).toBe('failed')
  expect(body.error.code).toBe('INVALID_IMAGE')
})

it('returns 401 without internal token', async () => {
  const { job_id } = await createJob('key-unauth')
  const res = await fetch(`${API_URL}/internal/jobs/${job_id}/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...AUTH },
    body: JSON.stringify({ status: 'processing' })
  })
  expect(res.status).toBe(401)
})
```

- [ ] **Step 7: Subir API e rodar testes de integração**

```bash
# Em um terminal: subir serviços e API
docker compose up -d postgres redis
cd orchestrator-api && DATABASE_URL=postgres://orchestrator:orchestrator@localhost:5433/orchestrator \
  REDIS_URL=redis://localhost:6380/0 \
  API_BEARER_TOKEN=secret \
  INTERNAL_TOKEN=internal \
  IMAGE_WEBHOOK_SECRET=webhook-secret \
  node src/server.js &

sleep 2
DATABASE_URL=postgres://orchestrator:orchestrator@localhost:5433/orchestrator \
  REDIS_URL=redis://localhost:6380/0 \
  API_BEARER_TOKEN=secret \
  INTERNAL_TOKEN=internal \
  IMAGE_WEBHOOK_SECRET=webhook-secret \
  npm run test:integration
```

Esperado: todos os testes passam.

- [ ] **Step 8: Commit**

```bash
git add orchestrator-api/tests/
git commit -m "test: add integration tests for all API routes"
```

---

## Task 8: SSRF guard (image-worker)

**Files:**
- Create: `image-worker/src/processor/ssrf.js`
- Create: `image-worker/tests/unit/ssrf.test.js`

- [ ] **Step 1: Escrever testes SSRF (falha primeiro)**

`image-worker/tests/unit/ssrf.test.js`:

```js
import { assertSafeUrl } from '../../src/processor/ssrf.js'

describe('assertSafeUrl', () => {
  const OLD_ENV = process.env
  beforeEach(() => { process.env = { ...OLD_ENV, ALLOWED_SOURCE_HOSTS: 's3.example.com,cdn.example.com' } })
  afterEach(() => { process.env = OLD_ENV })

  it('throws for IP in loopback range', async () => {
    await expect(assertSafeUrl('http://127.0.0.1/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('throws for IP in private range 10.x', async () => {
    await expect(assertSafeUrl('http://10.0.0.1/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('throws for IP in private range 192.168.x', async () => {
    await expect(assertSafeUrl('http://192.168.1.1/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('throws for host not in allowlist', async () => {
    await expect(assertSafeUrl('http://evil.com/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('does not throw for allowed host (no real DNS needed — mocked)', async () => {
    // s3.example.com resolve para um IP público no ambiente de teste;
    // usamos um URL com IP público direto para evitar DNS real no CI
    // Ajustar ALLOWED_SOURCE_HOSTS para o IP usado
    process.env.ALLOWED_SOURCE_HOSTS = '1.2.3.4'
    await expect(assertSafeUrl('http://1.2.3.4/photo.jpg')).resolves.not.toThrow()
  })
})
```

- [ ] **Step 2: Rodar teste — confirmar falha**

```bash
cd image-worker && npm run test:unit -- tests/unit/ssrf.test.js
```

Esperado: `Cannot find module '../../src/processor/ssrf.js'`

- [ ] **Step 3: Implementar `src/processor/ssrf.js`**

```js
import { lookup } from 'node:dns/promises'

const PRIVATE_RANGES = [
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,
  /^::1$/,
  /^fc/,
  /^fd/
]

function isPrivateIp(ip) {
  return PRIVATE_RANGES.some(r => r.test(ip))
}

export async function assertSafeUrl(rawUrl) {
  const allowed = (process.env.ALLOWED_SOURCE_HOSTS ?? '').split(',').map(h => h.trim())
  const url = new URL(rawUrl)
  const hostname = url.hostname

  // se já é um IP literal
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
    if (isPrivateIp(hostname)) throw new Error('URL_NOT_ALLOWED')
    if (!allowed.includes(hostname)) throw new Error('URL_NOT_ALLOWED')
    return
  }

  if (!allowed.includes(hostname)) throw new Error('URL_NOT_ALLOWED')

  const { address } = await lookup(hostname)
  if (isPrivateIp(address)) throw new Error('URL_NOT_ALLOWED')
}
```

- [ ] **Step 4: Rodar testes — confirmar que passam**

```bash
cd image-worker && npm run test:unit -- tests/unit/ssrf.test.js
```

Esperado: `5 passed`.

- [ ] **Step 5: Commit**

```bash
git add image-worker/src/processor/ssrf.js image-worker/tests/unit/ssrf.test.js
git commit -m "feat: add SSRF guard with IP allowlist and private range blocking"
```

---

## Task 9: Validação de MIME (magic bytes)

**Files:**
- Create: `image-worker/src/processor/mimeValidator.js`
- Create: `image-worker/tests/unit/mimeValidation.test.js`

- [ ] **Step 1: Escrever testes de MIME (falha primeiro)**

`image-worker/tests/unit/mimeValidation.test.js`:

```js
import { validateMime } from '../../src/processor/mimeValidator.js'

describe('validateMime', () => {
  it('accepts JPEG', () => {
    const buf = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10])
    expect(() => validateMime(buf)).not.toThrow()
  })

  it('accepts PNG', () => {
    const buf = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    expect(() => validateMime(buf)).not.toThrow()
  })

  it('accepts WebP', () => {
    const buf = Buffer.alloc(12)
    buf.write('RIFF', 0, 'ascii')
    buf.write('WEBP', 8, 'ascii')
    expect(() => validateMime(buf)).not.toThrow()
  })

  it('rejects PDF', () => {
    const buf = Buffer.from([0x25, 0x50, 0x44, 0x46]) // %PDF
    expect(() => validateMime(buf)).toThrow('INVALID_IMAGE')
  })

  it('rejects GIF', () => {
    const buf = Buffer.from([0x47, 0x49, 0x46, 0x38]) // GIF8
    expect(() => validateMime(buf)).toThrow('INVALID_IMAGE')
  })

  it('rejects buffer too small', () => {
    const buf = Buffer.from([0xFF, 0xD8])
    expect(() => validateMime(buf)).toThrow('INVALID_IMAGE')
  })
})
```

- [ ] **Step 2: Rodar teste — confirmar falha**

```bash
cd image-worker && npm run test:unit -- tests/unit/mimeValidation.test.js
```

Esperado: `Cannot find module '../../src/processor/mimeValidator.js'`

- [ ] **Step 3: Implementar `src/processor/mimeValidator.js`**

```js
export function validateMime(buffer) {
  if (buffer.length < 12) throw new Error('INVALID_IMAGE')

  const isJpeg = buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47
  const isWebp = buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP'

  if (!isJpeg && !isPng && !isWebp) throw new Error('INVALID_IMAGE')
}
```

- [ ] **Step 4: Rodar testes — confirmar que passam**

```bash
cd image-worker && npm run test:unit -- tests/unit/mimeValidation.test.js
```

Esperado: `6 passed`.

- [ ] **Step 5: Commit**

```bash
git add image-worker/src/processor/mimeValidator.js image-worker/tests/unit/mimeValidation.test.js
git commit -m "feat: add MIME validation via magic bytes"
```

---

## Task 10: S3 client (upload)

**Files:**
- Create: `image-worker/src/storage/s3Client.js`

- [ ] **Step 1: Implementar `src/storage/s3Client.js`**

```js
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'

const s3 = new S3Client({
  region: process.env.STORAGE_REGION ?? 'us-east-1',
  credentials: {
    accessKeyId: process.env.STORAGE_ACCESS_KEY,
    secretAccessKey: process.env.STORAGE_SECRET_KEY
  }
})

export async function uploadProcessed(key, buffer, contentType = 'image/webp') {
  await s3.send(new PutObjectCommand({
    Bucket: process.env.STORAGE_BUCKET,
    Key: key,
    Body: buffer,
    ContentType: contentType
  }))
  const region = process.env.STORAGE_REGION ?? 'us-east-1'
  return `https://${process.env.STORAGE_BUCKET}.s3.${region}.amazonaws.com/${key}`
}
```

- [ ] **Step 2: Commit**

```bash
git add image-worker/src/storage/s3Client.js
git commit -m "feat: add S3 upload client"
```

---

## Task 11: imageProcessor — pipeline Sharp

**Files:**
- Create: `image-worker/src/processor/imageProcessor.js`
- Create: `image-worker/tests/unit/imageProcessor.test.js`
- Create: `image-worker/tests/fixtures/sample.jpg` (gerado no passo de teste)

- [ ] **Step 1: Gerar fixture de imagem para testes**

```bash
cd image-worker
node -e "
import('sharp').then(({ default: sharp }) => {
  sharp({ create: { width: 200, height: 200, channels: 3, background: '#4A90D9' } })
    .jpeg().toFile('tests/fixtures/sample.jpg')
    .then(() => console.log('fixture created'))
})
"
```

Esperado: arquivo `tests/fixtures/sample.jpg` criado.

- [ ] **Step 2: Escrever testes de imageProcessor (falha primeiro)**

`image-worker/tests/unit/imageProcessor.test.js`:

```js
import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { processImage } from '../../src/processor/imageProcessor.js'

const __dir = dirname(fileURLToPath(import.meta.url))
const fixturePath = join(__dir, '../fixtures/sample.jpg')

describe('processImage', () => {
  it('converts image to WebP and respects max_width', async () => {
    const sourceBuffer = await readFile(fixturePath)
    const result = await processImage(sourceBuffer, {
      output: { format: 'webp', quality: 82, max_width: 100, without_enlargement: false },
      watermark: { enabled: false }
    })
    const meta = await sharp(result).metadata()
    expect(meta.format).toBe('webp')
    expect(meta.width).toBe(100)
  })

  it('does not enlarge image when without_enlargement is true', async () => {
    const sourceBuffer = await readFile(fixturePath) // 200x200
    const result = await processImage(sourceBuffer, {
      output: { format: 'webp', quality: 82, max_width: 800, without_enlargement: true },
      watermark: { enabled: false }
    })
    const meta = await sharp(result).metadata()
    expect(meta.width).toBe(200) // não ampliou
  })

  it('applies watermark when enabled and logo buffer provided', async () => {
    const sourceBuffer = await readFile(fixturePath)
    // logo: quadrado vermelho 20x20
    const logoBuffer = await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer()
    const result = await processImage(sourceBuffer, {
      output: { format: 'webp', quality: 82 },
      watermark: { enabled: true, position: 'bottom_right', opacity: 0.5, logoBuffer }
    })
    // apenas verificar que retorna buffer WebP válido
    const meta = await sharp(result).metadata()
    expect(meta.format).toBe('webp')
  })

  it('skips watermark when enabled is false', async () => {
    const sourceBuffer = await readFile(fixturePath)
    const result = await processImage(sourceBuffer, {
      output: { format: 'webp', quality: 82 },
      watermark: { enabled: false }
    })
    const meta = await sharp(result).metadata()
    expect(meta.format).toBe('webp')
  })
})
```

- [ ] **Step 3: Rodar testes — confirmar falha**

```bash
cd image-worker && npm run test:unit -- tests/unit/imageProcessor.test.js
```

Esperado: `Cannot find module '../../src/processor/imageProcessor.js'`

- [ ] **Step 4: Implementar `src/processor/imageProcessor.js`**

```js
import sharp from 'sharp'

const POSITION_MAP = {
  top_left:      'northwest',
  top_center:    'north',
  top_right:     'northeast',
  middle_left:   'west',
  center:        'center',
  middle_right:  'east',
  bottom_left:   'southwest',
  bottom_center: 'south',
  bottom_right:  'southeast'
}

export async function processImage(sourceBuffer, { output, watermark }) {
  let pipeline = sharp(sourceBuffer)

  if (output.max_width) {
    pipeline = pipeline.resize(output.max_width, null, { withoutEnlargement: output.without_enlargement ?? true })
  }

  if (watermark?.enabled && watermark.logoBuffer) {
    const opacity = watermark.opacity ?? 0.5
    const gravity = POSITION_MAP[watermark.position ?? 'center'] ?? 'center'
    const logoResized = await sharp(watermark.logoBuffer)
      .ensureAlpha()
      .modulate({ brightness: 1 })
      .toBuffer()

    pipeline = pipeline.composite([{
      input: await applyOpacity(logoResized, opacity),
      gravity
    }])
  }

  const format = output.format ?? 'webp'
  const quality = output.quality ?? 82

  if (format === 'webp') return pipeline.webp({ quality }).toBuffer()
  if (format === 'jpeg') return pipeline.jpeg({ quality }).toBuffer()
  return pipeline.png().toBuffer()
}

async function applyOpacity(buffer, opacity) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  for (let i = 3; i < data.length; i += 4) {
    data[i] = Math.round(data[i] * opacity)
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer()
}
```

- [ ] **Step 5: Rodar testes — confirmar que passam**

```bash
cd image-worker && npm run test:unit -- tests/unit/imageProcessor.test.js
```

Esperado: `4 passed`.

- [ ] **Step 6: Commit**

```bash
git add image-worker/src/processor/imageProcessor.js image-worker/tests/unit/imageProcessor.test.js image-worker/tests/fixtures/
git commit -m "feat: add Sharp image processing pipeline with watermark support"
```

---

## Task 12: Worker BullMQ — entrypoint e pipeline completo

**Files:**
- Create: `image-worker/src/worker.js`

- [ ] **Step 1: Implementar `src/worker.js`**

```js
import { Worker } from 'bullmq'
import pino from 'pino'
import { assertSafeUrl } from './processor/ssrf.js'
import { validateMime } from './processor/mimeValidator.js'
import { processImage } from './processor/imageProcessor.js'
import { uploadProcessed } from './storage/s3Client.js'

const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' })
const API_URL = process.env.ORCHESTRATOR_API_URL ?? 'http://orchestrator-api:3000'
const MAX_FILE_BYTES = (parseInt(process.env.MAX_FILE_SIZE_MB ?? '7', 10)) * 1024 * 1024

async function reportStatus(jobId, payload) {
  await fetch(`${API_URL}/internal/jobs/${jobId}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.INTERNAL_TOKEN}` },
    body: JSON.stringify(payload)
  })
}

async function downloadWithLimit(url, maxBytes) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error('SOURCE_NOT_FOUND')
  const chunks = []
  let total = 0
  for await (const chunk of res.body) {
    total += chunk.length
    if (total > maxBytes) throw new Error('FILE_TOO_LARGE')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function downloadLogoBuffer(watermark) {
  if (!watermark?.enabled || !watermark.logo_url) return null
  await assertSafeUrl(watermark.logo_url)
  return downloadWithLimit(watermark.logo_url, MAX_FILE_BYTES)
}

const worker = new Worker('image-processing', async (job) => {
  const { jobId, source, output, watermark, callbackUrl } = job.data
  const startedAt = Date.now()

  await reportStatus(jobId, { status: 'processing' })

  await assertSafeUrl(source.original_url)
  const sourceBuffer = await downloadWithLimit(source.original_url, MAX_FILE_BYTES)
  validateMime(sourceBuffer)

  const logoBuffer = await downloadLogoBuffer(watermark)
  const processedBuffer = await processImage(sourceBuffer, { output, watermark: { ...watermark, logoBuffer } })

  const processedUrl = await uploadProcessed(output.path, processedBuffer, `image/${output.format}`)
  const { default: sharp } = await import('sharp')
  const meta = await sharp(processedBuffer).metadata()

  const duration = Date.now() - startedAt
  logger.info({ event: 'job_completed', job_id: jobId, duration_ms: duration, size_bytes: processedBuffer.length })

  await reportStatus(jobId, {
    status: 'completed',
    processed_url: processedUrl,
    metadata: { width: meta.width, height: meta.height, format: meta.format, size_bytes: processedBuffer.length, quality: output.quality ?? 82 }
  })
}, {
  connection: { url: process.env.REDIS_URL },
  concurrency: parseInt(process.env.WORKER_CONCURRENCY ?? '4', 10)
})

worker.on('failed', async (job, err) => {
  const code = err.message.match(/^[A-Z_]+$/) ? err.message : 'PROCESSING_ERROR'
  logger.error({ event: 'job_failed', job_id: job?.data?.jobId, error_code: code, err: err.message })
  if (job?.data?.jobId) {
    await reportStatus(job.data.jobId, { status: 'failed', error: { code, message: err.message } })
  }
})

logger.info({ event: 'worker_started', concurrency: process.env.WORKER_CONCURRENCY ?? 4 })
```

- [ ] **Step 2: Adicionar `ORCHESTRATOR_API_URL` ao `.env.example`**

Abrir `.env.example` e adicionar após `INTERNAL_TOKEN`:

```bash
ORCHESTRATOR_API_URL=http://orchestrator-api:3000
```

- [ ] **Step 3: Commit**

```bash
git add image-worker/src/worker.js .env.example
git commit -m "feat: add BullMQ worker with full image processing pipeline"
```

---

## Task 13: Smoke test ponta-a-ponta

> Valida o fluxo completo localmente via Docker Compose antes do deploy.

- [ ] **Step 1: Copiar e preencher `.env`**

```bash
cp .env.example .env
# Editar .env com valores reais de:
# STORAGE_ACCESS_KEY, STORAGE_SECRET_KEY, STORAGE_BUCKET, STORAGE_REGION
# ALLOWED_SOURCE_HOSTS (ex: seu bucket S3)
# Manter API_BEARER_TOKEN=secret, INTERNAL_TOKEN=internal, IMAGE_WEBHOOK_SECRET=webhook-secret para teste local
```

- [ ] **Step 2: Subir todos os serviços**

```bash
docker compose build
docker compose up -d
docker compose ps
```

Esperado: todos os serviços com status `running`.

- [ ] **Step 3: Rodar migration**

```bash
docker compose exec orchestrator-api node src/db/migrate.js
```

Esperado: `Migration applied: 001_create_image_jobs.sql`

- [ ] **Step 4: Verificar health**

```bash
curl http://localhost/health
curl http://localhost/ready
```

Esperado:
```json
{"status":"ok"}
{"status":"ok","postgres":true}
```

- [ ] **Step 5: Criar um job de teste**

```bash
curl -s -X POST http://localhost/api/v1/image-jobs \
  -H "Authorization: Bearer secret" \
  -H "Idempotency-Key: smoke-test-1" \
  -H "Content-Type: application/json" \
  -d '{
    "source": { "system": "c2s-crm", "image_id": "1", "entity_type": "property", "entity_id": "1",
                "original_url": "<URL_PRESIGNED_VALIDA>" },
    "output": { "path": "images/processed/test/photo.webp", "format": "webp", "quality": 82, "max_width": 800 },
    "watermark": { "enabled": false },
    "callback": { "url": "https://webhook.site/<SEU_ID>" }
  }'
```

Esperado:
```json
{"job_id":"<uuid>","status":"queued","message":"Image processing job queued successfully"}
```

- [ ] **Step 6: Monitorar processamento**

```bash
# Consultar status do job (substituir <job_id>)
curl -s http://localhost/api/v1/image-jobs/<job_id> -H "Authorization: Bearer secret"

# Acompanhar logs do worker
docker compose logs -f image-worker
```

Esperado após processamento:
```json
{"status":"completed","processed_url":"https://..."}
```

- [ ] **Step 7: Verificar webhook recebido**

Checar em `https://webhook.site` (ou endpoint de teste) se o payload chegou com os headers `X-C2S-Signature`, `X-C2S-Event: image.processing.completed`, e o campo `processed_url` preenchido.

- [ ] **Step 8: Commit final**

```bash
git add .
git commit -m "chore: smoke test passed — MVP ponta-a-ponta funcional"
```

---

## Resumo de dependências entre tasks

```
Task 1 (scaffold)
  └── Task 2 (DB migration)
        └── Task 3 (app + auth + health)
              └── Task 4 (jobService + queue)
                    └── Task 5 (webhookService)
                          └── Task 6 (rotas)
                                └── Task 7 (testes de integração)
Task 8 (SSRF) ──────────────────────────────────┐
Task 9 (MIME) ──────────────────────────────────┤
Task 10 (S3) ───────────────────────────────────┤──► Task 12 (worker)
Task 11 (imageProcessor) ───────────────────────┘          │
                                                            ▼
                                                      Task 13 (smoke test)
```

Tasks 8–11 são independentes entre si e podem ser executadas em paralelo.
