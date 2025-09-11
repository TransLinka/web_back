import logger from '../utils/logger.js'
import config from '../config/index.js'

// Custom error class
export class AppError extends Error {
  constructor(message, statusCode = 500, code = null) {
    super(message)
    this.statusCode = statusCode
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error'
    this.isOperational = true
    this.code = code

    Error.captureStackTrace(this, this.constructor)
  }
}

// Async error handler wrapper
export const asyncHandler = (fn) => {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next)
  }
}

// Validation error handler
const handleValidationError = (error) => {
  let message = 'Validation error'
  let details = []

  if (error.details) {
    // Joi validation error
    details = error.details.map(detail => ({
      field: detail.path.join('.'),
      message: detail.message,
      value: detail.context?.value
    }))
    message = 'Invalid input data'
  } else if (error.errors) {
    // Express-validator error
    details = error.errors.map(err => ({
      field: err.param || err.path,
      message: err.msg,
      value: err.value
    }))
    message = 'Validation failed'
  }

  return new AppError(message, 400, 'VALIDATION_ERROR', details)
}

// Database error handler
const handleDatabaseError = (error) => {
  logger.error('Database error:', error)

  // PostgreSQL specific errors
  if (error.code) {
    switch (error.code) {
      case '23505': // Unique violation
        return new AppError('Resource already exists', 409, 'DUPLICATE_RESOURCE')
      case '23503': // Foreign key violation
        return new AppError('Referenced resource not found', 400, 'INVALID_REFERENCE')
      case '23502': // Not null violation
        return new AppError('Required field missing', 400, 'MISSING_REQUIRED_FIELD')
      case '23514': // Check violation
        return new AppError('Invalid data format', 400, 'INVALID_DATA_FORMAT')
      case '08003': // Connection does not exist
      case '08006': // Connection failure
        return new AppError('Database connection error', 503, 'DATABASE_UNAVAILABLE')
      default:
        return new AppError('Database operation failed', 500, 'DATABASE_ERROR')
    }
  }

  return new AppError('Database error occurred', 500, 'DATABASE_ERROR')
}

// JWT error handler
const handleJWTError = (error) => {
  if (error.name === 'JsonWebTokenError') {
    return new AppError('Invalid token', 401, 'INVALID_TOKEN')
  }
  if (error.name === 'TokenExpiredError') {
    return new AppError('Token expired', 401, 'TOKEN_EXPIRED')
  }
  return new AppError('Authentication error', 401, 'AUTH_ERROR')
}

// Cast error handler (for invalid IDs, etc.)
const handleCastError = (error) => {
  return new AppError('Invalid resource ID format', 400, 'INVALID_ID_FORMAT')
}

// Send error response in development
const sendErrorDev = (err, res) => {
  res.status(err.statusCode).json({
    success: false,
    error: {
      message: err.message,
      code: err.code,
      details: err.details,
      stack: err.stack,
      statusCode: err.statusCode
    }
  })
}

// Send error response in production
const sendErrorProd = (err, res) => {
  // Operational, trusted error: send message to client
  if (err.isOperational) {
    const response = {
      success: false,
      message: err.message,
      code: err.code
    }

    if (err.details) {
      response.details = err.details
    }

    res.status(err.statusCode).json(response)
  } else {
    // Programming or other unknown error: don't leak error details
    logger.error('Unexpected error:', err)

    res.status(500).json({
      success: false,
      message: 'Something went wrong',
      code: 'INTERNAL_ERROR'
    })
  }
}

// Main error handling middleware
const errorHandler = (err, req, res, next) => {
  // Set default values
  err.statusCode = err.statusCode || 500
  err.status = err.status || 'error'

  // Log the error
  logger.logError(err, {
    url: req.originalUrl,
    method: req.method,
    ip: req.ip,
    userAgent: req.get('User-Agent'),
    userId: req.user?.id
  })

  let error = { ...err }
  error.message = err.message

  // Handle specific error types
  if (err.name === 'ValidationError' || err.name === 'CastError') {
    error = handleValidationError(err)
  } else if (err.code && typeof err.code === 'string' && err.code.startsWith('23')) {
    error = handleDatabaseError(err)
  } else if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
    error = handleJWTError(err)
  } else if (err.name === 'CastError') {
    error = handleCastError(err)
  } else if (err.code === 'ECONNREFUSED') {
    error = new AppError('External service unavailable', 503, 'SERVICE_UNAVAILABLE')
  } else if (err.code === 'ENOTFOUND') {
    error = new AppError('External service not found', 503, 'SERVICE_NOT_FOUND')
  } else if (err.code === 'ETIMEDOUT') {
    error = new AppError('Request timeout', 408, 'TIMEOUT')
  }

  // Send error response
  if (config.env === 'development') {
    sendErrorDev(error, res)
  } else {
    sendErrorProd(error, res)
  }
}

// 404 handler
export const notFoundHandler = (req, res, next) => {
  const error = new AppError(`Route ${req.originalUrl} not found`, 404, 'ROUTE_NOT_FOUND')
  next(error)
}

// Unhandled promise rejection handler
export const handleUnhandledRejection = () => {
  process.on('unhandledRejection', (err, promise) => {
    logger.error('Unhandled Promise Rejection:', err)
    // Close server & exit process
    process.exit(1)
  })
}

// Uncaught exception handler
export const handleUncaughtException = () => {
  process.on('uncaughtException', (err) => {
    logger.error('Uncaught Exception:', err)
    // Close server & exit process
    process.exit(1)
  })
}

export default errorHandler