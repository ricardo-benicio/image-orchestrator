import { lookup } from 'node:dns/promises'
import { ImageProcessingError } from './errors.js'

const PRIVATE_RANGES = [
  /^127\./,
  /^0\.0\.0\.0$/,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,
  /^::1$/,
  /^\[::1\]$/,
  /^fc/i,
  /^fd/i,
  /^\[fc/i,
  /^\[fd/i
]

function isPrivateIp(ip) {
  return PRIVATE_RANGES.some(r => r.test(ip.toLowerCase()))
}

// Tolerates accidental "https://host" entries in ALLOWED_SOURCE_HOSTS/ALLOWED_INTERNAL_HOSTS,
// which otherwise fail the exact-match check against url.hostname silently.
function normalizeHostEntry(entry) {
  const trimmed = entry.trim()
  return trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
}

export async function assertSafeUrl(rawUrl) {
  // Staging-only escape hatch for manual watermark testing against public test URLs
  // (e.g. upload.wikimedia.org) not covered by ALLOWED_SOURCE_HOSTS. Never active in
  // production — NODE_ENV=production must be set in that environment (see .env.example).
  if (process.env.DISABLE_SSRF_CHECK === 'true' && process.env.NODE_ENV !== 'production') {
    return
  }

  const allowed = (process.env.ALLOWED_SOURCE_HOSTS ?? '').split(',').map(normalizeHostEntry)
  const internal = (process.env.ALLOWED_INTERNAL_HOSTS ?? '').split(',').map(normalizeHostEntry).filter(Boolean)
  const url = parseSafeUrl(rawUrl)
  const hostname = url.hostname

  if (hostname === 'localhost') throwUrlNotAllowed()

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
    if (isPrivateIp(hostname)) throwUrlNotAllowed()
    if (!allowed.includes(hostname)) throwUrlNotAllowed()
    return
  }

  if (isPrivateIp(hostname)) throwUrlNotAllowed()
  if (!allowed.includes(hostname)) throwUrlNotAllowed()
  if (internal.includes(hostname)) return

  const { address } = await lookup(hostname)
  if (isPrivateIp(address)) throwUrlNotAllowed()
}

export function resolveRedirectUrl(currentUrl, location) {
  if (!location) throwUrlNotAllowed()
  return new URL(location, currentUrl).toString()
}

function parseSafeUrl(rawUrl) {
  try {
    const url = new URL(rawUrl)
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('invalid protocol')
    return url
  } catch {
    throwUrlNotAllowed()
  }
}

function throwUrlNotAllowed() {
  throw new ImageProcessingError('URL_NOT_ALLOWED', 'URL_NOT_ALLOWED')
}
