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
