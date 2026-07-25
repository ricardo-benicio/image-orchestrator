import sharp from 'sharp'

const WATERMARK_WIDTH_RATIO = 0.20

const POSITION_MAP = {
  top_left:      'northwest',
  top_center:    'north',
  top_right:     'northeast',
  middle_left:   'west',
  center:        'center',
  middle_right:  'east',
  bottom_left:   'southwest',
  bottom_center: 'south',
  bottom_right:  'southeast'
}

export async function processImage(sourceBuffer, { output, watermark }) {
  let pipeline = sharp(sourceBuffer)

  if (output.max_width) {
    pipeline = pipeline.resize(output.max_width, null, { withoutEnlargement: output.without_enlargement ?? true })
  }

  if (watermark?.enabled && watermark.logoBuffer) {
    const baseBuffer = await pipeline.toBuffer()
    pipeline = sharp(baseBuffer)
    const { width: baseWidth } = await sharp(baseBuffer).metadata()

    const opacity = watermark.opacity ?? 0.5
    const gravity = POSITION_MAP[watermark.position ?? 'center'] ?? 'center'
    const targetWidth = Math.round(baseWidth * WATERMARK_WIDTH_RATIO)
    const logoResized = await sharp(watermark.logoBuffer)
      .resize({ width: targetWidth, fit: 'inside' })
      .ensureAlpha()
      .modulate({ brightness: 1 })
      .toBuffer()

    pipeline = pipeline.composite([{
      input: await applyOpacity(logoResized, opacity),
      gravity
    }])
  }

  const format = output.format ?? 'webp'
  const quality = output.quality ?? 82

  if (format === 'webp') return pipeline.webp({ quality }).toBuffer()
  if (format === 'jpeg') return pipeline.jpeg({ quality }).toBuffer()
  return pipeline.png().toBuffer()
}

async function applyOpacity(buffer, opacity) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  for (let i = 3; i < data.length; i += 4) {
    data[i] = Math.round(data[i] * opacity)
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer()
}
