# CI/CD e Provisionamento Hetzner — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Criar dois workflows GitHub Actions (`provision.yml` e `deploy.yml`) que automatizam o provisionamento inicial de uma VPS Hetzner e o deploy contínuo do C2S Image Orchestrator via ghcr.io.

**Architecture:** `provision.yml` roda manualmente uma vez por VPS nova — instala Docker, configura UFW, emite TLS via Certbot, clona o repositório. `deploy.yml` roda a cada push na `main` — faz build e push das imagens para ghcr.io, gera `.env` de produção na VPS via SSH, faz `docker compose up` com o override de produção e roda a migration.

**Tech Stack:** GitHub Actions, Docker + ghcr.io, Docker Compose, Nginx, Certbot (Let's Encrypt), UFW, SSH (`webfactory/ssh-agent`), Bash.

---

## Mapa de arquivos

| Arquivo | Ação | Responsabilidade |
|---------|------|-----------------|
| `.github/workflows/provision.yml` | Criar | Workflow de provisionamento inicial da VPS |
| `.github/workflows/deploy.yml` | Criar | Workflow de deploy contínuo em push na main |
| `infra/provision.sh` | Criar | Script shell idempotente executado remotamente na VPS |
| `docker-compose.prod.yml` | Criar | Override de produção: substitui build: por image: ghcr.io |
| `infra/nginx/default.conf` | Modificar | Usar `__DOMAIN__` como placeholder (TLS + redirect HTTP→HTTPS) |

---

## Task 1: Nginx config com placeholder de domínio

**Files:**
- Modify: `infra/nginx/default.conf`

- [ ] **Step 1: Substituir o conteúdo de `infra/nginx/default.conf`**

```nginx
server {
  listen 80;
  server_name __DOMAIN__;
  return 301 https://$host$request_uri;
}

server {
  listen 443 ssl;
  server_name __DOMAIN__;
  ssl_certificate     /etc/letsencrypt/live/__DOMAIN__/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/__DOMAIN__/privkey.pem;
  client_max_body_size 8m;

  location / {
    proxy_pass http://orchestrator-api:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
}
```

- [ ] **Step 2: Verificar que o arquivo foi salvo corretamente**

```bash
grep -c '__DOMAIN__' infra/nginx/default.conf
```

Esperado: `4` (quatro ocorrências de `__DOMAIN__`).

- [ ] **Step 3: Commit**

```bash
git add infra/nginx/default.conf
git commit -m "chore: use __DOMAIN__ placeholder in nginx config for CI substitution"
```

---

## Task 2: docker-compose.prod.yml

**Files:**
- Create: `docker-compose.prod.yml`

- [ ] **Step 1: Criar `docker-compose.prod.yml`**

```yaml
# Override de produção — substitui build: local por image: ghcr.io
# Usado em conjunto com docker-compose.yml:
#   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
#
# __OWNER__ é substituído por sed no workflow de deploy.

services:
  orchestrator-api:
    image: ghcr.io/__OWNER__/orchestrator-api:latest
    build: !reset null

  image-worker:
    image: ghcr.io/__OWNER__/image-worker:latest
    build: !reset null

  nginx:
    volumes:
      - /etc/letsencrypt:/etc/letsencrypt:ro
```

- [ ] **Step 2: Verificar sintaxe do compose**

```bash
# Testar validação sintática (vai falhar porque __OWNER__ não existe,
# mas não deve dar erro de sintaxe YAML)
docker compose -f docker-compose.yml -f docker-compose.prod.yml config --quiet 2>&1 | head -5
```

Esperado: erro sobre imagem não encontrada ou output vazio — não deve haver erro de sintaxe YAML.

- [ ] **Step 3: Commit**

```bash
git add docker-compose.prod.yml
git commit -m "chore: add docker-compose.prod.yml for production ghcr.io images"
```

---

## Task 3: Script de provisionamento da VPS

**Files:**
- Create: `infra/provision.sh`

- [ ] **Step 1: Criar `infra/provision.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

DOMAIN="${1:?Uso: provision.sh <domain> <repo_url>}"
REPO_URL="${2:?Uso: provision.sh <domain> <repo_url>}"
DEPLOY_DIR="/opt/image-orchestrator"

echo "==> [1/8] Atualizando pacotes..."
apt-get update -qq
apt-get upgrade -y -qq

echo "==> [2/8] Instalando Docker..."
if ! command -v docker &>/dev/null; then
  curl -fsSL https://get.docker.com | sh
else
  echo "    Docker já instalado, pulando."
fi

echo "==> [3/8] Criando usuário deploy..."
if ! id deploy &>/dev/null; then
  useradd -m -s /bin/bash deploy
  usermod -aG docker deploy
  echo "    Usuário deploy criado."
else
  echo "    Usuário deploy já existe, garantindo grupo docker."
  usermod -aG docker deploy
fi

echo "==> [4/8] Configurando firewall UFW..."
apt-get install -y -qq ufw
ufw --force reset
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
echo "    UFW ativo."

echo "==> [5/8] Instalando Certbot..."
if ! command -v certbot &>/dev/null; then
  apt-get install -y -qq snapd
  snap install --classic certbot
  ln -sf /snap/bin/certbot /usr/bin/certbot
else
  echo "    Certbot já instalado, pulando."
fi

echo "==> [6/8] Emitindo certificado TLS para ${DOMAIN}..."
if [ ! -d "/etc/letsencrypt/live/${DOMAIN}" ]; then
  certbot certonly --standalone --non-interactive --agree-tos \
    --email "admin@${DOMAIN}" -d "${DOMAIN}"
else
  echo "    Certificado já existe, pulando emissão."
fi

echo "==> [7/8] Clonando/atualizando repositório..."
if [ ! -d "${DEPLOY_DIR}/.git" ]; then
  git clone "${REPO_URL}" "${DEPLOY_DIR}"
  chown -R deploy:deploy "${DEPLOY_DIR}"
else
  echo "    Repositório já existe, pulando clone."
fi

echo "==> [8/8] Configurando renovação automática do TLS via cron..."
CRON_JOB="0 3 * * * certbot renew --quiet && docker compose -f ${DEPLOY_DIR}/docker-compose.yml -f ${DEPLOY_DIR}/docker-compose.prod.yml restart nginx"
if ! crontab -l 2>/dev/null | grep -qF "certbot renew"; then
  (crontab -l 2>/dev/null; echo "${CRON_JOB}") | crontab -
  echo "    Cron de renovação configurado."
else
  echo "    Cron de renovação já existe, pulando."
fi

echo ""
echo "✓ Provisionamento concluído. VPS pronta para receber deploys."
echo "  Domínio: ${DOMAIN}"
echo "  Repositório: ${DEPLOY_DIR}"
```

- [ ] **Step 2: Tornar o script executável**

```bash
chmod +x infra/provision.sh
```

- [ ] **Step 3: Validar sintaxe bash sem executar**

```bash
bash -n infra/provision.sh
echo "Sintaxe OK"
```

Esperado: `Sintaxe OK` sem erros.

- [ ] **Step 4: Commit**

```bash
git add infra/provision.sh
git commit -m "feat: add idempotent VPS provisioning script"
```

---

## Task 4: Workflow de provisionamento (`provision.yml`)

**Files:**
- Create: `.github/workflows/provision.yml`

- [ ] **Step 1: Criar diretório se não existir**

```bash
mkdir -p .github/workflows
```

- [ ] **Step 2: Criar `.github/workflows/provision.yml`**

```yaml
name: Provision VPS

on:
  workflow_dispatch:
    inputs:
      confirm:
        description: 'Digite "yes" para confirmar o provisionamento'
        required: true

jobs:
  provision:
    name: Provisionar VPS Hetzner
    runs-on: ubuntu-latest
    if: github.event.inputs.confirm == 'yes'

    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Carregar chave SSH
        uses: webfactory/ssh-agent@v0.9.0
        with:
          ssh-private-key: ${{ secrets.HETZNER_SSH_KEY }}

      - name: Copiar script de provisionamento para a VPS
        run: |
          scp -o StrictHostKeyChecking=no \
            infra/provision.sh \
            ${{ secrets.HETZNER_USER }}@${{ secrets.HETZNER_HOST }}:/tmp/provision.sh

      - name: Executar provisionamento na VPS
        run: |
          ssh -o StrictHostKeyChecking=no \
            ${{ secrets.HETZNER_USER }}@${{ secrets.HETZNER_HOST }} \
            "chmod +x /tmp/provision.sh && sudo /tmp/provision.sh '${{ secrets.DOMAIN }}' '${{ github.server_url }}/${{ github.repository }}.git'"

      - name: Verificar SSH com usuário deploy
        run: |
          ssh -o StrictHostKeyChecking=no \
            deploy@${{ secrets.HETZNER_HOST }} \
            "docker --version && echo 'Deploy user OK'"
```

- [ ] **Step 3: Verificar sintaxe YAML**

```bash
python3 -c "import yaml; yaml.safe_load(open('.github/workflows/provision.yml'))" && echo "YAML OK"
```

Esperado: `YAML OK`.

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/provision.yml
git commit -m "feat: add provision.yml workflow for one-time VPS setup"
```

---

## Task 5: Workflow de deploy contínuo (`deploy.yml`)

**Files:**
- Create: `.github/workflows/deploy.yml`

- [ ] **Step 1: Criar `.github/workflows/deploy.yml`**

```yaml
name: Deploy

on:
  push:
    branches: [main]

env:
  REGISTRY: ghcr.io
  OWNER: ${{ github.repository_owner }}

jobs:
  build-and-push:
    name: Build e push das imagens Docker
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write

    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Login no ghcr.io
        uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - name: Build e push orchestrator-api
        uses: docker/build-push-action@v5
        with:
          context: ./orchestrator-api
          push: true
          tags: |
            ghcr.io/${{ env.OWNER }}/orchestrator-api:latest
            ghcr.io/${{ env.OWNER }}/orchestrator-api:${{ github.sha }}

      - name: Build e push image-worker
        uses: docker/build-push-action@v5
        with:
          context: ./image-worker
          push: true
          tags: |
            ghcr.io/${{ env.OWNER }}/image-worker:latest
            ghcr.io/${{ env.OWNER }}/image-worker:${{ github.sha }}

  deploy:
    name: Deploy na VPS
    runs-on: ubuntu-latest
    needs: build-and-push

    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Carregar chave SSH
        uses: webfactory/ssh-agent@v0.9.0
        with:
          ssh-private-key: ${{ secrets.HETZNER_SSH_KEY }}

      - name: Gerar .env de produção na VPS
        run: |
          ssh -o StrictHostKeyChecking=no deploy@${{ secrets.HETZNER_HOST }} "cat > /opt/image-orchestrator/.env" << 'ENVEOF'
          API_BEARER_TOKEN=${{ secrets.API_BEARER_TOKEN }}
          INTERNAL_TOKEN=${{ secrets.INTERNAL_TOKEN }}
          IMAGE_WEBHOOK_SECRET=${{ secrets.IMAGE_WEBHOOK_SECRET }}
          DATABASE_URL=postgres://orchestrator:${{ secrets.POSTGRES_PASSWORD }}@postgres:5432/orchestrator
          REDIS_URL=redis://redis:6379/0
          STORAGE_ACCESS_KEY=${{ secrets.STORAGE_ACCESS_KEY }}
          STORAGE_SECRET_KEY=${{ secrets.STORAGE_SECRET_KEY }}
          STORAGE_REGION=${{ secrets.STORAGE_REGION }}
          STORAGE_BUCKET=${{ secrets.STORAGE_BUCKET }}
          ALLOWED_SOURCE_HOSTS=${{ secrets.ALLOWED_SOURCE_HOSTS }}
          MAX_FILE_SIZE_MB=7
          MAX_DIMENSION_PX=4096
          OPTIMIZE_THRESHOLD_KB=2048
          WORKER_CONCURRENCY=4
          POSTGRES_USER=orchestrator
          POSTGRES_PASSWORD=${{ secrets.POSTGRES_PASSWORD }}
          POSTGRES_DB=orchestrator
          ORCHESTRATOR_API_URL=http://orchestrator-api:3000
          ENVEOF
          ssh -o StrictHostKeyChecking=no deploy@${{ secrets.HETZNER_HOST }} \
            "chmod 600 /opt/image-orchestrator/.env"

      - name: Substituir placeholders no docker-compose.prod.yml e nginx
        run: |
          ssh -o StrictHostKeyChecking=no deploy@${{ secrets.HETZNER_HOST }} << EOF
            cd /opt/image-orchestrator
            git pull origin main
            sed -i "s|__OWNER__|${{ env.OWNER }}|g" docker-compose.prod.yml
            sed -i "s|__DOMAIN__|${{ secrets.DOMAIN }}|g" infra/nginx/default.conf
          EOF

      - name: Pull das imagens e restart dos containers
        run: |
          ssh -o StrictHostKeyChecking=no deploy@${{ secrets.HETZNER_HOST }} << 'EOF'
            cd /opt/image-orchestrator
            docker compose -f docker-compose.yml -f docker-compose.prod.yml pull
            docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --remove-orphans
          EOF

      - name: Rodar migrations
        run: |
          ssh -o StrictHostKeyChecking=no deploy@${{ secrets.HETZNER_HOST }} << 'EOF'
            cd /opt/image-orchestrator
            docker compose -f docker-compose.yml -f docker-compose.prod.yml \
              exec -T orchestrator-api node src/db/migrate.js
          EOF

      - name: Health check
        run: |
          ssh -o StrictHostKeyChecking=no deploy@${{ secrets.HETZNER_HOST }} << 'EOF'
            STATUS=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/health)
            if [ "$STATUS" != "200" ]; then
              echo "Health check falhou: HTTP $STATUS"
              exit 1
            fi
            echo "Health check OK: HTTP $STATUS"
          EOF
```

- [ ] **Step 2: Verificar sintaxe YAML**

```bash
python3 -c "import yaml; yaml.safe_load(open('.github/workflows/deploy.yml'))" && echo "YAML OK"
```

Esperado: `YAML OK`.

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/deploy.yml
git commit -m "feat: add deploy.yml workflow with ghcr.io build, push and VPS deploy"
```

---

## Task 6: Configurar GitHub Secrets no repositório

> Esta task é executada manualmente no painel do GitHub, não via código.

**Files:** nenhum — configuração na UI do GitHub.

- [ ] **Step 1: Acessar Settings → Secrets and variables → Actions no repositório**

URL: `https://github.com/<owner>/<repo>/settings/secrets/actions`

- [ ] **Step 2: Criar cada secret abaixo com o botão "New repository secret"**

| Nome | Valor |
|------|-------|
| `HETZNER_SSH_KEY` | Conteúdo completo da chave privada SSH (ex: `~/.ssh/id_ed25519`) |
| `HETZNER_HOST` | IP da VPS Hetzner (ex: `65.21.100.200`) |
| `HETZNER_USER` | `root` (para o provision) — o deploy usará `deploy` hardcoded |
| `DOMAIN` | Domínio apontado para a VPS (ex: `images.c2s.exemplo.com`) |
| `API_BEARER_TOKEN` | Resultado de: `openssl rand -hex 32` |
| `INTERNAL_TOKEN` | Resultado de: `openssl rand -hex 32` |
| `IMAGE_WEBHOOK_SECRET` | Resultado de: `openssl rand -hex 32` |
| `POSTGRES_PASSWORD` | Resultado de: `openssl rand -hex 16` |
| `STORAGE_ACCESS_KEY` | AWS Access Key ID |
| `STORAGE_SECRET_KEY` | AWS Secret Access Key |
| `STORAGE_BUCKET` | Nome do bucket S3 (ex: `c2s-crm-images`) |
| `STORAGE_REGION` | Região AWS (ex: `us-east-1`) |
| `ALLOWED_SOURCE_HOSTS` | Domínios S3 permitidos (ex: `c2s-crm-images.s3.amazonaws.com,s3.amazonaws.com`) |

- [ ] **Step 3: Verificar que todos os 13 secrets aparecem na lista**

Na mesma página de Secrets, confirmar que todos os nomes acima estão listados.

---

## Task 7: Adicionar chave pública SSH à VPS

> Esta task é executada manualmente — pré-requisito para o provision.yml funcionar.

- [ ] **Step 1: Gerar par de chaves SSH dedicado para o CI (se não tiver)**

```bash
ssh-keygen -t ed25519 -C "github-actions-deploy" -f ~/.ssh/github_deploy_key -N ""
```

Isso gera:
- `~/.ssh/github_deploy_key` — chave privada (vai para o secret `HETZNER_SSH_KEY`)
- `~/.ssh/github_deploy_key.pub` — chave pública (vai para a VPS)

- [ ] **Step 2: Copiar chave pública para a VPS**

```bash
ssh-copy-id -i ~/.ssh/github_deploy_key.pub root@<IP_DA_VPS>
```

Esperado: `Number of key(s) added: 1`

- [ ] **Step 3: Testar acesso**

```bash
ssh -i ~/.ssh/github_deploy_key root@<IP_DA_VPS> "echo 'SSH OK'"
```

Esperado: `SSH OK`

- [ ] **Step 4: Copiar conteúdo da chave privada para o secret `HETZNER_SSH_KEY`**

```bash
cat ~/.ssh/github_deploy_key
```

Copiar o output completo (incluindo `-----BEGIN...` e `-----END...`) para o secret.

---

## Task 8: Executar provision e validar

- [ ] **Step 1: Apontar o DNS antes de provisionar**

No painel DNS do seu domínio, criar registro A:
```
images.c2s.seudominio.com → <IP_DA_VPS>
```

Aguardar propagação:
```bash
dig +short images.c2s.seudominio.com
```
Esperado: retornar o IP da VPS.

- [ ] **Step 2: Disparar o workflow `provision.yml`**

No GitHub: **Actions → Provision VPS → Run workflow**
- Campo `confirm`: digitar `yes`
- Clicar **Run workflow**

- [ ] **Step 3: Acompanhar o log do workflow**

Verificar que todos os 8 passos do script executaram sem erro:
```
==> [1/8] Atualizando pacotes...
==> [2/8] Instalando Docker...
==> [3/8] Criando usuário deploy...
==> [4/8] Configurando firewall UFW...
==> [5/8] Instalando Certbot...
==> [6/8] Emitindo certificado TLS...
==> [7/8] Clonando/atualizando repositório...
==> [8/8] Configurando renovação automática do TLS...
✓ Provisionamento concluído.
```

- [ ] **Step 4: Verificar TLS na VPS**

```bash
ssh deploy@<IP_DA_VPS> "ls /etc/letsencrypt/live/<DOMAIN>/"
```

Esperado: `cert.pem  chain.pem  fullchain.pem  privkey.pem  README`

---

## Task 9: Executar deploy e validar ponta-a-ponta

- [ ] **Step 1: Fazer push na main para disparar o `deploy.yml`**

```bash
git push origin main
```

- [ ] **Step 2: Acompanhar o workflow no GitHub**

**Actions → Deploy** — verificar os dois jobs:
- `build-and-push`: imagens enviadas para ghcr.io
- `deploy`: `.env` gerado, imagens pulled, containers up, migration aplicada, health check 200

- [ ] **Step 3: Validar externamente via HTTPS**

```bash
curl https://images.c2s.seudominio.com/health
```

Esperado:
```json
{"status":"ok"}
```

```bash
curl https://images.c2s.seudominio.com/ready
```

Esperado:
```json
{"status":"ok","postgres":true}
```

- [ ] **Step 4: Criar um job de teste real via HTTPS**

```bash
curl -s -X POST https://images.c2s.seudominio.com/api/v1/image-jobs \
  -H "Authorization: Bearer <API_BEARER_TOKEN>" \
  -H "Idempotency-Key: prod-smoke-1" \
  -H "Content-Type: application/json" \
  -d '{
    "source": {
      "system": "c2s-crm", "image_id": "1",
      "entity_type": "property", "entity_id": "1",
      "original_url": "<PRESIGNED_URL_S3>"
    },
    "output": { "path": "images/processed/prod-test/photo.webp", "format": "webp", "quality": 82, "max_width": 800 },
    "watermark": { "enabled": false },
    "callback": { "url": "https://webhook.site/<SEU_ID>" }
  }'
```

Esperado: `{"job_id":"...","status":"queued",...}`

- [ ] **Step 5: Verificar status do job após alguns segundos**

```bash
curl -s https://images.c2s.seudominio.com/api/v1/image-jobs/<JOB_ID> \
  -H "Authorization: Bearer <API_BEARER_TOKEN>"
```

Esperado: `{"status":"completed","processed_url":"https://...",...}`

---

## Resumo de dependências entre tasks

```
Task 1 (nginx placeholder)
Task 2 (docker-compose.prod.yml)
Task 3 (provision.sh)
  └── Task 4 (provision.yml)
Task 5 (deploy.yml)
Task 6 (GitHub Secrets)     ──┐
Task 7 (chave SSH na VPS)   ──┤──► Task 8 (rodar provision) ──► Task 9 (rodar deploy)
Task 1 + 2 + 3 + 4 + 5     ──┘
```

Tasks 1–5 são independentes entre si e podem ser executadas em paralelo.
Tasks 6 e 7 são manuais e podem ser feitas simultaneamente com 1–5.
Task 8 depende de todas as anteriores.
Task 9 depende da Task 8.
