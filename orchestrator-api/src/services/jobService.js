import { pool } from '../db/client.js'
import { addJob } from '../queue/producer.js'
import { assertTransition } from './statusTransitions.js'

export async function createJob({ idempotencyKey, source, output, watermark, callback }) {
  const existing = await pool.query(
    'SELECT * FROM image_jobs WHERE idempotency_key = $1',
    [idempotencyKey]
  )
  if (existing.rows.length > 0) {
    return { ...existing.rows[0], isExisting: true }
  }

  const result = await pool.query(
    `INSERT INTO image_jobs
      (idempotency_key, status, source_image_id, source_system, entity_type, entity_id,
       original_url, output_path, output_format, watermark_json, callback_url)
     VALUES ($1,'queued',$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      idempotencyKey,
      source.image_id, source.system, source.entity_type, source.entity_id,
      source.original_url, output.path, output.format,
      JSON.stringify(watermark), callback.url
    ]
  )
  const job = result.rows[0]
  await addJob(job.id, { jobId: job.id, source, output, watermark, callbackUrl: callback.url })
  return { ...job, isExisting: false }
}

export async function getJob(id) {
  const result = await pool.query('SELECT * FROM image_jobs WHERE id = $1', [id])
  return result.rows[0] ?? null
}

export async function updateJobStatus(id, { status, processedUrl, metadata, errorCode, errorMessage }) {
  const currentJob = await getJob(id)
  if (!currentJob) return null

  assertTransition(currentJob.status, status)

  const now = new Date().toISOString()
  await pool.query(
    `UPDATE image_jobs SET
       status = $1,
       processed_url = COALESCE($2, processed_url),
       metadata_json = COALESCE($3, metadata_json),
       error_code = COALESCE($4, error_code),
       error_message = COALESCE($5, error_message),
       started_at = CASE WHEN $1 = 'processing' THEN $6 ELSE started_at END,
       completed_at = CASE WHEN $1 IN ('completed','failed','cancelled') THEN $6 ELSE completed_at END,
       attempts = attempts + CASE WHEN $1 = 'processing' THEN 1 ELSE 0 END
     WHERE id = $7`,
    [status, processedUrl ?? null, metadata ? JSON.stringify(metadata) : null,
     errorCode ?? null, errorMessage ?? null, now, id]
  )
  return getJob(id)
}

export async function retryJob(id) {
  const job = await getJob(id)
  if (!job) return null
  if (job.status !== 'failed') return { error: 'not_failed' }
  await pool.query("UPDATE image_jobs SET status='queued', error_code=NULL, error_message=NULL WHERE id=$1", [id])
  const updated = await getJob(id)
  await addJob(id, {
    jobId: id,
    source: { image_id: job.source_image_id, system: job.source_system, entity_type: job.entity_type, entity_id: job.entity_id, original_url: job.original_url },
    output: { path: job.output_path, format: job.output_format },
    watermark: job.watermark_json,
    callbackUrl: job.callback_url
  })
  return updated
}

export async function cancelJob(id) {
  const job = await getJob(id)
  if (!job) return null
  if (['completed', 'failed', 'cancelled', 'callback_failed'].includes(job.status)) return { error: 'not_cancellable' }
  assertTransition(job.status, 'cancelled')
  await pool.query("UPDATE image_jobs SET status='cancelled' WHERE id=$1", [id])
  return getJob(id)
}
