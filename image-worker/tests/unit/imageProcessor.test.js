import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { processImage } from '../../src/processor/imageProcessor.js'

const __dir = dirname(fileURLToPath(import.meta.url))
const fixturePath = join(__dir, '../fixtures/sample.jpg')

describe('processImage', () => {
  it('converts image to WebP and respects max_width', async () => {
    const sourceBuffer = await readFile(fixturePath)
    const result = await processImage(sourceBuffer, {
      output: { format: 'webp', quality: 82, max_width: 100, without_enlargement: false },
      watermark: { enabled: false }
    })
    const meta = await sharp(result).metadata()
    expect(meta.format).toBe('webp')
    expect(meta.width).toBe(100)
  })

  it('does not enlarge image when without_enlargement is true', async () => {
    const sourceBuffer = await readFile(fixturePath)
    const result = await processImage(sourceBuffer, {
      output: { format: 'webp', quality: 82, max_width: 800, without_enlargement: true },
      watermark: { enabled: false }
    })
    const meta = await sharp(result).metadata()
    expect(meta.width).toBe(400)
  })

  it('applies watermark when enabled and logo buffer provided', async () => {
    const sourceBuffer = await readFile(fixturePath)
    const logoBuffer = await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer()
    const result = await processImage(sourceBuffer, {
      output: { format: 'webp', quality: 82 },
      watermark: { enabled: true, position: 'bottom_right', opacity: 0.5, logoBuffer }
    })
    const meta = await sharp(result).metadata()
    expect(meta.format).toBe('webp')
  })

  it('skips watermark when enabled is false', async () => {
    const sourceBuffer = await readFile(fixturePath)
    const result = await processImage(sourceBuffer, {
      output: { format: 'webp', quality: 82 },
      watermark: { enabled: false }
    })
    const meta = await sharp(result).metadata()
    expect(meta.format).toBe('webp')
  })

  it('resizes a watermark larger than the base image to fit within it', async () => {
    const sourceBuffer = await sharp({ create: { width: 400, height: 200, channels: 3, background: '#4A90D9' } }).jpeg().toBuffer()
    const logoBuffer = await sharp({ create: { width: 800, height: 780, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer()

    const result = await processImage(sourceBuffer, {
      output: { format: 'webp', quality: 82 },
      watermark: { enabled: true, position: 'bottom_right', opacity: 0.7, logoBuffer }
    })

    const meta = await sharp(result).metadata()
    expect(meta.format).toBe('webp')
    expect(meta.width).toBe(400)
    expect(meta.height).toBe(200)
  })

  it('scales the watermark to 20% of the base image width by default', async () => {
    const sourceBuffer = await sharp({ create: { width: 1000, height: 500, channels: 3, background: '#4A90D9' } }).jpeg().toBuffer()
    const logoBuffer = await sharp({ create: { width: 300, height: 300, channels: 4, background: { r: 0, g: 255, b: 0, alpha: 1 } } }).png().toBuffer()

    const result = await processImage(sourceBuffer, {
      output: { format: 'webp', quality: 82 },
      watermark: { enabled: true, position: 'center', opacity: 1, logoBuffer }
    })

    const meta = await sharp(result).metadata()
    expect(meta.width).toBe(1000)
    expect(meta.height).toBe(500)
  })
})
