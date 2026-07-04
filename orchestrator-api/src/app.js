import express from 'express'
import { pinoHttp } from 'pino-http'
import logger from './logger.js'
import healthRouter from './routes/health.js'
import imageJobsRouter from './routes/imageJobs.js'
import internalRouter from './routes/internal.js'

const app = express()
app.use(express.json())
app.use(pinoHttp({ logger }))
app.use(healthRouter)
app.use('/api/v1', imageJobsRouter)
app.use('/internal', internalRouter)

export default app
