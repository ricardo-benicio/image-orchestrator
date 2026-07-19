import { validateMime } from '../../src/processor/mimeValidator.js'

describe('validateMime', () => {
  it('accepts JPEG', () => {
    const buf = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
    expect(() => validateMime(buf)).not.toThrow()
  })

  it('accepts PNG', () => {
    const buf = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x00])
    expect(() => validateMime(buf)).not.toThrow()
  })

  it('accepts WebP', () => {
    const buf = Buffer.alloc(12)
    buf.write('RIFF', 0, 'ascii')
    buf.write('WEBP', 8, 'ascii')
    expect(() => validateMime(buf)).not.toThrow()
  })

  it('rejects PDF', () => {
    const buf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
    expectInvalidImage(buf)
  })

  it('rejects GIF', () => {
    const buf = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
    expectInvalidImage(buf)
  })

  it('rejects buffer too small', () => {
    const buf = Buffer.from([0xFF, 0xD8])
    expectInvalidImage(buf)
  })
})

function expectInvalidImage(buffer) {
  try {
    validateMime(buffer)
  } catch (error) {
    expect(error.code).toBe('INVALID_IMAGE')
    return
  }

  throw new Error('Expected validateMime to reject invalid image')
}
