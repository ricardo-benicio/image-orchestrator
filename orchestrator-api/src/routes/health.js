import { Router } from 'express'
import { pool } from '../db/client.js'
import { getQueue } from '../queue/producer.js'

const router = Router()
const REQUIRED_CONFIG = ['DATABASE_URL', 'REDIS_URL', 'API_BEARER_TOKEN', 'INTERNAL_TOKEN', 'IMAGE_WEBHOOK_SECRET']

router.get('/health', (_req, res) => res.json({ status: 'ok' }))

router.get('/ready', async (_req, res) => {
  const result = await checkReadiness()
  res.status(result.statusCode).json(result.body)
})

export async function checkReadiness({
  env = process.env,
  checkPostgres = defaultPostgresCheck,
  checkRedis = defaultRedisCheck
} = {}) {
  const [postgres, redis] = await Promise.all([
    resolveCheck(checkPostgres),
    resolveCheck(checkRedis)
  ])
  const config = REQUIRED_CONFIG.every((key) => env[key]?.trim())
  const ok = postgres && redis && config

  return {
    statusCode: ok ? 200 : 503,
    body: { status: ok ? 'ok' : 'error', postgres, redis, config }
  }
}

async function defaultPostgresCheck() {
  try {
    await pool.query('SELECT 1')
    return true
  } catch {
    return false
  }
}

async function defaultRedisCheck() {
  try {
    const client = await getQueue().client
    await client.ping()
    return true
  } catch {
    return false
  }
}

async function resolveCheck(check) {
  try {
    return await check()
  } catch {
    return false
  }
}

export default router
