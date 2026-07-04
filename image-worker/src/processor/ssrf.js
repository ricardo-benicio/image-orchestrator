import { lookup } from 'node:dns/promises'

const PRIVATE_RANGES = [
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,
  /^::1$/,
  /^fc/,
  /^fd/
]

function isPrivateIp(ip) {
  return PRIVATE_RANGES.some(r => r.test(ip))
}

export async function assertSafeUrl(rawUrl) {
  const allowed = (process.env.ALLOWED_SOURCE_HOSTS ?? '').split(',').map(h => h.trim())
  const url = new URL(rawUrl)
  const hostname = url.hostname

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
    if (isPrivateIp(hostname)) throw new Error('URL_NOT_ALLOWED')
    if (!allowed.includes(hostname)) throw new Error('URL_NOT_ALLOWED')
    return
  }

  if (!allowed.includes(hostname)) throw new Error('URL_NOT_ALLOWED')

  const { address } = await lookup(hostname)
  if (isPrivateIp(address)) throw new Error('URL_NOT_ALLOWED')
}
