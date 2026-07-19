const ALLOWED_TRANSITIONS = {
  queued: ['processing', 'cancelled'],
  processing: ['completed', 'failed', 'cancelled'],
  failed: ['queued'],
  completed: [],
  cancelled: [],
  callback_failed: []
}

export function canTransition(currentStatus, nextStatus) {
  return ALLOWED_TRANSITIONS[currentStatus]?.includes(nextStatus) ?? false
}

export function assertTransition(currentStatus, nextStatus) {
  if (canTransition(currentStatus, nextStatus)) return

  const error = new Error(`Cannot transition from ${currentStatus} to ${nextStatus}`)
  error.code = 'INVALID_STATUS_TRANSITION'
  throw error
}

export function isFinalStatus(status) {
  return ['completed', 'failed', 'cancelled', 'callback_failed'].includes(status)
}
