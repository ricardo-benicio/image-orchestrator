import { pool } from '../../src/db/client.js'
import { clearJobs, API_URL, AUTH, validPayload } from './setup.js'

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
