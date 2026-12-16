import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const { Pool } = pg
const connectionString = process.env.DATABASE_URL

if (!connectionString) {
  throw new Error('DATABASE_URL is required to run PostgreSQL migrations')
}

const pool = new Pool({
  connectionString,
  ssl: connectionString.includes('localhost') ? undefined : { rejectUnauthorized: false },
  max: 1,
})

const directory = path.dirname(fileURLToPath(import.meta.url))
const dryRun = process.argv.includes('--dry-run')

async function main(): Promise<void> {
  const client = await pool.connect()
  try {
    await client.query('SELECT pg_advisory_lock($1)', [724_119_202])
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `)

    const files = (await readdir(directory))
      .filter(file => /^\\d+_[a-z0-9_-]+\\.sql$/i.test(file))
      .sort()

    for (const file of files) {
      const version = file.replace(/\\.sql$/i, '')
      const existing = await client.query(
        'SELECT 1 FROM public.schema_migrations WHERE version = $1',
        [version],
      )
      if (existing.rowCount) {
        console.log(`skip ${version} (already applied)`)
        continue
      }

      const sql = await readFile(path.join(directory, file), 'utf8')
      if (dryRun) {
        console.log(`would apply ${version} (${sql.length} bytes)`)
        continue
      }

      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO public.schema_migrations(version) VALUES ($1)', [version])
        await client.query('COMMIT')
        console.log(`applied ${version}`)
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [724_119_202])
    } finally {
      client.release()
      await pool.end()
    }
  }
}

main().catch(error => {
  console.error('PostgreSQL migration failed:', error)
  process.exitCode = 1
})
