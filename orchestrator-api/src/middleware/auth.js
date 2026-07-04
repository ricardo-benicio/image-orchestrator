function makeTokenMiddleware(envVar) {
  return (req, res, next) => {
    const token = req.headers.authorization?.replace('Bearer ', '')
    if (!token || token !== process.env[envVar]) {
      return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Invalid or missing token' } })
    }
    next()
  }
}

export const bearerAuth = makeTokenMiddleware('API_BEARER_TOKEN')
export const internalAuth = makeTokenMiddleware('INTERNAL_TOKEN')
