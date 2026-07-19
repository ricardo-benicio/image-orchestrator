import { createHmac, timingSafeEqual } from 'node:crypto'
import { ulid } from 'ulid'
import logger from '../logger.js'
import { pool } from '../db/client.js'

export function signPayload(secret, rawBody) {
  return 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex')
}

export function verifySignature(secret, rawBody, header) {
  const expected = signPayload(secret, rawBody)
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(header))
  } catch {
    return false
  }
}

const BACKOFF_MS = [10_000, 30_000, 120_000, 600_000, 3_600_000, 21_600_000]

export async function dispatchWebhook(job, eventType) {
  const payload = buildWebhookPayload(job, eventType)
  const body = JSON.stringify(payload)
  const secret = process.env.IMAGE_WEBHOOK_SECRET
  let lastStatus = null
  let lastError = null

  for (let attempt = 0; attempt < BACKOFF_MS.length; attempt++) {
    const deliveryId = ulid()
    const timestamp = Math.floor(Date.now() / 1000).toString()
    const signature = signPayload(secret, body)

    try {
      const res = await fetch(job.callback_url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-C2S-Signature': signature,
          'X-C2S-Event': eventType,
          'X-C2S-Delivery': deliveryId,
          'X-C2S-Timestamp': timestamp
        },
        body,
        signal: AbortSignal.timeout(10_000)
      })

      if (res.ok) {
        logger.info({ event: 'webhook_delivered', job_id: job.id, attempt: attempt + 1 })
        await pool.query(
          'UPDATE image_jobs SET callback_attempts=$1, callback_last_status=$2, callback_last_error=NULL WHERE id=$3',
          [attempt + 1, res.status, job.id]
        )
        return
      }

      lastStatus = res.status
      lastError = `HTTP ${res.status}`
      logger.warn({ event: 'webhook_retry', job_id: job.id, attempt: attempt + 1, status: res.status })
    } catch (err) {
      lastStatus = null
      lastError = err.message
      logger.warn({ event: 'webhook_retry', job_id: job.id, attempt: attempt + 1, err: err.message })
    }

    if (attempt < BACKOFF_MS.length - 1) {
      await new Promise(r => setTimeout(r, BACKOFF_MS[attempt]))
    }
  }

  logger.error({ event: 'callback_failed', job_id: job.id, attempts: BACKOFF_MS.length })
  await pool.query(
    "UPDATE image_jobs SET status='callback_failed', callback_attempts=$1, callback_last_status=$2, callback_last_error=$3 WHERE id=$4",
    [BACKOFF_MS.length, lastStatus, lastError, job.id]
  )
}

export function buildWebhookPayload(job, eventType) {
  if (eventType === 'image.processing.completed') {
    return {
      event: eventType,
      job_id: job.id,
      source_image_id: job.source_image_id,
      entity_type: job.entity_type,
      entity_id: job.entity_id,
      status: 'completed',
      processed_url: job.processed_url,
      metadata: job.metadata_json,
      processed_at: job.completed_at
    }
  }
  return {
    event: eventType,
    job_id: job.id,
    source_image_id: job.source_image_id,
    entity_type: job.entity_type,
    entity_id: job.entity_id,
    status: 'failed',
    error: { code: job.error_code, message: job.error_message },
    attempts: job.attempts,
    processed_at: job.completed_at
  }
}
