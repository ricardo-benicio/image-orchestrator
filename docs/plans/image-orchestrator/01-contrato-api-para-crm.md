# Contrato da API para o CRM

**Base URL local de referencia**: `https://image-orchestrator.up.railway.app`
**Versao**: `v1`

## Endpoints publicos

| Metodo | Path | Uso |
|--------|------|-----|
| `POST` | `/api/v1/image-jobs` | cria job de processamento |
| `GET` | `/api/v1/image-jobs/:id` | consulta estado e resultado |
| `POST` | `/api/v1/image-jobs/:id/retry` | reprocessa job em `failed` |
| `POST` | `/api/v1/image-jobs/:id/cancel` | cancela job ainda nao final |
| `GET` | `/health` | liveness |
| `GET` | `/ready` | readiness de Postgres, Redis e config |

## Headers obrigatorios

```http
Authorization: Bearer <API_BEARER_TOKEN>
Content-Type: application/json
Idempotency-Key: crm:{image_id}:watermark:{template_version}:output:{format}
```

`Idempotency-Key` e obrigatorio apenas em `POST /api/v1/image-jobs`.

## Payload de criacao

```json
{
  "source": {
    "system": "c2s-crm",
    "image_id": "123",
    "entity_type": "property",
    "entity_id": "456",
    "original_url": "https://s3..."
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
    "logo_url": "https://s3...",
    "position": "bottom_right",
    "opacity": 0.5
  },
  "callback": {
    "url": "https://crm.example.com/webhooks/image-processing"
  }
}
```

## Validacoes

| Campo | Regra |
|-------|-------|
| `source.system` | `c2s-crm` |
| `source.entity_type` | `property` ou `building` |
| `source.original_url` | URL HTTP/HTTPS valida |
| `output.format` | `webp`, `jpeg` ou `png` |
| `output.quality` | inteiro entre 1 e 100 |
| `output.max_width` | inteiro positivo ate `MAX_DIMENSION_PX` |
| `output.without_enlargement` | boolean quando informado |
| `watermark.enabled` | boolean quando informado |
| `watermark.logo_url` | obrigatorio se `watermark.enabled=true` |
| `watermark.position` | uma das 9 posicoes aceitas |
| `watermark.opacity` | numero entre 0 e 1 |
| `callback.url` | URL HTTP/HTTPS valida |

Campos obrigatorios ausentes retornam `400`. Campos presentes invalidos retornam `422`.

## Respostas

Criado:

```json
{
  "job_id": "550e8400-e29b-41d4-a716-446655440000",
  "status": "queued",
  "message": "Image processing job queued successfully"
}
```

Idempotencia:

```json
{
  "job_id": "550e8400-e29b-41d4-a716-446655440000",
  "status": "processing",
  "message": "Existing job returned (idempotent request)"
}
```

Consulta concluida:

```json
{
  "job_id": "550e8400-e29b-41d4-a716-446655440000",
  "status": "completed",
  "source_image_id": "123",
  "processed_url": "https://cdn.example.com/images/processed/property-456/photo-123.webp",
  "metadata": {
    "original_width": 2400,
    "original_height": 1600,
    "original_format": "jpeg",
    "original_size_bytes": 734221,
    "processed_width": 1600,
    "processed_height": 1067,
    "processed_format": "webp",
    "processed_size_bytes": 184231,
    "compression_ratio": 0.2509,
    "quality": 82,
    "watermark_applied": true,
    "watermark_position": "bottom_right",
    "output_path": "images/processed/property-456/photo-123.webp",
    "processing_duration_ms": 3021
  },
  "attempts": 1,
  "callback_attempts": 1,
  "callback_last_status": 200,
  "callback_last_error": null,
  "error": null
}
```

## Status possiveis

```text
queued
processing
completed
failed
cancelled
callback_failed
```

Transicoes protegidas:

```text
queued -> processing
queued -> cancelled
processing -> completed
processing -> failed
processing -> cancelled
failed -> queued
```

## Webhook

A API chama o CRM em `callback.url` com:

```http
X-C2S-Signature: sha256=<hmac>
X-C2S-Event: image.processing.completed
X-C2S-Delivery: <ulid>
X-C2S-Timestamp: <epoch>
```

O HMAC e calculado sobre o corpo bruto JSON usando `IMAGE_WEBHOOK_SECRET`.

## Variaveis necessarias

No CRM:

```text
IMAGE_ORCHESTRATOR_BASE_URL
IMAGE_ORCHESTRATOR_API_TOKEN
IMAGE_WEBHOOK_SECRET
```

No `image-orchestrator`, ver `docs/deployment.md`.
