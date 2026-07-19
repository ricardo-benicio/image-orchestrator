import { buildProcessedUrl } from '../../src/storage/s3Client.js'

describe('buildProcessedUrl', () => {
  test('prefers CDN_BASE_URL', () => {
    expect(buildProcessedUrl('images/processed/photo.webp', {
      CDN_BASE_URL: 'https://cdn.example.com/',
      STORAGE_PUBLIC_BASE_URL: 'https://public.example.com',
      STORAGE_BUCKET: 'bucket',
      STORAGE_REGION: 'us-east-1'
    })).toBe('https://cdn.example.com/images/processed/photo.webp')
  })

  test('uses STORAGE_PUBLIC_BASE_URL when CDN_BASE_URL is absent', () => {
    expect(buildProcessedUrl('/images/processed/photo.webp', {
      STORAGE_PUBLIC_BASE_URL: 'https://public.example.com/',
      STORAGE_BUCKET: 'bucket',
      STORAGE_REGION: 'us-east-1'
    })).toBe('https://public.example.com/images/processed/photo.webp')
  })

  test('uses custom storage endpoint when public base URL is absent', () => {
    expect(buildProcessedUrl('images/processed/photo.webp', {
      STORAGE_ENDPOINT: 'http://minio:9000',
      STORAGE_BUCKET: 'bucket',
      STORAGE_REGION: 'us-east-1'
    })).toBe('http://minio:9000/bucket/images/processed/photo.webp')
  })

  test('falls back to AWS S3 public URL', () => {
    expect(buildProcessedUrl('images/processed/photo.webp', {
      STORAGE_BUCKET: 'bucket',
      STORAGE_REGION: 'sa-east-1'
    })).toBe('https://bucket.s3.sa-east-1.amazonaws.com/images/processed/photo.webp')
  })
})
