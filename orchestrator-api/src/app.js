import express from 'express'
import { pinoHttp } from 'pino-http'
import logger from './logger.js'
import healthRouter from './routes/health.js'

const app = express()
app.use(express.json())
app.use(pinoHttp({ logger }))
app.use(healthRouter)

export default app
