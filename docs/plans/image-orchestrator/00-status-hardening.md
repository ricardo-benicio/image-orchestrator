# Status do Hardening

**Data**: 2026-07-18
**Escopo**: `image-orchestrator`; CRM fora do escopo.

| Tarefa | Status | Evidencia |
|--------|--------|-----------|
| Task 1: Public Payload Validation | feito | `imageJobValidator.test.js`; rota retorna `400/422` com `INVALID_PAYLOAD` e `details` |
| Task 2: Status Transition Rules | feito | `statusTransitions.test.js`; `internalStatus.test.js`; finais nao sobrescrevem |
| Task 3: Auth and Readiness | feito | `auth.test.js`; `readiness.test.js`; `/ready` retorna Postgres, Redis e config |
| Task 4: Logging Sanitization | feito | `sanitizeUrlForLog.test.js` nos dois servicos |
| Task 5: Worker Image Validation and Errors | feito | `imageValidator.test.js`; `mimeValidation.test.js`; `ImageProcessingError` com `code` estavel |
| Task 6: SSRF Hardening | feito | `ssrf.test.js`; bloqueio de localhost, IP privado, protocolo invalido e redirect sem location |
| Task 7: Storage URL and Result Metadata | feito | `s3Client.test.js`; worker envia metadata expandida e `output_path` |
| Task 8: Cancellation Safety | feito | `cancelJob.test.js`; `cancelled` nao vira `completed` pelo endpoint interno |
| Task 9: Webhook Observability | feito | `webhookService.test.js`; migration `002_add_callback_observability_to_image_jobs.sql` |
| Task 10: Documentation and Summary | feito | docs ativos atualizados; `hardening-summary.md` criado |

## Parciais e fora de escopo

| Item | Status | Motivo |
|------|--------|--------|
| Retry persistente de webhook em fila propria | fora de escopo | Documentado como evolucao futura; MVP registra `callback_failed` e diagnostico |
| Endpoint batch completo | fora de escopo | Contrato publico declara que batch ainda nao esta implementado |
| Smoke real com S3/Railway/webhook externo | pendente | Exige credenciais/URLs reais; nao foi executado nesta etapa |
| Integracao CRM | fora de escopo | Proxima fase depois do contrato estabilizado |
