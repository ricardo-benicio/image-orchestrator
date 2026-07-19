import { jest } from '@jest/globals'
import { bearerAuth, internalAuth, safeCompareToken } from '../../src/middleware/auth.js'

function mockRes() {
  const res = {}
  res.status = (code) => { res._status = code; return res }
  res.json = (body) => { res._body = body; return res }
  return res
}

describe('bearerAuth', () => {
  const OLD_ENV = process.env
  beforeEach(() => { process.env = { ...OLD_ENV, API_BEARER_TOKEN: 'secret' } })
  afterEach(() => { process.env = OLD_ENV })

  it('calls next when token is valid', () => {
    const req = { headers: { authorization: 'Bearer secret' } }
    const res = mockRes()
    const next = jest.fn()
    bearerAuth(req, res, next)
    expect(next).toHaveBeenCalled()
  })

  it('returns 401 when token is missing', () => {
    const req = { headers: {} }
    const res = mockRes()
    bearerAuth(req, res, jest.fn())
    expect(res._status).toBe(401)
    expect(res._body).toEqual({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } })
  })

  it('returns 401 when token is wrong', () => {
    const req = { headers: { authorization: 'Bearer wrong' } }
    const res = mockRes()
    bearerAuth(req, res, jest.fn())
    expect(res._status).toBe(401)
  })

  it('returns 401 when authorization scheme is malformed', () => {
    const req = { headers: { authorization: 'Token secret' } }
    const res = mockRes()
    bearerAuth(req, res, jest.fn())
    expect(res._status).toBe(401)
  })
})

describe('safeCompareToken', () => {
  it('returns true for matching tokens', () => {
    expect(safeCompareToken('secret', 'secret')).toBe(true)
  })

  it('returns false for missing or different-length tokens', () => {
    expect(safeCompareToken(undefined, 'secret')).toBe(false)
    expect(safeCompareToken('short', 'secret')).toBe(false)
  })

  it('returns false for same-length non-matching tokens', () => {
    expect(safeCompareToken('secxxx', 'secret')).toBe(false)
  })
})

describe('internalAuth', () => {
  const OLD_ENV = process.env
  beforeEach(() => { process.env = { ...OLD_ENV, INTERNAL_TOKEN: 'internal-secret' } })
  afterEach(() => { process.env = OLD_ENV })

  it('calls next when internal token is valid', () => {
    const req = { headers: { authorization: 'Bearer internal-secret' } }
    const res = mockRes()
    const next = jest.fn()
    internalAuth(req, res, next)
    expect(next).toHaveBeenCalled()
  })

  it('returns 401 when internal token is wrong', () => {
    const req = { headers: { authorization: 'Bearer wrong' } }
    const res = mockRes()
    internalAuth(req, res, jest.fn())
    expect(res._status).toBe(401)
  })
})
