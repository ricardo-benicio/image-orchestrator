import { sanitizeUrlForLog } from '../../src/utils/sanitizeUrlForLog.js'

describe('sanitizeUrlForLog', () => {
  test('masks query strings from presigned URLs', () => {
    expect(sanitizeUrlForLog('https://bucket.s3.amazonaws.com/path/photo.jpg?X-Amz-Signature=abc')).toBe(
      'https://bucket.s3.amazonaws.com/path/photo.jpg?[masked]'
    )
  })

  test('keeps URLs without query strings readable', () => {
    expect(sanitizeUrlForLog('https://cdn.example.com/images/photo.webp')).toBe(
      'https://cdn.example.com/images/photo.webp'
    )
  })

  test('returns a safe placeholder for invalid URLs', () => {
    expect(sanitizeUrlForLog('not a url')).toBe('[invalid-url]')
  })
})
