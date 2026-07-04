import { jest } from '@jest/globals'

const mockQuery = jest.fn()
jest.unstable_mockModule('../../src/db/client.js', () => ({ pool: { query: mockQuery } }))

const mockAddJob = jest.fn()
jest.unstable_mockModule('../../src/queue/producer.js', () => ({ addJob: mockAddJob }))

const { createJob, getJob } = await import('../../src/services/jobService.js')

describe('createJob', () => {
  beforeEach(() => jest.clearAllMocks())

  it('returns existing job when idempotency key already exists', async () => {
    const existing = { id: 'existing-id', status: 'queued', idempotency_key: 'key-1' }
    mockQuery
      .mockResolvedValueOnce({ rows: [existing] })
    const result = await createJob({ idempotencyKey: 'key-1', source: {}, output: {}, watermark: {}, callback: {} })
    expect(result.id).toBe('existing-id')
    expect(result.isExisting).toBe(true)
    expect(mockAddJob).not.toHaveBeenCalled()
  })

  it('creates new job and enqueues when key is new', async () => {
    const newJob = { id: 'new-id', status: 'queued', idempotency_key: 'key-2' }
    mockQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [newJob] })
    const result = await createJob({
      idempotencyKey: 'key-2',
      source: { system: 'c2s-crm', image_id: '1', entity_type: 'property', entity_id: '2', original_url: 'https://s3.example.com/photo.jpg' },
      output: { path: 'processed/photo.webp', format: 'webp' },
      watermark: { enabled: false },
      callback: { url: 'https://crm.example.com/webhooks/image-processing' }
    })
    expect(result.id).toBe('new-id')
    expect(result.isExisting).toBe(false)
    expect(mockAddJob).toHaveBeenCalledWith('new-id', expect.any(Object))
  })
})

describe('getJob', () => {
  it('returns null when job not found', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] })
    const result = await getJob('non-existent-id')
    expect(result).toBeNull()
  })

  it('returns job when found', async () => {
    const job = { id: 'some-id', status: 'completed' }
    mockQuery.mockResolvedValueOnce({ rows: [job] })
    const result = await getJob('some-id')
    expect(result.id).toBe('some-id')
  })
})
