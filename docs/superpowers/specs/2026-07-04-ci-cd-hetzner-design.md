# Design — CI/CD e Provisionamento Hetzner

**Data**: 2026-07-04
**Status**: Aprovado
**Relacionado**: `docs/deployment.md`, `docs/security.md`, `docker-compose.yml`

---

## 1. Objetivo

Automatizar o provisionamento inicial de uma VPS Hetzner e o deploy contínuo do C2S Image Orchestrator via GitHub Actions, usando ghcr.io como registry de imagens Docker.

---

## 2. Arquitetura

Dois workflows independentes com responsabilidades distintas:

- `provision.yml` — roda manualmente (`workflow_dispatch`), uma vez por VPS nova. Instala Docker, configura firewall, emite TLS via Certbot, clona o repositório.
- `deploy.yml` — roda automaticamente em push na `main`. Faz build das imagens, push para ghcr.io, SSH na VPS para atualizar `.env`, pull das imagens e restart dos containers, seguido de migration.

Um arquivo `docker-compose.prod.yml` substitui `build:` por `image:` (ghcr.io) para uso em produção.

---

## 3. Arquivos criados/modificados

| Arquivo | Ação | Responsabilidade |
|---------|------|-----------------|
| `.github/workflows/provision.yml` | Criar | Workflow de provisionamento inicial da VPS |
| `.github/workflows/deploy.yml` | Criar | Workflow de deploy contínuo |
| `infra/provision.sh` | Criar | Script shell executado remotamente na VPS pelo provision.yml |
| `docker-compose.prod.yml` | Criar | Override de produção — substitui build: por image: ghcr.io |
| `infra/nginx/default.conf` | Modificar | Usar `__DOMAIN__` como placeholder; deploy substitui via sed |

---

## 4. GitHub Secrets necessários

Configurados uma vez em **Settings → Secrets and variables → Actions** do repositório:

| Secret | Descrição |
|--------|-----------|
| `HETZNER_SSH_KEY` | Chave privada SSH para acessar a VPS |
| `HETZNER_HOST` | IP ou hostname da VPS |
| `HETZNER_USER` | Usuário SSH (ex: `deploy`) |
| `DOMAIN` | Domínio da API (ex: `images.c2s.exemplo.com`) |
| `API_BEARER_TOKEN` | Token de autenticação pública da API |
| `INTERNAL_TOKEN` | Token interno worker→API |
| `IMAGE_WEBHOOK_SECRET` | Secret HMAC para webhooks ao CRM |
| `POSTGRES_PASSWORD` | Senha do PostgreSQL |
| `STORAGE_ACCESS_KEY` | AWS Access Key (leitura em originals, escrita em processed) |
| `STORAGE_SECRET_KEY` | AWS Secret Key |
| `STORAGE_BUCKET` | Nome do bucket S3 |
| `STORAGE_REGION` | Região AWS (ex: `us-east-1`) |
| `ALLOWED_SOURCE_HOSTS` | Domínios permitidos para download de originais (SSRF allowlist) |

---

## 5. `provision.yml` — detalhes

**Trigger**: `workflow_dispatch` (manual, via botão no GitHub).

**Sequência executada via SSH na VPS:**

```
1. apt-get update && apt-get upgrade -y
2. Instalar Docker Engine + Docker Compose plugin (script oficial get.docker.com)
3. Criar usuário "deploy", adicionar ao grupo "docker"
4. Configurar UFW: deny incoming, allow outgoing, allow 22/80/443, enable
5. Instalar certbot (snap)
6. Emitir certificado: certbot certonly --standalone -d <DOMAIN>
7. git clone <repo> /opt/image-orchestrator (ou git pull se já existir)
8. Configurar cron de renovação TLS:
   "0 3 * * * certbot renew --quiet && docker compose -f /opt/image-orchestrator/docker-compose.yml -f /opt/image-orchestrator/docker-compose.prod.yml restart nginx"
```

**Idempotência**: cada passo verifica se já está feito antes de executar (ex: `if ! command -v docker`, `if ! id deploy`, `if [ ! -d /opt/image-orchestrator ]`).

---

## 6. `deploy.yml` — detalhes

**Trigger**: `push` na branch `main`.

**Job 1: `build-and-push`**

```
1. Checkout do código
2. Login no ghcr.io com secrets.GITHUB_TOKEN
3. Build + push orchestrator-api:
   - ghcr.io/<owner>/orchestrator-api:latest
   - ghcr.io/<owner>/orchestrator-api:<git-sha>
4. Build + push image-worker:
   - ghcr.io/<owner>/image-worker:latest
   - ghcr.io/<owner>/image-worker:<git-sha>
```

**Job 2: `deploy`** (depende de `build-and-push`)

```
1. Carregar chave SSH via ssh-agent
2. SSH na VPS — gerar .env de produção (heredoc, permissão 600)
3. SSH na VPS — atualizar infra/nginx/default.conf (sed __DOMAIN__ → $DOMAIN)
4. SSH na VPS — docker compose pull (puxa imagens do ghcr.io)
5. SSH na VPS — docker compose up -d --remove-orphans
6. SSH na VPS — docker compose exec orchestrator-api node src/db/migrate.js
7. SSH na VPS — curl http://localhost:3000/health (falha o job se não retornar 200)
```

---

## 7. `docker-compose.prod.yml`

Override de produção — substitui `build:` por `image:` para usar as imagens do ghcr.io:

```yaml
services:
  orchestrator-api:
    image: ghcr.io/__OWNER__/orchestrator-api:latest
    build: !reset null

  image-worker:
    image: ghcr.io/__OWNER__/image-worker:latest
    build: !reset null
```

O deploy substitui `__OWNER__` pelo `github.repository_owner` via sed.

---

## 8. Nginx — placeholder de domínio

`infra/nginx/default.conf` usa `__DOMAIN__` como placeholder:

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

O job de deploy executa:
```bash
sed -i "s/__DOMAIN__/$DOMAIN/g" /opt/image-orchestrator/infra/nginx/default.conf
```

O `docker-compose.yml` monta `/etc/letsencrypt` como volume read-only no Nginx.

---

## 9. Segurança

- Chave SSH carregada em memória via `webfactory/ssh-agent` — nunca gravada em disco no runner.
- `.env` gerado via heredoc SSH com permissão `600` — secrets nunca passam por arquivo intermediário no runner.
- `StrictHostKeyChecking=no` aceito porque o IP da VPS vem de Secret, não de input do usuário.
- Imagens tagueadas com `<git-sha>` além de `latest` — permite rollback por tag.

---

## 10. Fora do escopo

- Rollback automático (implementar manualmente via `docker compose` com tag de sha anterior se necessário)
- Múltiplas VPS / load balancer
- Notificações de deploy (Slack, email)
- Preview environments por PR
