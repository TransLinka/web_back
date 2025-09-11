import jwt from 'jsonwebtoken'
import config from '../config/index.js'
import logger from '../utils/logger.js'
import { cache, cacheKeys } from '../cache/redis.js'
import { query } from '../database/connection.js'

// JWT authentication middleware
const authMiddleware = async (req, res, next) => {
  try {
    // Extract token from header
    const authHeader = req.headers.authorization
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        message: 'Access token required'
      })
    }

    const token = authHeader.substring(7) // Remove 'Bearer ' prefix

    // Verify JWT token
    let decoded
    try {
      decoded = jwt.verify(token, config.jwt.secret)
    } catch (jwtError) {
      if (jwtError.name === 'TokenExpiredError') {
        return res.status(401).json({
          success: false,
          message: 'Token expired',
          code: 'TOKEN_EXPIRED'
        })
      } else if (jwtError.name === 'JsonWebTokenError') {
        return res.status(401).json({
          success: false,
          message: 'Invalid token',
          code: 'INVALID_TOKEN'
        })
      }
      throw jwtError
    }

    const { userId, email } = decoded

    // Check if user exists in cache first
    const cacheKey = cacheKeys.user(userId)
    let user = await cache.get(cacheKey)

    if (!user) {
      // Fetch user from database
      const result = await query(
        'SELECT id, email, first_name, last_name, preferred_language, is_active, is_verified FROM users WHERE id = $1 AND is_active = true',
        [userId]
      )

      if (result.rows.length === 0) {
        return res.status(401).json({
          success: false,
          message: 'User not found or inactive',
          code: 'USER_NOT_FOUND'
        })
      }

      user = result.rows[0]
      
      // Cache user data for 15 minutes
      await cache.set(cacheKey, user, 900)
    }

    // Verify email matches token
    if (user.email !== email) {
      return res.status(401).json({
        success: false,
        message: 'Token user mismatch',
        code: 'TOKEN_USER_MISMATCH'
      })
    }

    // Check if user is verified (optional, depending on requirements)
    // if (!user.is_verified) {
    //   return res.status(403).json({
    //     success: false,
    //     message: 'Account not verified',
    //     code: 'ACCOUNT_NOT_VERIFIED'
    //   })
    // }

    // Add user info to request object
    req.user = {
      id: user.id,
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
      preferredLanguage: user.preferred_language,
      isActive: user.is_active,
      isVerified: user.is_verified
    }

    // Update last seen (optional, can be done asynchronously)
    setImmediate(async () => {
      try {
        await query(
          'UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = $1',
          [userId]
        )
      } catch (updateError) {
        logger.error('Failed to update last login:', updateError)
      }
    })

    next()
  } catch (error) {
    logger.error('Authentication middleware error:', error)
    return res.status(500).json({
      success: false,
      message: 'Authentication error',
      code: 'AUTH_ERROR'
    })
  }
}

// Optional authentication middleware (doesn't require token)
export const optionalAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      // No token provided, continue without authentication
      req.user = null
      return next()
    }

    // Token provided, try to authenticate
    await authMiddleware(req, res, next)
  } catch (error) {
    // If authentication fails, continue without user
    req.user = null
    next()
  }
}

// Role-based authorization middleware
export const requireRole = (roles) => {
  return async (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      })
    }

    // For now, we don't have roles in the basic schema
    // This can be extended later with a roles system
    next()
  }
}

// Rate limiting per user
export const rateLimitByUser = (maxRequests = 100, windowMs = 15 * 60 * 1000) => {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return next() // Skip rate limiting for unauthenticated requests
      }

      const key = cacheKeys.rateLimitUser(req.user.id)
      const current = await cache.incr(key, Math.ceil(windowMs / 1000))

      if (current > maxRequests) {
        return res.status(429).json({
          success: false,
          message: 'Too many requests',
          retryAfter: windowMs / 1000
        })
      }

      // Add rate limit headers
      res.set({
        'X-RateLimit-Limit': maxRequests,
        'X-RateLimit-Remaining': Math.max(0, maxRequests - current),
        'X-RateLimit-Reset': new Date(Date.now() + windowMs).toISOString()
      })

      next()
    } catch (error) {
      logger.error('Rate limiting error:', error)
      next() // Continue on rate limiting errors
    }
  }
}

// Generate JWT token
export const generateToken = (user) => {
  return jwt.sign(
    {
      userId: user.id,
      email: user.email
    },
    config.jwt.secret,
    {
      expiresIn: config.jwt.expiresIn,
      issuer: 'translinka-api',
      audience: 'translinka-app'
    }
  )
}

// Generate refresh token
export const generateRefreshToken = (user) => {
  return jwt.sign(
    {
      userId: user.id,
      email: user.email,
      type: 'refresh'
    },
    config.jwt.secret,
    {
      expiresIn: config.jwt.refreshExpiresIn,
      issuer: 'translinka-api',
      audience: 'translinka-app'
    }
  )
}

// Verify refresh token
export const verifyRefreshToken = (token) => {
  try {
    const decoded = jwt.verify(token, config.jwt.secret)
    if (decoded.type !== 'refresh') {
      throw new Error('Invalid token type')
    }
    return decoded
  } catch (error) {
    throw new Error('Invalid refresh token')
  }
}

export default authMiddleware