# Segurança — C2S Image Orchestrator

**Status**: Draft inicial
**Última atualização**: 2026-07-18
**Relacionado**: `api-contract.md`, `webhook-contract.md`, `deployment.md`

---

## 1. Modelo de ameaça (resumo)

| Vetor | Risco | Mitigação |
|-------|-------|-----------|
| API exposta na internet | acesso não autorizado | Bearer Token / mTLS, rate limit, allowlist de IP |
| `original_url` arbitrária | SSRF (acesso a rede interna) | allowlist de domínios + bloqueio de IPs privados |
| Webhook forjado | injeção de status falso no CRM | HMAC-SHA256 + anti-replay |
| Upload malicioso | RCE / bomba de descompressão | validação de MIME real, limite de tamanho/resolução |
| Vazamento de credenciais | acesso a storage/DB | secrets em cofre, acesso mínimo |
| Replay de requisição | duplicação / abuso | Idempotency-Key + timestamp |

---

## 2. Autenticação CRM ↔ API

- **Mínimo**: Bearer Token por cliente, rotacionável, escopo restrito.
- **Recomendado em produção**: **mTLS** entre CRM e API (certificados gerenciados).
- Tokens em secrets (nunca em código/log).
- `401` sem token válido; `403` sem permissão.

## 3. Webhook (API → CRM)

- Assinatura **HMAC-SHA256** sobre raw body (`X-C2S-Signature: sha256=<hash>`).
- Comparação constant-time.
- Anti-replay: `X-C2S-Timestamp` (janela 300s) + dedupe de `X-C2S-Delivery`.
- Segredo `IMAGE_WEBHOOK_SECRET` distinto do token de API.
- Detalhes em `webhook-contract.md`.

## 4. Proteção contra SSRF

Crítico — o worker baixa URLs informadas pelo CRM.

- **Allowlist** de domínios/bucket S3 permitidos (recusar o resto → `URL_NOT_ALLOWED`).
- Protocolos permitidos: apenas `http` e `https`.
- Preferir **Presigned URLs** (escopo e expiração curtos).
- Resolver DNS e **bloquear faixas privadas/locais**: `127.0.0.0/8`, `0.0.0.0`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `localhost`, `::1`, `fc00::/7`, `fd00::/8`.
- Bloquear redirects para destinos fora da allowlist; redirects são resolvidos manualmente e revalidados.
- Timeout de download e limite de bytes (corta bomba/streaming infinito).

## 5. Validação de arquivo

- Verificar **MIME real** pelos magic bytes (não confiar na extensão/Content-Type).
- Formatos aceitos: JPEG, PNG, WebP.
- Limites baseline (herdados do CRM):
  - upload máx ~7 MB;
  - dimensão máx 4096 px;
  - rejeitar imagens acima do limite → `FILE_TOO_LARGE`.
- Proteção contra decompression bomb (limitar pixels totais via libvips/Sharp).

## 6. Storage

- Credenciais S3 com **acesso mínimo**: leitura em `originals/`, escrita em `processed/`.
- Sem credenciais de admin no worker.
- Original nunca sobrescrito (processada é nova versão).

## 7. Segredos e configuração

- Todos em variáveis de ambiente / cofre (`.env` fora do versionamento; `.env.example` sem valores).
- Segredos mínimos: `DATABASE_URL`, `REDIS_URL`, `API_BEARER_TOKEN`, `IMAGE_WEBHOOK_SECRET`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`.
- Rotação periódica de tokens e segredo de webhook.

## 8. Logs e auditoria

- Logs estruturados (JSON), **sem dados sensíveis** (sem tokens, sem URLs presigned completas — mascarar query string).
- Auditar: criação de job, falhas, tentativas de retry, callbacks com falha, URLs recusadas por SSRF.
- Retenção e acesso restrito aos logs.

## 9. Resiliência e limites

- Timeout por job (processamento e download).
- Retry controlado + dead-letter queue.
- Rate limit por cliente na API (`429`).
- Concorrência limitada por worker (evita exaustão de CPU/RAM — ver `deployment.md`).

## 10. Checklist mínimo de produção

- [ ] TLS em toda comunicação pública (CRM↔API via HTTPS gerenciado pelo Railway).
- [ ] mTLS ou Bearer Token rotacionável.
- [ ] HMAC + anti-replay no webhook.
- [ ] Allowlist de origem + bloqueio de IP privado (SSRF).
- [ ] Validação de MIME real + limites de tamanho/resolução.
- [ ] Secrets em cofre, acesso mínimo ao storage.
- [ ] Logs sem dados sensíveis.
- [ ] Timeout, retry e DLQ configurados.
