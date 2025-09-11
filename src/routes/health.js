import express from 'express'
import { checkDatabaseHealth } from '../database/connection.js'
import { checkRedisHealth } from '../cache/redis.js'
import { AppError, asyncHandler } from '../middleware/errorHandler.js'
import logger from '../utils/logger.js'
import config from '../config/index.js'
import axios from 'axios'

const router = express.Router()

/**
 * @swagger
 * components:
 *   schemas:
 *     HealthStatus:
 *       type: object
 *       properties:
 *         status:
 *           type: string
 *           enum: [healthy, unhealthy, degraded]
 *         timestamp:
 *           type: string
 *           format: date-time
 *         version:
 *           type: string
 *         environment:
 *           type: string
 *         uptime:
 *           type: number
 *         services:
 *           type: object
 *           properties:
 *             database:
 *               $ref: '#/components/schemas/ServiceHealth'
 *             redis:
 *               $ref: '#/components/schemas/ServiceHealth'
 *             mlService:
 *               $ref: '#/components/schemas/ServiceHealth'
 *     ServiceHealth:
 *       type: object
 *       properties:
 *         status:
 *           type: string
 *           enum: [healthy, unhealthy, unknown]
 *         responseTime:
 *           type: number
 *         lastCheck:
 *           type: string
 *           format: date-time
 *         error:
 *           type: string
 */

/**
 * @swagger
 * /health:
 *   get:
 *     summary: Basic health check
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Service is healthy
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: healthy
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *                 uptime:
 *                   type: number
 *       503:
 *         description: Service is unhealthy
 */
router.get('/', asyncHandler(async (req, res) => {
  const uptime = process.uptime()
  const timestamp = new Date().toISOString()

  // Basic health check - just return that the service is running
  res.json({
    status: 'healthy',
    timestamp,
    uptime,
    version: process.env.npm_package_version || '1.0.0',
    environment: config.env
  })
}))

/**
 * @swagger
 * /health/detailed:
 *   get:
 *     summary: Detailed health check with dependency status
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Detailed health status
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/HealthStatus'
 *       503:
 *         description: One or more services are unhealthy
 */
router.get('/detailed', asyncHandler(async (req, res) => {
  const startTime = Date.now()
  const timestamp = new Date().toISOString()
  const uptime = process.uptime()

  // Check all services in parallel
  const [databaseHealth, redisHealth, mlServiceHealth] = await Promise.allSettled([
    checkServiceHealth('database', checkDatabaseHealth),
    checkServiceHealth('redis', checkRedisHealth),
    checkServiceHealth('mlService', checkMLServiceHealth)
  ])

  const services = {
    database: getServiceResult(databaseHealth),
    redis: getServiceResult(redisHealth),
    mlService: getServiceResult(mlServiceHealth)
  }

  // Determine overall status
  const allHealthy = Object.values(services).every(service => service.status === 'healthy')
  const anyUnhealthy = Object.values(services).some(service => service.status === 'unhealthy')
  
  let overallStatus = 'healthy'
  if (anyUnhealthy) {
    overallStatus = 'unhealthy'
  } else if (!allHealthy) {
    overallStatus = 'degraded'
  }

  const healthData = {
    status: overallStatus,
    timestamp,
    version: process.env.npm_package_version || '1.0.0',
    environment: config.env,
    uptime,
    responseTime: Date.now() - startTime,
    services,
    system: {
      nodejs: process.version,
      platform: process.platform,
      arch: process.arch,
      memory: {
        used: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
        total: Math.round(process.memoryUsage().heapTotal / 1024 / 1024),
        external: Math.round(process.memoryUsage().external / 1024 / 1024)
      },
      cpu: process.cpuUsage()
    }
  }

  const statusCode = overallStatus === 'unhealthy' ? 503 : 200
  res.status(statusCode).json(healthData)
}))

/**
 * @swagger
 * /health/readiness:
 *   get:
 *     summary: Readiness probe for container orchestration
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Service is ready to accept traffic
 *       503:
 *         description: Service is not ready
 */
router.get('/readiness', asyncHandler(async (req, res) => {
  // Check critical dependencies for readiness
  const criticalChecks = await Promise.allSettled([
    checkDatabaseHealth(),
    checkRedisHealth()
  ])

  const allCriticalHealthy = criticalChecks.every(result => 
    result.status === 'fulfilled' && result.value === true
  )

  if (allCriticalHealthy) {
    res.json({
      status: 'ready',
      timestamp: new Date().toISOString(),
      checks: {
        database: 'healthy',
        redis: 'healthy'
      }
    })
  } else {
    res.status(503).json({
      status: 'not_ready',
      timestamp: new Date().toISOString(),
      checks: {
        database: criticalChecks[0].status === 'fulfilled' && criticalChecks[0].value ? 'healthy' : 'unhealthy',
        redis: criticalChecks[1].status === 'fulfilled' && criticalChecks[1].value ? 'healthy' : 'unhealthy'
      }
    })
  }
}))

/**
 * @swagger
 * /health/liveness:
 *   get:
 *     summary: Liveness probe for container orchestration
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Service is alive
 */
router.get('/liveness', asyncHandler(async (req, res) => {
  // Simple liveness check - if we can respond, we're alive
  res.json({
    status: 'alive',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    pid: process.pid
  })
}))

/**
 * @swagger
 * /health/metrics:
 *   get:
 *     summary: Basic application metrics
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Application metrics
 */
router.get('/metrics', asyncHandler(async (req, res) => {
  const memUsage = process.memoryUsage()
  const cpuUsage = process.cpuUsage()

  res.json({
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    memory: {
      rss: Math.round(memUsage.rss / 1024 / 1024), // MB
      heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024), // MB
      heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024), // MB
      external: Math.round(memUsage.external / 1024 / 1024), // MB
      heapUtilization: Math.round((memUsage.heapUsed / memUsage.heapTotal) * 100) // %
    },
    cpu: {
      user: cpuUsage.user,
      system: cpuUsage.system
    },
    process: {
      pid: process.pid,
      version: process.version,
      platform: process.platform,
      arch: process.arch
    },
    environment: config.env,
    nodeVersion: process.version
  })
}))

// Helper functions
async function checkServiceHealth(serviceName, healthCheckFunction) {
  const startTime = Date.now()
  try {
    const isHealthy = await healthCheckFunction()
    return {
      service: serviceName,
      status: isHealthy ? 'healthy' : 'unhealthy',
      responseTime: Date.now() - startTime,
      lastCheck: new Date().toISOString(),
      error: null
    }
  } catch (error) {
    logger.warn(`Health check failed for ${serviceName}:`, error)
    return {
      service: serviceName,
      status: 'unhealthy',
      responseTime: Date.now() - startTime,
      lastCheck: new Date().toISOString(),
      error: error.message
    }
  }
}

function getServiceResult(promiseResult) {
  if (promiseResult.status === 'fulfilled') {
    return promiseResult.value
  } else {
    return {
      status: 'unknown',
      responseTime: 0,
      lastCheck: new Date().toISOString(),
      error: promiseResult.reason?.message || 'Unknown error'
    }
  }
}

async function checkMLServiceHealth() {
  try {
    const response = await axios.get(`${config.ml.serviceUrl}/health`, {
      timeout: 5000
    })
    return response.status === 200
  } catch (error) {
    logger.warn('ML service health check failed:', error.message)
    return false
  }
}

export default router