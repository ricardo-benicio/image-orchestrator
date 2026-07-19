import sharp from 'sharp'
import { ImageProcessingError } from './errors.js'
import { validateMime } from './mimeValidator.js'

const DEFAULT_MAX_DIMENSION_PX = 4096
const DEFAULT_MAX_PIXELS = DEFAULT_MAX_DIMENSION_PX * DEFAULT_MAX_DIMENSION_PX

export async function validateImageBuffer(buffer, {
  maxDimensionPx = parseInt(process.env.MAX_DIMENSION_PX ?? DEFAULT_MAX_DIMENSION_PX.toString(), 10),
  maxPixels = parseInt(process.env.MAX_PIXELS ?? DEFAULT_MAX_PIXELS.toString(), 10)
} = {}) {
  try {
    validateMime(buffer)
  } catch (error) {
    throw new ImageProcessingError(error.code ?? 'INVALID_IMAGE', error.message)
  }

  let metadata
  try {
    metadata = await sharp(buffer).metadata()
  } catch {
    throw new ImageProcessingError('INVALID_IMAGE', 'The source file is not a valid image')
  }

  if (!metadata.width || !metadata.height || !metadata.format) {
    throw new ImageProcessingError('INVALID_IMAGE', 'The source file is not a valid image')
  }

  if (metadata.width > maxDimensionPx || metadata.height > maxDimensionPx) {
    throw new ImageProcessingError('FILE_TOO_LARGE', 'Image exceeds maximum allowed dimensions')
  }

  if (metadata.width * metadata.height > maxPixels) {
    throw new ImageProcessingError('FILE_TOO_LARGE', 'Image exceeds maximum allowed pixels')
  }

  return {
    width: metadata.width,
    height: metadata.height,
    format: metadata.format,
    size_bytes: buffer.length
  }
}
