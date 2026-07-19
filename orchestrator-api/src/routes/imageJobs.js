import { Router } from 'express'
import { bearerAuth } from '../middleware/auth.js'
import { createJob, getJob, retryJob, cancelJob } from '../services/jobService.js'
import { validateImageJobPayload } from '../validators/imageJobValidator.js'

const router = Router()
router.use(bearerAuth)

router.post('/image-jobs', async (req, res) => {
  try {
    const key = req.headers['idempotency-key']
    if (!key) return res.status(400).json({ error: { code: 'MISSING_IDEMPOTENCY_KEY', message: 'Idempotency-Key header is required' } })

    const { source, output, watermark, callback } = req.body
    const validation = validateImageJobPayload(req.body)
    if (!validation.valid) {
      return res.status(validation.status).json({
        error: {
          code: 'INVALID_PAYLOAD',
          message: validation.message,
          details: validation.details
        }
      })
    }

    const job = await createJob({ idempotencyKey: key, source, output, watermark: watermark ?? {}, callback })
    const status = job.isExisting ? 200 : 201
    const message = job.isExisting ? 'Existing job returned (idempotent request)' : 'Image processing job queued successfully'
    res.status(status).json({ job_id: job.id, status: job.status, message })
  } catch (err) {
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: err.message } })
  }
})

router.get('/image-jobs/:id', async (req, res) => {
  try {
    const job = await getJob(req.params.id)
    if (!job) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Job not found' } })
    res.json({
      job_id: job.id,
      status: job.status,
      source_image_id: job.source_image_id,
      processed_url: job.processed_url ?? null,
      metadata: job.metadata_json ?? null,
      attempts: job.attempts,
      callback_attempts: job.callback_attempts ?? 0,
      callback_last_status: job.callback_last_status ?? null,
      callback_last_error: job.callback_last_error ?? null,
      created_at: job.created_at,
      started_at: job.started_at ?? null,
      completed_at: job.completed_at ?? null,
      error: job.error_code ? { code: job.error_code, message: job.error_message } : null
    })
  } catch (err) {
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: err.message } })
  }
})

router.post('/image-jobs/:id/retry', async (req, res) => {
  try {
    const result = await retryJob(req.params.id)
    if (!result) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Job not found' } })
    if (result.error === 'not_failed') return res.status(409).json({ error: { code: 'CONFLICT', message: 'Only failed jobs can be retried' } })
    res.json({ job_id: result.id, status: result.status, message: 'Image processing job requeued successfully' })
  } catch (err) {
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: err.message } })
  }
})

router.post('/image-jobs/:id/cancel', async (req, res) => {
  try {
    const result = await cancelJob(req.params.id)
    if (!result) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Job not found' } })
    if (result.error === 'not_cancellable') return res.status(409).json({ error: { code: 'CONFLICT', message: 'Job cannot be cancelled in its current state' } })
    res.json({ job_id: result.id, status: result.status, message: 'Image processing job cancelled' })
  } catch (err) {
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: err.message } })
  }
})

export default router
