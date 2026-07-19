# Contrato de Webhook — C2S Image Orchestrator

**Status**: Draft inicial
**Direção**: API Orquestradora (Railway) → CRM (Rails)
**Última atualização**: 2026-07-18
**Relacionado**: `api-contract.md`, `security.md`, `architecture.md`

---

## 1. Visão geral

Ao concluir (sucesso ou falha) o processamento, a **API Orquestradora** chama o endpoint de webhook do CRM. O worker nunca chama o CRM diretamente — centraliza segurança, retry e logs na API.

> O CRM **ainda não possui** esse endpoint. Precisa ser criado (rota + controller + validação HMAC + persistência em `image_processing_jobs`).

```http
POST /webhooks/image-processing
Content-Type: application/json
X-C2S-Signature: sha256=<hmac>
X-C2S-Event: image.processing.completed
X-C2S-Delivery: 01HX...        # id único da entrega (idempotência)
X-C2S-Timestamp: 1750240805    # epoch, anti-replay
```

---

## 2. Eventos

| Evento | Quando |
|--------|--------|
| `image.processing.completed` | processamento concluído com sucesso |
| `image.processing.failed` | falha definitiva (após esgotar retries) |

---

## 3. Payloads

### 3.1 Sucesso

```json
{
  "event": "image.processing.completed",
  "job_id": "550e8400-e29b-41d4-a716-446655440000",
  "source_image_id": "123",
  "entity_type": "property",
  "entity_id": "456",
  "status": "completed",
  "processed_url": "https://cdn.example.com/images/processed/property-456/photo-123.webp",
  "metadata": {
    "width": 1600,
    "height": 900,
    "format": "webp",
    "size_bytes": 184231,
    "quality": 82,
    "watermark_template": "default-v1"
  },
  "processed_at": "2026-06-18T10:00:05Z"
}
```

### 3.2 Falha

```json
{
  "event": "image.processing.failed",
  "job_id": "550e8400-e29b-41d4-a716-446655440000",
  "source_image_id": "123",
  "entity_type": "property",
  "entity_id": "456",
  "status": "failed",
  "error": {
    "code": "INVALID_IMAGE",
    "message": "The source file is not a valid image"
  },
  "attempts": 3,
  "processed_at": "2026-06-18T10:00:05Z"
}
```

---

## 4. Assinatura HMAC

Assinatura sobre o **corpo bruto** (raw body, bytes exatos antes de qualquer parse).

```text
signature = HMAC-SHA256(secret = WEBHOOK_SECRET, message = raw_body)
header    = X-C2S-Signature: sha256=<hex(signature)>
```

**Validação no CRM (obrigatória)**:

1. Ler `raw_body` antes de parsear JSON.
2. Recalcular HMAC com `WEBHOOK_SECRET`.
3. Comparar com `X-C2S-Signature` usando comparação **constant-time** (`Rack::Utils.secure_compare` / `ActiveSupport::SecurityUtils.secure_compare`).
4. Assinatura inválida → `401`, sem processar.

Exemplo de verificação (Rails):

```ruby
expected = "sha256=" + OpenSSL::HMAC.hexdigest("SHA256", ENV["IMAGE_WEBHOOK_SECRET"], request.raw_post)
head :unauthorized unless ActiveSupport::SecurityUtils.secure_compare(expected, request.headers["X-C2S-Signature"].to_s)
```

### 4.1 Anti-replay

- Rejeitar se `X-C2S-Timestamp` divergir > 300s do horário atual.
- Guardar `X-C2S-Delivery` processados (Redis, TTL curto) — descartar duplicados.

---

## 5. Idempotência no recebimento

O mesmo evento pode chegar mais de uma vez (retry da API). O CRM deve ser idempotente:

- Chave de deduplicação: `X-C2S-Delivery` **ou** (`job_id` + `event`).
- Se o job já está em estado final (`completed`/`failed`) com mesmo resultado → responder `200` e não reprocessar.
- Atualização de status deve ser segura para reentrância (ex.: `update` condicional por estado).

---

## 6. Retry (lado da API Orquestradora)

A API reenvia o webhook em caso de resposta não-2xx ou timeout do CRM.

| Parâmetro | Valor sugerido |
|-----------|----------------|
| Tentativas | até 6 |
| Backoff | exponencial: 10s, 30s, 2min, 10min, 1h, 6h |
| Timeout por entrega | 10s |
| Sucesso | qualquer `2xx` |
| Falha final | move job para estado `callback_failed` + alerta |

Após esgotar retries: marcar `CALLBACK_FAILED`. O CRM recupera via **reconciliação** (`GET /api/v1/image-jobs/{job_id}`).

A API persiste dados mínimos de diagnóstico:

| Campo | Uso |
|-------|-----|
| `callback_attempts` | quantidade de tentativas executadas |
| `callback_last_status` | último HTTP status recebido do CRM, quando houver |
| `callback_last_error` | última falha de rede/timeout ou status não-2xx |

Retry persistente em fila própria ainda é evolução futura. No MVP atual, a API registra o resultado final e marca `callback_failed` quando as tentativas se esgotam.

---

## 7. Resposta esperada do CRM

| Resultado | Status HTTP |
|-----------|-------------|
| Recebido e processado | `200` / `204` |
| Assinatura inválida | `401` |
| Payload inválido | `400` |
| Erro interno (provoca retry) | `500` |

Responder rápido (< 2s). Processamento pesado deve ser enfileirado (Sidekiq), não feito no request do webhook.

---

## 8. Reconciliação (fallback)

Se webhooks falharem em massa, o CRM roda job periódico:

```text
Para cada image_processing_job com status pending/processing há > N minutos:
  GET /api/v1/image-jobs/{external_job_id}
  atualizar status local conforme resposta
```

Evita imagens "presas" em "Processando" indefinidamente.
