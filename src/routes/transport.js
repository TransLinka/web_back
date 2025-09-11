import express from 'express'
import { query } from '../database/connection.js'
import { cache, cacheKeys } from '../cache/redis.js'
import { AppError, asyncHandler } from '../middleware/errorHandler.js'
import logger from '../utils/logger.js'
import config from '../config/index.js'

const router = express.Router()

/**
 * @swagger
 * components:
 *   schemas:
 *     TransportRoute:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         routeCode:
 *           type: string
 *         name:
 *           type: string
 *         origin:
 *           type: string
 *         destination:
 *           type: string
 *         fare:
 *           type: number
 *         distanceKm:
 *           type: number
 *         durationMinutes:
 *           type: integer
 *         transportType:
 *           type: string
 *         operator:
 *           type: string
 *         isActive:
 *           type: boolean
 *     Schedule:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         routeId:
 *           type: string
 *           format: uuid
 *         departureTime:
 *           type: string
 *           format: time
 *         arrivalTime:
 *           type: string
 *           format: time
 *         daysOfWeek:
 *           type: array
 *           items:
 *             type: integer
 *         frequencyMinutes:
 *           type: integer
 *     TrafficInfo:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         location:
 *           type: string
 *         trafficLevel:
 *           type: string
 *           enum: [light, moderate, heavy, blocked]
 *         description:
 *           type: string
 *         estimatedDelayMinutes:
 *           type: integer
 *         reportedAt:
 *           type: string
 *           format: date-time
 */

/**
 * @swagger
 * /api/transport/routes:
 *   get:
 *     summary: Get transport routes
 *     tags: [Transport]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: origin
 *         schema:
 *           type: string
 *         description: Origin location
 *       - in: query
 *         name: destination
 *         schema:
 *           type: string
 *         description: Destination location
 *       - in: query
 *         name: type
 *         schema:
 *           type: string
 *         description: Transport type (bus, taxi, etc.)
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *         description: Number of results to return
 *       - in: query
 *         name: offset
 *         schema:
 *           type: integer
 *           default: 0
 *         description: Number of results to skip
 *     responses:
 *       200:
 *         description: List of transport routes
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     routes:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/TransportRoute'
 *                     total:
 *                       type: integer
 *                     hasMore:
 *                       type: boolean
 */
router.get('/routes', asyncHandler(async (req, res) => {
  const { 
    origin, 
    destination, 
    type = 'bus', 
    limit = 20, 
    offset = 0 
  } = req.query

  // Validate and sanitize inputs
  const limitNum = Math.min(parseInt(limit) || 20, config.business.maxPageSize)
  const offsetNum = parseInt(offset) || 0

  // Build cache key
  const cacheKey = `transport:routes:${origin || 'all'}:${destination || 'all'}:${type}:${limitNum}:${offsetNum}`
  
  // Try to get from cache first
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    logger.debug('Transport routes served from cache')
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  // Build query conditions
  let whereConditions = ['is_active = true']
  let queryParams = []
  let paramIndex = 1

  if (origin) {
    whereConditions.push(`LOWER(origin) LIKE LOWER($${paramIndex})`)
    queryParams.push(`%${origin}%`)
    paramIndex++
  }

  if (destination) {
    whereConditions.push(`LOWER(destination) LIKE LOWER($${paramIndex})`)
    queryParams.push(`%${destination}%`)
    paramIndex++
  }

  if (type && type !== 'all') {
    whereConditions.push(`transport_type = $${paramIndex}`)
    queryParams.push(type)
    paramIndex++
  }

  const whereClause = whereConditions.join(' AND ')

  // Get total count
  const countQuery = `
    SELECT COUNT(*) as total 
    FROM transport_routes 
    WHERE ${whereClause}
  `
  const countResult = await query(countQuery, queryParams)
  const total = parseInt(countResult.rows[0].total)

  // Get routes with pagination
  const routesQuery = `
    SELECT 
      id, route_code, name, description, origin, destination, 
      stops, schedule, fare, distance_km, duration_minutes, 
      transport_type, operator, is_active, created_at, updated_at
    FROM transport_routes 
    WHERE ${whereClause}
    ORDER BY 
      CASE 
        WHEN $${paramIndex} IS NOT NULL AND LOWER(origin) = LOWER($${paramIndex}) THEN 1
        WHEN $${paramIndex + 1} IS NOT NULL AND LOWER(destination) = LOWER($${paramIndex + 1}) THEN 2
        ELSE 3
      END,
      fare ASC, duration_minutes ASC
    LIMIT $${paramIndex + 2} OFFSET $${paramIndex + 3}
  `

  queryParams.push(origin, destination, limitNum, offsetNum)
  
  const routesResult = await query(routesQuery, queryParams)

  // Format response
  const routes = routesResult.rows.map(route => ({
    id: route.id,
    routeCode: route.route_code,
    name: route.name,
    description: route.description,
    origin: route.origin,
    destination: route.destination,
    stops: route.stops || [],
    schedule: route.schedule || {},
    fare: parseFloat(route.fare),
    distanceKm: route.distance_km,
    durationMinutes: route.duration_minutes,
    transportType: route.transport_type,
    operator: route.operator,
    isActive: route.is_active,
    createdAt: route.created_at,
    updatedAt: route.updated_at
  }))

  const responseData = {
    routes,
    total,
    hasMore: offsetNum + routes.length < total,
    pagination: {
      limit: limitNum,
      offset: offsetNum,
      total
    }
  }

  // Cache the results
  await cache.set(cacheKey, responseData, config.cache.transportTTL)

  res.json({
    success: true,
    data: responseData
  })
}))

/**
 * @swagger
 * /api/transport/routes/{id}/schedules:
 *   get:
 *     summary: Get schedules for a specific route
 *     tags: [Transport]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: Route ID
 *       - in: query
 *         name: day
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 7
 *         description: Day of week (1=Monday, 7=Sunday)
 *     responses:
 *       200:
 *         description: Route schedules
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     route:
 *                       $ref: '#/components/schemas/TransportRoute'
 *                     schedules:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/Schedule'
 */
router.get('/routes/:id/schedules', asyncHandler(async (req, res) => {
  const { id } = req.params
  const { day } = req.query

  // Validate route ID format (basic UUID check)
  if (!id || !id.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)) {
    throw new AppError('Invalid route ID format', 400, 'INVALID_ROUTE_ID')
  }

  const cacheKey = cacheKeys.transportSchedule(id) + (day ? `:day:${day}` : '')
  
  // Try cache first
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  // Get route information
  const routeResult = await query(
    'SELECT * FROM transport_routes WHERE id = $1 AND is_active = true',
    [id]
  )

  if (routeResult.rows.length === 0) {
    throw new AppError('Route not found', 404, 'ROUTE_NOT_FOUND')
  }

  const route = routeResult.rows[0]

  // Build schedule query
  let scheduleQuery = `
    SELECT id, route_id, departure_time, arrival_time, days_of_week, 
           frequency_minutes, is_active, created_at
    FROM transport_schedules 
    WHERE route_id = $1 AND is_active = true
  `
  let queryParams = [id]

  if (day) {
    scheduleQuery += ` AND $2 = ANY(days_of_week)`
    queryParams.push(parseInt(day))
  }

  scheduleQuery += ` ORDER BY departure_time ASC`

  const schedulesResult = await query(scheduleQuery, queryParams)

  const responseData = {
    route: {
      id: route.id,
      routeCode: route.route_code,
      name: route.name,
      origin: route.origin,
      destination: route.destination,
      fare: parseFloat(route.fare),
      durationMinutes: route.duration_minutes,
      transportType: route.transport_type,
      operator: route.operator
    },
    schedules: schedulesResult.rows.map(schedule => ({
      id: schedule.id,
      routeId: schedule.route_id,
      departureTime: schedule.departure_time,
      arrivalTime: schedule.arrival_time,
      daysOfWeek: schedule.days_of_week,
      frequencyMinutes: schedule.frequency_minutes,
      isActive: schedule.is_active,
      createdAt: schedule.created_at
    }))
  }

  // Cache for 3 minutes
  await cache.set(cacheKey, responseData, config.cache.transportTTL)

  res.json({
    success: true,
    data: responseData
  })
}))

/**
 * @swagger
 * /api/transport/traffic:
 *   get:
 *     summary: Get current traffic information
 *     tags: [Transport]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: location
 *         schema:
 *           type: string
 *         description: Location to check traffic for
 *       - in: query
 *         name: route
 *         schema:
 *           type: string
 *         description: Route to check traffic along
 *     responses:
 *       200:
 *         description: Current traffic information
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     trafficInfo:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/TrafficInfo'
 */
router.get('/traffic', asyncHandler(async (req, res) => {
  const { location, route } = req.query

  const cacheKey = `traffic:${location || 'all'}:${route || 'all'}`
  
  // Try cache first
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  // Build query conditions
  let whereConditions = ['expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP']
  let queryParams = []
  let paramIndex = 1

  if (location) {
    whereConditions.push(`LOWER(location) LIKE LOWER($${paramIndex})`)
    queryParams.push(`%${location}%`)
    paramIndex++
  }

  const whereClause = whereConditions.join(' AND ')

  // Get traffic information
  const trafficQuery = `
    SELECT id, location, traffic_level, description, estimated_delay_minutes, 
           reported_at, expires_at, source
    FROM traffic_info 
    WHERE ${whereClause}
    ORDER BY reported_at DESC
    LIMIT 50
  `

  const trafficResult = await query(trafficQuery, queryParams)

  // If we have route information, try to get traffic along that route
  let routeTraffic = []
  if (route) {
    try {
      // This would integrate with external traffic APIs
      // For now, we'll use mock data
      routeTraffic = await getRouteTrafficInfo(route)
    } catch (error) {
      logger.warn('Failed to get route traffic info:', error)
    }
  }

  const responseData = {
    trafficInfo: trafficResult.rows.map(traffic => ({
      id: traffic.id,
      location: traffic.location,
      trafficLevel: traffic.traffic_level,
      description: traffic.description,
      estimatedDelayMinutes: traffic.estimated_delay_minutes,
      reportedAt: traffic.reported_at,
      expiresAt: traffic.expires_at,
      source: traffic.source
    })),
    routeTraffic,
    summary: generateTrafficSummary(trafficResult.rows)
  }

  // Cache for 2 minutes (traffic changes quickly)
  await cache.set(cacheKey, responseData, 120)

  res.json({
    success: true,
    data: responseData
  })
}))

/**
 * @swagger
 * /api/transport/search:
 *   get:
 *     summary: Search for transport options
 *     tags: [Transport]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: from
 *         required: true
 *         schema:
 *           type: string
 *         description: Origin location
 *       - in: query
 *         name: to
 *         required: true
 *         schema:
 *           type: string
 *         description: Destination location
 *       - in: query
 *         name: time
 *         schema:
 *           type: string
 *           format: time
 *         description: Preferred departure time
 *       - in: query
 *         name: date
 *         schema:
 *           type: string
 *           format: date
 *         description: Travel date
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *           enum: [price, time, duration]
 *           default: price
 *         description: Sort results by
 *     responses:
 *       200:
 *         description: Transport search results
 */
router.get('/search', asyncHandler(async (req, res) => {
  const { from, to, time, date, sortBy = 'price' } = req.query

  if (!from || !to) {
    throw new AppError('Origin and destination are required', 400, 'MISSING_LOCATIONS')
  }

  const cacheKey = `transport:search:${from}:${to}:${time || 'any'}:${date || 'today'}:${sortBy}`
  
  // Try cache first
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  // Get current day of week (1=Monday, 7=Sunday)
  const today = new Date()
  const dayOfWeek = today.getDay() === 0 ? 7 : today.getDay()

  // Search for routes
  const searchQuery = `
    SELECT DISTINCT
      r.id, r.route_code, r.name, r.origin, r.destination, 
      r.fare, r.distance_km, r.duration_minutes, r.transport_type, r.operator,
      s.departure_time, s.arrival_time, s.frequency_minutes
    FROM transport_routes r
    LEFT JOIN transport_schedules s ON r.id = s.route_id AND s.is_active = true
    WHERE r.is_active = true
      AND (LOWER(r.origin) LIKE LOWER($1) OR LOWER(r.origin) LIKE LOWER($2))
      AND (LOWER(r.destination) LIKE LOWER($3) OR LOWER(r.destination) LIKE LOWER($4))
      AND ($5::integer IS NULL OR $5 = ANY(s.days_of_week))
    ORDER BY 
      CASE 
        WHEN $6 = 'price' THEN r.fare
        WHEN $6 = 'duration' THEN r.duration_minutes
        ELSE r.fare
      END ASC,
      s.departure_time ASC
    LIMIT 20
  `

  const searchParams = [
    `%${from}%`, `${from}%`,
    `%${to}%`, `${to}%`,
    dayOfWeek,
    sortBy
  ]

  const searchResult = await query(searchQuery, searchParams)

  // Group results by route
  const routeMap = new Map()
  
  searchResult.rows.forEach(row => {
    if (!routeMap.has(row.id)) {
      routeMap.set(row.id, {
        id: row.id,
        routeCode: row.route_code,
        name: row.name,
        origin: row.origin,
        destination: row.destination,
        fare: parseFloat(row.fare),
        distanceKm: row.distance_km,
        durationMinutes: row.duration_minutes,
        transportType: row.transport_type,
        operator: row.operator,
        schedules: []
      })
    }

    if (row.departure_time) {
      routeMap.get(row.id).schedules.push({
        departureTime: row.departure_time,
        arrivalTime: row.arrival_time,
        frequencyMinutes: row.frequency_minutes
      })
    }
  })

  const routes = Array.from(routeMap.values())

  // Get traffic information for the route
  const trafficInfo = await getTrafficForRoute(from, to)

  const responseData = {
    searchQuery: { from, to, time, date, sortBy },
    routes,
    trafficInfo,
    alternatives: await findAlternativeRoutes(from, to),
    summary: {
      totalOptions: routes.length,
      cheapestFare: routes.length > 0 ? Math.min(...routes.map(r => r.fare)) : null,
      fastestDuration: routes.length > 0 ? Math.min(...routes.map(r => r.durationMinutes)) : null
    }
  }

  // Cache for 5 minutes
  await cache.set(cacheKey, responseData, 300)

  res.json({
    success: true,
    data: responseData
  })
}))

// Helper functions
async function getRouteTrafficInfo(route) {
  // Mock implementation - in production, integrate with traffic APIs
  return [
    {
      location: 'Kigali City Center',
      level: 'moderate',
      description: 'Moderate traffic due to construction',
      estimatedDelay: 10
    }
  ]
}

function generateTrafficSummary(trafficData) {
  const levels = trafficData.reduce((acc, item) => {
    acc[item.traffic_level] = (acc[item.traffic_level] || 0) + 1
    return acc
  }, {})

  return {
    totalReports: trafficData.length,
    levelDistribution: levels,
    averageDelay: trafficData.reduce((sum, item) => sum + (item.estimated_delay_minutes || 0), 0) / trafficData.length || 0
  }
}

async function getTrafficForRoute(from, to) {
  try {
    const result = await query(
      `SELECT location, traffic_level, estimated_delay_minutes 
       FROM traffic_info 
       WHERE (LOWER(location) LIKE LOWER($1) OR LOWER(location) LIKE LOWER($2))
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
       ORDER BY reported_at DESC
       LIMIT 5`,
      [`%${from}%`, `%${to}%`]
    )
    
    return result.rows
  } catch (error) {
    logger.warn('Failed to get traffic for route:', error)
    return []
  }
}

async function findAlternativeRoutes(from, to) {
  // Simple implementation - find routes with different transport types
  try {
    const result = await query(
      `SELECT DISTINCT transport_type, COUNT(*) as count, AVG(fare) as avg_fare
       FROM transport_routes 
       WHERE is_active = true
         AND (LOWER(origin) LIKE LOWER($1) OR LOWER(destination) LIKE LOWER($2))
       GROUP BY transport_type
       LIMIT 3`,
      [`%${from}%`, `%${to}%`]
    )
    
    return result.rows.map(row => ({
      type: row.transport_type,
      availableRoutes: parseInt(row.count),
      averageFare: parseFloat(row.avg_fare)
    }))
  } catch (error) {
    logger.warn('Failed to find alternative routes:', error)
    return []
  }
}

export default router