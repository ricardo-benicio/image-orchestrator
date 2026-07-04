import { assertSafeUrl } from '../../src/processor/ssrf.js'

describe('assertSafeUrl', () => {
  const OLD_ENV = process.env
  beforeEach(() => { process.env = { ...OLD_ENV, ALLOWED_SOURCE_HOSTS: 's3.example.com,cdn.example.com' } })
  afterEach(() => { process.env = OLD_ENV })

  it('throws for IP in loopback range', async () => {
    await expect(assertSafeUrl('http://127.0.0.1/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('throws for IP in private range 10.x', async () => {
    await expect(assertSafeUrl('http://10.0.0.1/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('throws for IP in private range 192.168.x', async () => {
    await expect(assertSafeUrl('http://192.168.1.1/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('throws for host not in allowlist', async () => {
    await expect(assertSafeUrl('http://evil.com/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('does not throw for allowed host (no real DNS needed — mocked)', async () => {
    process.env.ALLOWED_SOURCE_HOSTS = '1.2.3.4'
    await expect(assertSafeUrl('http://1.2.3.4/photo.jpg')).resolves.not.toThrow()
  })
})
