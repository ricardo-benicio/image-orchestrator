# Image Orchestrator Hardening Summary

**Data**: 2026-07-18
**Escopo**: somente `image-orchestrator`; CRM ainda não alterado.

## Melhorias feitas

- Validação forte de payload em `POST /api/v1/image-jobs`, com `400` para campos obrigatórios ausentes e `422` para enum/tipo/faixa/URL inválidos.
- Regras explícitas de transição de status para impedir sobrescrita de estados finais.
- Autenticação Bearer com parsing estrito e comparação constant-time.
- `/ready` validando PostgreSQL, Redis e variáveis obrigatórias sem expor secrets.
- Helper de sanitização para mascarar query strings de presigned URLs em logs.
- Validação do worker com MIME, metadata Sharp, dimensão máxima e limite de pixels.
- Erros de processamento com `ImageProcessingError` e códigos estáveis.
- SSRF mais restrito: protocolo HTTP/HTTPS, bloqueio de localhost, IPs privados, IPv6 local/private e redirects revalidados manualmente.
- Storage com `CDN_BASE_URL`, `STORAGE_PUBLIC_BASE_URL`, `STORAGE_ENDPOINT` e fallback S3.
- Metadata ampliada para resultado de processamento.
- Cancelamento protegido contra conclusão posterior.
- Callback com campos de observabilidade: `callback_attempts`, `callback_last_status`, `callback_last_error`.

## Decisões técnicas

- O endpoint batch continua fora do contrato implementado do MVP.
- Retry persistente de webhook em fila própria ficou como evolução futura; esta etapa registra falha final de callback com diagnóstico.
- O CRM deve consumir UUIDs de job, não IDs `img_job_`.
- O worker continua responsável por segurança de download e processamento; a API continua responsável por contrato, estado e webhook.

## Pontos que ainda precisam evoluir

- Persistir entregas individuais de webhook em tabela/fila própria.
- Adicionar endpoint batch ou estratégia formal para migração massiva.
- Medir visualmente paridade de watermark com o CRM legado.
- Criar métricas/alertas externos para jobs presos, CPU/RAM do worker e taxa de callback failure.
- Rodar smoke real com presigned URL S3 e callback público antes de habilitar CRM.

## Checklist para integração com CRM

- Criar client HTTP no CRM para `POST /api/v1/image-jobs`.
- Criar tabela local `image_processing_jobs` no CRM.
- Gerar presigned URL do original no CRM.
- Enviar `Idempotency-Key` determinística por foto/configuração.
- Criar webhook `POST /webhooks/image-processing` com validação HMAC.
- Implementar dedupe por `X-C2S-Delivery` ou `job_id` + evento.
- Criar reconciliação periódica via `GET /api/v1/image-jobs/:id`.
- Exibir status de processamento na UI.
- Adicionar feature flag por ambiente/empresa.
- Manter fallback para processamento legado até validar produção.
