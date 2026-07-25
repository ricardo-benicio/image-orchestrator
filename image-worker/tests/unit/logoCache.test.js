import { getCachedLogo, setCachedLogo, __resetLogoCacheForTests } from '../../src/processor/logoCache.js'

describe('logoCache', () => {
  beforeEach(() => {
    __resetLogoCacheForTests()
  })

  it('returns undefined for a URL not yet cached', () => {
    expect(getCachedLogo('http://minio:9000/orchestrator-images/logo-a.png')).toBeUndefined()
  })

  it('returns the cached buffer after setCachedLogo', () => {
    const url = 'http://minio:9000/orchestrator-images/logo-a.png'
    const buffer = Buffer.from('fake-logo-bytes')
    setCachedLogo(url, buffer)
    expect(getCachedLogo(url)).toBe(buffer)
  })

  it('expires an entry after the TTL has passed', () => {
    const url = 'http://minio:9000/orchestrator-images/logo-b.png'
    const buffer = Buffer.from('fake-logo-bytes')
    const realNow = Date.now
    let fakeNow = 1_000_000
    Date.now = () => fakeNow

    setCachedLogo(url, buffer)
    expect(getCachedLogo(url)).toBe(buffer)

    fakeNow += 5 * 60 * 1000 + 1 // TTL (5 min) + 1ms
    expect(getCachedLogo(url)).toBeUndefined()

    Date.now = realNow
  })

  it('evicts the least recently used entry when over capacity', () => {
    for (let i = 0; i < 50; i++) {
      setCachedLogo(`http://minio:9000/logo-${i}.png`, Buffer.from(`buf-${i}`))
    }

    // insere a 51a entrada, deve evictar a menos recentemente usada (logo-0,
    // pois nao foi acessada desde a insercao e e a mais antiga)
    setCachedLogo('http://minio:9000/logo-50.png', Buffer.from('buf-50'))
    expect(getCachedLogo('http://minio:9000/logo-0.png')).toBeUndefined()
    expect(getCachedLogo('http://minio:9000/logo-50.png')).toBeDefined()
  })

  it('refreshes recency on read, so a touched entry survives eviction instead of the next-oldest one', () => {
    for (let i = 0; i < 50; i++) {
      setCachedLogo(`http://minio:9000/logo-${i}.png`, Buffer.from(`buf-${i}`))
    }

    // touch logo-0 by reading it, marking it as most recently used
    expect(getCachedLogo('http://minio:9000/logo-0.png')).toBeDefined()

    // insert a 51st entry; logo-1 is now the least recently used (logo-0
    // was refreshed by the read above), so logo-1 should be evicted instead
    setCachedLogo('http://minio:9000/logo-50.png', Buffer.from('buf-50'))

    expect(getCachedLogo('http://minio:9000/logo-1.png')).toBeUndefined()
    expect(getCachedLogo('http://minio:9000/logo-0.png')).toBeDefined()
    expect(getCachedLogo('http://minio:9000/logo-50.png')).toBeDefined()
  })
})
