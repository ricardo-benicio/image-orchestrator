# Instrução para Superpower — Ajustes técnicos no projeto `image-orchestrator`

Você é o agente responsável por ajustar tecnicamente o projeto **image-orchestrator** para deixá-lo mais robusto, seguro e preparado para integração com o CRM Imobiliário.

Repositório:

```text
https://github.com/ricardo-benicio/image-orchestrator
```

Aplicação publicada:

```text
https://image-orchestrator.up.railway.app
```

## Objetivo principal

Melhorar o projeto **image-orchestrator** antes da integração definitiva com o CRM.

O foco desta tarefa é endurecer o MVP existente, corrigindo lacunas técnicas importantes em:

```text
validação de payload
transições de status
readiness
segurança
processamento de imagem
storage
webhook
logs
testes
documentação
```

Nesta etapa, o escopo é **somente o projeto image-orchestrator**. Não alterar o CRM Imobiliário agora.

---

## Contexto técnico

O projeto possui dois serviços principais:

```text
orchestrator-api:
  API Node/Express
  PostgreSQL para estado dos jobs
  Redis/BullMQ para fila
  endpoints públicos /api/v1/image-jobs
  endpoints internos /internal/jobs/:id/status

image-worker:
  Worker Node
  BullMQ
  Sharp/libvips
  download da imagem original
  validação
  processamento
  upload para S3/storage
  reporte de status para API
```

O fluxo esperado é:

```text
CRM cria job na API
API persiste job no PostgreSQL
API enfileira no Redis/BullMQ
Worker processa imagem
Worker reporta resultado para API interna
API dispara webhook para o CRM
CRM atualiza status local
```

Hoje o projeto já tem uma base funcional, mas ainda precisa melhorar bastante antes de produção.

---

# Escopo de implementação

## 1. Fortalecer validação do payload da API

Arquivo provável:

```text
orchestrator-api/src/routes/imageJobs.js
```

Criar uma camada de validação mais forte para `POST /api/v1/image-jobs`.

Validar obrigatoriamente:

```text
source.system
source.image_id
source.entity_type
source.entity_id
source.original_url
output.path
output.format
callback.url
```

Validar regras:

```text
source.system deve aceitar inicialmente apenas "c2s-crm"
source.entity_type deve aceitar apenas "property" e "building"
output.format deve aceitar apenas "webp", "jpeg" e "png"
output.quality deve ser número entre 1 e 100, quando informado
output.max_width deve ser número positivo e respeitar limite máximo configurado
output.without_enlargement deve ser boolean, quando informado
watermark.enabled deve ser boolean, quando informado
watermark.logo_url deve ser obrigatório se watermark.enabled=true
watermark.position deve aceitar apenas:
  top_left
  top_center
  top_right
  middle_left
  center
  middle_right
  bottom_left
  bottom_center
  bottom_right
watermark.opacity deve ser número entre 0 e 1
callback.url deve ser URL válida
source.original_url deve ser URL válida
```

Criar helper ou módulo separado para validação, por exemplo:

```text
orchestrator-api/src/validators/imageJobValidator.js
```

Padronizar erro de validação:

```json
{
  "error": {
    "code": "INVALID_PAYLOAD",
    "message": "Descrição clara do erro",
    "details": []
  }
}
```

Evitar `500` para erro de payload inválido. Payload inválido deve retornar `400` ou `422`, conforme o caso.

---

## 2. Criar regras seguras de transição de status

Arquivo provável:

```text
orchestrator-api/src/services/jobService.js
```

Hoje o status pode ser atualizado de forma muito aberta. Criar proteção para evitar transições inválidas.

Estados esperados:

```text
queued
processing
completed
failed
cancelled
callback_failed
```

Transições permitidas:

```text
queued -> processing
queued -> cancelled
processing -> completed
processing -> failed
processing -> cancelled, se for suportado
failed -> queued, somente via retry
completed -> estado final, não pode mudar
cancelled -> estado final, não pode mudar
callback_failed -> estado final operacional, não deve virar completed automaticamente
```

Implementar função de domínio, por exemplo:

```text
canTransition(currentStatus, nextStatus)
```

Se uma transição inválida for solicitada, retornar erro controlado em vez de atualizar direto.

Exemplo:

```json
{
  "error": {
    "code": "INVALID_STATUS_TRANSITION",
    "message": "Cannot transition from completed to processing"
  }
}
```

Ajustar também:

```text
retryJob:
  só permitir retry se status atual for failed

cancelJob:
  não permitir cancelar completed, failed, cancelled ou callback_failed

updateJobStatus:
  respeitar transições válidas
  não sobrescrever status final
```

---

## 3. Melhorar o `/ready`

Arquivo provável:

```text
orchestrator-api/src/routes/health.js
```

Hoje o `/ready` valida apenas PostgreSQL.

Alterar para validar:

```text
PostgreSQL
Redis/BullMQ
variáveis obrigatórias da API
```

Variáveis obrigatórias da API:

```text
DATABASE_URL
REDIS_URL
API_BEARER_TOKEN
INTERNAL_TOKEN
IMAGE_WEBHOOK_SECRET
```

O retorno deve indicar claramente cada dependência:

```json
{
  "status": "ok",
  "postgres": true,
  "redis": true,
  "config": true
}
```

Se algo falhar, retornar `503`:

```json
{
  "status": "error",
  "postgres": true,
  "redis": false,
  "config": true
}
```

Evitar expor valores de secrets. Apenas indicar se estão presentes ou ausentes.

---

## 4. Melhorar validação de imagem no worker

Arquivos prováveis:

```text
image-worker/src/worker.js
image-worker/src/processor/mimeValidator.js
image-worker/src/processor/imageProcessor.js
```

Adicionar validação real de dimensão e pixels antes do processamento final.

Regras:

```text
MAX_FILE_SIZE_MB controla tamanho máximo em bytes
MAX_DIMENSION_PX controla largura/altura máxima
imagem inválida retorna INVALID_IMAGE
imagem acima do tamanho retorna FILE_TOO_LARGE
imagem acima da dimensão retorna FILE_TOO_LARGE
formato não suportado retorna UNSUPPORTED_FORMAT ou INVALID_IMAGE
```

Usar `sharp(buffer).metadata()` para validar:

```text
width
height
format
size
```

Também proteger contra imagens muito grandes em pixels totais:

```text
width * height não pode passar limite seguro
```

Criar helper, por exemplo:

```text
image-worker/src/processor/imageValidator.js
```

---

## 5. Melhorar padronização de erros do worker

Hoje alguns erros podem virar `PROCESSING_ERROR` genérico.

Criar uma classe ou helper de erro, por exemplo:

```text
ImageProcessingError
```

Com códigos padronizados:

```text
SOURCE_NOT_FOUND
INVALID_IMAGE
UNSUPPORTED_FORMAT
DOWNLOAD_TIMEOUT
UPLOAD_FAILED
WATERMARK_FAILED
PROCESSING_TIMEOUT
URL_NOT_ALLOWED
FILE_TOO_LARGE
PROCESSING_ERROR
```

Garantir que o worker reporte para a API:

```json
{
  "status": "failed",
  "error": {
    "code": "FILE_TOO_LARGE",
    "message": "Image exceeds maximum allowed size"
  }
}
```

Evitar depender apenas de `err.message` para identificar código.

---

## 6. Melhorar proteção SSRF e URL safety

Arquivo provável:

```text
image-worker/src/processor/ssrf.js
```

A proteção atual já valida allowlist e IP privado, mas precisa endurecer.

Ajustar para validar:

```text
protocolo permitido: http e https
bloquear file://, ftp:// e outros protocolos
bloquear localhost
bloquear 0.0.0.0
bloquear IPv6 local/private
bloquear redirects para fora da allowlist
bloquear IP privado após DNS lookup
```

Se o `fetch` seguir redirects automaticamente, revisar forma de impedir redirect inseguro. Preferir `redirect: "manual"` e validar o `location` antes de continuar, se implementar follow manual.

Criar testes para:

```text
URL permitida
host fora da allowlist
IP privado
localhost
protocolo inválido
redirect inseguro
```

---

## 7. Mascarar URLs sensíveis em logs

Presigned URLs podem carregar credenciais temporárias na query string.

Criar helper para mascarar URLs antes de logar:

```text
sanitizeUrlForLog(url)
```

Exemplo:

```text
https://bucket.s3.amazonaws.com/path/photo.jpg?X-Amz-Signature=...
```

Deve virar:

```text
https://bucket.s3.amazonaws.com/path/photo.jpg?[masked]
```

Aplicar em logs da API e do worker sempre que houver URL de origem, URL de logo ou callback.

Nunca logar:

```text
API_BEARER_TOKEN
INTERNAL_TOKEN
IMAGE_WEBHOOK_SECRET
STORAGE_ACCESS_KEY
STORAGE_SECRET_KEY
query string de presigned URL
```

---

## 8. Melhorar storage e retorno de URL processada

Arquivo provável:

```text
image-worker/src/storage/s3Client.js
```

Hoje o retorno da URL processada parece assumir bucket público no formato S3 padrão.

Melhorar para suportar:

```text
CDN_BASE_URL opcional
STORAGE_PUBLIC_BASE_URL opcional
S3 endpoint customizado opcional
retorno de processed_url
retorno de processed_key na metadata
```

Regras:

```text
se STORAGE_PUBLIC_BASE_URL ou CDN_BASE_URL existir:
  processed_url = base_url + output.path

senão:
  manter URL S3 padrão como fallback
```

Adicionar na metadata:

```json
{
  "output_path": "images/processed/property-456/photo-123.webp"
}
```

---

## 9. Melhorar metadata de resultado

Hoje a metadata está básica.

Adicionar metadata mais útil:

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

A API deve persistir essa metadata e retornar em `GET /api/v1/image-jobs/:id`.

---

## 10. Melhorar controle de cancelamento

Hoje a API pode marcar como `cancelled`, mas o worker pode já estar processando.

Ajustar comportamento:

```text
antes de processar, worker deve consultar se job ainda pode ser processado
antes de fazer upload, worker deve checar se job foi cancelado
API não deve aceitar completed/failed se job já está cancelled
```

Se for muito custoso consultar a API várias vezes, no mínimo garantir na API que `cancelled` é estado final e não pode ser sobrescrito por `completed`.

---

## 11. Melhorar webhook

Arquivo provável:

```text
orchestrator-api/src/services/webhookService.js
```

A implementação atual faz retry com `setTimeout` em memória. Para MVP isso pode passar, mas é frágil em Railway.

Implementar pelo menos uma melhoria intermediária:

```text
registrar callback_failed de forma clara
salvar último erro/status HTTP do callback
salvar tentativas de callback, se possível
não bloquear fluxo principal da API
```

Se possível, criar evolução melhor:

```text
fila BullMQ separada para webhook deliveries
retry persistente no Redis
backoff controlado pela fila
job separado para entregar webhook
```

Se a fila de webhook for grande demais para esta etapa, documentar como TODO técnico e criar estrutura mínima para futura evolução.

---

## 12. Melhorar autenticação

Arquivo provável:

```text
orchestrator-api/src/middleware/auth.js
```

Melhorar autenticação Bearer:

```text
validar formato "Bearer <token>"
usar comparação constant-time
não vazar motivo detalhado
retornar 401 padrão
```

Criar helper seguro:

```text
safeCompareToken(received, expected)
```

Evitar comparação simples `token !== process.env[...]`.

---

## 13. Criar testes

Adicionar ou ajustar testes unitários e de integração.

Cobrir pelo menos:

### API

```text
POST /api/v1/image-jobs sem token -> 401
POST /api/v1/image-jobs sem Idempotency-Key -> 400
POST /api/v1/image-jobs com payload inválido -> 400/422
POST /api/v1/image-jobs com formato inválido -> 422
POST /api/v1/image-jobs válido -> 201
POST /api/v1/image-jobs com mesma Idempotency-Key -> 200
GET /api/v1/image-jobs/:id inexistente -> 404
retry em job failed -> 200
retry em job completed -> 409
cancel em job queued -> 200
cancel em job completed -> 409
transição inválida de status não deve sobrescrever estado final
/ready retorna 503 quando Redis ou config falha
```

### Worker

```text
valida JPEG
valida PNG
valida WebP
rejeita arquivo inválido
rejeita imagem acima de bytes
rejeita imagem acima de dimensão
aplica watermark com posição correta
aplica opacity
gera webp
gera jpeg
gera png
bloqueia URL fora da allowlist
bloqueia IP privado
bloqueia protocolo inválido
```

### Webhook

```text
gera assinatura HMAC correta
não loga secret
monta payload completed
monta payload failed
marca callback_failed quando falha
```

Rodar:

```bash
npm test
npm run test:unit
npm run test:integration
```

Nos diretórios corretos:

```text
orchestrator-api
image-worker
```

---

## 14. Atualizar documentação

Atualizar os documentos em `/docs` para refletir o comportamento real depois das alterações.

Arquivos prováveis:

```text
docs/api-contract.md
docs/webhook-contract.md
docs/security.md
docs/deployment.md
docs/architecture.md
docs/decisions.md
```

Documentar:

```text
novas validações
novos erros
metadata atualizada
status callback_failed
limitações do batch
readiness atualizado
variáveis novas
STORAGE_PUBLIC_BASE_URL ou CDN_BASE_URL
regras de transição de status
limites de dimensão/pixels
```

---

# Prioridade de execução

Executar em fases.

## Fase 1 — Segurança e consistência mínima

Implementar primeiro:

```text
validação forte de payload
regras de transição de status
auth com constant-time compare
ready com PostgreSQL + Redis + config
logs com URL mascarada
```

Essa fase é obrigatória.

## Fase 2 — Worker mais seguro

Implementar:

```text
validação de dimensão
validação de pixels totais
erros padronizados
SSRF mais forte
metadata ampliada
```

Essa fase é obrigatória.

## Fase 3 — Storage e webhook

Implementar:

```text
STORAGE_PUBLIC_BASE_URL/CDN_BASE_URL
processed_key na metadata
melhor registro de callback_failed
preparação para webhook retry persistente
```

Essa fase é obrigatória, mas a fila de webhook pode ficar como TODO se for muito grande.

## Fase 4 — Testes e documentação

Implementar:

```text
testes API
testes worker
testes auth
testes validação
testes transição de status
testes SSRF
docs atualizados
```

Essa fase é obrigatória.

---

# Restrições

Não fazer nesta tarefa:

```text
não alterar o CRM Imobiliário
não criar endpoint batch completo se isso atrasar o MVP
não mexer em secrets reais
não commitar tokens
não remover documentação existente sem substituir por versão melhor
não mudar o contrato público sem atualizar docs e testes
não depender de serviço externo real em testes unitários
```

Pode criar:

```text
helpers
validators
services
testes
migrations novas, se necessário
documentação
TODOs técnicos claros
```

---

# Entrega esperada

Ao final, entregar um relatório com:

```text
arquivos alterados
novos arquivos criados
testes adicionados
testes executados
resultado dos testes
o que foi corrigido
o que ficou pendente
riscos restantes
próximo passo recomendado para integração com CRM
```

Também criar um arquivo de resumo dentro do projeto:

```text
docs/plans/image-orchestrator/hardening-summary.md
```

Esse arquivo deve conter:

```text
resumo das melhorias feitas
decisões técnicas
pontos que ainda precisam evoluir
checklist para integração com CRM
```

---

# Critérios de aceite

A tarefa será considerada concluída quando:

```text
payload inválido não quebra a API com 500
status final não é sobrescrito indevidamente
/ready detecta falha de Redis/config
worker rejeita imagem inválida, grande ou insegura
SSRF está mais protegido
logs não expõem URLs presigned completas
auth usa comparação segura
metadata retorna informações úteis ao CRM
storage suporta base URL pública/CDN
testes principais passam
documentação reflete o comportamento real
```

---

# Observação importante

O objetivo não é deixar perfeito para escala máxima ainda. O objetivo é transformar o projeto em um **MVP confiável e seguro o suficiente** para iniciar a integração com o CRM Imobiliário.

Depois dessa etapa, a próxima tarefa natural será implementar o lado do CRM:

```text
client para chamar API
tabela local image_processing_jobs
webhook /webhooks/image-processing
reconciliação
UI de status
feature flag
fallback para processamento legado
```

