# Deploy — C2S Image Orchestrator

**Status**: Draft inicial
**Alvo**: Hetzner VPS (MVP via Docker Compose)
**Última atualização**: 2026-06-18
**Relacionado**: `architecture.md`, `security.md`

---

## 1. Topologia MVP

Uma VPS Hetzner rodando todos os serviços via Docker Compose:

```text
Hetzner VPS
  ├── nginx            (TLS, proxy reverso)
  ├── orchestrator-api (API de jobs)
  ├── image-worker     (Node.js + Sharp)  ← escalável horizontalmente
  ├── redis            (fila / BullMQ)
  └── postgres         (estado dos jobs)
```

Evolução: separar worker em VPS dedicada e escalar por réplicas conforme volume.

---

## 2. Pré-requisitos

- VPS Hetzner (Ubuntu LTS), Docker + Docker Compose instalados.
- Domínio apontando para a VPS (ex.: `images.c2s.example.com`).
- Certificado TLS (Let's Encrypt / certbot).
- Bucket S3 acessível (mesmo do CRM) com credenciais de acesso mínimo.

---

## 3. Variáveis de ambiente

`.env` (fora do versionamento; manter `.env.example` sem valores):

```bash
# API
API_BEARER_TOKEN=
IMAGE_WEBHOOK_SECRET=

# Banco
DATABASE_URL=postgres://user:pass@postgres:5432/orchestrator

# Fila
REDIS_URL=redis://redis:6379/0

# Storage (acesso mínimo: read originals / write processed)
STORAGE_ACCESS_KEY=
STORAGE_SECRET_KEY=
STORAGE_REGION=
STORAGE_BUCKET=

# Limites
MAX_FILE_SIZE_MB=7
MAX_DIMENSION_PX=4096
OPTIMIZE_THRESHOLD_KB=2048
WORKER_CONCURRENCY=4

# SSRF allowlist (domínios permitidos para original_url)
ALLOWED_SOURCE_HOSTS=s3.example.com,cdn.example.com
```

---

## 4. docker-compose.yml (base)

```yaml
services:
  nginx:
    image: nginx:alpine
    ports: ["80:80", "443:443"]
    volumes:
      - ./infra/nginx:/etc/nginx/conf.d
      - ./infra/certs:/etc/nginx/certs
    depends_on: [orchestrator-api]

  orchestrator-api:
    build: ./orchestrator-api
    environment:
      - DATABASE_URL=${DATABASE_URL}
      - REDIS_URL=${REDIS_URL}
      - API_BEARER_TOKEN=${API_BEARER_TOKEN}
      - IMAGE_WEBHOOK_SECRET=${IMAGE_WEBHOOK_SECRET}
    depends_on: [postgres, redis]

  image-worker:
    build: ./image-worker
    environment:
      - REDIS_URL=${REDIS_URL}
      - STORAGE_ACCESS_KEY=${STORAGE_ACCESS_KEY}
      - STORAGE_SECRET_KEY=${STORAGE_SECRET_KEY}
      - STORAGE_BUCKET=${STORAGE_BUCKET}
      - WORKER_CONCURRENCY=${WORKER_CONCURRENCY}
      - ALLOWED_SOURCE_HOSTS=${ALLOWED_SOURCE_HOSTS}
    deploy:
      replicas: 2
    depends_on: [redis]

  redis:
    image: redis:7-alpine
    volumes: ["redis-data:/data"]

  postgres:
    image: postgres:16-alpine
    environment:
      - POSTGRES_DB=orchestrator
      - POSTGRES_USER=${POSTGRES_USER}
      - POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
    volumes: ["pg-data:/var/lib/postgresql/data"]

volumes:
  redis-data:
  pg-data:
```

---

## 5. Nginx + TLS

- Terminação TLS no Nginx (certbot/Let's Encrypt, renovação automática).
- Proxy para `orchestrator-api`.
- Forçar HTTPS (redirect 80→443).
- Limite de body size compatível com `MAX_FILE_SIZE_MB`.
- Rate limit básico por IP.

```nginx
server {
  listen 443 ssl;
  server_name images.c2s.example.com;
  ssl_certificate     /etc/nginx/certs/fullchain.pem;
  ssl_certificate_key /etc/nginx/certs/privkey.pem;
  client_max_body_size 8m;
  location / {
    proxy_pass http://orchestrator-api:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
  }
}
```

---

## 6. Subida

```bash
cp .env.example .env      # preencher valores
docker compose pull
docker compose build
docker compose up -d
docker compose ps
```

Migrations do banco (estado dos jobs) rodam no boot da API ou via comando dedicado.

---

## 7. Health check

| Endpoint | Uso |
|----------|-----|
| `GET /health` | liveness (processo vivo) |
| `GET /ready` | readiness (redis + postgres + storage ok) |
| `GET /metrics` | métricas Prometheus |

Configurar healthcheck no Compose e monitor externo (uptime).

---

## 8. Observabilidade

Reportar: tempo médio por imagem/job, tamanho da fila, jobs por status, CPU/RAM/disco, falhas por tipo, retries, callbacks com falha, throughput/min.

Logs estruturados (JSON), ex.:

```json
{ "event": "image_job_completed", "job_id": "img_job_01HX...", "image_id": "123", "duration_ms": 3021, "output_size_bytes": 184231, "status": "completed" }
```

---

## 9. Backup

- **PostgreSQL**: dump diário (`pg_dump`) + retenção; estado de jobs é recuperável, mas histórico/auditoria importa.
- **Redis**: fila é transitória; persistência (AOF) opcional para não perder jobs enfileirados em restart.
- **Storage**: original e processado no S3 (durabilidade do provider); sem backup adicional necessário no MVP.

---

## 10. Escala e recursos

- Worker é o gargalo de CPU/RAM (Sharp/libvips). Escalar por `replicas` e `WORKER_CONCURRENCY`.
- Limitar concorrência para não exaurir a VPS em picos (migrações).
- Monitorar CPU/RAM; mover worker para VPS dedicada quando volume crescer.
- API e Postgres leves; escalam depois.
