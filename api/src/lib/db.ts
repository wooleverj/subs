import sql from 'mssql'

const { ISOLATION_LEVEL } = sql

let poolPromise: Promise<sql.ConnectionPool> | undefined

export function getPool(): Promise<sql.ConnectionPool> {
  const connectionString = process.env.SQL_CONNECTION_STRING
  if (!connectionString) {
    return Promise.reject(
      new Error(
        'SQL_CONNECTION_STRING is not configured. Add it to api/local.settings.json or the deployment app settings.',
      ),
    )
  }

  if (!poolPromise) {
    poolPromise = new sql.ConnectionPool(connectionString)
      .connect()
      .catch(error => {
        poolPromise = undefined
        throw error
      })
  }

  return poolPromise
}

export async function closePool(): Promise<void> {
  if (!poolPromise) return
  const pool = await poolPromise
  poolPromise = undefined
  await pool.close()
}

export async function withTransaction<T>(
  pool: sql.ConnectionPool,
  work: (transaction: sql.Transaction) => Promise<T>,
  isolation: number = ISOLATION_LEVEL.READ_COMMITTED,
): Promise<T> {
  const transaction = new sql.Transaction(pool)
  await transaction.begin(isolation)
  try {
    const result = await work(transaction)
    await transaction.commit()
    return result
  } catch (error) {
    await transaction.rollback()
    throw error
  }
}

export function requestFor(target: sql.ConnectionPool | sql.Transaction): sql.Request {
  // The constructor dispatches on the runtime type; the cast only picks a single overload.
  return new sql.Request(target as sql.ConnectionPool)
}
