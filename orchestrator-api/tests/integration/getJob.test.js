import { clearJobs, API_URL, AUTH, validPayload } from './setup.js'

beforeEach(clearJobs)

it('returns 404 for unknown job', async () => {
  const res = await fetch(`${API_URL}/api/v1/image-jobs/00000000-0000-0000-0000-000000000000`, { headers: AUTH })
  expect(res.status).toBe(404)
})

it('returns job after creation', async () => {
  const create = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-get', ...AUTH },
    body: JSON.stringify(validPayload())
  })
  const { job_id } = await create.json()
  const res = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}`, { headers: AUTH })
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.job_id).toBe(job_id)
  expect(body.status).toBe('queued')
})
