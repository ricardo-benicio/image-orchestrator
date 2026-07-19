import { ImageProcessingError } from './errors.js'

export function validateMime(buffer) {
  if (buffer.length < 12) throw new ImageProcessingError('INVALID_IMAGE', 'The source file is not a valid image')

  const isJpeg = buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47
  const isWebp = buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP'

  if (!isJpeg && !isPng && !isWebp) throw new ImageProcessingError('INVALID_IMAGE', 'The source file is not a valid image')
}
