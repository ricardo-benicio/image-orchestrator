import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'

const endpoint = process.env.STORAGE_ENDPOINT
const forcePathStyle = process.env.STORAGE_FORCE_PATH_STYLE === 'true'

const s3 = new S3Client({
  region: process.env.STORAGE_REGION ?? 'us-east-1',
  credentials: {
    accessKeyId: process.env.STORAGE_ACCESS_KEY,
    secretAccessKey: process.env.STORAGE_SECRET_KEY
  },
  ...(endpoint && { endpoint, forcePathStyle })
})

export async function uploadProcessed(key, buffer, contentType = 'image/webp') {
  await s3.send(new PutObjectCommand({
    Bucket: process.env.STORAGE_BUCKET,
    Key: key,
    Body: buffer,
    ContentType: contentType
  }))

  return buildProcessedUrl(key)
}

export function buildProcessedUrl(key, env = process.env) {
  const normalizedKey = key.replace(/^\/+/, '')
  const publicBaseUrl = env.CDN_BASE_URL || env.STORAGE_PUBLIC_BASE_URL

  if (publicBaseUrl) return joinUrl(publicBaseUrl, normalizedKey)
  if (env.STORAGE_ENDPOINT) return joinUrl(env.STORAGE_ENDPOINT, `${env.STORAGE_BUCKET}/${normalizedKey}`)

  const region = env.STORAGE_REGION ?? 'us-east-1'
  return `https://${env.STORAGE_BUCKET}.s3.${region}.amazonaws.com/${normalizedKey}`
}

function joinUrl(baseUrl, path) {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
}
