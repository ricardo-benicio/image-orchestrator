export function sanitizeUrlForLog(rawUrl) {
  try {
    const url = new URL(rawUrl)
    const sanitized = `${url.origin}${url.pathname}`
    return url.search ? `${sanitized}?[masked]` : sanitized
  } catch {
    return '[invalid-url]'
  }
}
