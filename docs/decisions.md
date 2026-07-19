# Decisões de Arquitetura (ADRs) — C2S Image Orchestrator

**Status**: Draft inicial
**Última atualização**: 2026-07-18
**Formato**: ADR leve (contexto → decisão → consequências)

> Decisões marcadas **PENDENTE** exigem confirmação humana (sem dado no código do CRM).

---

## ADR-001 — Processamento de imagem externo ao CRM

**Status**: Aceito

**Contexto**: O CRM (Rails 8) processa marca d'água/resize/WebP via MiniMagick no próprio servidor, orquestrado por Sidekiq. Em picos (migrações de 50k+ fotos) consome CPU/RAM/I/O e ameaça a estabilidade do fluxo de negócio.

**Decisão**: Extrair todo o processamento de imagem para aplicação externa no Railway. CRM vira cliente/orquestrador de negócio.

**Consequências**: (+) Alivia o CRM; escala independente. (−) Latência assíncrona; necessita webhook + reconciliação; risco de paridade de comportamento com o watermark atual.

---

## ADR-002 — Hospedagem no Railway

**Status**: Aceito

**Contexto**: Workload de imagem é intensivo em CPU/RAM e precisa de deploy simples, HTTPS gerenciado, banco, Redis e serviços separados para API e worker.

**Decisão**: Hospedar no Railway, com `orchestrator-api` e `image-worker` como serviços separados, PostgreSQL e Redis gerenciados, e comunicação interna pela rede privada do Railway.

**Pendente**: domínio público definitivo, limites de plano/CPU/RAM e estratégia de observabilidade fora dos logs da plataforma.

**Consequências**: (+) Menos operação própria de deploy/TLS/banco/fila. (−) Custo e limites dependem do plano Railway; tuning de worker precisa acompanhar métricas da plataforma.

---

## ADR-003 — Worker em Node.js + Sharp/libvips

**Status**: Aceito

**Contexto**: Precisa de processamento rápido com baixo consumo de memória, suporte a resize/composite/WebP/JPEG/PNG e streams.

**Decisão**: Worker em Node.js 20+ com Sharp (libvips).

**Consequências**: (+) Alto desempenho, baixo footprint, ecossistema maduro. (−) Diferente do MiniMagick atual — exige validar paridade visual (posições/opacity/otimização).

---

## ADR-004 — Stack da API Orquestradora

**Status**: **PENDENTE**

**Contexto**: Duas opções viáveis.

- **Opção A — .NET API + Node worker**: separa bem orquestração/processamento; forte para API/segurança/observabilidade; porém duas stacks, build/deploy mais complexo.
- **Opção B — Node API + Node worker**: stack única; integração natural com BullMQ; menor esforço de MVP; foge da ideia inicial de .NET no orquestrador.

**Decisão**: A definir com a equipe.

**Recomendação do agente Dev**: Node-only (Opção B) para velocidade de MVP. O CRM não tem .NET; integração via Redis/BullMQ é direta. Migrar para .NET depois só se houver razão corporativa.

---

## ADR-005 — Fila com Redis + BullMQ

**Status**: Aceito (para MVP)

**Contexto**: Necessário desacoplar criação de job do processamento. Redis já está em produção no ecossistema do CRM (Sidekiq, cache, locks de watermark).

**Decisão**: Redis + BullMQ no MVP.

**Alternativas consideradas**: RabbitMQ (mais neutro entre stacks, útil se API for .NET); banco relacional como fila (simples, menos escalável). Reavaliar se ADR-004 escolher .NET.

**Consequências**: (+) Sem custo de infra novo; simples. (−) Acoplamento Redis; se API for .NET, produtor/consumidor BullMQ precisa de contrato bem definido.

---

## ADR-006 — Comunicação de retorno via Webhook assíncrono

**Status**: Aceito

**Contexto**: Processamento externo não fica pronto no request do usuário.

**Decisão**: API Orquestradora chama webhook do CRM ao concluir (sucesso/falha). Worker não chama o CRM diretamente.

**Consequências**: (+) Centraliza segurança/retry/logs/contrato na API; desacopla latência. (−) CRM precisa criar endpoint + HMAC + idempotência + reconciliação (não existe hoje).

---

## ADR-007 — Origem da imagem via Presigned URL

**Status**: Aceito

**Contexto**: O original já vive no S3 do CRM (ActiveStorage). S3 suporta presign.

**Decisão**: CRM gera Presigned URL (escopo/expiração curtos) e envia na criação do job. Worker baixa por ela.

**Consequências**: (+) Não trafega binário pela API; acesso temporário e restrito. (−) Exige proteção SSRF (allowlist + bloqueio de IP privado).

---

## ADR-008 — Destino no mesmo bucket, prefixo `/processed`

**Status**: Aceito

**Contexto**: CRM já mantém anexos distintos (`upload`, `watermarked_upload`, `optimized_upload`). Original nunca sobrescrito.

**Decisão**: Salvar processada no mesmo bucket S3, prefixo `images/processed/...`, como **nova versão** (não substitui o original).

**Consequências**: (+) Espelha modelo atual; histórico preservado; CDN na frente do prefixo. (−) Maior uso de storage (original + processada).

---

## ADR-009 — Modelo de dados no CRM: tabela separada

**Status**: Aceito

**Contexto**: Domínio de imagem no CRM já é grande (muitos jobs, retry, batch, migração). Duas opções: campos na tabela de fotos vs tabela dedicada.

**Decisão**: Tabela separada `image_processing_jobs` (Opção B do doc fonte).

**Consequências**: (+) Facilita histórico, retry, auditoria, suporte. (−) Join adicional para exibir status junto da foto.

---

## ADR-010 — Suporte inicial a job individual; batch futuro

**Status**: Aceito para MVP

**Contexto**: CRM já opera processamento em lote (migrações; `WatermarkManager` 500/lote). Fluxo normal é single.

**Decisão**: MVP expõe criação de job individual. Batch fica como evolução explícita para migrações e reprocessamentos em massa.

**Consequências**: (+) Menor superfície inicial e validação ponta-a-ponta mais simples. (−) Migração/reprocessamento em massa ainda precisa de endpoint batch ou orquestração pelo CRM.

---

## ADR-012 — Hardening antes da integração com CRM

**Status**: Aceito

**Contexto**: Antes de conectar o CRM real, o MVP precisa rejeitar payload inválido sem `500`, proteger estados finais, validar Redis/config em readiness, evitar vazamento de presigned URLs, validar dimensão/pixels e melhorar diagnóstico de callback.

**Decisão**: Endurecer primeiro o `image-orchestrator`, mantendo o CRM fora do escopo desta etapa.

**Consequências**: (+) Integração do CRM começa sobre contrato mais previsível. (−) O início da adaptação do CRM fica condicionado à validação desta V2.

---

## ADR-011 — Marca d'água: logo PNG versionado (atual) → SVG dinâmico (futuro)

**Status**: Aceito (PNG no MVP); SVG dinâmico **PENDENTE**

**Contexto**: Hoje o CRM usa **logo PNG** por empresa (`PropertyWatermarkSetting`), com 9 posições (default center) e opacity (default 0.5), composto por MiniMagick. Doc fonte sugere SVG dinâmico (logo + nome + ID + hash).

**Decisão**: MVP replica o comportamento atual (logo PNG + posição + opacity, via `template` versionado). SVG dinâmico fica como evolução.

**Consequências**: (+) Paridade imediata com produção; migração segura. (−) Recursos dinâmicos (ID rastreável, marca pública/interna) ficam para fase posterior.
