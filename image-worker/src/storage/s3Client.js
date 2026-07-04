import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'

const s3 = new S3Client({
  region: process.env.STORAGE_REGION ?? 'us-east-1',
  credentials: {
    accessKeyId: process.env.STORAGE_ACCESS_KEY,
    secretAccessKey: process.env.STORAGE_SECRET_KEY
  }
})

export async function uploadProcessed(key, buffer, contentType = 'image/webp') {
  await s3.send(new PutObjectCommand({
    Bucket: process.env.STORAGE_BUCKET,
    Key: key,
    Body: buffer,
    ContentType: contentType
  }))
  const region = process.env.STORAGE_REGION ?? 'us-east-1'
  return `https://${process.env.STORAGE_BUCKET}.s3.${region}.amazonaws.com/${key}`
}
