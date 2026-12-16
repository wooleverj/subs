import pg from 'pg'

const { Pool } = pg

let pool: pg.Pool | undefined

function getConnectionString(): string {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL is not configured. Add it to .env or the Render service environment variables.',
    )
  }
  return connectionString
}

function sslFor(connectionString: string): pg.PoolConfig['ssl'] {
  return /(^|@|\/\/)(localhost|127\.0\.0\.1)(:|\/|$)/i.test(connectionString)
    ? undefined
    : { rejectUnauthorized: false }
}

export function getPool(): pg.Pool {
  if (!pool) {
    const connectionString = getConnectionString()
    pool = new Pool({
      connectionString,
      ssl: sslFor(connectionString),
      max: 10,
    })
  }
  return pool
}

export async function closePool(): Promise<void> {
  if (!pool) return
  const current = pool
  pool = undefined
  await current.end()
}

export type Queryable = pg.Pool | pg.PoolClient

export function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  target: Queryable,
  text: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  return target.query<T>(text, params)
}

export async function withTransaction<T>(
  work: (client: pg.PoolClient) => Promise<T>,
  isolation: 'READ COMMITTED' | 'REPEATABLE READ' = 'READ COMMITTED',
): Promise<T> {
  const client = await getPool().connect()
  try {
    await client.query(`BEGIN ISOLATION LEVEL ${isolation}`)
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}
