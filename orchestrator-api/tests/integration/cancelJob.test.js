import { pool } from '../../src/db/client.js'
import { clearJobs, API_URL, AUTH, INTERNAL_AUTH, validPayload } from './setup.js'

beforeEach(clearJobs)

it('cancels a queued job', async () => {
  const create = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-cancel-ok', ...AUTH },
    body: JSON.stringify(validPayload())
  })
  const { job_id } = await create.json()
  const res = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}/cancel`, { method: 'POST', headers: AUTH })
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.status).toBe('cancelled')
})

it('returns 409 when cancelling a completed job', async () => {
  const create = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-cancel-409', ...AUTH },
    body: JSON.stringify(validPayload())
  })
  const { job_id } = await create.json()
  await pool.query("UPDATE image_jobs SET status='completed' WHERE id=$1", [job_id])
  const res = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}/cancel`, { method: 'POST', headers: AUTH })
  expect(res.status).toBe(409)
})

it('does not allow internal completion after cancellation', async () => {
  const create = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-cancel-final', ...AUTH },
    body: JSON.stringify(validPayload())
  })
  const { job_id } = await create.json()

  const cancel = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}/cancel`, { method: 'POST', headers: AUTH })
  expect(cancel.status).toBe(200)

  const complete = await fetch(`${API_URL}/internal/jobs/${job_id}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...INTERNAL_AUTH },
    body: JSON.stringify({ status: 'completed', processed_url: 'https://cdn.example.com/photo.webp' })
  })
  expect(complete.status).toBe(409)

  const check = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}`, { headers: AUTH })
  const body = await check.json()
  expect(body.status).toBe('cancelled')
  expect(body.processed_url).toBeNull()
})
