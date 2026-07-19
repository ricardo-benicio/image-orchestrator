# Image Orchestrator Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-ruby:subagent-driven-development (recommended) or superpowers-ruby:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harden the existing `image-orchestrator` MVP so it is safe enough to start CRM integration without changing the CRM yet.

**Architecture:** Keep the current two-service design: `orchestrator-api` owns public/internal HTTP contracts, persistence, queue production and webhook dispatch; `image-worker` owns URL safety, download, image validation, processing and storage upload. Add small focused modules for validation, errors, logging sanitization and transition rules instead of expanding route/worker files.

**Tech Stack:** Node.js 20, Express 4, PostgreSQL, Redis/BullMQ, Sharp/libvips, AWS SDK S3, Jest.

---

## File Map

| File | Responsibility |
|------|----------------|
| `orchestrator-api/src/validators/imageJobValidator.js` | Validate public create-job payloads and return structured validation results |
| `orchestrator-api/tests/unit/imageJobValidator.test.js` | Unit coverage for valid/invalid public payloads |
| `orchestrator-api/src/services/statusTransitions.js` | Domain rules for job status transitions |
| `orchestrator-api/tests/unit/statusTransitions.test.js` | Unit coverage for allowed/blocked transitions |
| `orchestrator-api/src/services/jobService.js` | Apply transition rules and preserve final states |
| `orchestrator-api/tests/unit/jobService.test.js` | Existing service tests plus final-state/transition regressions |
| `orchestrator-api/src/middleware/auth.js` | Strict Bearer parsing and constant-time token comparison |
| `orchestrator-api/tests/unit/auth.test.js` | Auth middleware regressions |
| `orchestrator-api/src/routes/health.js` | `/ready` checks PostgreSQL, Redis and required config |
| `orchestrator-api/tests/integration/ready.test.js` | Readiness integration coverage |
| `orchestrator-api/src/utils/sanitizeUrlForLog.js` | Mask query strings before logging URLs |
| `orchestrator-api/tests/unit/sanitizeUrlForLog.test.js` | URL masking coverage |
| `image-worker/src/processor/errors.js` | `ImageProcessingError` and stable error codes |
| `image-worker/src/processor/imageValidator.js` | MIME, dimension and pixel-limit validation using Sharp metadata |
| `image-worker/tests/unit/imageValidator.test.js` | Image validation coverage |
| `image-worker/src/processor/ssrf.js` | Protocol, host, private IP and redirect-safety helpers |
| `image-worker/tests/unit/ssrf.test.js` | SSRF coverage |
| `image-worker/src/storage/s3Client.js` | Public/CDN URL support and processed key handling |
| `image-worker/tests/unit/s3Client.test.js` | Storage URL behavior coverage |
| `image-worker/src/worker.js` | Use new validators/errors, cancellation checks and expanded metadata |
| `image-worker/tests/unit/workerMetadata.test.js` | Metadata shape coverage through extracted helper if needed |
| `orchestrator-api/src/services/webhookService.js` | Callback failure observability and non-blocking dispatch behavior |
| `orchestrator-api/tests/unit/webhookService.test.js` | Webhook payload/signature/failure coverage |
| `docs/*.md` | Reflect final contracts after code changes |
| `docs/plans/image-orchestrator/hardening-summary.md` | Delivery summary and CRM integration checklist |

---

## Task 1: Public Payload Validation

**Files:**
- Create: `orchestrator-api/src/validators/imageJobValidator.js`
- Create: `orchestrator-api/tests/unit/imageJobValidator.test.js`
- Modify: `orchestrator-api/src/routes/imageJobs.js`
- Modify: `docs/api-contract.md`

- [ ] **Step 1: Write failing validator tests**

Create `orchestrator-api/tests/unit/imageJobValidator.test.js` with cases for:

```js
import { validateImageJobPayload } from '../../src/validators/imageJobValidator.js'

const validPayload = {
  source: {
    system: 'c2s-crm',
    image_id: '123',
    entity_type: 'property',
    entity_id: '456',
    original_url: 'https://s3.amazonaws.com/bucket/original.jpg'
  },
  output: {
    path: 'images/processed/property-456/photo.webp',
    format: 'webp',
    quality: 82,
    max_width: 1600,
    without_enlargement: true
  },
  watermark: {
    enabled: false
  },
  callback: {
    url: 'https://crm.example.com/webhooks/image-processing'
  }
}

test('accepts a valid image job payload', () => {
  expect(validateImageJobPayload(validPayload)).toEqual({ valid: true, details: [] })
})

test('rejects missing required fields', () => {
  const payload = structuredClone(validPayload)
  delete payload.source.original_url

  expect(validateImageJobPayload(payload)).toEqual({
    valid: false,
    status: 400,
    message: "Field 'source.original_url' is required",
    details: [{ field: 'source.original_url', code: 'required' }]
  })
})

test('rejects unsupported output format', () => {
  const payload = structuredClone(validPayload)
  payload.output.format = 'gif'

  expect(validateImageJobPayload(payload).status).toBe(422)
})

test('requires logo_url when watermark is enabled', () => {
  const payload = structuredClone(validPayload)
  payload.watermark = { enabled: true }

  expect(validateImageJobPayload(payload).details).toContainEqual({
    field: 'watermark.logo_url',
    code: 'required_when_enabled'
  })
})
```

- [ ] **Step 2: Run validator tests and verify RED**

Run:

```bash
cd orchestrator-api && npm run test:unit -- imageJobValidator.test.js
```

Expected: fail because `imageJobValidator.js` does not exist.

- [ ] **Step 3: Implement minimal validator**

Create `validateImageJobPayload(payload, env = process.env)` with:

- required-field checks;
- enum checks for `source.system`, `source.entity_type`, `output.format`, `watermark.position`;
- numeric range checks for `quality`, `max_width`, `opacity`;
- boolean checks for `without_enlargement` and `watermark.enabled`;
- URL checks for `source.original_url`, `watermark.logo_url`, `callback.url`;
- max width limit from `MAX_DIMENSION_PX`, default `4096`.

Return:

```js
{ valid: true, details: [] }
```

or:

```js
{ valid: false, status: 400, message: "...", details: [...] }
```

- [ ] **Step 4: Wire route to validator**

In `orchestrator-api/src/routes/imageJobs.js`, replace inline required-field validation with `validateImageJobPayload`. Invalid payloads return:

```js
res.status(result.status).json({
  error: {
    code: 'INVALID_PAYLOAD',
    message: result.message,
    details: result.details
  }
})
```

- [ ] **Step 5: Run focused tests and update docs**

Run:

```bash
cd orchestrator-api && npm run test:unit -- imageJobValidator.test.js
cd orchestrator-api && npm run test:integration -- createJob.test.js
```

Update `docs/api-contract.md` with the validation rules and `400` versus `422` behavior.

---

## Task 2: Status Transition Rules

**Files:**
- Create: `orchestrator-api/src/services/statusTransitions.js`
- Create: `orchestrator-api/tests/unit/statusTransitions.test.js`
- Modify: `orchestrator-api/src/services/jobService.js`
- Modify: `orchestrator-api/src/routes/internal.js`
- Modify: `orchestrator-api/tests/integration/internalStatus.test.js`

- [ ] **Step 1: Write failing transition tests**

Cover:

```js
import { canTransition, assertTransition } from '../../src/services/statusTransitions.js'

test('allows queued to processing', () => {
  expect(canTransition('queued', 'processing')).toBe(true)
})

test('blocks completed from returning to processing', () => {
  expect(canTransition('completed', 'processing')).toBe(false)
})

test('raises controlled error for invalid transition', () => {
  expect(() => assertTransition('completed', 'processing')).toThrow('Cannot transition from completed to processing')
})
```

- [ ] **Step 2: Run tests and verify RED**

```bash
cd orchestrator-api && npm run test:unit -- statusTransitions.test.js
```

Expected: fail because transition module does not exist.

- [ ] **Step 3: Implement transition module**

Allowed transitions:

```js
queued: ['processing', 'cancelled']
processing: ['completed', 'failed', 'cancelled']
failed: ['queued']
completed: []
cancelled: []
callback_failed: []
```

Export `INVALID_STATUS_TRANSITION` error code on the thrown error object.

- [ ] **Step 4: Enforce transitions in `jobService`**

`updateJobStatus` must fetch current job, assert transition, then update. If current status is final, do not overwrite it.

`retryJob` remains only `failed -> queued`.

`cancelJob` must also block `callback_failed`.

- [ ] **Step 5: Return controlled internal API errors**

In `orchestrator-api/src/routes/internal.js`, catch transition errors and return:

```json
{
  "error": {
    "code": "INVALID_STATUS_TRANSITION",
    "message": "Cannot transition from completed to processing"
  }
}
```

Use `409`.

- [ ] **Step 6: Run focused tests**

```bash
cd orchestrator-api && npm run test:unit -- statusTransitions.test.js jobService.test.js
cd orchestrator-api && npm run test:integration -- internalStatus.test.js retryJob.test.js cancelJob.test.js
```

---

## Task 3: Auth and Readiness

**Files:**
- Modify: `orchestrator-api/src/middleware/auth.js`
- Modify: `orchestrator-api/tests/unit/auth.test.js`
- Modify: `orchestrator-api/src/routes/health.js`
- Create: `orchestrator-api/tests/integration/ready.test.js`

- [ ] **Step 1: Write failing auth tests**

Add tests proving:

- missing token returns `401`;
- malformed `Authorization: Token abc` returns `401`;
- wrong token returns `401`;
- valid `Bearer <token>` passes;
- comparison does not use plain string equality exported through helper.

- [ ] **Step 2: Implement `safeCompareToken`**

Use `crypto.timingSafeEqual` over buffers. Return false when missing or byte lengths differ. Keep response generic:

```json
{"error":{"code":"UNAUTHORIZED","message":"Unauthorized"}}
```

- [ ] **Step 3: Write failing `/ready` tests**

Expected success shape:

```json
{"status":"ok","postgres":true,"redis":true,"config":true}
```

Expected failure shape:

```json
{"status":"error","postgres":true,"redis":false,"config":true}
```

- [ ] **Step 4: Implement Redis and config checks**

Check required variables:

```text
DATABASE_URL
REDIS_URL
API_BEARER_TOKEN
INTERNAL_TOKEN
IMAGE_WEBHOOK_SECRET
```

Use BullMQ `Queue` or `ioredis` dependency already transitively available through BullMQ only if the project already imports it directly; otherwise prefer the existing queue connection abstraction and avoid new dependencies.

- [ ] **Step 5: Run focused tests**

```bash
cd orchestrator-api && npm run test:unit -- auth.test.js
cd orchestrator-api && npm run test:integration -- ready.test.js
```

---

## Task 4: Logging Sanitization

**Files:**
- Create: `orchestrator-api/src/utils/sanitizeUrlForLog.js`
- Create: `orchestrator-api/tests/unit/sanitizeUrlForLog.test.js`
- Create: `image-worker/src/utils/sanitizeUrlForLog.js`
- Create: `image-worker/tests/unit/sanitizeUrlForLog.test.js`
- Modify logging call sites that include URLs

- [ ] **Step 1: Write failing sanitizer tests**

Expected:

```js
sanitizeUrlForLog('https://bucket.s3.amazonaws.com/path/photo.jpg?X-Amz-Signature=abc')
// => 'https://bucket.s3.amazonaws.com/path/photo.jpg?[masked]'
```

Invalid URL strings should return `[invalid-url]`.

- [ ] **Step 2: Implement sanitizer in both packages**

Keep duplicated tiny utility in both services unless a shared package is introduced later.

- [ ] **Step 3: Apply to URL logging**

Mask `original_url`, `logo_url`, callback URLs and storage URLs if logged. Do not log token/secret env vars anywhere.

- [ ] **Step 4: Run focused tests**

```bash
cd orchestrator-api && npm run test:unit -- sanitizeUrlForLog.test.js
cd image-worker && npm run test:unit -- sanitizeUrlForLog.test.js
```

---

## Task 5: Worker Image Validation and Errors

**Files:**
- Create: `image-worker/src/processor/errors.js`
- Create: `image-worker/src/processor/imageValidator.js`
- Create: `image-worker/tests/unit/imageValidator.test.js`
- Modify: `image-worker/src/processor/mimeValidator.js`
- Modify: `image-worker/src/worker.js`

- [ ] **Step 1: Write failing tests for validation**

Cover valid JPEG/PNG/WebP, invalid bytes, dimension above `MAX_DIMENSION_PX`, and pixel count above safe limit.

- [ ] **Step 2: Implement `ImageProcessingError`**

Expose stable codes:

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

- [ ] **Step 3: Implement `validateImageBuffer`**

Use magic-byte validation plus `sharp(buffer).metadata()`. Return metadata:

```js
{
  width,
  height,
  format,
  size_bytes: buffer.length
}
```

Throw `ImageProcessingError` for invalid/oversized images.

- [ ] **Step 4: Wire worker to stable error codes**

Replace `err.message.match(/^[A-Z_]+$/)` with `err.code ?? 'PROCESSING_ERROR'`.

- [ ] **Step 5: Run focused tests**

```bash
cd image-worker && npm run test:unit -- imageValidator.test.js mimeValidation.test.js
```

---

## Task 6: SSRF Hardening

**Files:**
- Modify: `image-worker/src/processor/ssrf.js`
- Modify: `image-worker/tests/unit/ssrf.test.js`
- Modify: `image-worker/src/worker.js`

- [ ] **Step 1: Add failing SSRF tests**

Cover:

- valid allowlisted HTTPS URL;
- host outside allowlist;
- private IPv4;
- `localhost`;
- `0.0.0.0`;
- local/private IPv6;
- invalid protocol like `file://`;
- redirect target outside allowlist.

- [ ] **Step 2: Enforce protocol and host rules**

Allow only `http:` and `https:`.

Reject `localhost`, `0.0.0.0`, private IPv4, loopback IPv6 and ULA IPv6.

- [ ] **Step 3: Add redirect-safe download path**

Update worker download to use `redirect: 'manual'`. If response is `3xx`, validate `Location` with `assertSafeUrl` before following. Cap redirect depth.

- [ ] **Step 4: Run focused tests**

```bash
cd image-worker && npm run test:unit -- ssrf.test.js
```

---

## Task 7: Storage URL and Result Metadata

**Files:**
- Modify: `image-worker/src/storage/s3Client.js`
- Create: `image-worker/tests/unit/s3Client.test.js`
- Modify: `image-worker/src/worker.js`
- Modify: `docs/api-contract.md`

- [ ] **Step 1: Write failing storage URL tests**

Assert precedence:

1. `CDN_BASE_URL`
2. `STORAGE_PUBLIC_BASE_URL`
3. `STORAGE_ENDPOINT`
4. default AWS S3 URL

- [ ] **Step 2: Implement URL builder**

Export a pure `buildProcessedUrl(key, env = process.env)` and use it from `uploadProcessed`.

- [ ] **Step 3: Expand worker metadata**

Include:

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

- [ ] **Step 4: Run focused tests**

```bash
cd image-worker && npm run test:unit -- s3Client.test.js imageProcessor.test.js
```

---

## Task 8: Cancellation Safety

**Files:**
- Modify: `orchestrator-api/src/services/jobService.js`
- Modify: `orchestrator-api/src/routes/internal.js`
- Modify: `orchestrator-api/tests/integration/cancelJob.test.js`
- Modify: `image-worker/src/worker.js`

- [ ] **Step 1: Write failing API tests**

Assert `cancelled` cannot become `completed` or `failed` through `/internal/jobs/:id/status`.

- [ ] **Step 2: Enforce final-state protection**

This should already be covered by Task 2 transition rules. Add regressions here for the worker/API interaction.

- [ ] **Step 3: Add worker pre-upload status check if feasible**

Prefer a lightweight internal GET or API helper only if the API exposes it cleanly. If this would expand the internal contract too much, keep API-side final-state protection and document the remaining worker race.

- [ ] **Step 4: Run focused tests**

```bash
cd orchestrator-api && npm run test:integration -- cancelJob.test.js internalStatus.test.js
```

---

## Task 9: Webhook Observability

**Files:**
- Modify: `orchestrator-api/src/db/migrations/001_create_image_jobs.sql`
- Modify: `orchestrator-api/src/services/webhookService.js`
- Modify: `orchestrator-api/tests/unit/webhookService.test.js`
- Modify: `docs/webhook-contract.md`

- [ ] **Step 1: Write failing tests**

Cover completed payload, failed payload, HMAC signature, and `callback_failed` update after exhausted retries.

- [ ] **Step 2: Persist callback failure details**

If adding columns is acceptable, add a new migration instead of editing the existing migration in a deployed environment:

```sql
ALTER TABLE image_jobs
  ADD COLUMN IF NOT EXISTS callback_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS callback_last_status INT,
  ADD COLUMN IF NOT EXISTS callback_last_error TEXT;
```

- [ ] **Step 3: Update webhook dispatcher**

Keep non-blocking dispatch. Persist attempt count, last HTTP status and last error before marking `callback_failed`.

- [ ] **Step 4: Document persistent retry as future work**

Do not implement a second queue unless the task budget explicitly expands. Add TODO in `docs/webhook-contract.md` and `docs/plans/image-orchestrator/hardening-summary.md`.

- [ ] **Step 5: Run focused tests**

```bash
cd orchestrator-api && npm run test:unit -- webhookService.test.js hmac.test.js
```

---

## Task 10: Documentation and Summary

**Files:**
- Modify: `docs/api-contract.md`
- Modify: `docs/webhook-contract.md`
- Modify: `docs/security.md`
- Modify: `docs/deployment.md`
- Modify: `docs/architecture.md`
- Modify: `docs/decisions.md`
- Create: `docs/plans/image-orchestrator/hardening-summary.md`

- [ ] **Step 1: Update docs from implemented behavior only**

Document validation rules, readiness shape, status transitions, metadata, storage URL config, callback failure fields and batch limitation.

- [ ] **Step 2: Create hardening summary**

Create:

```text
docs/plans/image-orchestrator/hardening-summary.md
```

Include:

- improvements made;
- decisions taken;
- remaining risks;
- CRM integration checklist.

- [ ] **Step 3: Run full verification**

```bash
cd orchestrator-api && npm test
cd image-worker && npm test
python3 -c "import tomllib; [tomllib.load(open(p, 'rb')) for p in ['orchestrator-api/railway.toml','image-worker/railway.toml']]; print('TOML OK')"
python3 -c "import yaml; [yaml.safe_load(open(p)) for p in ['.github/workflows/ci.yml','.github/workflows/deploy.yml']]; print('YAML OK')"
```

- [ ] **Step 4: Final report**

Report:

- changed files;
- new files;
- tests added;
- tests executed and result;
- corrected behavior;
- pending work;
- remaining risks;
- recommended next CRM step.

---

## Coverage Check

This plan covers all mandatory phases from `docs/V2-para-crm.md`:

- Fase 1: payload validation, transition rules, auth, readiness, log masking.
- Fase 2: image dimensions/pixels, stable errors, SSRF hardening, metadata.
- Fase 3: public/CDN storage URL, processed key metadata, callback failure tracking, persistent webhook retry TODO.
- Fase 4: focused tests, full package tests and docs.

Explicitly out of scope:

- CRM changes;
- full batch endpoint implementation;
- real secrets;
- production smoke against S3/Railway without separate approval and credentials.
