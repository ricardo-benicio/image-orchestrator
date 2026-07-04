import { pool } from '../../src/db/client.js'

export async function clearJobs() {
  await pool.query('DELETE FROM image_jobs')
}

export const API_URL = 'http://localhost:3000'
export const AUTH = { authorization: `Bearer ${process.env.API_BEARER_TOKEN ?? 'secret'}` }
export const INTERNAL_AUTH = { authorization: `Bearer ${process.env.INTERNAL_TOKEN ?? 'internal'}` }

export function validPayload(overrides = {}) {
  return {
    source: { system: 'c2s-crm', image_id: '123', entity_type: 'property', entity_id: '456', original_url: 'https://s3.example.com/photo.jpg' },
    output: { path: 'processed/photo.webp', format: 'webp', quality: 82, max_width: 1600 },
    watermark: { enabled: false },
    callback: { url: 'https://crm.example.com/webhooks/image-processing' },
    ...overrides
  }
}
