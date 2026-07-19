# CRM Integration Contract

Este documento contem somente o contrato que o CRM precisa consumir.

## Base URL

Produção Railway:

```text
https://image-orchestrator.up.railway.app
```

## Autenticacao

Todas as chamadas publicas do CRM para a API usam:

```http
Authorization: Bearer <IMAGE_ORCHESTRATOR_API_TOKEN>
```

Token ausente, malformado ou invalido retorna:

```json
{"error":{"code":"UNAUTHORIZED","message":"Unauthorized"}}
```

## Criar job

```http
POST /api/v1/image-jobs
Authorization: Bearer <token>
Idempotency-Key: crm:{image_id}:watermark:{template}:output:{format}
Content-Type: application/json
```

Payload:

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

Resposta `201`:

```json
{"job_id":"uuid","status":"queued","message":"Image processing job queued successfully"}
```

Resposta idempotente `200`:

```json
{"job_id":"uuid","status":"queued|processing|completed|failed|cancelled|callback_failed","message":"Existing job returned (idempotent request)"}
```

## Consultar job

```http
GET /api/v1/image-jobs/:id
Authorization: Bearer <token>
```

Retorna status, `processed_url`, metadata, erro e diagnostico de callback.

## Retry

```http
POST /api/v1/image-jobs/:id/retry
Authorization: Bearer <token>
```

Permitido somente quando `status=failed`. Outros estados retornam `409`.

## Cancel

```http
POST /api/v1/image-jobs/:id/cancel
Authorization: Bearer <token>
```

Permitido para jobs nao finais. `completed`, `failed`, `cancelled` e `callback_failed` retornam `409`.

## Webhook recebido pelo CRM

Sucesso:

```json
{
  "event": "image.processing.completed",
  "job_id": "uuid",
  "source_image_id": "123",
  "entity_type": "property",
  "entity_id": "456",
  "status": "completed",
  "processed_url": "https://cdn.../photo.webp",
  "metadata": {},
  "processed_at": "2026-07-18T10:00:05Z"
}
```

Falha:

```json
{
  "event": "image.processing.failed",
  "job_id": "uuid",
  "source_image_id": "123",
  "entity_type": "property",
  "entity_id": "456",
  "status": "failed",
  "error": {
    "code": "INVALID_IMAGE",
    "message": "The source file is not a valid image"
  },
  "attempts": 3,
  "processed_at": "2026-07-18T10:00:05Z"
}
```

Headers:

```http
X-C2S-Signature: sha256=<hmac>
X-C2S-Event: image.processing.completed
X-C2S-Delivery: <ulid>
X-C2S-Timestamp: <epoch>
```

O CRM deve validar HMAC sobre o raw body, rejeitar timestamp antigo e deduplicar `X-C2S-Delivery`.

## Metadata

Campos esperados quando o worker conclui:

```text
original_width
original_height
original_format
original_size_bytes
processed_width
processed_height
processed_format
processed_size_bytes
compression_ratio
quality
watermark_applied
watermark_position
output_path
processing_duration_ms
```

## Erros de processamento

```text
SOURCE_NOT_FOUND
INVALID_IMAGE
UNSUPPORTED_FORMAT
DOWNLOAD_TIMEOUT
UPLOAD_FAILED
WATERMARK_FAILED
PROCESSING_TIMEOUT
URL_NOT_ALLOWED
FILE_TOO_LARGE
PROCESSING_ERROR
CALLBACK_FAILED
```

## Exemplo de fluxo no CRM

1. Salvar original no storage do CRM.
2. Gerar presigned URL curta.
3. Criar job no orchestrator com idempotency key deterministica.
4. Salvar `external_job_id` e status local.
5. Receber webhook e validar HMAC.
6. Atualizar status local e `processed_url`.
7. Reconciliar jobs presos consultando `GET /api/v1/image-jobs/:id`.
