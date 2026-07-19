import { Worker } from 'bullmq'
import pino from 'pino'
import { assertSafeUrl, resolveRedirectUrl } from './processor/ssrf.js'
import { validateImageBuffer } from './processor/imageValidator.js'
import { processImage } from './processor/imageProcessor.js'
import { uploadProcessed } from './storage/s3Client.js'

const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' })
const API_URL = process.env.ORCHESTRATOR_API_URL ?? 'http://orchestrator-api:3000'
const MAX_FILE_BYTES = (parseInt(process.env.MAX_FILE_SIZE_MB ?? '7', 10)) * 1024 * 1024

async function reportStatus(jobId, payload) {
  await fetch(`${API_URL}/internal/jobs/${jobId}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.INTERNAL_TOKEN}` },
    body: JSON.stringify(payload)
  })
}

async function downloadWithLimit(url, maxBytes, redirectDepth = 0) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: 'manual' })
  if (res.status >= 300 && res.status < 400) {
    if (redirectDepth >= 5) throw new Error('URL_NOT_ALLOWED')
    const nextUrl = resolveRedirectUrl(url, res.headers.get('location'))
    await assertSafeUrl(nextUrl)
    return downloadWithLimit(nextUrl, maxBytes, redirectDepth + 1)
  }
  if (!res.ok) throw new Error('SOURCE_NOT_FOUND')
  const chunks = []
  let total = 0
  for await (const chunk of res.body) {
    total += chunk.length
    if (total > maxBytes) throw new Error('FILE_TOO_LARGE')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function downloadLogoBuffer(watermark) {
  if (!watermark?.enabled || !watermark.logo_url) return null
  await assertSafeUrl(watermark.logo_url)
  return downloadWithLimit(watermark.logo_url, MAX_FILE_BYTES)
}

const worker = new Worker('image-processing', async (job) => {
  const { jobId, source, output, watermark, callbackUrl } = job.data
  const startedAt = Date.now()

  await reportStatus(jobId, { status: 'processing' })

  await assertSafeUrl(source.original_url)
  const sourceBuffer = await downloadWithLimit(source.original_url, MAX_FILE_BYTES)
  const originalMeta = await validateImageBuffer(sourceBuffer)

  const logoBuffer = await downloadLogoBuffer(watermark)
  const processedBuffer = await processImage(sourceBuffer, { output, watermark: { ...watermark, logoBuffer } })

  const processedUrl = await uploadProcessed(output.path, processedBuffer, `image/${output.format}`)
  const { default: sharp } = await import('sharp')
  const meta = await sharp(processedBuffer).metadata()

  const duration = Date.now() - startedAt
  logger.info({ event: 'job_completed', job_id: jobId, duration_ms: duration, size_bytes: processedBuffer.length })

  await reportStatus(jobId, {
    status: 'completed',
    processed_url: processedUrl,
    metadata: {
      original_width: originalMeta.width,
      original_height: originalMeta.height,
      original_format: originalMeta.format,
      original_size_bytes: originalMeta.size_bytes,
      processed_width: meta.width,
      processed_height: meta.height,
      processed_format: meta.format,
      processed_size_bytes: processedBuffer.length,
      compression_ratio: Number((processedBuffer.length / originalMeta.size_bytes).toFixed(4)),
      quality: output.quality ?? 82,
      watermark_applied: Boolean(watermark?.enabled && watermark?.logo_url),
      watermark_position: watermark?.position ?? null,
      output_path: output.path,
      processing_duration_ms: duration,
      width: meta.width,
      height: meta.height,
      format: meta.format,
      size_bytes: processedBuffer.length
    }
  })
}, {
  connection: { url: process.env.REDIS_URL },
  concurrency: parseInt(process.env.WORKER_CONCURRENCY ?? '4', 10)
})

worker.on('failed', async (job, err) => {
  const code = err.code ?? 'PROCESSING_ERROR'
  logger.error({ event: 'job_failed', job_id: job?.data?.jobId, error_code: code, err: err.message })
  if (job?.data?.jobId) {
    await reportStatus(job.data.jobId, { status: 'failed', error: { code, message: err.message } })
  }
})

logger.info({ event: 'worker_started', concurrency: process.env.WORKER_CONCURRENCY ?? 4 })
