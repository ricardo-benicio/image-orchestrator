import sharp from 'sharp'
import { ImageProcessingError } from '../../src/processor/errors.js'
import { validateImageBuffer } from '../../src/processor/imageValidator.js'

async function imageBuffer({ width = 10, height = 8, format = 'jpeg' } = {}) {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 120, g: 80, b: 40 }
    }
  })[format]().toBuffer()
}

describe('ImageProcessingError', () => {
  test('carries a stable error code', () => {
    const error = new ImageProcessingError('FILE_TOO_LARGE', 'Image exceeds maximum allowed size')

    expect(error.code).toBe('FILE_TOO_LARGE')
    expect(error.message).toBe('Image exceeds maximum allowed size')
  })
})

describe('validateImageBuffer', () => {
  test('returns image metadata for a valid JPEG', async () => {
    const buffer = await imageBuffer({ width: 12, height: 9, format: 'jpeg' })

    await expect(validateImageBuffer(buffer)).resolves.toEqual({
      width: 12,
      height: 9,
      format: 'jpeg',
      size_bytes: buffer.length
    })
  })

  test('rejects invalid image bytes', async () => {
    await expect(validateImageBuffer(Buffer.from('not-image'))).rejects.toMatchObject({
      code: 'INVALID_IMAGE'
    })
  })

  test('rejects images above max dimension', async () => {
    const buffer = await imageBuffer({ width: 20, height: 10, format: 'png' })

    await expect(validateImageBuffer(buffer, { maxDimensionPx: 10 })).rejects.toMatchObject({
      code: 'FILE_TOO_LARGE'
    })
  })

  test('rejects images above max total pixels', async () => {
    const buffer = await imageBuffer({ width: 20, height: 20, format: 'webp' })

    await expect(validateImageBuffer(buffer, { maxPixels: 100 })).rejects.toMatchObject({
      code: 'FILE_TOO_LARGE'
    })
  })
})
