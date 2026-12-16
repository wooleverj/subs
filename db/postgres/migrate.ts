import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const { Pool } = pg

export interface MigrateOptions {
  connectionString?: string
  dryRun?: boolean
  directory?: string
  log?: (message: string) => void
}

function sslFor(connectionString: string): pg.PoolConfig['ssl'] {
  return connectionString.includes('localhost') ? undefined : { rejectUnauthorized: false }
}

export async function runPostgresMigrations(options: MigrateOptions = {}): Promise<void> {
  const connectionString =
    options.connectionString?.trim() ||
    process.env.DIRECT_DATABASE_URL?.trim() ||
    process.env.DATABASE_URL?.trim()
  if (!connectionString) {
    throw new Error('DATABASE_URL (or DIRECT_DATABASE_URL) is required to run PostgreSQL migrations')
  }

  const log = options.log ?? console.log
  const dryRun = options.dryRun ?? false
  const directory = options.directory ?? path.dirname(fileURLToPath(import.meta.url))
  const pool = new Pool({
    connectionString,
    ssl: sslFor(connectionString),
    max: 1,
  })

  const client = await pool.connect()
  try {
    await client.query('SELECT pg_advisory_lock($1)', [724_119_202])

    if (!dryRun) {
      await client.query(`
        CREATE TABLE IF NOT EXISTS public.schema_migrations (
          version text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `)
    }

    const applied = new Set<string>()
    const tableExists = await client.query<{ exists: boolean }>(
      `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS "exists"`,
    )
    if (tableExists.rows[0]?.exists) {
      const appliedRows = await client.query<{ version: string }>(
        'SELECT version FROM public.schema_migrations',
      )
      for (const row of appliedRows.rows) applied.add(row.version)
    }

    const files = (await readdir(directory))
      .filter(file => /^\d+_[a-z0-9_-]+\.sql$/i.test(file))
      .sort()

    for (const file of files) {
      const version = file.replace(/\.sql$/i, '')
      if (applied.has(version)) {
        log(`skip ${version} (already applied)`)
        continue
      }

      const sql = await readFile(path.join(directory, file), 'utf8')
      if (dryRun) {
        log(`would apply ${version} (${sql.length} bytes)`)
        continue
      }

      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO public.schema_migrations(version) VALUES ($1)', [version])
        await client.query('COMMIT')
        log(`applied ${version}`)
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

const entry = process.argv[1] ? path.resolve(process.argv[1]).toLowerCase() : ''
const self = path.resolve(fileURLToPath(import.meta.url)).toLowerCase()

if (entry && entry === self) {
  runPostgresMigrations({ dryRun: process.argv.includes('--dry-run') }).catch(error => {
    console.error('PostgreSQL migration failed:', error)
    process.exitCode = 1
  })
}
