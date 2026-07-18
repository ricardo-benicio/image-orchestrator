# Arquitetura — C2S Image Orchestrator

**Status**: Draft inicial
**Última atualização**: 2026-07-18
**Relacionado**: `api-contract.md`, `webhook-contract.md`, `deployment.md`, `security.md`, `decisions.md`

---

## 1. Problema

O CRM principal (Ruby on Rails 8) processa fotos de imóveis — marca d'água, resize, compressão e geração de WebP — diretamente no servidor de aplicação. Esse processamento consome CPU, RAM e I/O, compete com o fluxo de negócio e degrada estabilidade em picos (migrações com 50k+ fotos, reprocessamento em lote).

Hoje o processamento usa MiniMagick dentro do CRM, orquestrado por Sidekiq/Redis (`WatermarkManager`, batch de 500 fotos, locks Redis, isolamento por empresa).

## 2. Solução

Extrair todo processamento de imagem para uma **aplicação externa hospedada no Railway**, acessada pelo CRM via API assíncrona. O CRM deixa de processar imagem e passa a ser apenas **cliente/orquestrador de negócio**.

```text
CRM (Rails):       cria job, salva status, recebe webhook, exibe resultado
Railway (externo): fila, processamento, marca d'água, resize, WebP, storage
```

## 3. Componentes

### 3.1 CRM principal (cliente)

- Registra a imagem original (já hoje em ActiveStorage / S3).
- Gera Presigned URL do original e cria job na API externa.
- Persiste `external_job_id` + status (nova tabela `image_processing_jobs`).
- Expõe endpoint de webhook (`POST /webhooks/image-processing`) com validação HMAC.
- Exibe status "Processando imagem" e troca para a URL processada na conclusão.

**O CRM NÃO**: aplica marca d'água, comprime, redimensiona, converte WebP, nem abre imagem em memória.

### 3.2 API Orquestradora (Railway)

- Expõe endpoints HTTP REST (`/api/v1/image-jobs`).
- Autentica (Bearer Token / mTLS), valida payload, garante idempotência (`Idempotency-Key`).
- Cria jobs, persiste estado (PostgreSQL), enfileira (Redis/BullMQ).
- Consulta status, permite retry.
- Recebe resultado do worker e **chama o webhook do CRM** (centraliza segurança/retry/logs).
- Emite logs estruturados e métricas.

### 3.3 Worker de imagem (Railway)

- Consome jobs da fila.
- Baixa o original via Presigned URL (com proteção SSRF).
- Valida MIME real e tamanho.
- Aplica marca d'água, resize, compressão, conversão WebP (**Sharp / libvips**).
- Salva resultado no storage (prefixo `/processed`).
- Reporta sucesso/falha à API orquestradora.

### 3.4 Storage

- Mesmo bucket S3 do CRM, prefixo separado.
- Original preservado; processada gravada como **nova versão** (espelha o padrão atual: anexos `upload` / `watermarked_upload` / `optimized_upload`).

```text
images/originals/property-{id}/photo-{n}.jpg
images/processed/property-{id}/photo-{n}.webp
images/thumbnails/property-{id}/photo-{n}.webp
images/failures/...
```

## 4. Diagrama

```mermaid
flowchart LR
    A[CRM Rails] -->|1. POST /api/v1/image-jobs + Presigned URL| B[API Orquestradora]
    B --> C[(PostgreSQL Jobs)]
    B -->|2. enqueue| D[(Redis / BullMQ)]
    D --> E[Worker Node + Sharp]
    E -->|3. download original| S[(S3 originals)]
    E -->|4. watermark + resize + WebP| E
    E -->|5. upload processed| S2[(S3 processed / CDN)]
    E -->|6. report result| B
    B -->|7. webhook HMAC| A
    A -->|8. exibe URL processada| U[Usuário]
```

## 5. Fluxo principal

```text
1.  Usuário cadastra/registra foto no CRM.
2.  CRM salva original no S3 e cria registro em image_processing_jobs (status=created).
3.  CRM gera Presigned URL e chama POST /api/v1/image-jobs (Idempotency-Key).
4.  API cria job, retorna job_id + status=queued.
5.  CRM salva external_job_id e status=queued.
6.  Worker consome, baixa original, processa, salva em /processed.
7.  Worker reporta resultado à API.
8.  API chama webhook do CRM (assinado HMAC).
9.  CRM valida assinatura, atualiza status=completed, salva processed_url.
10. CRM passa a exibir a imagem processada.
```

## 6. Estados do job

```text
created → queued → processing → completed
                              ↘ failed → (retry) → queued
                                cancelled
```

Mapeamento no CRM:

| Estado externo | UI no CRM |
|----------------|-----------|
| created / queued / processing | "Processando imagem" (placeholder ou original temporário) |
| completed | exibe imagem processada |
| failed | fallback + permitir reprocessar |

## 7. Responsabilidades e limites

| Capacidade | CRM | API Orquestradora | Worker |
|------------|-----|-------------------|--------|
| Regras de negócio | ✅ | — | — |
| Registro do original | ✅ | — | — |
| Criação de job | dispara | ✅ | — |
| Fila | — | ✅ | consome |
| Processamento de imagem | ❌ | ❌ | ✅ |
| Marca d'água / resize / WebP | ❌ | ❌ | ✅ |
| Persistência de estado | espelho | ✅ | reporta |
| Webhook ao CRM | recebe | ✅ envia | — |
| Idempotência | chave | ✅ aplica | — |

## 8. Decisões-chave (resumo; ver `decisions.md`)

- **Processamento externo** — tira carga de CPU/RAM do CRM.
- **Railway** — deploy gerenciado, HTTPS, serviços separados e rede privada entre API, worker, PostgreSQL e Redis.
- **Worker Node + Sharp/libvips** — alto desempenho, baixo consumo, streams, WebP/JPEG/PNG.
- **Redis + BullMQ** — Redis já em produção no ecossistema; MVP simples.
- **Webhook assíncrono** — desacopla latência de processamento do request do usuário.
- **Origem via Presigned URL** — S3 já suporta; evita trafegar binário.
- **Destino mesmo bucket, prefixo `/processed`** — preserva original como nova versão.

## 9. Premissas herdadas do CRM

- Storage: Amazon S3 (ActiveStorage), bucket por `AWS_BUCKET_NAME`.
- Marca d'água atual: **logo PNG** por empresa, com `position` (9 posições, default center) e `opacity` (default 0.5); default desligado (`enabled=false`); `skip_migrated_properties` opcional.
- Limites baseline: otimização acima de **2048 KB**, dimensão máx **4096 px**, upload máx ~7 MB.
- Variants alvo: WebP `thumb_small` 100x100, `thumb_medium` 450x300, `display` 1920x1080, `high_quality` 2560x1440.

> Paridade de comportamento com o watermark atual é o maior risco da migração — replicar posições/opacity/otimização antes de cortar a base legada.
