import app from './app.js'
import logger from './logger.js'
import { pool } from './db/client.js'

const PORT = process.env.PORT ?? 3000

const server = app.listen(PORT, () => {
  logger.info({ event: 'server_started', port: PORT }, 'Server listening')
})

async function shutdown() {
  logger.info('Shutting down...')
  server.close()
  await pool.end()
  process.exit(0)
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
