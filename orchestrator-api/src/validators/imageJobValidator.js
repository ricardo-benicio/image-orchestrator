const REQUIRED_FIELDS = [
  'source.system',
  'source.image_id',
  'source.entity_type',
  'source.entity_id',
  'source.original_url',
  'output.path',
  'output.format',
  'callback.url'
]

const ALLOWED_SYSTEMS = ['c2s-crm']
const ALLOWED_ENTITY_TYPES = ['property', 'building']
const ALLOWED_FORMATS = ['webp', 'jpeg', 'png']
const ALLOWED_POSITIONS = [
  'top_left',
  'top_center',
  'top_right',
  'middle_left',
  'center',
  'middle_right',
  'bottom_left',
  'bottom_center',
  'bottom_right'
]

export function validateImageJobPayload(payload, env = process.env) {
  for (const field of REQUIRED_FIELDS) {
    if (isBlank(getPath(payload, field))) {
      return invalid(400, `Field '${field}' is required`, { field, code: 'required' })
    }
  }

  const enumError = validateEnums(payload)
  if (enumError) return enumError

  const typeError = validateOptionalTypes(payload)
  if (typeError) return typeError

  const rangeError = validateRanges(payload, env)
  if (rangeError) return rangeError

  const urlError = validateUrls(payload)
  if (urlError) return urlError

  if (payload.watermark?.enabled === true && isBlank(payload.watermark.logo_url)) {
    return invalid(400, "Field 'watermark.logo_url' is required when watermark is enabled", {
      field: 'watermark.logo_url',
      code: 'required_when_enabled'
    })
  }

  return { valid: true, details: [] }
}

function validateEnums(payload) {
  return validateEnum('source.system', payload.source.system, ALLOWED_SYSTEMS)
    ?? validateEnum('source.entity_type', payload.source.entity_type, ALLOWED_ENTITY_TYPES)
    ?? validateEnum('output.format', payload.output.format, ALLOWED_FORMATS)
    ?? (payload.watermark?.position === undefined ? null : validateEnum('watermark.position', payload.watermark.position, ALLOWED_POSITIONS))
}

function validateOptionalTypes(payload) {
  return validateOptionalBoolean('output.without_enlargement', payload.output.without_enlargement)
    ?? validateOptionalBoolean('watermark.enabled', payload.watermark?.enabled)
}

function validateRanges(payload, env) {
  const maxDimension = parseInt(env.MAX_DIMENSION_PX ?? '4096', 10)

  return validateNumberRange('output.quality', payload.output.quality, { min: 1, max: 100, integer: true })
    ?? validateNumberRange('output.max_width', payload.output.max_width, { min: 1, max: maxDimension, integer: true })
    ?? validateNumberRange('watermark.opacity', payload.watermark?.opacity, { min: 0, max: 1 })
}

function validateUrls(payload) {
  return validateUrl('source.original_url', payload.source.original_url)
    ?? validateUrl('callback.url', payload.callback.url)
    ?? (payload.watermark?.logo_url === undefined ? null : validateUrl('watermark.logo_url', payload.watermark.logo_url))
}

function validateEnum(field, value, allowed) {
  if (allowed.includes(value)) return null
  return invalid(422, `Field '${field}' must be one of: ${allowed.join(', ')}`, {
    field,
    code: 'invalid_enum',
    allowed
  })
}

function validateOptionalBoolean(field, value) {
  if (value === undefined || typeof value === 'boolean') return null
  return invalid(422, `Field '${field}' must be a boolean`, { field, code: 'invalid_type', expected: 'boolean' })
}

function validateNumberRange(field, value, { min, max, integer = false }) {
  if (value === undefined) return null
  if (typeof value !== 'number' || Number.isNaN(value) || (integer && !Number.isInteger(value))) {
    return invalid(422, `Field '${field}' must be a number`, { field, code: 'invalid_type', expected: 'number' })
  }
  if (value < min) return invalid(422, `Field '${field}' must be greater than or equal to ${min}`, { field, code: 'too_small', min })
  if (value > max) return invalid(422, `Field '${field}' must be less than or equal to ${max}`, { field, code: 'too_large', max })
  return null
}

function validateUrl(field, value) {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('invalid protocol')
    return null
  } catch {
    return invalid(422, `Field '${field}' must be a valid URL`, { field, code: 'invalid_url' })
  }
}

function invalid(status, message, detail) {
  return { valid: false, status, message, details: [detail] }
}

function getPath(object, path) {
  return path.split('.').reduce((value, key) => value?.[key], object)
}

function isBlank(value) {
  return value === undefined || value === null || value === ''
}

export function validateBatchPayload(body, env = process.env) {
  const maxSize = parseInt(env.BATCH_MAX_SIZE ?? '50', 10)

  if (!Array.isArray(body?.jobs)) {
    return { error: { code: 'INVALID_PAYLOAD', message: "'jobs' must be a non-empty array", status: 422 } }
  }
  if (body.jobs.length === 0) {
    return { error: { code: 'BATCH_EMPTY', message: 'Batch must contain at least one job', status: 422 } }
  }
  if (body.jobs.length > maxSize) {
    return { error: { code: 'BATCH_TOO_LARGE', message: `Batch exceeds maximum size of ${maxSize}`, status: 422 } }
  }

  const validItems = []
  const results = []

  for (const item of body.jobs) {
    const key = item?.idempotency_key
    if (!key) {
      results.push({ idempotency_key: null, status: 'rejected', error: { code: 'MISSING_IDEMPOTENCY_KEY', message: 'idempotency_key is required per item' } })
      continue
    }

    const validation = validateImageJobPayload(item, env)
    if (!validation.valid) {
      results.push({ idempotency_key: key, status: 'rejected', error: { code: 'INVALID_PAYLOAD', message: validation.message } })
      continue
    }

    validItems.push(item)
  }

  return { validItems, results }
}
