import { Router } from 'express'
import { pool } from '../db/client.js'

const router = Router()

router.get('/health', (_req, res) => res.json({ status: 'ok' }))

router.get('/ready', async (_req, res) => {
  try {
    await pool.query('SELECT 1')
    res.json({ status: 'ok', postgres: true })
  } catch {
    res.status(503).json({ status: 'error', postgres: false })
  }
})

export default router
