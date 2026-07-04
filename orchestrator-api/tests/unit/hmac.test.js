import { signPayload, verifySignature } from '../../src/services/webhookService.js'

describe('signPayload', () => {
  it('returns sha256=<hex> string', () => {
    const sig = signPayload('secret', '{"hello":"world"}')
    expect(sig).toMatch(/^sha256=[a-f0-9]{64}$/)
  })

  it('same input always produces same signature', () => {
    const a = signPayload('secret', 'body')
    const b = signPayload('secret', 'body')
    expect(a).toBe(b)
  })

  it('different secret produces different signature', () => {
    const a = signPayload('secret1', 'body')
    const b = signPayload('secret2', 'body')
    expect(a).not.toBe(b)
  })
})

describe('verifySignature', () => {
  it('returns true when signature matches', () => {
    const sig = signPayload('secret', 'body')
    expect(verifySignature('secret', 'body', sig)).toBe(true)
  })

  it('returns false when signature does not match', () => {
    expect(verifySignature('secret', 'body', 'sha256=wrong')).toBe(false)
  })
})
