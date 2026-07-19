import { assertTransition, canTransition } from '../../src/services/statusTransitions.js'

describe('status transitions', () => {
  test('allows queued to processing', () => {
    expect(canTransition('queued', 'processing')).toBe(true)
  })

  test('allows processing to final states', () => {
    expect(canTransition('processing', 'completed')).toBe(true)
    expect(canTransition('processing', 'failed')).toBe(true)
    expect(canTransition('processing', 'cancelled')).toBe(true)
  })

  test('allows failed to queued for retry', () => {
    expect(canTransition('failed', 'queued')).toBe(true)
  })

  test('blocks completed from returning to processing', () => {
    expect(canTransition('completed', 'processing')).toBe(false)
  })

  test('blocks callback_failed from changing to completed', () => {
    expect(canTransition('callback_failed', 'completed')).toBe(false)
  })

  test('raises controlled error for invalid transition', () => {
    expect(() => assertTransition('completed', 'processing')).toThrow('Cannot transition from completed to processing')
  })

  test('tags invalid transition errors with a stable code', () => {
    try {
      assertTransition('cancelled', 'completed')
    } catch (error) {
      expect(error.code).toBe('INVALID_STATUS_TRANSITION')
    }
  })
})
