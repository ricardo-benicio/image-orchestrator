import { clearJobs, API_URL, AUTH, INTERNAL_AUTH, validPayload } from './setup.js'

beforeEach(clearJobs)

async function createJob(key = 'key-internal') {
  const res = await fetch(`${API_URL}/api/v1/image-jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, ...AUTH },
    body: JSON.stringify(validPayload())
  })
  return res.json()
}

it('updates status to processing', async () => {
  const { job_id } = await createJob('key-proc')
  const res = await fetch(`${API_URL}/internal/jobs/${job_id}/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...INTERNAL_AUTH },
    body: JSON.stringify({ status: 'processing' })
  })
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.status).toBe('processing')
})

it('updates status to failed', async () => {
  const { job_id } = await createJob('key-fail')
  await fetch(`${API_URL}/internal/jobs/${job_id}/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...INTERNAL_AUTH },
    body: JSON.stringify({ status: 'processing' })
  })

  const res = await fetch(`${API_URL}/internal/jobs/${job_id}/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...INTERNAL_AUTH },
    body: JSON.stringify({ status: 'failed', error: { code: 'INVALID_IMAGE', message: 'Not a valid image' } })
  })
  expect(res.status).toBe(200)
  const check = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}`, { headers: AUTH })
  const body = await check.json()
  expect(body.status).toBe('failed')
  expect(body.error.code).toBe('INVALID_IMAGE')
})

it('does not overwrite completed jobs with processing', async () => {
  const { job_id } = await createJob('key-final')
  await fetch(`${API_URL}/internal/jobs/${job_id}/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...INTERNAL_AUTH },
    body: JSON.stringify({ status: 'processing' })
  })
  await fetch(`${API_URL}/internal/jobs/${job_id}/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...INTERNAL_AUTH },
    body: JSON.stringify({ status: 'completed', processed_url: 'https://cdn.example.com/photo.webp' })
  })

  const res = await fetch(`${API_URL}/internal/jobs/${job_id}/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...INTERNAL_AUTH },
    body: JSON.stringify({ status: 'processing' })
  })

  expect(res.status).toBe(409)
  const body = await res.json()
  expect(body.error.code).toBe('INVALID_STATUS_TRANSITION')

  const check = await fetch(`${API_URL}/api/v1/image-jobs/${job_id}`, { headers: AUTH })
  const job = await check.json()
  expect(job.status).toBe('completed')
})

it('returns 401 without internal token', async () => {
  const { job_id } = await createJob('key-unauth')
  const res = await fetch(`${API_URL}/internal/jobs/${job_id}/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...AUTH },
    body: JSON.stringify({ status: 'processing' })
  })
  expect(res.status).toBe(401)
})
