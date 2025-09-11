import pkg from 'pg'
import config from '../config/index.js'
import logger from '../utils/logger.js'

const { Pool } = pkg

let pool = null

// Create database connection pool
export const connectDatabase = async () => {
  try {
    pool = new Pool({
      connectionString: config.database.url,
      min: config.database.pool.min,
      max: config.database.pool.max,
      acquireTimeoutMillis: config.database.pool.acquire,
      idleTimeoutMillis: config.database.pool.idle,
      ssl: config.env === 'production' ? { rejectUnauthorized: false } : false
    })

    // Test the connection
    const client = await pool.connect()
    await client.query('SELECT NOW()')
    client.release()

    logger.info('Database connection established successfully')
    
    // Handle pool errors
    pool.on('error', (err) => {
      logger.error('Database pool error:', err)
    })

    return pool
  } catch (error) {
    logger.error('Database connection failed:', error)
    throw error
  }
}

// Get database client
export const getDatabase = () => {
  if (!pool) {
    throw new Error('Database not connected. Call connectDatabase() first.')
  }
  return pool
}

// Execute query with error handling
export const query = async (text, params = []) => {
  const client = await pool.connect()
  try {
    const start = Date.now()
    const result = await client.query(text, params)
    const duration = Date.now() - start
    
    logger.debug('Database query executed', {
      query: text,
      duration: `${duration}ms`,
      rows: result.rowCount
    })
    
    return result
  } catch (error) {
    logger.error('Database query error:', {
      query: text,
      params,
      error: error.message
    })
    throw error
  } finally {
    client.release()
  }
}

// Execute transaction
export const transaction = async (callback) => {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await callback(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    logger.error('Transaction error:', error)
    throw error
  } finally {
    client.release()
  }
}

// Close database connection
export const closeDatabase = async () => {
  if (pool) {
    await pool.end()
    logger.info('Database connection closed')
  }
}

// Health check
export const checkDatabaseHealth = async () => {
  try {
    const result = await query('SELECT 1 as health_check')
    return result.rows[0].health_check === 1
  } catch (error) {
    logger.error('Database health check failed:', error)
    return false
  }
}