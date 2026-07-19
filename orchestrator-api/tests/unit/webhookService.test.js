import { buildWebhookPayload } from '../../src/services/webhookService.js'

const completedJob = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  source_image_id: '123',
  entity_type: 'property',
  entity_id: '456',
  processed_url: 'https://cdn.example.com/photo.webp',
  metadata_json: { processed_width: 1600 },
  completed_at: '2026-07-18T10:00:00Z'
}

describe('buildWebhookPayload', () => {
  test('builds completed payload', () => {
    expect(buildWebhookPayload(completedJob, 'image.processing.completed')).toEqual({
      event: 'image.processing.completed',
      job_id: completedJob.id,
      source_image_id: '123',
      entity_type: 'property',
      entity_id: '456',
      status: 'completed',
      processed_url: 'https://cdn.example.com/photo.webp',
      metadata: { processed_width: 1600 },
      processed_at: '2026-07-18T10:00:00Z'
    })
  })

  test('builds failed payload', () => {
    expect(buildWebhookPayload({
      ...completedJob,
      error_code: 'INVALID_IMAGE',
      error_message: 'Invalid image',
      attempts: 2
    }, 'image.processing.failed')).toEqual({
      event: 'image.processing.failed',
      job_id: completedJob.id,
      source_image_id: '123',
      entity_type: 'property',
      entity_id: '456',
      status: 'failed',
      error: { code: 'INVALID_IMAGE', message: 'Invalid image' },
      attempts: 2,
      processed_at: '2026-07-18T10:00:00Z'
    })
  })
})
