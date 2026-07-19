import { timingSafeEqual } from 'node:crypto'

function makeTokenMiddleware(envVar) {
  return (req, res, next) => {
    const token = parseBearerToken(req.headers.authorization)
    if (!safeCompareToken(token, process.env[envVar])) {
      return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } })
    }
    next()
  }
}

export function safeCompareToken(received, expected) {
  if (!received || !expected) return false

  const receivedBuffer = Buffer.from(received)
  const expectedBuffer = Buffer.from(expected)

  if (receivedBuffer.length !== expectedBuffer.length) return false

  return timingSafeEqual(receivedBuffer, expectedBuffer)
}

function parseBearerToken(header) {
  const match = /^Bearer ([^\s]+)$/.exec(header ?? '')
  return match?.[1]
}

export const bearerAuth = makeTokenMiddleware('API_BEARER_TOKEN')
export const internalAuth = makeTokenMiddleware('INTERNAL_TOKEN')
