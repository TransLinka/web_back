import { createClient } from 'redis'
import config from '../config/index.js'
import logger from '../utils/logger.js'

let redisClient = null

// Connect to Redis
export const connectRedis = async () => {
  try {
    redisClient = createClient({
      url: config.redis.url,
      retry_strategy: (options) => {
        if (options.error && options.error.code === 'ECONNREFUSED') {
          logger.error('Redis connection refused')
          return new Error('Redis connection refused')
        }
        if (options.total_retry_time > 1000 * 60 * 60) {
          logger.error('Redis retry time exhausted')
          return new Error('Retry time exhausted')
        }
        if (options.attempt > 10) {
          logger.error('Redis max retry attempts reached')
          return undefined
        }
        return Math.min(options.attempt * 100, 3000)
      }
    })

    redisClient.on('error', (err) => {
      logger.error('Redis error:', err)
    })

    redisClient.on('connect', () => {
      logger.info('Redis connected successfully')
    })

    redisClient.on('reconnecting', () => {
      logger.warn('Redis reconnecting...')
    })

    redisClient.on('ready', () => {
      logger.info('Redis ready for operations')
    })

    await redisClient.connect()
    return redisClient
  } catch (error) {
    logger.error('Redis connection failed:', error)
    throw error
  }
}

// Get Redis client
export const getRedis = () => {
  if (!redisClient || !redisClient.isOpen) {
    throw new Error('Redis not connected. Call connectRedis() first.')
  }
  return redisClient
}

// Cache operations with error handling
export const cache = {
  // Set value with TTL
  async set(key, value, ttl = config.cache.defaultTTL) {
    try {
      const serializedValue = JSON.stringify(value)
      await redisClient.setEx(key, ttl, serializedValue)
      logger.debug(`Cache set: ${key} (TTL: ${ttl}s)`)
    } catch (error) {
      logger.error(`Cache set error for key ${key}:`, error)
      throw error
    }
  },

  // Get value
  async get(key) {
    try {
      const value = await redisClient.get(key)
      if (value === null) {
        logger.debug(`Cache miss: ${key}`)
        return null
      }
      logger.debug(`Cache hit: ${key}`)
      return JSON.parse(value)
    } catch (error) {
      logger.error(`Cache get error for key ${key}:`, error)
      return null // Return null on error to allow fallback
    }
  },

  // Delete value
  async del(key) {
    try {
      const result = await redisClient.del(key)
      logger.debug(`Cache delete: ${key} (existed: ${result === 1})`)
      return result === 1
    } catch (error) {
      logger.error(`Cache delete error for key ${key}:`, error)
      return false
    }
  },

  // Check if key exists
  async exists(key) {
    try {
      const result = await redisClient.exists(key)
      return result === 1
    } catch (error) {
      logger.error(`Cache exists error for key ${key}:`, error)
      return false
    }
  },

  // Set multiple values
  async mset(keyValuePairs, ttl = config.cache.defaultTTL) {
    try {
      const pipeline = redisClient.multi()
      
      for (const [key, value] of Object.entries(keyValuePairs)) {
        const serializedValue = JSON.stringify(value)
        pipeline.setEx(key, ttl, serializedValue)
      }
      
      await pipeline.exec()
      logger.debug(`Cache mset: ${Object.keys(keyValuePairs).length} keys`)
    } catch (error) {
      logger.error('Cache mset error:', error)
      throw error
    }
  },

  // Get multiple values
  async mget(keys) {
    try {
      const values = await redisClient.mGet(keys)
      const result = {}
      
      keys.forEach((key, index) => {
        if (values[index] !== null) {
          try {
            result[key] = JSON.parse(values[index])
          } catch (parseError) {
            logger.error(`Cache parse error for key ${key}:`, parseError)
            result[key] = null
          }
        } else {
          result[key] = null
        }
      })
      
      logger.debug(`Cache mget: ${keys.length} keys requested`)
      return result
    } catch (error) {
      logger.error('Cache mget error:', error)
      return keys.reduce((acc, key) => ({ ...acc, [key]: null }), {})
    }
  },

  // Increment counter
  async incr(key, ttl = config.cache.defaultTTL) {
    try {
      const pipeline = redisClient.multi()
      pipeline.incr(key)
      pipeline.expire(key, ttl)
      const results = await pipeline.exec()
      return results[0][1] // Return the incremented value
    } catch (error) {
      logger.error(`Cache incr error for key ${key}:`, error)
      throw error
    }
  },

  // Add to set
  async sadd(key, ...members) {
    try {
      const result = await redisClient.sAdd(key, members)
      logger.debug(`Cache sadd: ${key} (${members.length} members)`)
      return result
    } catch (error) {
      logger.error(`Cache sadd error for key ${key}:`, error)
      throw error
    }
  },

  // Get set members
  async smembers(key) {
    try {
      const members = await redisClient.sMembers(key)
      logger.debug(`Cache smembers: ${key} (${members.length} members)`)
      return members
    } catch (error) {
      logger.error(`Cache smembers error for key ${key}:`, error)
      return []
    }
  },

  // Clear cache by pattern
  async clearPattern(pattern) {
    try {
      const keys = await redisClient.keys(pattern)
      if (keys.length > 0) {
        await redisClient.del(keys)
        logger.info(`Cache cleared: ${keys.length} keys matching pattern ${pattern}`)
      }
      return keys.length
    } catch (error) {
      logger.error(`Cache clear pattern error for ${pattern}:`, error)
      return 0
    }
  },

  // Get cache statistics
  async stats() {
    try {
      const info = await redisClient.info('memory')
      const keyspace = await redisClient.info('keyspace')
      return {
        memory: info,
        keyspace: keyspace
      }
    } catch (error) {
      logger.error('Cache stats error:', error)
      return null
    }
  }
}

// Cache key generators
export const cacheKeys = {
  user: (userId) => `user:${userId}`,
  userSession: (userId) => `user:${userId}:session`,
  transportRoute: (origin, destination) => `transport:route:${origin}:${destination}`,
  transportSchedule: (routeId) => `transport:schedule:${routeId}`,
  trafficInfo: (location) => `traffic:${location}`,
  entertainment: (type, language) => `entertainment:${type}:${language}`,
  faq: (category, language) => `faq:${category}:${language}`,
  chatSession: (sessionId) => `chat:session:${sessionId}`,
  rateLimitUser: (userId) => `ratelimit:user:${userId}`,
  rateLimitIP: (ip) => `ratelimit:ip:${ip}`
}

// Health check
export const checkRedisHealth = async () => {
  try {
    const pong = await redisClient.ping()
    return pong === 'PONG'
  } catch (error) {
    logger.error('Redis health check failed:', error)
    return false
  }
}

// Close Redis connection
export const closeRedis = async () => {
  if (redisClient && redisClient.isOpen) {
    await redisClient.quit()
    logger.info('Redis connection closed')
  }
}