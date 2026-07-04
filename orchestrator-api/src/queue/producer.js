import { Queue } from 'bullmq'

let queue

export function getQueue() {
  if (!queue) {
    queue = new Queue('image-processing', {
      connection: { url: process.env.REDIS_URL }
    })
  }
  return queue
}

export async function addJob(jobId, jobData) {
  await getQueue().add('process', jobData, {
    jobId,
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 }
  })
}
