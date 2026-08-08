import { validateImageJobPayload, validateBatchPayload } from '../../src/validators/imageJobValidator.js'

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

describe('validateImageJobPayload', () => {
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

    expect(validateImageJobPayload(payload)).toEqual({
      valid: false,
      status: 422,
      message: "Field 'output.format' must be one of: webp, jpeg, png",
      details: [{ field: 'output.format', code: 'invalid_enum', allowed: ['webp', 'jpeg', 'png'] }]
    })
  })

  test('requires logo_url when watermark is enabled', () => {
    const payload = structuredClone(validPayload)
    payload.watermark = { enabled: true }

    expect(validateImageJobPayload(payload).details).toContainEqual({
      field: 'watermark.logo_url',
      code: 'required_when_enabled'
    })
  })

  test('rejects max_width above configured limit', () => {
    const payload = structuredClone(validPayload)
    payload.output.max_width = 4097

    expect(validateImageJobPayload(payload, { MAX_DIMENSION_PX: '4096' })).toEqual({
      valid: false,
      status: 422,
      message: "Field 'output.max_width' must be less than or equal to 4096",
      details: [{ field: 'output.max_width', code: 'too_large', max: 4096 }]
    })
  })
})

describe('validateBatchPayload', () => {
  const validItem = {
    idempotency_key: 'key-1',
    source: { system: 'c2s-crm', image_id: '1', entity_type: 'property', entity_id: '1', original_url: 'https://example.com/img.jpg' },
    output: { path: 'images/out.webp', format: 'webp' },
    watermark: {},
    callback: { url: 'https://crm.example.com/webhook' }
  }

  test('rejects non-array jobs', () => {
    expect(validateBatchPayload({ jobs: 'not-array' }).error.code).toBe('INVALID_PAYLOAD')
  })

  test('rejects empty batch', () => {
    expect(validateBatchPayload({ jobs: [] }).error.code).toBe('BATCH_EMPTY')
  })

  test('rejects batch above limit', () => {
    const items = Array.from({ length: 51 }, (_, i) => ({ ...validItem, idempotency_key: `key-${i}` }))
    expect(validateBatchPayload({ jobs: items }).error.code).toBe('BATCH_TOO_LARGE')
  })

  test('rejects item without idempotency_key as rejected result', () => {
    const { results } = validateBatchPayload({ jobs: [{ ...validItem, idempotency_key: undefined }] })
    expect(results[0].status).toBe('rejected')
    expect(results[0].error.code).toBe('MISSING_IDEMPOTENCY_KEY')
  })

  test('rejects item with invalid payload as rejected result', () => {
    const item = { ...validItem, idempotency_key: 'key-1', output: { ...validItem.output, format: 'gif' } }
    const { results } = validateBatchPayload({ jobs: [item] })
    expect(results[0].status).toBe('rejected')
    expect(results[0].error.code).toBe('INVALID_PAYLOAD')
  })

  test('returns valid items and empty rejections for clean batch', () => {
    const { validItems, results } = validateBatchPayload({ jobs: [validItem] })
    expect(validItems).toHaveLength(1)
    expect(results).toHaveLength(0)
  })

  test('separates valid and invalid items in mixed batch', () => {
    const bad = { ...validItem, idempotency_key: 'key-bad', output: { ...validItem.output, format: 'gif' } }
    const { validItems, results } = validateBatchPayload({ jobs: [validItem, bad] })
    expect(validItems).toHaveLength(1)
    expect(results).toHaveLength(1)
    expect(results[0].status).toBe('rejected')
  })
})
