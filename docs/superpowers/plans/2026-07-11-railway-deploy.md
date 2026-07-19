# Railway Deploy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Substituir o deploy em VPS Hetzner por deploy automático no Railway, mantendo os Dockerfiles existentes e adicionando CI via GitHub Actions.

**Architecture:** O Railway detecta `railway.toml` no repositório e cria três services (`orchestrator-api`, `image-worker`, `migrate`) além de plugins gerenciados de PostgreSQL e Redis. O GitHub Actions roda testes a cada push/PR; o Railway cuida do build, deploy, TLS e roteamento automaticamente a partir do push na `main`. Nginx é eliminado — Railway provê HTTPS no domínio `*.up.railway.app` (ou domínio customizado).

**Tech Stack:** Railway CLI (`railway`), `railway.toml`, GitHub Actions, Docker (Dockerfiles existentes sem modificação).

---

## Mapa de arquivos

| Arquivo | Ação | Responsabilidade |
|---------|------|-----------------|
| `railway.toml` | Criar | Declara os três services, build context, start commands e release command de migration |
| `.github/workflows/ci.yml` | Criar | Roda testes unitários em cada push e PR |
| `.github/workflows/deploy.yml` | Substituir | Remove lógica Hetzner; agora só valida que o Railway está deployando (opcional — Railway deploya por push) |

---

## Task 1: `railway.toml` — configuração dos services

**Files:**
- Create: `railway.toml`

O Railway usa `railway.toml` para saber como buildar e iniciar cada service. A migration roda como `releaseCommand` no service `orchestrator-api` — o Railway garante que ela execute antes de iniciar o container em cada deploy.

- [ ] **Step 1: Criar `railway.toml`**

```toml
[build]
builder = "dockerfile"

[[services]]
name = "orchestrator-api"
source = "orchestrator-api"
dockerfile = "Dockerfile"

[services.deploy]
startCommand = "node src/server.js"
releaseCommand = "node src/db/migrate.js"
healthcheckPath = "/health"
healthcheckTimeout = 30
restartPolicyType = "on_failure"
restartPolicyMaxRetries = 3

[[services]]
name = "image-worker"
source = "image-worker"
dockerfile = "Dockerfile"

[services.deploy]
startCommand = "node src/worker.js"
restartPolicyType = "on_failure"
restartPolicyMaxRetries = 3
```

- [ ] **Step 2: Verificar que o arquivo é TOML válido**

```bash
python3 -c "
import sys
try:
    import tomllib
except ImportError:
    import tomli as tomllib
with open('railway.toml', 'rb') as f:
    data = tomllib.load(f)
print('TOML OK:', list(data.keys()))
"
```

Esperado: `TOML OK: ['build', 'services']`

Se `tomllib`/`tomli` não estiver disponível, validar com:

```bash
node -e "
const fs = require('fs');
const content = fs.readFileSync('railway.toml', 'utf8');
// Verificação básica: arquivo não vazio e contém chaves esperadas
const checks = ['orchestrator-api', 'image-worker', 'releaseCommand', 'healthcheckPath'];
checks.forEach(k => { if (!content.includes(k)) throw new Error('Faltando: ' + k); });
console.log('TOML estrutura OK');
"
```

Esperado: `TOML estrutura OK`

- [ ] **Step 3: Commit**

```bash
git add railway.toml
git commit -m "feat: add railway.toml for Railway deployment configuration"
```

---

## Task 2: GitHub Actions CI

**Files:**
- Create: `.github/workflows/ci.yml`

O CI roda os testes unitários em cada push e PR. Não faz deploy — o Railway cuida disso automaticamente via push na `main`.

- [ ] **Step 1: Criar `.github/workflows/ci.yml`**

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:

jobs:
  test-api:
    name: Unit tests — orchestrator-api
    runs-on: ubuntu-latest

    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'npm'
          cache-dependency-path: orchestrator-api/package-lock.json

      - name: Install dependencies
        working-directory: orchestrator-api
        run: npm ci

      - name: Run unit tests
        working-directory: orchestrator-api
        run: npm run test:unit

  test-worker:
    name: Unit tests — image-worker
    runs-on: ubuntu-latest

    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'npm'
          cache-dependency-path: image-worker/package-lock.json

      - name: Install dependencies
        working-directory: image-worker
        run: npm ci

      - name: Run unit tests
        working-directory: image-worker
        run: npm run test:unit
```

- [ ] **Step 2: Verificar YAML**

```bash
python3 -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml'))" && echo "YAML OK"
```

Esperado: `YAML OK`

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/ci.yml
git commit -m "feat: add CI workflow for unit tests on push and PR"
```

---

## Task 3: Simplificar `deploy.yml` — remover lógica Hetzner

**Files:**
- Modify: `.github/workflows/deploy.yml`

O `deploy.yml` atual faz build de imagens Docker, SSH na VPS e restart de containers. No Railway, tudo isso é feito automaticamente por push na `main`. O workflow pode ser completamente removido ou substituído por um que apenas verifica o status do deploy via Railway CLI (opcional mas útil para falhar o workflow se o deploy falhar).

- [ ] **Step 1: Substituir `.github/workflows/deploy.yml`**

```yaml
name: Deploy

on:
  push:
    branches: [main]

jobs:
  deploy:
    name: Verificar deploy no Railway
    runs-on: ubuntu-latest

    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Instalar Railway CLI
        run: npm install -g @railway/cli

      - name: Aguardar deploy concluir
        env:
          RAILWAY_TOKEN: ${{ secrets.RAILWAY_TOKEN }}
        run: |
          # Railway inicia o deploy automaticamente ao receber o push.
          # Este step aguarda a conclusão e falha o workflow se o deploy falhar.
          railway status --json | python3 -c "
          import sys, json
          data = json.load(sys.stdin)
          status = data.get('status', 'unknown')
          print(f'Deploy status: {status}')
          if status not in ('SUCCESS', 'DEPLOYING'):
              sys.exit(1)
          "
```

- [ ] **Step 2: Verificar YAML**

```bash
python3 -c "import yaml; yaml.safe_load(open('.github/workflows/deploy.yml'))" && echo "YAML OK"
```

Esperado: `YAML OK`

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/deploy.yml
git commit -m "chore: replace Hetzner deploy workflow with Railway status check"
```

---

## Task 4: Configurar o projeto no Railway (manual)

> Esta task é executada manualmente no painel do Railway e via CLI. Não envolve arquivos de código.

- [ ] **Step 1: Instalar Railway CLI localmente**

```bash
npm install -g @railway/cli
railway login
```

Esperado: browser abre para autenticação OAuth, depois `Logged in as <email>`.

- [ ] **Step 2: Criar o projeto no Railway**

```bash
railway init
```

- Escolher: "Empty project"
- Nome sugerido: `c2s-image-orchestrator`

Esperado: projeto criado, arquivo `.railway/` ou variável de ambiente `RAILWAY_PROJECT_ID` definida.

- [ ] **Step 3: Adicionar plugins de PostgreSQL e Redis**

No painel do Railway (`railway.app`):

1. Abrir o projeto criado
2. **+ New** → **Database** → **Add PostgreSQL**
3. **+ New** → **Database** → **Add Redis**

Aguardar provisioning (geralmente < 1 minuto).

- [ ] **Step 4: Copiar as variáveis de conexão**

No painel do Railway, clicar no plugin PostgreSQL → **Variables**. Copiar:
- `DATABASE_URL` (formato `postgresql://...`)

Clicar no plugin Redis → **Variables**. Copiar:
- `REDIS_URL` (formato `redis://...` ou `rediss://...`)

- [ ] **Step 5: Configurar variáveis de ambiente nos services**

Para o service `orchestrator-api`, adicionar via **Variables** no painel:

| Variável | Valor |
|----------|-------|
| `DATABASE_URL` | (referência ao plugin: `${{Postgres.DATABASE_URL}}`) |
| `REDIS_URL` | (referência ao plugin: `${{Redis.REDIS_URL}}`) |
| `API_BEARER_TOKEN` | `openssl rand -hex 32` |
| `INTERNAL_TOKEN` | `openssl rand -hex 32` |
| `IMAGE_WEBHOOK_SECRET` | `openssl rand -hex 32` |
| `ALLOWED_SOURCE_HOSTS` | `s3.amazonaws.com,s3.us-east-1.amazonaws.com` (ou bucket específico) |
| `MAX_FILE_SIZE_MB` | `7` |
| `MAX_DIMENSION_PX` | `4096` |
| `OPTIMIZE_THRESHOLD_KB` | `2048` |

Para o service `image-worker`, adicionar:

| Variável | Valor |
|----------|-------|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `REDIS_URL` | `${{Redis.REDIS_URL}}` |
| `INTERNAL_TOKEN` | (mesmo valor do orchestrator-api) |
| `ORCHESTRATOR_API_URL` | `${{orchestrator-api.RAILWAY_PRIVATE_DOMAIN}}` (Railway injeta automaticamente) |
| `STORAGE_ACCESS_KEY` | AWS Access Key ID |
| `STORAGE_SECRET_KEY` | AWS Secret Access Key |
| `STORAGE_REGION` | `us-east-1` |
| `STORAGE_BUCKET` | nome do bucket S3 |
| `ALLOWED_SOURCE_HOSTS` | mesmo valor do orchestrator-api |
| `MAX_FILE_SIZE_MB` | `7` |
| `WORKER_CONCURRENCY` | `4` |

- [ ] **Step 6: Adicionar `RAILWAY_TOKEN` como secret no GitHub**

No painel Railway: **Account Settings** → **Tokens** → **New Token**.

No repositório GitHub: **Settings** → **Secrets and variables** → **Actions** → **New repository secret**:
- Nome: `RAILWAY_TOKEN`
- Valor: token copiado do Railway

---

## Task 5: Primeiro deploy e validação (manual)

- [ ] **Step 1: Fazer push na `main` para disparar o deploy**

```bash
git push origin main
```

O Railway detecta o push, lê o `railway.toml`, builda as duas imagens e as deploya.

- [ ] **Step 2: Acompanhar o deploy no painel**

Em `railway.app` → projeto → cada service mostrará o log de build e deploy em tempo real. Verificar que `releaseCommand` (`node src/db/migrate.js`) executou sem erro.

Esperado no log:
```
Migration applied: 001_create_image_jobs.sql
```

- [ ] **Step 3: Obter o domínio público do orchestrator-api**

No painel do Railway → service `orchestrator-api` → **Settings** → **Networking** → **Generate Domain**.

O Railway gera um domínio como `orchestrator-api-production.up.railway.app`.

- [ ] **Step 4: Verificar health via HTTPS**

```bash
curl https://<dominio-gerado>.up.railway.app/health
curl https://<dominio-gerado>.up.railway.app/ready
```

Esperado:
```json
{"status":"ok"}
{"status":"ok","postgres":true}
```

- [ ] **Step 5: Criar job de teste**

```bash
curl -s -X POST https://<dominio-gerado>.up.railway.app/api/v1/image-jobs \
  -H "Authorization: Bearer <API_BEARER_TOKEN>" \
  -H "Idempotency-Key: railway-smoke-1" \
  -H "Content-Type: application/json" \
  -d '{
    "source": {
      "system": "c2s-crm", "image_id": "1",
      "entity_type": "property", "entity_id": "1",
      "original_url": "<PRESIGNED_URL_S3>"
    },
    "output": { "path": "images/processed/railway-test/photo.webp", "format": "webp", "quality": 82, "max_width": 800 },
    "watermark": { "enabled": false },
    "callback": { "url": "https://webhook.site/<SEU_ID>" }
  }'
```

Esperado: `{"job_id":"...","status":"queued",...}`

---

## Dependências entre tasks

```
Task 1 (railway.toml)
Task 2 (ci.yml)              ← independente
Task 3 (deploy.yml)          ← independente
  └── Task 4 (config Railway — manual)
        └── Task 5 (deploy + validação — manual)
```

Tasks 1, 2 e 3 são independentes entre si e podem ser executadas em qualquer ordem.
Tasks 4 e 5 são manuais e dependem das anteriores estarem commitadas e pushed.
