import { Router } from 'express'
import { internalAuth } from '../middleware/auth.js'
import { updateJobStatus } from '../services/jobService.js'
import { dispatchWebhook } from '../services/webhookService.js'

const router = Router()
router.use(internalAuth)

router.post('/jobs/:id/status', async (req, res) => {
  try {
    const { status, processed_url, metadata, error } = req.body
    if (!status) return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'status is required' } })

    const job = await updateJobStatus(req.params.id, {
      status,
      processedUrl: processed_url,
      metadata,
      errorCode: error?.code,
      errorMessage: error?.message
    })

    if (!job) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Job not found' } })

    if (status === 'completed') {
      dispatchWebhook(job, 'image.processing.completed').catch(() => {})
    } else if (status === 'failed') {
      dispatchWebhook(job, 'image.processing.failed').catch(() => {})
    }

    res.json({ job_id: job.id, status: job.status })
  } catch (err) {
    if (err.code === 'INVALID_STATUS_TRANSITION') {
      return res.status(409).json({ error: { code: err.code, message: err.message } })
    }
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: err.message } })
  }
})

export default router
