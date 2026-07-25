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
})
