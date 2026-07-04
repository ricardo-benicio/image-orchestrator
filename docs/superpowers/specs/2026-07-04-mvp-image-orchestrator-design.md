# Design — C2S Image Orchestrator MVP

**Data**: 2026-07-04
**Status**: Aprovado
**Relacionado**: `docs/architecture.md`, `docs/api-contract.md`, `docs/webhook-contract.md`, `docs/security.md`, `docs/decisions.md`

---

## 1. Objetivo

Implementar o MVP ponta-a-ponta do C2S Image Orchestrator: uma aplicação externa hospedada na Hetzner que recebe jobs de processamento de imagem do CRM (Rails 8), processa via Sharp (watermark + resize + WebP) e notifica o CRM via webhook assinado.

O MVP cobre o fluxo de **uma foto individual** (single job). Batch e migração de fotos legadas ficam fora do escopo.

---

## 2. Stack

| Componente | Tecnologia |
|------------|-----------|
| API Orquestradora | Node.js 20 + Express |
| Worker de imagem | Node.js 20 + Sharp (libvips) |
| Fila | BullMQ + Redis 7 |
| Banco de estado | PostgreSQL 16 |
| Proxy reverso | Nginx (TLS) |
| Infra local | Docker Compose |
| Logs | pino (JSON estruturado) |
| Testes | Jest |

ADR-004 resolvida: **Node.js puro** (API + Worker). Elimina overhead de duas stacks e integra naturalmente com BullMQ/Redis já em produção no ecossistema do CRM.

---

## 3. Estrutura de diretórios

```
image-orchestrator/
├── docker-compose.yml
├── .env.example
├── docs/
├── orchestrator-api/
│   ├── package.json
│   ├── Dockerfile
│   └── src/
│       ├── app.js                    # Express app (middlewares + rotas)
│       ├── server.js                 # entrypoint (bind porta)
│       ├── routes/
│       │   ├── imageJobs.js          # rotas públicas /api/v1/image-jobs
│       │   └── internal.js           # rota interna /internal/jobs/:id/status
│       ├── services/
│       │   ├── jobService.js         # criação, consulta, retry, cancel, idempotência
│       │   └── webhookService.js     # disparo ao CRM + HMAC + retry exponencial
│       ├── queue/
│       │   └── producer.js           # BullMQ Queue (enfileira jobs)
│       ├── db/
│       │   ├── client.js             # pool pg
│       │   └── migrations/
│       │       └── 001_create_image_jobs.sql
│       ├── middleware/
│       │   └── auth.js               # Bearer Token (público e interno)
│       └── tests/
│           ├── integration/
│           │   ├── createJob.test.js
│           │   ├── getJob.test.js
│           │   ├── retryJob.test.js
│           │   ├── cancelJob.test.js
│           │   └── internalStatus.test.js
│           └── unit/
│               ├── hmac.test.js
│               └── ssrf.test.js
└── image-worker/
    ├── package.json
    ├── Dockerfile
    └── src/
        ├── worker.js                 # entrypoint BullMQ Worker
        ├── processor/
        │   └── imageProcessor.js     # pipeline Sharp
        ├── storage/
        │   └── s3Client.js           # upload para S3
        └── tests/
            └── unit/
                ├── imageProcessor.test.js
                └── mimeValidation.test.js
```

---

## 4. Fluxo principal

```
CRM (Rails)
  │  POST /api/v1/image-jobs
  │  Authorization: Bearer <API_BEARER_TOKEN>
  │  Idempotency-Key: crm:123:watermark:default-v1:output:webp
  ▼
orchestrator-api (Express)
  1. Valida Bearer Token
  2. Valida payload (source, output, watermark, callback)
  3. Verifica idempotência via idempotency_key (PostgreSQL UNIQUE)
  4. Cria registro em image_jobs (status=queued)
  5. Enfileira job no BullMQ
  6. Retorna { job_id, status: "queued" } → HTTP 201
  │
  ▼
BullMQ Queue (Redis)
  │
  ▼
image-worker (BullMQ consumer)
  1. Consome job
  2. Reporta status=processing → POST /internal/jobs/:id/status
  3. Resolve DNS + valida SSRF allowlist
  4. Baixa original via Presigned URL (streaming, abort se > MAX_FILE_SIZE_MB)
  5. Valida MIME real via magic bytes
  6. Aplica watermark PNG se enabled (Sharp composite)
  7. Resize + compressão + converte WebP (Sharp)
  8. Upload resultado para S3 (prefixo /processed)
  9. Reporta completed/failed → POST /internal/jobs/:id/status
  │
  ▼
orchestrator-api (webhookService)
  1. Atualiza status no PostgreSQL
  2. Assina payload com HMAC-SHA256 (IMAGE_WEBHOOK_SECRET)
  3. POST callback.url do CRM com headers X-C2S-Signature, X-C2S-Event, X-C2S-Delivery, X-C2S-Timestamp
  4. Retry exponencial em falha: 10s → 30s → 2min → 10min → 1h → 6h (até 6 tentativas)
  5. Após 6 falhas: status=callback_failed, log de alerta
  │
  ▼
CRM /webhooks/image-processing
```

---

## 5. Contrato interno (worker → API)

O worker não acessa PostgreSQL diretamente. Toda atualização de estado passa pela API via HTTP local:

```
POST /internal/jobs/:id/status
Authorization: Bearer <INTERNAL_TOKEN>

# processing
{ "status": "processing" }

# completed
{
  "status": "completed",
  "processed_url": "https://...",
  "metadata": { "width": 1600, "height": 900, "format": "webp", "size_bytes": 184231, "quality": 82 }
}

# failed
{
  "status": "failed",
  "error": { "code": "INVALID_IMAGE", "message": "The source file is not a valid image" }
}
```

`INTERNAL_TOKEN` é distinto do `API_BEARER_TOKEN` — usado apenas na comunicação loopback entre worker e API.

---

## 6. Modelo de dados

```sql
CREATE TABLE image_jobs (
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

-- status possíveis: queued | processing | completed | failed | cancelled | callback_failed
```

---

## 7. Segurança

### 7.1 Tokens

| Variável | Uso |
|----------|-----|
| `API_BEARER_TOKEN` | CRM → API pública |
| `INTERNAL_TOKEN` | Worker → `/internal/*` (loopback) |
| `IMAGE_WEBHOOK_SECRET` | Assina payload enviado ao CRM |

### 7.2 SSRF (crítico)

Antes de qualquer download (`original_url`, `logo_url`):
1. Resolver DNS do hostname
2. Rejeitar se IP em faixas privadas: `127/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `::1`, `fc00::/7`
3. Rejeitar se domínio fora de `ALLOWED_SOURCE_HOSTS`
4. Sem seguir redirects para fora da allowlist
5. Abort no streaming se exceder `MAX_FILE_SIZE_MB`

### 7.3 Validação de arquivo

Magic bytes aceitos:
- JPEG: `FF D8 FF`
- PNG: `89 50 4E 47 0D 0A 1A 0A`
- WebP: `52 49 46 46 ** ** ** ** 57 45 42 50`

Limites herdados do CRM:
- Tamanho máx: 7 MB
- Dimensão máx: 4096 px
- Otimização acima de: 2048 KB

### 7.4 HMAC no webhook

```
signature = HMAC-SHA256(IMAGE_WEBHOOK_SECRET, raw_body)
header    = X-C2S-Signature: sha256=<hex>
```

Anti-replay: `X-C2S-Timestamp` (epoch) + `X-C2S-Delivery` (ULID único por entrega).

---

## 8. Tratamento de erros e retry

### Erros do worker

| Código | Retry automático (BullMQ, até 3x) | Falha definitiva |
|--------|-----------------------------------|-----------------|
| `DOWNLOAD_TIMEOUT` | ✅ | |
| `UPLOAD_FAILED` | ✅ | |
| `PROCESSING_TIMEOUT` | ✅ | |
| `WATERMARK_FAILED` | ✅ (1x) | ✅ após 2 |
| `INVALID_IMAGE` | | ✅ |
| `UNSUPPORTED_FORMAT` | | ✅ |
| `URL_NOT_ALLOWED` | | ✅ |
| `FILE_TOO_LARGE` | | ✅ |
| `SOURCE_NOT_FOUND` | | ✅ |

### Retry do webhook

Backoff exponencial: 10s → 30s → 2min → 10min → 1h → 6h (6 tentativas).
Após esgotar: `status=callback_failed`, log de alerta. CRM recupera via `GET /api/v1/image-jobs/:id`.

---

## 9. Testes

### Integração (orchestrator-api)

Rodam contra PostgreSQL + Redis reais (Docker Compose de test). Sem mocks de infra.

| Arquivo | Cenários |
|---------|---------|
| `createJob.test.js` | happy path → 201; idempotência → 200 job existente; sem token → 401; payload inválido → 400 |
| `getJob.test.js` | job existente → 200; inexistente → 404 |
| `retryJob.test.js` | job failed → requeue; job não-failed → 409 |
| `cancelJob.test.js` | job queued → cancelled; job completed → 409 |
| `internalStatus.test.js` | processing, completed e failed atualizam banco e disparam webhook |

### Unit

| Arquivo | Cenários |
|---------|---------|
| `hmac.test.js` | geração correta; verificação válida; verificação inválida |
| `ssrf.test.js` | IP privado bloqueado; domínio fora da allowlist bloqueado; domínio permitido aceito |
| `imageProcessor.test.js` | resize + WebP com fixture; watermark composto corretamente; sem watermark quando disabled |
| `mimeValidation.test.js` | JPEG/PNG/WebP aceitos; PDF/GIF/SVG rejeitados |

---

## 10. Observabilidade (MVP)

Logs estruturados JSON via **pino**:

```json
{ "level": "info",  "event": "job_created",    "job_id": "img_job_...", "image_id": "123", "ts": "..." }
{ "level": "info",  "event": "job_completed",   "job_id": "img_job_...", "duration_ms": 3021, "size_bytes": 184231 }
{ "level": "error", "event": "job_failed",      "job_id": "img_job_...", "error_code": "INVALID_IMAGE" }
{ "level": "warn",  "event": "webhook_retry",   "job_id": "img_job_...", "attempt": 2 }
{ "level": "error", "event": "callback_failed", "job_id": "img_job_...", "attempts": 6 }
```

Endpoints operacionais:
```
GET /health  → 200 { status: "ok" }
GET /ready   → 200 { status: "ok", postgres: true, redis: true } | 503
```

---

## 11. Infraestrutura (Docker Compose MVP)

```
Hetzner VPS
  ├── nginx            (TLS, proxy → orchestrator-api:3000)
  ├── orchestrator-api (Express, porta 3000)
  ├── image-worker     (BullMQ consumer, 2 réplicas, WORKER_CONCURRENCY=4)
  ├── redis            (Redis 7 Alpine)
  └── postgres         (PostgreSQL 16 Alpine)
```

Variáveis de ambiente relevantes:
```
API_BEARER_TOKEN, INTERNAL_TOKEN, IMAGE_WEBHOOK_SECRET
DATABASE_URL, REDIS_URL
STORAGE_ACCESS_KEY, STORAGE_SECRET_KEY, STORAGE_BUCKET, STORAGE_REGION
ALLOWED_SOURCE_HOSTS, MAX_FILE_SIZE_MB, MAX_DIMENSION_PX, WORKER_CONCURRENCY
```

---

## 12. Fora do escopo do MVP

- Endpoint batch (`POST /api/v1/image-jobs/batch`)
- Migração de fotos legadas do CRM
- Endpoint `/metrics` Prometheus
- mTLS entre CRM e API
- SVG dinâmico como watermark
- Painel administrativo de jobs
- Escala horizontal em múltiplas VPS
