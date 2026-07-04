import { clearJobs, API_URL, AUTH, validPayload } from './setup.js'

beforeEach(clearJobs)

it('returns 401 without token', async () => {
  const res = await fetch(`${API_URL}/api/v1/image-jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-1' }, body: JSON.stringify(validPayload()) })
  expect(res.status).toBe(401)
})

it('returns 400 without Idempotency-Key', async () => {
  const res = await fetch(`${API_URL}/api/v1/image-jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...AUTH }, body: JSON.stringify(validPayload()) })
  expect(res.status).toBe(400)
})

it('creates job and returns 201', async () => {
  const res = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-new', ...AUTH },
    body: JSON.stringify(validPayload())
  })
  expect(res.status).toBe(201)
  const body = await res.json()
  expect(body.status).toBe('queued')
  expect(body.job_id).toBeDefined()
})

it('returns 200 with existing job on duplicate key', async () => {
  const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-dup', ...AUTH }
  const payload = JSON.stringify(validPayload())
  await fetch(`${API_URL}/api/v1/image-jobs`, { method: 'POST', headers, body: payload })
  const res = await fetch(`${API_URL}/api/v1/image-jobs`, { method: 'POST', headers, body: payload })
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.message).toMatch(/idempotent/i)
})
