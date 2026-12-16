import { createApp } from './app'
import { closePool } from './lib/db'

const port = Number(process.env.PORT ?? 3000)
const host = '0.0.0.0'

if (process.env.NODE_ENV === 'production') {
  const missing = ['DATABASE_URL', 'GOOGLE_CLIENT_ID', 'APP_ORIGIN'].filter(name => !process.env[name])
  if (missing.length > 0) {
    console.error(`Missing required environment variables: ${missing.join(', ')}`)
    process.exit(1)
  }
}

const app = createApp()
const server = app.listen(port, host, () => {
  console.log(`Subs server listening on http://${host}:${port}`)
})

function shutdown(signal: string): void {
  console.log(`Received ${signal}; shutting down`)
  server.close(() => {
    void closePool()
      .catch(error => console.error('Failed to close database pool', error))
      .finally(() => process.exit(0))
  })
  setTimeout(() => process.exit(1), 10_000).unref()
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
