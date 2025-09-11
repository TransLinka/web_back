import express from 'express'
import { query } from '../database/connection.js'
import { cache, cacheKeys } from '../cache/redis.js'
import { AppError, asyncHandler } from '../middleware/errorHandler.js'
import logger from '../utils/logger.js'

const router = express.Router()

/**
 * @swagger
 * components:
 *   schemas:
 *     FAQ:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         question:
 *           type: string
 *         answer:
 *           type: string
 *         category:
 *           type: string
 *         language:
 *           type: string
 *         keywords:
 *           type: array
 *           items:
 *             type: string
 *         priority:
 *           type: integer
 *         isActive:
 *           type: boolean
 *         createdAt:
 *           type: string
 *           format: date-time
 *     SupportTicket:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         userId:
 *           type: string
 *           format: uuid
 *         subject:
 *           type: string
 *         message:
 *           type: string
 *         category:
 *           type: string
 *         priority:
 *           type: string
 *           enum: [low, medium, high, urgent]
 *         status:
 *           type: string
 *           enum: [open, in_progress, resolved, closed]
 *         createdAt:
 *           type: string
 *           format: date-time
 */

/**
 * @swagger
 * /api/support/faq:
 *   get:
 *     summary: Get frequently asked questions
 *     tags: [Support]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: category
 *         schema:
 *           type: string
 *           enum: [transport, entertainment, general, technical]
 *         description: FAQ category
 *       - in: query
 *         name: language
 *         schema:
 *           type: string
 *           enum: [en, rw, fr]
 *           default: en
 *         description: Language preference
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Search term for FAQ content
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *         description: Number of FAQs to return
 *     responses:
 *       200:
 *         description: List of FAQs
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
 *                     faqs:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/FAQ'
 *                     categories:
 *                       type: array
 *                       items:
 *                         type: string
 *                     total:
 *                       type: integer
 */
router.get('/faq', asyncHandler(async (req, res) => {
  const {
    category,
    language = req.user?.preferredLanguage || 'en',
    search,
    limit = 20
  } = req.query

  const limitNum = Math.min(parseInt(limit) || 20, 50)
  const cacheKey = cacheKeys.faq(category || 'all', language) + 
                   `:search:${search || 'none'}:limit:${limitNum}`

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
  let whereConditions = ['is_active = true']
  let queryParams = []
  let paramIndex = 1

  // Language filter
  whereConditions.push(`language = $${paramIndex}`)
  queryParams.push(language)
  paramIndex++

  // Category filter
  if (category) {
    whereConditions.push(`category = $${paramIndex}`)
    queryParams.push(category)
    paramIndex++
  }

  // Search filter
  if (search) {
    whereConditions.push(`(
      LOWER(question) LIKE LOWER($${paramIndex}) OR 
      LOWER(answer) LIKE LOWER($${paramIndex}) OR 
      $${paramIndex} = ANY(SELECT LOWER(unnest(keywords)))
    )`)
    queryParams.push(`%${search}%`)
    paramIndex++
  }

  const whereClause = whereConditions.join(' AND ')

  // Get FAQs
  const faqQuery = `
    SELECT id, question, answer, category, language, keywords, 
           priority, is_active, created_at, updated_at
    FROM faq_content 
    WHERE ${whereClause}
    ORDER BY priority DESC, created_at DESC
    LIMIT $${paramIndex}
  `
  queryParams.push(limitNum)

  const faqResult = await query(faqQuery, queryParams)

  // If no FAQs found in preferred language, try English
  let faqs = faqResult.rows
  if (faqs.length === 0 && language !== 'en') {
    const fallbackParams = queryParams.slice()
    fallbackParams[0] = 'en' // Change language to English
    const fallbackResult = await query(faqQuery, fallbackParams)
    faqs = fallbackResult.rows
  }

  // Get available categories
  const categoriesQuery = `
    SELECT DISTINCT category 
    FROM faq_content 
    WHERE is_active = true AND language = $1
    ORDER BY category
  `
  const categoriesResult = await query(categoriesQuery, [language])
  const categories = categoriesResult.rows.map(row => row.category)

  // Format response
  const formattedFAQs = faqs.map(faq => ({
    id: faq.id,
    question: faq.question,
    answer: faq.answer,
    category: faq.category,
    language: faq.language,
    keywords: faq.keywords || [],
    priority: faq.priority,
    isActive: faq.is_active,
    createdAt: faq.created_at,
    updatedAt: faq.updated_at
  }))

  const responseData = {
    faqs: formattedFAQs,
    categories,
    total: formattedFAQs.length,
    searchTerm: search || null,
    language
  }

  // Cache for 1 hour
  await cache.set(cacheKey, responseData, config.cache.supportTTL)

  res.json({
    success: true,
    data: responseData
  })
}))

/**
 * @swagger
 * /api/support/faq/search:
 *   post:
 *     summary: Search FAQs with advanced filtering
 *     tags: [Support]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               query:
 *                 type: string
 *                 description: Search query
 *               categories:
 *                 type: array
 *                 items:
 *                   type: string
 *                 description: Categories to search in
 *               language:
 *                 type: string
 *                 enum: [en, rw, fr]
 *                 default: en
 *               exact:
 *                 type: boolean
 *                 default: false
 *                 description: Whether to use exact matching
 *     responses:
 *       200:
 *         description: Search results
 */
router.post('/faq/search', asyncHandler(async (req, res) => {
  const {
    query: searchQuery,
    categories = [],
    language = req.user?.preferredLanguage || 'en',
    exact = false
  } = req.body

  if (!searchQuery || searchQuery.trim().length === 0) {
    throw new AppError('Search query is required', 400, 'SEARCH_QUERY_REQUIRED')
  }

  const cacheKey = `faq:search:${searchQuery}:${categories.join(',')}:${language}:${exact}`

  // Try cache first
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  // Build search query
  let whereConditions = ['is_active = true', 'language = $1']
  let queryParams = [language]
  let paramIndex = 2

  // Categories filter
  if (categories.length > 0) {
    whereConditions.push(`category = ANY($${paramIndex})`)
    queryParams.push(categories)
    paramIndex++
  }

  // Search conditions
  const searchTerm = exact ? searchQuery : `%${searchQuery}%`
  const searchComparison = exact ? '=' : 'LIKE'
  
  whereConditions.push(`(
    LOWER(question) ${searchComparison} LOWER($${paramIndex}) OR 
    LOWER(answer) ${searchComparison} LOWER($${paramIndex}) OR 
    EXISTS (
      SELECT 1 FROM unnest(keywords) as keyword 
      WHERE LOWER(keyword) ${searchComparison} LOWER($${paramIndex})
    )
  )`)
  queryParams.push(searchTerm)
  paramIndex++

  const whereClause = whereConditions.join(' AND ')

  // Execute search with relevance scoring
  const searchSql = `
    SELECT 
      id, question, answer, category, language, keywords, priority,
      CASE 
        WHEN LOWER(question) ${searchComparison} LOWER($${paramIndex - 1}) THEN 3
        WHEN LOWER(answer) ${searchComparison} LOWER($${paramIndex - 1}) THEN 2
        ELSE 1
      END as relevance_score,
      ts_rank(
        to_tsvector('english', question || ' ' || answer), 
        plainto_tsquery('english', $${paramIndex - 1})
      ) as text_rank
    FROM faq_content 
    WHERE ${whereClause}
    ORDER BY relevance_score DESC, text_rank DESC, priority DESC
    LIMIT 20
  `

  const searchResult = await query(searchSql, queryParams)

  // If no results and not exact search, try fuzzy matching
  let results = searchResult.rows
  if (results.length === 0 && !exact) {
    const fuzzyQuery = `
      SELECT 
        id, question, answer, category, language, keywords, priority,
        similarity(question, $${paramIndex - 1}) + similarity(answer, $${paramIndex - 1}) as similarity_score
      FROM faq_content 
      WHERE is_active = true 
        AND language = $1
        ${categories.length > 0 ? `AND category = ANY($2)` : ''}
        AND (similarity(question, $${paramIndex - 1}) > 0.3 OR similarity(answer, $${paramIndex - 1}) > 0.3)
      ORDER BY similarity_score DESC
      LIMIT 10
    `

    try {
      const fuzzyResult = await query(fuzzyQuery, queryParams)
      results = fuzzyResult.rows
    } catch (error) {
      logger.warn('Fuzzy search failed, similarity extension may not be available:', error)
    }
  }

  const formattedResults = results.map(faq => ({
    id: faq.id,
    question: faq.question,
    answer: faq.answer,
    category: faq.category,
    language: faq.language,
    keywords: faq.keywords || [],
    priority: faq.priority,
    relevanceScore: faq.relevance_score || faq.similarity_score || 0
  }))

  const responseData = {
    results: formattedResults,
    searchQuery,
    categories,
    language,
    exact,
    totalResults: formattedResults.length
  }

  // Cache for 30 minutes
  await cache.set(cacheKey, responseData, 1800)

  res.json({
    success: true,
    data: responseData
  })
}))

/**
 * @swagger
 * /api/support/contact:
 *   post:
 *     summary: Submit a support request
 *     tags: [Support]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - subject
 *               - message
 *               - category
 *             properties:
 *               subject:
 *                 type: string
 *                 minLength: 5
 *                 maxLength: 200
 *               message:
 *                 type: string
 *                 minLength: 10
 *                 maxLength: 2000
 *               category:
 *                 type: string
 *                 enum: [transport, entertainment, technical, general, bug_report, feature_request]
 *               priority:
 *                 type: string
 *                 enum: [low, medium, high, urgent]
 *                 default: medium
 *               attachments:
 *                 type: array
 *                 items:
 *                   type: string
 *                 description: Array of attachment URLs or file IDs
 *     responses:
 *       201:
 *         description: Support request submitted successfully
 */
router.post('/contact', asyncHandler(async (req, res) => {
  const {
    subject,
    message,
    category,
    priority = 'medium',
    attachments = []
  } = req.body

  // Validation
  if (!subject || subject.trim().length < 5) {
    throw new AppError('Subject must be at least 5 characters long', 400, 'INVALID_SUBJECT')
  }

  if (!message || message.trim().length < 10) {
    throw new AppError('Message must be at least 10 characters long', 400, 'INVALID_MESSAGE')
  }

  const validCategories = ['transport', 'entertainment', 'technical', 'general', 'bug_report', 'feature_request']
  if (!validCategories.includes(category)) {
    throw new AppError('Invalid category', 400, 'INVALID_CATEGORY')
  }

  const validPriorities = ['low', 'medium', 'high', 'urgent']
  if (!validPriorities.includes(priority)) {
    throw new AppError('Invalid priority', 400, 'INVALID_PRIORITY')
  }

  // Create support ticket (in a real implementation, this would go to a ticketing system)
  const ticketId = `TICKET_${Date.now()}_${Math.random().toString(36).substr(2, 6).toUpperCase()}`
  
  // Log the support request
  logger.info('Support request submitted', {
    ticketId,
    userId: req.user.id,
    userEmail: req.user.email,
    subject: subject.substring(0, 100), // Log first 100 chars
    category,
    priority
  })

  // In a production system, you would:
  // 1. Store the ticket in a database
  // 2. Send email notifications
  // 3. Integrate with support systems (Zendesk, Freshdesk, etc.)
  // 4. Create internal notifications

  // For now, we'll simulate the process
  const ticket = {
    id: ticketId,
    userId: req.user.id,
    userEmail: req.user.email,
    subject: subject.trim(),
    message: message.trim(),
    category,
    priority,
    status: 'open',
    attachments,
    createdAt: new Date().toISOString(),
    estimatedResponseTime: getEstimatedResponseTime(priority)
  }

  // Store in cache for quick retrieval
  await cache.set(`support:ticket:${ticketId}`, ticket, 86400) // 24 hours

  res.status(201).json({
    success: true,
    message: 'Support request submitted successfully',
    data: {
      ticketId,
      status: 'open',
      estimatedResponseTime: ticket.estimatedResponseTime,
      category,
      priority,
      submittedAt: ticket.createdAt
    }
  })
}))

/**
 * @swagger
 * /api/support/feedback:
 *   post:
 *     summary: Submit user feedback
 *     tags: [Support]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               type:
 *                 type: string
 *                 enum: [rating, comment, bug_report, suggestion]
 *                 default: comment
 *               rating:
 *                 type: integer
 *                 minimum: 1
 *                 maximum: 5
 *                 description: Rating (required if type is 'rating')
 *               comment:
 *                 type: string
 *                 maxLength: 1000
 *               sessionId:
 *                 type: string
 *                 format: uuid
 *                 description: Chat session ID (optional)
 *               messageId:
 *                 type: string
 *                 format: uuid
 *                 description: Specific message ID (optional)
 *               metadata:
 *                 type: object
 *                 description: Additional feedback data
 *     responses:
 *       201:
 *         description: Feedback submitted successfully
 */
router.post('/feedback', asyncHandler(async (req, res) => {
  const {
    type = 'comment',
    rating,
    comment,
    sessionId,
    messageId,
    metadata = {}
  } = req.body

  const validTypes = ['rating', 'comment', 'bug_report', 'suggestion']
  if (!validTypes.includes(type)) {
    throw new AppError('Invalid feedback type', 400, 'INVALID_FEEDBACK_TYPE')
  }

  if (type === 'rating' && (!rating || rating < 1 || rating > 5)) {
    throw new AppError('Rating must be between 1 and 5', 400, 'INVALID_RATING')
  }

  if (comment && comment.length > 1000) {
    throw new AppError('Comment must be less than 1000 characters', 400, 'COMMENT_TOO_LONG')
  }

  // Store feedback in database
  const feedbackQuery = `
    INSERT INTO user_feedback 
    (user_id, session_id, message_id, feedback_type, rating, comment, metadata)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING id, created_at
  `

  const feedbackResult = await query(feedbackQuery, [
    req.user.id,
    sessionId || null,
    messageId || null,
    type,
    rating || null,
    comment || null,
    JSON.stringify(metadata)
  ])

  const feedback = feedbackResult.rows[0]

  logger.info('User feedback submitted', {
    feedbackId: feedback.id,
    userId: req.user.id,
    type,
    rating: rating || null,
    hasComment: !!comment,
    sessionId: sessionId || null
  })

  res.status(201).json({
    success: true,
    message: 'Feedback submitted successfully',
    data: {
      feedbackId: feedback.id,
      type,
      submittedAt: feedback.created_at
    }
  })
}))

/**
 * @swagger
 * /api/support/categories:
 *   get:
 *     summary: Get available support categories
 *     tags: [Support]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of support categories
 */
router.get('/categories', asyncHandler(async (req, res) => {
  const cacheKey = 'support:categories'

  // Try cache first
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  const categories = [
    {
      id: 'transport',
      name: 'Transport & Routes',
      description: 'Questions about bus schedules, routes, fares, and transport services',
      icon: '🚌'
    },
    {
      id: 'entertainment',
      name: 'Entertainment',
      description: 'Issues with jokes, facts, quizzes, news, and entertainment features',
      icon: '🎭'
    },
    {
      id: 'technical',
      name: 'Technical Issues',
      description: 'App crashes, login problems, feature not working',
      icon: '🔧'
    },
    {
      id: 'general',
      name: 'General Support',
      description: 'Account questions, general inquiries, and other support needs',
      icon: '❓'
    },
    {
      id: 'bug_report',
      name: 'Bug Report',
      description: 'Report bugs, errors, or unexpected behavior',
      icon: '🐛'
    },
    {
      id: 'feature_request',
      name: 'Feature Request',
      description: 'Suggest new features or improvements',
      icon: '💡'
    }
  ]

  const responseData = {
    categories,
    priorities: [
      { id: 'low', name: 'Low', description: 'General questions, non-urgent issues' },
      { id: 'medium', name: 'Medium', description: 'Standard support requests' },
      { id: 'high', name: 'High', description: 'Important issues affecting functionality' },
      { id: 'urgent', name: 'Urgent', description: 'Critical issues requiring immediate attention' }
    ]
  }

  // Cache for 24 hours
  await cache.set(cacheKey, responseData, 86400)

  res.json({
    success: true,
    data: responseData
  })
}))

// Helper functions
function getEstimatedResponseTime(priority) {
  const responseTimes = {
    urgent: '2-4 hours',
    high: '4-8 hours',
    medium: '1-2 business days',
    low: '2-3 business days'
  }
  return responseTimes[priority] || responseTimes.medium
}

export default router