# Contrato da API — C2S Image Orchestrator

**Status**: Draft inicial
**Versão da API**: `v1`
**Base URL**: `https://images.c2s.example.com/api/v1`
**Última atualização**: 2026-06-18
**Relacionado**: `architecture.md`, `webhook-contract.md`, `security.md`

---

## 1. Convenções gerais

- Protocolo: HTTPS obrigatório (TLS).
- Formato: `application/json` (request e response).
- Datas: ISO 8601 UTC (`2026-06-18T10:00:00Z`).
- IDs de job: prefixo `img_job_` + ULID.
- Versionamento: prefixo de path `/api/v1`.

### 1.1 Autenticação

Todas as requisições exigem Bearer Token (alternativa: mTLS — ver `security.md`).

```http
Authorization: Bearer <token>
```

Sem token / token inválido → `401 Unauthorized`.
Token sem permissão para o recurso → `403 Forbidden`.

### 1.2 Idempotência

Criação de job exige header `Idempotency-Key`. Mesma chave com job ativo/concluído retorna o job existente, sem reprocessar.

```http
Idempotency-Key: crm:{image_id}:watermark:{template_version}:output:{format}
```

### 1.3 Erros (formato padrão)

```json
{
  "error": {
    "code": "INVALID_PAYLOAD",
    "message": "Field 'source.original_url' is required",
    "details": []
  }
}
```

Status codes:

| Code | Significado |
|------|-------------|
| 200 | OK (consulta) |
| 201 | Job criado |
| 200 + job existente | Idempotência (job já existia) |
| 400 | Payload inválido |
| 401 | Não autenticado |
| 403 | Sem permissão |
| 404 | Job não encontrado |
| 409 | Conflito (ex.: retry de job não-falho) |
| 422 | Validação semântica (URL não permitida, formato não suportado) |
| 429 | Rate limit |
| 500 | Erro interno |
| 503 | Indisponível (fila/storage fora) |

---

## 2. Endpoints

### 2.1 Criar job de processamento

```http
POST /api/v1/image-jobs
Authorization: Bearer <token>
Idempotency-Key: crm:123:watermark:default-v1:output:webp
Content-Type: application/json
```

**Request body**

```json
{
  "source": {
    "system": "c2s-crm",
    "image_id": "123",
    "entity_type": "property",
    "entity_id": "456",
    "original_url": "https://s3.example.com/images/originals/property-456/photo-123.jpg?X-Amz-..."
  },
  "output": {
    "path": "images/processed/property-456/photo-123.webp",
    "format": "webp",
    "quality": 82,
    "max_width": 1600,
    "without_enlargement": true
  },
  "watermark": {
    "enabled": true,
    "template": "default-v1",
    "logo_url": "https://s3.example.com/images/watermarks/company-456/logo.png?X-Amz-...",
    "position": "bottom_right",
    "opacity": 0.5
  },
  "callback": {
    "url": "https://crm.c2s.example.com/webhooks/image-processing"
  }
}
```

**Campos**

| Campo | Tipo | Obrig. | Notas |
|-------|------|--------|-------|
| `source.system` | string | sim | sempre `c2s-crm` |
| `source.image_id` | string | sim | id da foto no CRM (`PropertyPhoto`) |
| `source.entity_type` | string | sim | `property` \| `building` |
| `source.entity_id` | string | sim | id da entidade dona |
| `source.original_url` | string (URL) | sim | Presigned URL S3; validada contra allowlist |
| `output.path` | string | sim | chave de destino no storage |
| `output.format` | enum | sim | `webp` \| `jpeg` \| `png` |
| `output.quality` | int (1-100) | não | default 82 |
| `output.max_width` | int | não | resize com `without_enlargement` |
| `output.without_enlargement` | bool | não | default true |
| `watermark.enabled` | bool | não | default false (espelha config por empresa) |
| `watermark.logo_url` | string (URL) | cond. | obrigatório se `enabled=true`; logo PNG |
| `watermark.position` | enum | não | 9 posições; default `center` |
| `watermark.opacity` | decimal (0-1) | não | default 0.5 |
| `callback.url` | string (URL) | sim | endpoint webhook do CRM |

> Posições aceitas: `top_left`, `top_center`, `top_right`, `middle_left`, `center`, `middle_right`, `bottom_left`, `bottom_center`, `bottom_right` (alinhado ao enum do CRM).

**Response 201**

```json
{
  "job_id": "img_job_01HX000000000000000000",
  "status": "queued",
  "message": "Image processing job queued successfully"
}
```

**Response 200 (idempotência — job já existia)**

```json
{
  "job_id": "img_job_01HX000000000000000000",
  "status": "processing",
  "message": "Existing job returned (idempotent request)"
}
```

---

### 2.2 Criar jobs em lote (batch)

Usado para migrações e reprocessamento em massa (o CRM já opera batch de fotos).

```http
POST /api/v1/image-jobs/batch
Authorization: Bearer <token>
Idempotency-Key: crm:batch:migration-789
Content-Type: application/json
```

**Request body**

```json
{
  "callback": {
    "url": "https://crm.c2s.example.com/webhooks/image-processing"
  },
  "jobs": [
    {
      "source": { "system": "c2s-crm", "image_id": "123", "entity_type": "property", "entity_id": "456", "original_url": "https://s3.../photo-123.jpg?X-Amz-..." },
      "output": { "path": "images/processed/property-456/photo-123.webp", "format": "webp", "quality": 82, "max_width": 1600 },
      "watermark": { "enabled": true, "logo_url": "https://s3.../logo.png?X-Amz-...", "position": "bottom_right", "opacity": 0.5 }
    }
  ]
}
```

**Response 201**

```json
{
  "batch_id": "img_batch_01HX000000000000000000",
  "accepted": 1,
  "rejected": 0,
  "jobs": [
    { "image_id": "123", "job_id": "img_job_01HX000000000000000000", "status": "queued" }
  ]
}
```

Limite recomendado: 500 jobs por requisição (espelha batch atual do `WatermarkManager`).

---

### 2.3 Consultar job

```http
GET /api/v1/image-jobs/{job_id}
Authorization: Bearer <token>
```

**Response 200**

```json
{
  "job_id": "img_job_01HX000000000000000000",
  "status": "completed",
  "source_image_id": "123",
  "processed_url": "https://cdn.example.com/images/processed/property-456/photo-123.webp",
  "metadata": {
    "width": 1600,
    "height": 900,
    "format": "webp",
    "size_bytes": 184231,
    "quality": 82,
    "watermark_template": "default-v1"
  },
  "attempts": 1,
  "created_at": "2026-06-18T10:00:00Z",
  "started_at": "2026-06-18T10:00:02Z",
  "completed_at": "2026-06-18T10:00:05Z",
  "error": null
}
```

Job inexistente → `404`. Serve à rotina de **reconciliação** do CRM (caso o webhook falhe).

---

### 2.4 Retry de job

Reprocessa um job em estado `failed`. Job em outro estado → `409`.

```http
POST /api/v1/image-jobs/{job_id}/retry
Authorization: Bearer <token>
```

**Response 200**

```json
{
  "job_id": "img_job_01HX000000000000000000",
  "status": "queued",
  "message": "Image processing job requeued successfully"
}
```

---

### 2.5 Cancelar job

Cancela job ainda não concluído (`created`/`queued`/`processing`).

```http
POST /api/v1/image-jobs/{job_id}/cancel
Authorization: Bearer <token>
```

**Response 200**

```json
{
  "job_id": "img_job_01HX000000000000000000",
  "status": "cancelled",
  "message": "Image processing job cancelled"
}
```

---

## 3. Observabilidade (operacional, sem auth de negócio)

```http
GET /health     → 200 liveness
GET /ready      → 200 readiness (fila + storage + db ok)
GET /metrics    → métricas Prometheus
```

---

## 4. Erros de processamento (códigos)

Retornados em `error.code` na consulta e no webhook de falha.

```text
SOURCE_NOT_FOUND        original_url inacessível
INVALID_IMAGE           arquivo não é imagem válida
UNSUPPORTED_FORMAT      formato de origem/destino não suportado
DOWNLOAD_TIMEOUT        timeout ao baixar original
UPLOAD_FAILED           falha ao salvar no storage
WATERMARK_FAILED        falha ao compor marca d'água
PROCESSING_TIMEOUT      timeout do processamento
CALLBACK_FAILED         falha ao chamar webhook do CRM
URL_NOT_ALLOWED         original_url fora da allowlist (SSRF)
FILE_TOO_LARGE          excede limite de tamanho/resolução
```

Estratégia: retry automático para erros temporários (`DOWNLOAD_TIMEOUT`, `UPLOAD_FAILED`, `PROCESSING_TIMEOUT`, `CALLBACK_FAILED`); falha definitiva para inválidos (`INVALID_IMAGE`, `UNSUPPORTED_FORMAT`, `URL_NOT_ALLOWED`); dead-letter queue para jobs problemáticos.

---

## 5. Limites e validação (baseline herdado do CRM)

| Item | Valor |
|------|-------|
| Tamanho máx de upload | ~7 MB |
| Otimização acima de | 2048 KB |
| Dimensão máx | 4096 px |
| Formatos de saída | webp, jpeg, png |
| Batch por requisição | ≤ 500 jobs |
| Allowlist de origem | apenas domínios/bucket S3 do CRM |

> Detalhes de assinatura HMAC, retries e idempotência no recebimento estão em `webhook-contract.md`.
