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
