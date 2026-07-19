# Próxima Instrução para Superpower — Validar e Finalizar Hardening do Image Orchestrator

Você é o agente responsável por continuar o trabalho no projeto **image-orchestrator** e alinhar a aplicação externa com a futura integração do CRM Imobiliário.

## Contexto

Existe um plano de hardening da aplicação `image-orchestrator` com foco em tornar o MVP seguro o suficiente para iniciar a integração com o CRM.

O plano cobre:

```text
payload validation
status transitions
auth and readiness
logging sanitization
worker image validation
SSRF hardening
storage URL and metadata
cancellation safety
webhook observability
documentation and summary
```

O projeto possui dois serviços:

```text
orchestrator-api:
  Node.js 20
  Express
  PostgreSQL
  Redis/BullMQ
  webhook dispatch
  API pública e interna

image-worker:
  Node.js 20
  BullMQ
  Sharp/libvips
  AWS SDK S3
  download seguro
  validação e processamento de imagem
```

## Objetivo desta próxima etapa

Validar o que já foi implementado do hardening, concluir o que estiver pendente e preparar um contrato estável para o CRM consumir.

O objetivo não é mexer no CRM agora. O objetivo é deixar o `image-orchestrator` pronto para integração.

---

## 1. Confirmar status real do plano de hardening

Abra o plano de hardening existente e transforme os checkboxes em status real.

Arquivo de referência provável:

```text
docs/plans/image-orchestrator/hardening-summary.md
```

ou o documento de plano usado na implementação.

Para cada tarefa, marcar:

```text
feito
parcial
pendente
bloqueado
fora de escopo
```

Tarefas a verificar:

```text
Task 1: Public Payload Validation
Task 2: Status Transition Rules
Task 3: Auth and Readiness
Task 4: Logging Sanitization
Task 5: Worker Image Validation and Errors
Task 6: SSRF Hardening
Task 7: Storage URL and Result Metadata
Task 8: Cancellation Safety
Task 9: Webhook Observability
Task 10: Documentation and Summary
```

Entregável:

```text
docs/plans/image-orchestrator/00-status-hardening.md
```

---

## 2. Validar contrato público da API

Confirmar que a API pública está estável para o CRM.

Endpoints:

```text
POST /api/v1/image-jobs
GET /api/v1/image-jobs/:id
POST /api/v1/image-jobs/:id/retry
POST /api/v1/image-jobs/:id/cancel
GET /health
GET /ready
```

Validar:

```text
Bearer Token obrigatório
Idempotency-Key obrigatório no POST
payload inválido retorna 400/422
payload válido retorna 201
mesma Idempotency-Key retorna 200 com job existente
GET retorna metadata completa
retry só funciona em failed
cancel não sobrescreve estado final
```

Criar ou atualizar testes se faltar.

Entregável:

```text
docs/plans/image-orchestrator/01-contrato-api-para-crm.md
```

---

## 3. Congelar schema do payload que o CRM deve enviar

Documentar payload oficial para o CRM.

Payload mínimo:

```json
{
  "source": {
    "system": "c2s-crm",
    "image_id": "123",
    "entity_type": "property",
    "entity_id": "456",
    "original_url": "https://s3..."
  },
  "output": {
    "path": "images/processed/property-456/photo-123.webp",
    "format": "webp",
    "quality": 82,
    "max_width": 1600,
    "without_enlargement": true
  },
  "watermark": {
    "enabled": true,
    "template": "default-v1",
    "logo_url": "https://s3...",
    "position": "bottom_right",
    "opacity": 0.5
  },
  "callback": {
    "url": "https://crm.example.com/webhooks/image-processing"
  }
}
```

Documentar validações:

```text
source.system = c2s-crm
entity_type = property ou building
format = webp, jpeg ou png
quality entre 1 e 100
max_width <= MAX_DIMENSION_PX
watermark.position entre as 9 posições aceitas
opacity entre 0 e 1
watermark.logo_url obrigatório se enabled=true
callback.url obrigatório
```

---

## 4. Validar metadata retornada para o CRM

Confirmar que o worker retorna metadata útil.

Campos esperados:

```text
original_width
original_height
original_format
original_size_bytes
processed_width
processed_height
processed_format
processed_size_bytes
compression_ratio
quality
watermark_applied
watermark_position
output_path
processing_duration_ms
```

Se algum campo ainda não existir, implementar ou documentar como não disponível.

Garantir que `GET /api/v1/image-jobs/:id` e webhook retornam metadata compatível.

---

## 5. Validar webhook enviado ao CRM

Confirmar payloads:

### Sucesso

```json
{
  "event": "image.processing.completed",
  "job_id": "uuid",
  "source_image_id": "123",
  "entity_type": "property",
  "entity_id": "456",
  "status": "completed",
  "processed_url": "https://cdn.../photo.webp",
  "metadata": {},
  "processed_at": "2026-07-18T10:00:05Z"
}
```

### Falha

```json
{
  "event": "image.processing.failed",
  "job_id": "uuid",
  "source_image_id": "123",
  "entity_type": "property",
  "entity_id": "456",
  "status": "failed",
  "error": {
    "code": "INVALID_IMAGE",
    "message": "The source file is not a valid image"
  },
  "attempts": 3,
  "processed_at": "2026-07-18T10:00:05Z"
}
```

Validar headers:

```text
X-C2S-Signature
X-C2S-Event
X-C2S-Delivery
X-C2S-Timestamp
```

Confirmar HMAC sobre raw body.

Confirmar que callback failure registra:

```text
callback_attempts
callback_last_status
callback_last_error
status callback_failed
```

Se retry persistente de webhook não estiver implementado, documentar como evolução futura.

---

## 6. Validar storage e URLs públicas

Confirmar precedência:

```text
CDN_BASE_URL
STORAGE_PUBLIC_BASE_URL
STORAGE_ENDPOINT
AWS S3 URL padrão
```

Confirmar que o retorno da API possui:

```text
processed_url
metadata.output_path
```

Se ainda não houver `processed_key`, garantir que `metadata.output_path` esteja presente para o CRM extrair.

---

## 7. Validar segurança mínima

Verificar:

```text
auth Bearer com comparação segura
tokens não aparecem em logs
Presigned URL não aparece completa em logs
original_url passa por allowlist
logo_url passa por allowlist
SSRF bloqueia localhost
SSRF bloqueia IP privado
SSRF bloqueia protocolo inválido
redirect inseguro é bloqueado
worker valida MIME real
worker valida dimensão
worker valida pixel limit
worker retorna erros padronizados
```

Criar testes para qualquer ponto não coberto.

---

## 8. Validar status transitions e cancelamento

Confirmar transições permitidas:

```text
queued -> processing
queued -> cancelled
processing -> completed
processing -> failed
processing -> cancelled
failed -> queued
```

Estados finais:

```text
completed
cancelled
callback_failed
```

Regras importantes:

```text
completed não volta para processing
cancelled não vira completed
callback_failed não vira completed automaticamente
retry só failed -> queued
cancel não funciona em estado final
```

Criar regressões caso faltem.

---

## 9. Executar testes completos

Executar:

```bash
cd orchestrator-api && npm test
cd image-worker && npm test
```

Validar TOML:

```bash
python3 -c "import tomllib; [tomllib.load(open(p, 'rb')) for p in ['orchestrator-api/railway.toml','image-worker/railway.toml']]; print('TOML OK')"
```

Validar YAML:

```bash
python3 -c "import yaml; [yaml.safe_load(open(p)) for p in ['.github/workflows/ci.yml','.github/workflows/deploy.yml']]; print('YAML OK')"
```

Se algum teste falhar, corrigir antes de considerar pronto para o CRM.

---

## 10. Atualizar documentação final para o CRM

Atualizar:

```text
docs/api-contract.md
docs/webhook-contract.md
docs/security.md
docs/deployment.md
docs/architecture.md
docs/decisions.md
docs/plans/image-orchestrator/hardening-summary.md
```

Criar também:

```text
docs/plans/image-orchestrator/crm-integration-contract.md
```

Esse documento deve conter apenas o que o CRM precisa saber:

```text
base URL
auth
headers
payload de criação
resposta de criação
GET de consulta
retry
cancel
webhook
HMAC
status possíveis
metadata
erros possíveis
variáveis necessárias
exemplo completo de integração
```

---

## 11. Fazer smoke test local

Se possível, executar o fluxo local com Docker/serviços locais:

```text
subir PostgreSQL
subir Redis
rodar migration
subir orchestrator-api
subir image-worker
criar job com imagem de teste
validar processamento
validar upload mockado ou ambiente controlado
validar webhook para webhook.site ou endpoint fake
consultar GET do job
```

Não usar secrets reais sem autorização.

---

## 12. Relatório final obrigatório

Entregar relatório com:

```text
tarefas concluídas
tarefas pendentes
arquivos alterados
arquivos criados
testes executados
resultado dos testes
contrato final para CRM
riscos restantes
pontos que dependem de decisão humana
recomendação para início da integração no CRM
```

Criar ou atualizar:

```text
docs/plans/image-orchestrator/99-relatorio-final-hardening.md
```

---

## Critérios de aceite

Esta etapa estará concluída quando:

```text
API aceita payload válido do CRM
API rejeita payload inválido com 400/422
API exige Bearer Token
API exige Idempotency-Key
status transitions estão protegidas
/ready valida Postgres + Redis + config
worker valida imagem, dimensão e SSRF
logs mascaram URLs sensíveis
storage retorna URL pública/CDN corretamente
metadata expandida está documentada
webhook assinado está documentado e testado
callback_failed está tratado
testes passam
docs refletem comportamento real
existe documento crm-integration-contract.md
```

---

## Próximo passo após esta tarefa

Depois que essa etapa estiver validada, iniciar a tarefa no CRM:

```text
criar ImageProcessingJob
criar ImageOrchestrator::Client
criar CreateImageJobService
criar webhook /webhooks/image-processing
adaptar exibição de imagem
criar reconciliação
criar retry manual
ativar via feature flag
```
