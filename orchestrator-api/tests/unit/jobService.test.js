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

const { createJobBatch } = await import('../../src/services/jobService.js')

const makeItem = (idempotencyKey, imageId = '1') => ({
  idempotency_key: idempotencyKey,
  source: { system: 'c2s-crm', image_id: imageId, entity_type: 'property', entity_id: '1', original_url: 'https://example.com/img.jpg' },
  output: { path: `images/out-${imageId}.webp`, format: 'webp' },
  watermark: {},
  callback: { url: 'https://crm.example.com/webhook' }
})

describe('createJobBatch', () => {
  test('inserts new items and returns job rows', async () => {
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [] }) // SELECT (not found)
        .mockResolvedValueOnce({ rows: [{ id: 'job-1', status: 'queued', idempotency_key: 'key-1' }] }) // INSERT
        .mockResolvedValueOnce(undefined), // COMMIT
      release: jest.fn()
    }
    const mockPool = { connect: jest.fn().mockResolvedValue(mockClient) }
    const mockAddJob = jest.fn()

    const results = await createJobBatch([makeItem('key-1')], { pool: mockPool, addJobFn: mockAddJob })

    expect(results).toHaveLength(1)
    expect(results[0].id).toBe('job-1')
    expect(results[0].isExisting).toBe(false)
    expect(mockAddJob).toHaveBeenCalledTimes(1)
    expect(mockClient.release).toHaveBeenCalled()
  })

  test('returns existing job for duplicate idempotency_key', async () => {
    const existingRow = { id: 'job-existing', status: 'queued', idempotency_key: 'key-1' }
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [existingRow] }) // SELECT (found)
        .mockResolvedValueOnce(undefined), // COMMIT
      release: jest.fn()
    }
    const mockPool = { connect: jest.fn().mockResolvedValue(mockClient) }
    const mockAddJob = jest.fn()

    const results = await createJobBatch([makeItem('key-1')], { pool: mockPool, addJobFn: mockAddJob })

    expect(results[0].id).toBe('job-existing')
    expect(results[0].isExisting).toBe(true)
    expect(mockAddJob).not.toHaveBeenCalled()
  })

  test('swallows enqueue error after successful commit and still returns job', async () => {
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [] }) // SELECT (not found)
        .mockResolvedValueOnce({ rows: [{ id: 'job-2', status: 'queued', idempotency_key: 'key-2' }] }) // INSERT
        .mockResolvedValueOnce(undefined), // COMMIT
      release: jest.fn()
    }
    const mockPool = { connect: jest.fn().mockResolvedValue(mockClient) }
    const mockAddJob = jest.fn().mockRejectedValue(new Error('queue unavailable'))

    const results = await createJobBatch([makeItem('key-2')], { pool: mockPool, addJobFn: mockAddJob })

    expect(results).toHaveLength(1)
    expect(results[0].id).toBe('job-2')
    expect(mockAddJob).toHaveBeenCalledTimes(1)
    expect(mockClient.release).toHaveBeenCalled()
  })

  test('rolls back and throws on db error', async () => {
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockRejectedValueOnce(new Error('db error')) // SELECT fails
        .mockResolvedValueOnce(undefined), // ROLLBACK
      release: jest.fn()
    }
    const mockPool = { connect: jest.fn().mockResolvedValue(mockClient) }

    await expect(createJobBatch([makeItem('key-1')], { pool: mockPool, addJobFn: jest.fn() }))
      .rejects.toThrow('db error')
    expect(mockClient.release).toHaveBeenCalled()
  })
})
