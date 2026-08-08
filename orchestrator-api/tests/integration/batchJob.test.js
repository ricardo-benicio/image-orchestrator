import { clearJobs, API_URL, AUTH, validPayload } from './setup.js'

beforeEach(clearJobs)

function batchItem(overrides = {}) {
  return {
    idempotency_key: `batch-test-${Date.now()}-${Math.random()}`,
    ...validPayload(),
    ...overrides
  }
}

// 1. Auth
it('returns 401 without token', async () => {
  const res = await fetch(`${API_URL}/api/v1/image-jobs/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobs: [batchItem()] })
  })
  expect(res.status).toBe(401)
})

// 2. Validação global
it('returns 422 with BATCH_EMPTY when jobs is empty', async () => {
  const res = await fetch(`${API_URL}/api/v1/image-jobs/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH },
    body: JSON.stringify({ jobs: [] })
  })
  expect(res.status).toBe(422)
  const body = await res.json()
  expect(body.error.code).toBe('BATCH_EMPTY')
})

it('returns 422 with INVALID_PAYLOAD when jobs field is missing', async () => {
  const res = await fetch(`${API_URL}/api/v1/image-jobs/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH },
    body: JSON.stringify({ items: [batchItem()] })
  })
  expect(res.status).toBe(422)
  const body = await res.json()
  expect(body.error.code).toBe('INVALID_PAYLOAD')
})

// 3. Batch acima do limite → 422 BATCH_TOO_LARGE
it('returns 422 with BATCH_TOO_LARGE when batch exceeds max size', async () => {
  const jobs = Array.from({ length: 51 }, () => batchItem())
  const res = await fetch(`${API_URL}/api/v1/image-jobs/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH },
    body: JSON.stringify({ jobs })
  })
  expect(res.status).toBe(422)
  const body = await res.json()
  expect(body.error.code).toBe('BATCH_TOO_LARGE')
})

// 4. Batch totalmente válido → 202
it('returns 202 with batch_id and results for valid batch', async () => {
  const item1 = batchItem()
  const item2 = batchItem()

  const res = await fetch(`${API_URL}/api/v1/image-jobs/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH },
    body: JSON.stringify({ jobs: [item1, item2] })
  })
  expect(res.status).toBe(202)

  const body = await res.json()
  expect(body.batch_id).toBeDefined()
  expect(body.results).toHaveLength(2)

  for (const result of body.results) {
    expect(result.idempotency_key).toBeDefined()
    expect(result.job_id).toBeDefined()
    expect(result.status).toBe('queued')
  }
})

// 4. Batch parcialmente inválido → 207
it('returns 207 with queued and rejected results for partially invalid batch', async () => {
  const validItem = batchItem()
  const invalidItem = batchItem({ source: { system: 'c2s-crm', image_id: '999', entity_type: 'property', entity_id: '789' } })
  // invalidItem has no original_url in source

  const res = await fetch(`${API_URL}/api/v1/image-jobs/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH },
    body: JSON.stringify({ jobs: [validItem, invalidItem] })
  })
  expect(res.status).toBe(207)

  const body = await res.json()
  expect(body.results).toHaveLength(2)

  const validResult = body.results.find(r => r.idempotency_key === validItem.idempotency_key)
  const invalidResult = body.results.find(r => r.idempotency_key === invalidItem.idempotency_key)

  expect(validResult.status).toBe('queued')
  expect(invalidResult.status).toBe('rejected')
})

// 5. Idempotência por item — mesmo key duas vezes no mesmo batch
it('returns same job_id for duplicate idempotency_key within a batch', async () => {
  const sharedKey = `batch-test-dup-${Date.now()}`
  const item = batchItem()
  item.idempotency_key = sharedKey

  const duplicate = { ...batchItem(), idempotency_key: sharedKey }

  const res = await fetch(`${API_URL}/api/v1/image-jobs/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH },
    body: JSON.stringify({ jobs: [item, duplicate] })
  })
  expect(res.status).toBe(202)

  const body = await res.json()
  const results = body.results.filter(r => r.idempotency_key === sharedKey)

  expect(results).toHaveLength(2)
  expect(results[0].job_id).toBe(results[1].job_id)
})

// 6. Repetir o batch com mesmos idempotency_keys entre requisições distintas
it('returns same job_ids when the same batch is submitted twice', async () => {
  const item = batchItem()
  const payload = JSON.stringify({ jobs: [item] })
  const headers = { 'Content-Type': 'application/json', ...AUTH }

  const res1 = await fetch(`${API_URL}/api/v1/image-jobs/batch`, { method: 'POST', headers, body: payload })
  expect(res1.status).toBe(202)
  const body1 = await res1.json()

  const res2 = await fetch(`${API_URL}/api/v1/image-jobs/batch`, { method: 'POST', headers, body: payload })
  expect(res2.status).toBe(202)
  const body2 = await res2.json()

  expect(body1.results[0].job_id).toBe(body2.results[0].job_id)
  expect(body1.batch_id).not.toBe(body2.batch_id)
})

// 7. Endpoint single continua funcionando após criação via batch
it('GET /api/v1/image-jobs/:job_id returns 200 for job created via batch', async () => {
  const item = batchItem()

  const batchRes = await fetch(`${API_URL}/api/v1/image-jobs/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH },
    body: JSON.stringify({ jobs: [item] })
  })
  expect(batchRes.status).toBe(202)
  const batchBody = await batchRes.json()
  const jobId = batchBody.results[0].job_id

  const getRes = await fetch(`${API_URL}/api/v1/image-jobs/${jobId}`, {
    headers: { ...AUTH }
  })
  expect(getRes.status).toBe(200)
  const getBody = await getRes.json()
  expect(getBody.job_id).toBe(jobId)
})
