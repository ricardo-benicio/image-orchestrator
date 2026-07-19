import { checkReadiness } from '../../src/routes/health.js'

const completeEnv = {
  DATABASE_URL: 'postgres://example',
  REDIS_URL: 'redis://example',
  API_BEARER_TOKEN: 'secret',
  INTERNAL_TOKEN: 'internal',
  IMAGE_WEBHOOK_SECRET: 'webhook'
}

describe('checkReadiness', () => {
  test('returns ok when postgres, redis, and config are healthy', async () => {
    await expect(checkReadiness({
      env: completeEnv,
      checkPostgres: async () => true,
      checkRedis: async () => true
    })).resolves.toEqual({
      statusCode: 200,
      body: { status: 'ok', postgres: true, redis: true, config: true }
    })
  })

  test('returns 503 when redis fails', async () => {
    await expect(checkReadiness({
      env: completeEnv,
      checkPostgres: async () => true,
      checkRedis: async () => false
    })).resolves.toEqual({
      statusCode: 503,
      body: { status: 'error', postgres: true, redis: false, config: true }
    })
  })

  test('returns 503 when required config is missing', async () => {
    await expect(checkReadiness({
      env: { ...completeEnv, INTERNAL_TOKEN: '' },
      checkPostgres: async () => true,
      checkRedis: async () => true
    })).resolves.toEqual({
      statusCode: 503,
      body: { status: 'error', postgres: true, redis: true, config: false }
    })
  })
})
