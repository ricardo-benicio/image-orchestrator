# Documentação Inicial - C2S Image Orchestrator

## 1. Objetivo deste documento

Este documento serve como material inicial para discussão com o agente Dev e para orientar a criação das documentações externas da solução.

A proposta é criar uma aplicação externa de processamento de imagens, hospedada na Hetzner, para que o CRM principal continue executando apenas as regras normais do sistema, sem consumir CPU/RAM com manipulação de fotos, aplicação de marca d'água, redimensionamento ou compressão.

---

## 2. Decisão arquitetural principal

A decisão central é:

> O CRM não processa imagens. Todo processamento de foto, marca d'água, resize, compressão e geração de versões otimizadas será feito por uma aplicação externa, acessada via API e hospedada na Hetzner.

O CRM deve atuar apenas como cliente/orquestrador de negócio:

- registra a foto original;
- cria solicitação de processamento;
- salva status do job;
- exibe estado "processando";
- recebe webhook de conclusão;
- passa a exibir a imagem processada.

A aplicação externa deve atuar como plataforma de mídia:

- recebe requisições do CRM;
- cria jobs de processamento;
- controla fila;
- processa imagens;
- aplica marca d'água;
- gera versões otimizadas;
- salva resultado no storage;
- retorna status para o CRM.

---

## 3. Nome sugerido da solução

Nome recomendado:

**C2S Image Orchestrator**

Outras opções:

- C2S Image Processor
- C2S Media Engine
- C2S Watermark API
- C2S Image Gateway

Recomendação: usar **C2S Image Orchestrator**, porque a solução não ficará limitada a marca d'água. No futuro pode processar thumbnails, WebP, compressão, metadados, cache, CDN e outras transformações.

---

## 4. Contexto do problema

O sistema atual precisa lidar com fotos e marca d'água. Esse tipo de processamento pode consumir bastante:

- CPU;
- memória RAM;
- I/O de disco;
- tempo de resposta da requisição;
- recursos do servidor principal;
- estabilidade da aplicação principal.

A intenção é evitar que o servidor do CRM fique sobrecarregado quando houver processamento de imagens.

O desenho alvo é:

```text
CRM principal:
  - roda fluxo normal do sistema
  - não processa imagem pesada

Hetzner:
  - recebe jobs via API
  - processa imagem
  - aplica marca d'água
  - devolve resultado
```

---

## 5. Arquitetura proposta

```mermaid
flowchart LR
    A[CRM Principal] -->|POST /api/v1/image-jobs| B[API Orquestradora - Hetzner]
    B --> C[(Banco de Jobs)]
    B --> D[(Fila de Processamento)]
    D --> E[Worker Node.js + Sharp]
    E --> F[Baixa Foto Original]
    E --> G[Aplica Marca d'Água]
    E --> H[Resize / Compressão / WebP]
    H --> I[(Storage/CDN)]
    E --> J[Webhook de Conclusão]
    J --> A
```

---

## 6. Componentes da solução

### 6.1 CRM principal

Responsabilidades:

- manter regras de negócio do sistema;
- registrar a imagem original;
- chamar API externa da Hetzner;
- salvar o `job_id` retornado;
- controlar status da imagem;
- receber webhook de conclusão ou falha;
- exibir imagem processada quando estiver pronta.

O CRM não deve:

- aplicar marca d'água;
- comprimir imagem;
- redimensionar imagem;
- converter imagem para WebP;
- abrir imagem em memória para manipulação pesada.

---

### 6.2 API Orquestradora na Hetzner

Responsabilidades:

- expor endpoints HTTP para o CRM;
- autenticar requisições;
- validar payloads;
- criar jobs;
- garantir idempotência;
- inserir jobs na fila;
- consultar status;
- permitir retry;
- receber eventos internos dos workers;
- chamar webhook do CRM;
- registrar logs e métricas.

Stack sugerida:

```text
.NET 8 ou .NET 9
ASP.NET Core Web API
PostgreSQL
Redis
Docker
Nginx
```

A API Orquestradora é o cérebro do processamento. Ela não precisa obrigatoriamente processar imagem diretamente. Seu papel principal é controlar jobs, fila, estado e comunicação com o CRM.

---

### 6.3 Worker de Processamento de Imagens

Responsabilidades:

- consumir jobs da fila;
- baixar a imagem original;
- validar MIME type e tamanho;
- aplicar marca d'água;
- redimensionar;
- comprimir;
- converter para formato final;
- salvar resultado;
- reportar sucesso ou falha.

Stack sugerida:

```text
Node.js 20+
Sharp
libvips
Redis consumer
Docker
```

Motivo para usar Node.js + Sharp:

- excelente desempenho para manipulação de imagem;
- baixo consumo de memória comparado a soluções mais pesadas;
- suporte a streams;
- suporte a resize, composite, WebP, JPEG, PNG e metadados;
- bom encaixe para workers especializados.

---

### 6.4 Storage

A solução pode usar:

- Amazon S3;
- Google Cloud Storage;
- storage atual do sistema;
- MinIO, caso seja necessário ambiente local;
- CDN na frente do storage para entrega pública.

Sugestão de organização:

```text
/images/originals/
/images/processed/
/images/thumbnails/
/images/failures/
```

Exemplo:

```text
original:
  images/originals/property-123/photo-001.jpg

processed:
  images/processed/property-123/photo-001.webp

thumbnail:
  images/thumbnails/property-123/photo-001.webp
```

---

## 7. Fluxo principal

### 7.1 Envio de foto

```text
1. Usuário envia ou registra foto no CRM.
2. CRM salva a foto original no storage.
3. CRM cria um registro da imagem no banco.
4. CRM chama a API da Hetzner.
5. API da Hetzner cria um job.
6. API retorna job_id e status queued.
7. CRM salva job_id e status pending/queued.
8. Worker processa a imagem fora do CRM.
9. Worker salva imagem final.
10. API/Worker chama webhook do CRM.
11. CRM atualiza status para completed.
12. CRM passa a exibir a URL processada.
```

---

## 8. Contrato inicial da API

### 8.1 Criar job de processamento

```http
POST /api/v1/image-jobs
Authorization: Bearer <token>
Idempotency-Key: crm-photo-123-watermark-v1
Content-Type: application/json
```

Payload sugerido:

```json
{
  "source": {
    "system": "c2s-crm",
    "image_id": "123",
    "entity_type": "property",
    "entity_id": "456",
    "original_url": "https://storage.example.com/images/originals/property-456/photo-123.jpg"
  },
  "output": {
    "path": "images/processed/property-456/photo-123.webp",
    "format": "webp",
    "quality": 82,
    "max_width": 1600,
    "without_enlargement": true
  },
  "watermark": {
    "template": "default-v1",
    "position": "bottom-right",
    "opacity": 0.35
  },
  "callback": {
    "url": "https://crm.example.com/webhooks/image-processing"
  }
}
```

Resposta:

```json
{
  "job_id": "img_job_01HX000000000000000000",
  "status": "queued",
  "message": "Image processing job queued successfully"
}
```

---

### 8.2 Consultar job

```http
GET /api/v1/image-jobs/{job_id}
Authorization: Bearer <token>
```

Resposta:

```json
{
  "job_id": "img_job_01HX000000000000000000",
  "status": "completed",
  "source_image_id": "123",
  "processed_url": "https://cdn.example.com/images/processed/property-456/photo-123.webp",
  "created_at": "2026-06-18T10:00:00Z",
  "started_at": "2026-06-18T10:00:02Z",
  "completed_at": "2026-06-18T10:00:05Z",
  "error": null
}
```

---

### 8.3 Retry de job

```http
POST /api/v1/image-jobs/{job_id}/retry
Authorization: Bearer <token>
```

Resposta:

```json
{
  "job_id": "img_job_01HX000000000000000000",
  "status": "queued",
  "message": "Image processing job requeued successfully"
}
```

---

## 9. Webhook para o CRM

Quando o processamento finalizar, a aplicação da Hetzner deve chamar o CRM.

```http
POST /webhooks/image-processing
Content-Type: application/json
X-C2S-Signature: <hmac-sha256>
X-C2S-Event: image.processing.completed
```

Payload de sucesso:

```json
{
  "event": "image.processing.completed",
  "job_id": "img_job_01HX000000000000000000",
  "source_image_id": "123",
  "status": "completed",
  "processed_url": "https://cdn.example.com/images/processed/property-456/photo-123.webp",
  "metadata": {
    "width": 1600,
    "height": 900,
    "format": "webp",
    "size_bytes": 184231,
    "quality": 82,
    "watermark_template": "default-v1"
  },
  "processed_at": "2026-06-18T10:00:05Z"
}
```

Payload de falha:

```json
{
  "event": "image.processing.failed",
  "job_id": "img_job_01HX000000000000000000",
  "source_image_id": "123",
  "status": "failed",
  "error": {
    "code": "INVALID_IMAGE",
    "message": "The source file is not a valid image"
  },
  "processed_at": "2026-06-18T10:00:05Z"
}
```

---

## 10. Modelo de dados sugerido no CRM

Adicionar campos na tabela que representa a foto ou criar uma tabela separada para processamento.

### Opção A - Campos na tabela de fotos

```text
image_processing_status
image_processing_job_id
original_image_url
processed_image_url
image_processing_error
image_processed_at
```

### Opção B - Tabela separada

```text
image_processing_jobs
  id
  image_id
  external_job_id
  status
  original_url
  processed_url
  error_code
  error_message
  requested_at
  started_at
  completed_at
  created_at
  updated_at
```

Recomendação inicial: usar tabela separada se o domínio de imagem puder crescer. Isso facilita histórico, retry, auditoria e suporte.

---

## 11. Status possíveis

```text
created
queued
processing
completed
failed
cancelled
```

Mapeamento no CRM:

```text
created/queued/processing -> "Processando imagem"
completed -> exibir imagem final
failed -> exibir fallback + permitir reprocessar
```

---

## 12. Idempotência

O sistema precisa evitar processamento duplicado.

Usar header:

```http
Idempotency-Key: crm-photo-123-watermark-v1
```

Regra:

- se o mesmo `Idempotency-Key` chegar novamente;
- e já existir job ativo ou concluído;
- a API deve retornar o job existente;
- não deve criar novo processamento desnecessário.

Exemplo de chave:

```text
crm:{image_id}:watermark:{template_version}:output:{format}
```

---

## 13. Segurança

Requisitos mínimos:

- autenticação entre CRM e API da Hetzner via Bearer Token ou mTLS;
- assinatura HMAC nos webhooks;
- validação de domínio/URL de origem;
- limite de tamanho de arquivo;
- validação de MIME type real;
- proteção contra SSRF;
- logs sem dados sensíveis;
- credenciais em secrets;
- acesso mínimo ao storage;
- timeout por job;
- retry controlado;
- auditoria de falhas.

Assinatura recomendada para webhook:

```text
HMAC-SHA256(secret, raw_body)
```

Header:

```http
X-C2S-Signature: sha256=<hash>
```

---

## 14. Tratamento de erros

O erro de uma imagem não pode derrubar toda a fila.

Cada job deve registrar:

```text
status
error_code
error_message
attempts
last_attempt_at
```

Erros esperados:

```text
SOURCE_NOT_FOUND
INVALID_IMAGE
UNSUPPORTED_FORMAT
DOWNLOAD_TIMEOUT
UPLOAD_FAILED
WATERMARK_FAILED
PROCESSING_TIMEOUT
CALLBACK_FAILED
```

Estratégia:

- retry automático para erro temporário;
- falha definitiva para imagem inválida;
- dead-letter queue para jobs problemáticos;
- endpoint de retry manual;
- painel ou relatório de falhas.

---

## 15. Observabilidade

A aplicação externa precisa reportar:

- tempo médio por imagem;
- tempo médio por job;
- fila atual;
- quantidade de jobs por status;
- CPU;
- RAM;
- disco;
- falhas por tipo;
- tentativas de retry;
- callbacks com falha;
- throughput por minuto.

Endpoints sugeridos:

```http
GET /health
GET /ready
GET /metrics
```

Logs estruturados:

```json
{
  "event": "image_job_completed",
  "job_id": "img_job_01HX000000000000000000",
  "image_id": "123",
  "duration_ms": 3021,
  "output_size_bytes": 184231,
  "status": "completed"
}
```

---

## 16. Infraestrutura inicial na Hetzner

### MVP com Docker Compose

```text
Hetzner VPS
  - Nginx
  - orchestrator-api (.NET)
  - image-worker (Node.js + Sharp)
  - Redis
  - PostgreSQL
```

Exemplo de serviços:

```yaml
services:
  nginx:
    image: nginx:alpine

  orchestrator-api:
    build: ./orchestrator-api
    environment:
      - DATABASE_URL=${DATABASE_URL}
      - REDIS_URL=${REDIS_URL}
      - WEBHOOK_SECRET=${WEBHOOK_SECRET}

  image-worker:
    build: ./image-worker
    environment:
      - REDIS_URL=${REDIS_URL}
      - STORAGE_ACCESS_KEY=${STORAGE_ACCESS_KEY}
      - STORAGE_SECRET_KEY=${STORAGE_SECRET_KEY}

  redis:
    image: redis:7-alpine

  postgres:
    image: postgres:16-alpine
```

---

## 17. Estrutura sugerida do repositório

```text
c2s-image-orchestrator/
  README.md
  docker-compose.yml
  .env.example

  docs/
    architecture.md
    api-contract.md
    webhook-contract.md
    deployment.md
    security.md
    decisions.md

  orchestrator-api/
    src/
      Controllers/
      Services/
      Jobs/
      Webhooks/
      Security/
      Persistence/
    tests/

  image-worker/
    src/
      queue/
      image/
      watermark/
      storage/
      callbacks/
      observability/
    tests/

  infra/
    nginx/
    scripts/
```

---

## 18. Documentações externas que precisam ser criadas

### 18.1 `architecture.md`

Deve explicar:

- problema;
- solução;
- componentes;
- fluxo;
- diagrama;
- responsabilidades;
- limites do CRM;
- limites da aplicação externa.

### 18.2 `api-contract.md`

Deve conter:

- endpoints;
- payloads;
- respostas;
- status code;
- erros;
- exemplos de requisição.

### 18.3 `webhook-contract.md`

Deve conter:

- eventos;
- payloads;
- assinatura HMAC;
- retries;
- segurança;
- idempotência no recebimento.

### 18.4 `deployment.md`

Deve conter:

- como subir na Hetzner;
- Docker Compose;
- variáveis de ambiente;
- Nginx;
- TLS;
- backup;
- logs;
- health check.

### 18.5 `decisions.md`

Deve conter ADRs:

- por que processamento externo;
- por que Hetzner;
- por que .NET no orquestrador;
- por que Node.js + Sharp no worker;
- por que Redis;
- por que webhook assíncrono.

---

## 19. Pontos para decidir com o agente Dev

### 19.1 Onde a imagem original fica?

Opções:

- CRM envia URL pública temporária;
- CRM envia Presigned URL;
- CRM envia binário da imagem para a API;
- API da Hetzner acessa diretamente o storage.

Recomendação inicial:

```text
CRM salva original no storage e envia Presigned URL para a Hetzner.
```

---

### 19.2 Onde a imagem processada será salva?

Opções:

- mesmo storage do CRM;
- storage dedicado para mídia;
- bucket/pasta separada;
- CDN na frente.

Recomendação inicial:

```text
Salvar no mesmo storage, mas em prefixo separado: /processed.
```

---

### 19.3 Quem chama o webhook?

Opções:

- worker chama diretamente o CRM;
- API orquestradora chama o CRM após receber resultado do worker.

Recomendação inicial:

```text
API orquestradora chama o CRM.
```

Motivo: centraliza segurança, retry, logs e contrato externo.

---

### 19.4 O worker deve ser separado da API?

Opções:

- API e worker no mesmo processo;
- API .NET separada e worker Node.js separado.

Recomendação inicial:

```text
Separar API e worker.
```

Motivo: permite escalar processamento sem escalar API.

---

### 19.5 Fila: Redis ou RabbitMQ?

Opções:

- Redis + BullMQ;
- RabbitMQ;
- banco relacional;
- fila própria.

Recomendação inicial:

```text
Redis + BullMQ para MVP.
```

Ponto de atenção: se o orquestrador for .NET e a fila for BullMQ, o produtor/consumidor precisa ser bem definido. Alternativas:

- .NET grava job no banco e worker Node.js busca jobs;
- .NET publica mensagem Redis em formato próprio;
- usar RabbitMQ para integração mais neutra;
- fazer orquestrador também em Node.js para simplificar.

Decisão pendente.

---

### 19.6 .NET + Node.js ou apenas Node.js?

Opção A:

```text
.NET API + Node.js Worker
```

Prós:

- separa bem orquestração e processamento;
- bom para arquitetura corporativa;
- .NET forte para APIs, segurança e observabilidade.

Contras:

- duas stacks;
- mais complexidade de build/deploy.

Opção B:

```text
Node.js API + Node.js Worker
```

Prós:

- stack única;
- integração mais simples com BullMQ;
- menor esforço de MVP.

Contras:

- talvez fuja da ideia inicial de ter .NET no orquestrador.

Decisão pendente.

Recomendação prática:

```text
Se a equipe quer velocidade: Node.js API + Node.js Worker.
Se a equipe quer arquitetura mais corporativa: .NET API + Node.js Worker.
```

---

### 19.7 A marca d'água será fixa ou dinâmica?

Opções:

- imagem PNG fixa;
- SVG dinâmico;
- marca com dados do imóvel;
- marca com ID rastreável;
- marca diferente para imagem pública/interna.

Recomendação inicial:

```text
SVG dinâmico com template versionado.
```

Exemplo:

```text
logo + nome da imobiliária + ID do imóvel + data/hash curto
```

---

### 19.8 O processamento será imediato ou em lote?

Decisão atual:

```text
Sempre externo, independentemente da quantidade de fotos.
```

Ponto ainda aberto:

```text
A API processará cada foto como job individual ou aceitará batch?
```

Recomendação:

```text
Suportar os dois:
- single image job para fluxo normal;
- batch job para reprocessamentos e migrações.
```

---

## 20. Critérios de aceite em ATDD

```gherkin
Funcionalidade: Processar imagens fora do CRM

  Cenário: Criar job de processamento ao cadastrar foto
    Dado que uma foto foi cadastrada no CRM
    Quando o CRM salvar a imagem original
    Então o CRM deve chamar a API externa de imagens
    E deve salvar o job_id retornado
    E deve marcar a imagem como "processing"

  Cenário: Processamento concluído com sucesso
    Dado que existe uma imagem com status "processing"
    Quando a API externa concluir o processamento
    E enviar o webhook de sucesso
    Então o CRM deve validar a assinatura do webhook
    E atualizar a imagem para "completed"
    E salvar a URL da imagem processada

  Cenário: Processamento com falha
    Dado que existe uma imagem com status "processing"
    Quando a API externa enviar webhook de falha
    Então o CRM deve atualizar a imagem para "failed"
    E salvar o código e a mensagem do erro
    E permitir retry manual

  Cenário: Requisição duplicada
    Dado que o CRM já enviou um job com a mesma Idempotency-Key
    Quando o CRM enviar a mesma requisição novamente
    Então a API externa deve retornar o job existente
    E não deve criar um processamento duplicado

  Cenário: CRM não processa imagem localmente
    Dado que uma imagem precisa de marca d'água
    Quando o fluxo de cadastro for executado
    Então nenhuma manipulação pesada de imagem deve ocorrer no servidor do CRM
    E todo processamento deve ser delegado à aplicação externa
```

---

## 21. Plano inicial de implementação

### Fase 1 - Documento e decisão

- validar arquitetura;
- decidir stack final;
- decidir storage;
- decidir contrato de API;
- decidir modelo de dados no CRM;
- criar ADRs.

### Fase 2 - MVP da API externa

- criar repositório;
- criar API de criação de job;
- criar persistência de jobs;
- criar health check;
- criar autenticação simples;
- criar Docker Compose.

### Fase 3 - Worker de imagem

- criar worker Node.js;
- integrar Sharp;
- baixar imagem;
- aplicar marca d'água;
- gerar WebP;
- salvar resultado;
- reportar status.

### Fase 4 - Integração com CRM

- criar client HTTP no CRM;
- criar tabela/campos de processamento;
- disparar job no cadastro/alteração de foto;
- criar endpoint de webhook;
- atualizar status no CRM.

### Fase 5 - Segurança e resiliência

- HMAC no webhook;
- Idempotency-Key;
- retry;
- timeout;
- logs;
- métricas;
- dead-letter queue.

### Fase 6 - Documentações externas

- `architecture.md`;
- `api-contract.md`;
- `webhook-contract.md`;
- `deployment.md`;
- `security.md`;
- `decisions.md`.

---

## 22. Riscos e cuidados

### 22.1 Latência

Como o processamento será externo, a foto pode não ficar pronta imediatamente.

Mitigação:

- usar status visual no CRM;
- processar de forma assíncrona;
- exibir placeholder ou original temporariamente;
- atualizar tela quando pronto.

### 22.2 Falha de comunicação

CRM pode chamar API e a API pode estar indisponível.

Mitigação:

- retry no CRM;
- status `pending_external_processing`;
- job de reenvio;
- alertas.

### 22.3 Falha de webhook

A API pode processar a imagem, mas falhar ao avisar o CRM.

Mitigação:

- retry de webhook;
- endpoint de consulta de status;
- rotina de reconciliação no CRM.

### 22.4 Segurança de URLs

Evitar que a API baixe qualquer URL externa.

Mitigação:

- aceitar apenas domínios permitidos;
- preferir Presigned URLs;
- bloquear IPs internos;
- validar MIME type;
- limitar tamanho.

### 22.5 Custo e recursos da Hetzner

O worker pode consumir CPU/RAM em picos.

Mitigação:

- fila com concorrência controlada;
- limite por worker;
- escalar horizontalmente;
- monitorar CPU/RAM;
- limitar tamanho e resolução.

---

## 23. Perguntas objetivas para o agente Dev responder

1. O CRM atual está em Ruby on Rails, Node, PHP ou outra stack?
2. Onde as fotos originais são salvas hoje?
3. O storage atual permite Presigned URL?
4. A imagem processada deve substituir a original ou criar uma nova versão?
5. A marca d'água atual é PNG, SVG ou gerada dinamicamente?
6. A marca d'água deve ser visível em todas as imagens?
7. Existe diferença entre foto interna e pública?
8. O CRM já tem estrutura de jobs/fila?
9. O CRM já possui endpoint de webhook?
10. Qual status visual o usuário deve ver enquanto processa?
11. O processamento deve acontecer no upload, na publicação ou sob demanda?
12. O serviço externo precisa suportar batch no MVP?
13. A equipe prefere .NET + Node.js ou Node.js completo?
14. Redis é aceitável na infraestrutura?
15. A Hetzner será VPS única, múltiplas VPS ou instâncias efêmeras?
16. Quem será responsável por monitorar e reiniciar serviços?
17. Precisamos de painel administrativo de jobs?
18. Precisamos de reprocessamento manual por imagem?
19. Quais limites de tamanho/resolução serão aceitos?
20. Qual é o SLA esperado para uma imagem ficar pronta?

---

## 24. Recomendação final

A recomendação é criar o **C2S Image Orchestrator** como uma aplicação externa na Hetzner, acessada via API assíncrona pelo CRM.

Arquitetura recomendada para decisão:

```text
CRM:
  - cliente da API
  - salva status
  - recebe webhook
  - não processa imagem

Hetzner:
  - API Orquestradora
  - fila
  - worker de imagem
  - logs e métricas

Worker:
  - Node.js
  - Sharp/libvips
  - processamento por job
  - marca d'água
  - resize
  - WebP
```

Decisão técnica sugerida:

```text
MVP mais rápido:
  Node.js API + Node.js Worker + Redis + PostgreSQL

MVP mais arquitetural:
  .NET API + Node.js Worker + Redis/RabbitMQ + PostgreSQL
```

Próximo passo recomendado:

> Usar este documento para validar as decisões pendentes com o agente Dev e, depois, gerar as documentações externas definitivas: arquitetura, contrato de API, webhook, deploy, segurança e ADRs.

---

## 25. Respostas do agente Dev (baseadas no código do CRM)

> Levantamento feito sobre o repositório `c2s-crm` (Rails 8). Respostas factuais à Seção 23 e refino das decisões pendentes da Seção 19.

### 25.1 Respostas às perguntas objetivas (Seção 23)

1. **Stack do CRM**: Ruby on Rails 8.0.3 (Puma). Filas via **Sidekiq 7 + Redis** (também `solid_queue` presente). Banco PostgreSQL. RabbitMQ (`bunny`) usado para sync bidirecional (IN-007).

2. **Onde as fotos originais ficam hoje**: ActiveStorage. Produção/staging → **Amazon S3** (`config/storage.yml` service `amazon`, bucket por `AWS_BUCKET_NAME`). Dev → Disk local. O modelo `PropertyPhoto` mantém 3 anexos separados: `upload` (original), `watermarked_upload`, `optimized_upload`. Variants já geram **WebP** (`thumb_small` 100x100, `thumb_medium` 450x300, `display` 1920x1080, `high_quality` 2560x1440).

3. **Storage permite Presigned URL**: Sim (S3 via ActiveStorage). Já há uso de presign/`url_for` em vários services. Recomendação 19.1 (CRM envia Presigned URL) é viável sem mudança de infra.

4. **Processada substitui ou cria versão**: **Cria nova versão.** Hoje original e marca d'água já são anexos distintos. Manter: original intacto, processada como nova. Casa com prefixo `/processed` (19.2).

5. **Marca d'água atual**: **PNG (logo)**. `PropertyWatermarkSetting has_one_attached :logo`. Composição via **MiniMagick `composite`**. Não é SVG dinâmico. A recomendação 19.7 (SVG dinâmico versionado) seria capacidade nova, não o estado atual.

6. **Visível em todas as imagens**: Não — configurável por empresa. `PropertyWatermarkSetting.enabled` default **FALSE**; `position` (enum 9 posições, default `center`), `opacity` (default 0.5), `skip_migrated_properties` opcional. Escopo por `company_id` (multi-tenant).

7. **Diferença foto interna/pública**: Não existe flag interna/pública dedicada. A distinção atual é original vs watermarked vs optimized.

8. **CRM já tem fila/jobs**: **Sim, robusto.** Sidekiq + Redis. Dezenas de jobs/workers de foto e watermark (batch, ultra-optimized, download, retry, scheduler). `WatermarkManager` processa em lotes de 500, com locks Redis e isolamento por empresa.

9. **CRM já tem endpoint de webhook**: **Não.** Nenhuma rota/controller de webhook, nenhum HMAC/`X-C2S-Signature` no código. Precisa ser criado (Fase 4). RabbitMQ existe para sync, mas não há webhook HTTP de entrada.

10. **Status visual durante processamento**: Mapear conforme Seção 11 (`created/queued/processing` → "Processando imagem"). Hoje **não há** campo de status de job externo no `PropertyPhoto` — precisa adicionar (Opção B, tabela separada, recomendada).

11. **Quando processa (upload/publicação/sob demanda)**: Hoje no **upload/cadastro** dispara geração de watermark (existe `attr_accessor :skip_watermark_generation` para pular em migração). Há também reprocessamento em lote (migrações). O serviço externo deve cobrir os mesmos gatilhos.

12. **Batch no MVP**: **Sim, necessário.** O CRM já opera batch pesado (migrações, `WatermarkManager` 500/lote, ultra-optimized batch jobs). API externa deve suportar single **e** batch. Confirma recomendação 19.8.

13. **.NET+Node ou só Node**: Decisão de equipe — sem dado no código. Não há .NET no projeto. CRM já fala Redis/Sidekiq, então integração via fila Redis é natural.

14. **Redis aceitável**: **Sim, já em produção** (Sidekiq, cache, locks de watermark). Redis + BullMQ (19.5) sem atrito de infra.

15. **Hetzner VPS única/múltipla/efêmera**: Sem dado no código. Decisão de infra.

16. **Quem monitora/reinicia**: Sem dado no código. Decisão de time/infra.

17. **Painel admin de jobs**: O IN-008 (Admin Module) já tem padrão de dashboards (migrações, sync, e Épico 15 "Gerenciador de Marca D'água"). Reusar o padrão para jobs de imagem.

18. **Reprocessamento manual por imagem**: Já existe (`retry_failed_photos_job`, redownload jobs, retry de fotos). Manter no novo fluxo (endpoint retry 8.3).

19. **Limites de tamanho/resolução**: No `WatermarkGeneratorService`: `TARGET_SIZE_KB = 2048` (otimiza acima disso), `MAX_DIMENSION = 4096`. `PropertyPhoto` valida tamanho/formato do upload (doc FR-007: mínimo 3 fotos, 7MB máx). Usar esses limites como baseline.

20. **SLA esperado**: Sem dado no código. Decisão de produto.

### 25.2 Refino das decisões pendentes (Seção 19)

| Item | Recomendação confirmada pelo código |
|------|-------------------------------------|
| 19.1 Origem da imagem | Presigned URL S3 — suportado nativamente |
| 19.2 Destino processado | Mesmo bucket S3, prefixo `/processed` — casa com anexos separados e concern `OrganizedStorage` (categoria `images`) |
| 19.3 Quem chama webhook | API orquestradora chama o CRM. **CRM ainda não tem endpoint** → criar com validação HMAC |
| 19.5 Fila | Redis já em produção → Redis + BullMQ sem custo de infra novo |
| Modelo de dados (Seção 10) | Opção B (tabela `image_processing_jobs`) — domínio de imagem já é grande; favorece auditoria/retry que já existem |

### 25.3 Pendências que exigem decisão humana (não há dado no código)

- **13** — .NET + Node vs Node-only (preferência de arquitetura da equipe)
- **15** — Topologia Hetzner (VPS única/múltipla/efêmera)
- **16** — Responsável por monitoramento/restart
- **20** — SLA de prontidão por imagem

### 25.4 Gaps a implementar no CRM (não existem hoje)

- Endpoint de webhook `POST /webhooks/image-processing` com validação **HMAC-SHA256** (`X-C2S-Signature`).
- Persistência de status do job externo (tabela `image_processing_jobs`, Opção B).
- Client HTTP do CRM para a API orquestradora (criação de job + consulta de status).
- Status visual "Processando imagem" no fluxo de exibição de fotos.

---

## 26. Estimativa de implementação

### 26.1 Nível de implementação atual

- **CRM (lado cliente): ~60% da fundação pronta**
  - ✅ Storage S3 + ActiveStorage + variants WebP
  - ✅ Watermark engine (MiniMagick), config por empresa
  - ✅ Filas Sidekiq/Redis + batch/retry/locks
  - ✅ Download de fotos e reprocessamento manual
  - ❌ Endpoint de webhook (não existe)
  - ❌ Tabela de status de job externo
  - ❌ Client HTTP para API Hetzner
- **App externa (Hetzner): 0% — greenfield total**, repositório ainda não existe.

### 26.2 Grau de dificuldade

| Componente | Dificuldade | Motivo |
|------------|-------------|--------|
| API orquestradora (app externa) | Média | CRUD de jobs, idempotência, auth — padrão |
| Worker Node + Sharp | Baixa-Média | Sharp resolve resize/watermark/WebP; lógica conhecida |
| Fila Redis/BullMQ | Baixa | Padrão de MVP |
| Webhook no CRM + HMAC | Média | Segurança (SSRF, assinatura, retry, reconciliação) concentra o risco |
| Migrar watermark CRM → externo | Alta | Paridade de comportamento (posições, opacity, otimização 2MB) + não quebrar 50k+ fotos legadas em produção |
| Infra Hetzner (Docker/Nginx/TLS/deploy) | Média | Setup + monitoramento + restart |

**Risco principal não é código** — é paridade de comportamento com o watermark atual e migração sem downtime de base grande.

### 26.3 Estimativa de tempo (1 dev, stack Node-only — MVP mais rápido)

| Fase | Tempo |
|------|-------|
| 1. Decisões + ADRs | 2-3 dias |
| 2. MVP API externa (jobs, persistência, auth, health, docker) | 1 semana |
| 3. Worker Node + Sharp (download, watermark, WebP, upload, callback) | 1-1,5 semana |
| 4. Integração CRM (tabela, client, trigger, webhook + HMAC) | 1 semana |
| 5. Segurança/resiliência (retry, idempotência, DLQ, SSRF, reconciliação) | 1 semana |
| 6. Infra Hetzner + deploy + observabilidade | 3-5 dias |
| 7. Docs externas | 2-3 dias |

**Total realista: 5-7 semanas** (1 dev, Node-only).

### 26.4 Variações

- **.NET API + Node worker** → +1-2 semanas (2 stacks, build/deploy duplo).
- **Migração de fotos legadas em massa** → +1-2 semanas separadas (não é MVP; fazer em batch controlado depois).
- **2 devs em paralelo** (1 app externa, 1 CRM) → ~3-4 semanas.
- **MVP mínimo funcional** (1 foto: upload → job → worker → webhook → exibe), sem batch nem migração → **~2-3 semanas**.

### 26.5 Recomendação

Começar **Node-only, single-image**, validar fluxo ponta-a-ponta, depois adicionar **batch + migração** de fotos legadas.
