import { assertSafeUrl, resolveRedirectUrl } from '../../src/processor/ssrf.js'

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

  it('throws for localhost hostname', async () => {
    process.env.ALLOWED_SOURCE_HOSTS = 'localhost'
    await expect(assertSafeUrl('http://localhost/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('throws for 0.0.0.0', async () => {
    process.env.ALLOWED_SOURCE_HOSTS = '0.0.0.0'
    await expect(assertSafeUrl('http://0.0.0.0/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('throws for loopback IPv6', async () => {
    process.env.ALLOWED_SOURCE_HOSTS = '[::1]'
    await expect(assertSafeUrl('http://[::1]/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('throws for invalid protocol', async () => {
    await expect(assertSafeUrl('file:///etc/passwd')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('does not throw for allowed host (no real DNS needed — mocked)', async () => {
    process.env.ALLOWED_SOURCE_HOSTS = '1.2.3.4'
    await expect(assertSafeUrl('http://1.2.3.4/photo.jpg')).resolves.not.toThrow()
  })

  it('normalizes allowlist entries with a scheme prefix (e.g. "https://host")', async () => {
    process.env.ALLOWED_SOURCE_HOSTS = 'upload.wikimedia.org,https://kerchief-unlined-deodorize.ngrok-free.dev'
    process.env.ALLOWED_INTERNAL_HOSTS = 'kerchief-unlined-deodorize.ngrok-free.dev'
    await expect(assertSafeUrl('https://kerchief-unlined-deodorize.ngrok-free.dev/photo.jpg')).resolves.not.toThrow()
  })

  it('resolves relative redirect locations', () => {
    expect(resolveRedirectUrl('https://s3.example.com/a/photo.jpg', '/b/photo.jpg')).toBe('https://s3.example.com/b/photo.jpg')
  })

  it('rejects missing redirect location', () => {
    expect(() => resolveRedirectUrl('https://s3.example.com/a/photo.jpg')).toThrow('URL_NOT_ALLOWED')
  })

  it('bypasses all checks when DISABLE_SSRF_CHECK=true and NODE_ENV is not production', async () => {
    process.env.DISABLE_SSRF_CHECK = 'true'
    process.env.NODE_ENV = 'test'
    await expect(assertSafeUrl('http://127.0.0.1/photo.jpg')).resolves.not.toThrow()
  })

  it('still blocks private IPs when DISABLE_SSRF_CHECK=true but NODE_ENV=production', async () => {
    process.env.DISABLE_SSRF_CHECK = 'true'
    process.env.NODE_ENV = 'production'
    await expect(assertSafeUrl('http://127.0.0.1/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })

  it('behaves as before when DISABLE_SSRF_CHECK is unset', async () => {
    delete process.env.DISABLE_SSRF_CHECK
    process.env.NODE_ENV = 'test'
    await expect(assertSafeUrl('http://127.0.0.1/photo.jpg')).rejects.toThrow('URL_NOT_ALLOWED')
  })
})
