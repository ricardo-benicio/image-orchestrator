const TTL_MS = 5 * 60 * 1000
const MAX_ENTRIES = 50

let cache = new Map()

export function getCachedLogo(url) {
  const entry = cache.get(url)
  if (!entry) return undefined

  if (Date.now() - entry.cachedAt > TTL_MS) {
    cache.delete(url)
    return undefined
  }

  // reinsere para marcar como recentemente usado (ordem de insercao do Map = ordem de uso)
  cache.delete(url)
  cache.set(url, entry)
  return entry.buffer
}

export function setCachedLogo(url, buffer) {
  cache.delete(url)
  cache.set(url, { buffer, cachedAt: Date.now() })

  if (cache.size > MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value
    cache.delete(oldestKey)
  }
}

export function __resetLogoCacheForTests() {
  cache = new Map()
}
