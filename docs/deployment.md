# Deploy — C2S Image Orchestrator

**Status**: Draft atualizado
**Alvo**: Railway
**Última atualização**: 2026-07-18
**Relacionado**: `architecture.md`, `security.md`

---

## 1. Topologia de produção

O projeto roda no Railway com serviços separados para API e worker:

```text
Railway project
  ├── orchestrator-api  (API HTTP pública)
  ├── image-worker      (worker BullMQ sem endpoint público)
  ├── PostgreSQL        (estado dos jobs)
  └── Redis             (fila / BullMQ)
```

O Railway fornece build, deploy, HTTPS e rede privada entre serviços. O domínio público deve existir apenas para `orchestrator-api`; o `image-worker` se comunica com a API pela rede privada.

---

## 2. Serviços

### `orchestrator-api`

Diretório: `orchestrator-api`

Configuração: `orchestrator-api/railway.toml`

```toml
[build]
builder = "dockerfile"
dockerfilePath = "Dockerfile"

[deploy]
startCommand = "node src/server.js"
preDeployCommand = ["node src/db/migrate.js"]
healthcheckPath = "/health"
healthcheckTimeout = 30
restartPolicyType = "on_failure"
restartPolicyMaxRetries = 3
```

### `image-worker`

Diretório: `image-worker`

Configuração: `image-worker/railway.toml`

```toml
[build]
builder = "dockerfile"
dockerfilePath = "Dockerfile"

[deploy]
startCommand = "node src/worker.js"
restartPolicyType = "on_failure"
restartPolicyMaxRetries = 3
```

---

## 3. Variáveis de ambiente

### `orchestrator-api`

| Variável | Uso |
|----------|-----|
| `DATABASE_URL` | Conexão com PostgreSQL gerenciado |
| `REDIS_URL` | Conexão com Redis gerenciado |
| `API_BEARER_TOKEN` | Autenticação do CRM na API pública |
| `INTERNAL_TOKEN` | Autenticação do worker na API interna |
| `IMAGE_WEBHOOK_SECRET` | Assinatura HMAC dos webhooks enviados ao CRM |
| `ALLOWED_SOURCE_HOSTS` | Allowlist de hosts aceitos em URLs de origem |
| `MAX_FILE_SIZE_MB` | Limite de download/processamento |
| `MAX_DIMENSION_PX` | Limite de dimensão esperado |
| `OPTIMIZE_THRESHOLD_KB` | Parâmetro de otimização herdado do CRM |

### `image-worker`

| Variável | Uso |
|----------|-----|
| `REDIS_URL` | Conexão com Redis gerenciado |
| `INTERNAL_TOKEN` | Mesmo valor configurado na API |
| `ORCHESTRATOR_API_URL` | URL interna da API |
| `STORAGE_ACCESS_KEY` | Credencial S3 de acesso mínimo |
| `STORAGE_SECRET_KEY` | Credencial S3 de acesso mínimo |
| `STORAGE_REGION` | Região do bucket |
| `STORAGE_BUCKET` | Bucket de destino |
| `STORAGE_ENDPOINT` | Endpoint S3 customizado opcional |
| `STORAGE_FORCE_PATH_STYLE` | `true` para endpoints compatíveis com S3 path-style |
| `STORAGE_PUBLIC_BASE_URL` | Base pública opcional para montar `processed_url` |
| `CDN_BASE_URL` | Base CDN opcional; tem precedência sobre `STORAGE_PUBLIC_BASE_URL` |
| `ALLOWED_SOURCE_HOSTS` | Mesma allowlist da API/worker |
| `ALLOWED_INTERNAL_HOSTS` | Apenas para ambientes internos controlados |
| `MAX_FILE_SIZE_MB` | Limite de download/processamento |
| `WORKER_CONCURRENCY` | Concorrência local do worker |

Para rede privada Railway, configurar:

```text
ORCHESTRATOR_API_URL=http://${{orchestrator-api.RAILWAY_PRIVATE_DOMAIN}}:${{orchestrator-api.PORT}}
```

Em Docker Compose local, usar:

```text
ORCHESTRATOR_API_URL=http://orchestrator-api:3000
```

---

## 4. Deploy

O Railway deploya automaticamente a partir do repositório conectado. O fluxo esperado é:

1. Push na branch configurada para produção.
2. Railway builda `orchestrator-api` e `image-worker` pelos respectivos Dockerfiles.
3. `orchestrator-api` executa `node src/db/migrate.js` no `preDeployCommand`.
4. Railway sobe a API e valida `/health`.
5. Worker inicia `node src/worker.js` e passa a consumir a fila.

O workflow `.github/workflows/deploy.yml` apenas consulta status do Railway; o deploy real é gerenciado pela plataforma.

---

## 5. Validação

Health público da API:

```bash
curl https://<dominio-do-orchestrator-api>/health
curl https://<dominio-do-orchestrator-api>/ready
```

Esperado:

```json
{"status":"ok"}
```

```json
{"status":"ok","postgres":true,"redis":true,"config":true}
```

Smoke de criação de job:

```bash
curl -s -X POST https://<dominio-do-orchestrator-api>/api/v1/image-jobs \
  -H "Authorization: Bearer <API_BEARER_TOKEN>" \
  -H "Idempotency-Key: railway-smoke-1" \
  -H "Content-Type: application/json" \
  -d '{
    "source": {
      "system": "c2s-crm",
      "image_id": "1",
      "entity_type": "property",
      "entity_id": "1",
      "original_url": "<PRESIGNED_URL_S3>"
    },
    "output": {
      "path": "images/processed/railway-test/photo.webp",
      "format": "webp",
      "quality": 82,
      "max_width": 800
    },
    "watermark": { "enabled": false },
    "callback": { "url": "https://webhook.site/<ID>" }
  }'
```

Esperado: `201` com `job_id`, `status: "queued"` e processamento posterior pelo worker.

---

## 6. Observabilidade

Usar os logs estruturados do Railway para acompanhar:

- criação de job;
- jobs concluídos/falhos;
- tamanho e tempo de processamento;
- retries de webhook;
- `callback_failed`;
- recusas por SSRF;
- falhas de storage.

Métricas externas ainda são pendentes. Antes de alto volume, definir alerta para erro de deploy, consumo de CPU/RAM, falhas por tipo e jobs presos em `queued`/`processing`.

---

## 7. Escala

O worker é o gargalo de CPU/RAM. Escalar aumentando instâncias do serviço `image-worker` e calibrando `WORKER_CONCURRENCY`.

Começar conservador com `WORKER_CONCURRENCY=4` e ajustar com base em:

- tempo médio por imagem;
- memória por job;
- CPU saturada;
- taxa de erro por timeout;
- pressão no Redis e no S3.
