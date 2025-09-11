import express from 'express'
import { query, transaction } from '../database/connection.js'
import { cache, cacheKeys } from '../cache/redis.js'
import { AppError, asyncHandler } from '../middleware/errorHandler.js'
import logger from '../utils/logger.js'
import axios from 'axios'
import config from '../config/index.js'
import { v4 as uuidv4 } from 'uuid'

const router = express.Router()

/**
 * @swagger
 * components:
 *   schemas:
 *     ChatSession:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         userId:
 *           type: string
 *           format: uuid
 *         title:
 *           type: string
 *         isActive:
 *           type: boolean
 *         metadata:
 *           type: object
 *         createdAt:
 *           type: string
 *           format: date-time
 *         updatedAt:
 *           type: string
 *           format: date-time
 *     ChatMessage:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         sessionId:
 *           type: string
 *           format: uuid
 *         messageType:
 *           type: string
 *           enum: [user, bot, system]
 *         content:
 *           type: string
 *         intent:
 *           type: string
 *         entities:
 *           type: object
 *         confidence:
 *           type: number
 *         responseTimeMs:
 *           type: integer
 *         metadata:
 *           type: object
 *         createdAt:
 *           type: string
 *           format: date-time
 *     ChatRequest:
 *       type: object
 *       required:
 *         - message
 *       properties:
 *         message:
 *           type: string
 *           minLength: 1
 *           maxLength: 1000
 *         sessionId:
 *           type: string
 *           format: uuid
 *           description: Optional session ID, will create new session if not provided
 *         language:
 *           type: string
 *           enum: [en, rw, fr]
 *           default: en
 *         context:
 *           type: object
 *           description: Additional context for the message
 */

/**
 * @swagger
 * /api/chat/sessions:
 *   get:
 *     summary: Get user's chat sessions
 *     tags: [Chat]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *         description: Number of sessions to return
 *       - in: query
 *         name: offset
 *         schema:
 *           type: integer
 *           minimum: 0
 *           default: 0
 *         description: Number of sessions to skip
 *     responses:
 *       200:
 *         description: List of chat sessions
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
 *                     sessions:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/ChatSession'
 *                     total:
 *                       type: integer
 *                     hasMore:
 *                       type: boolean
 */
router.get('/sessions', asyncHandler(async (req, res) => {
  const { limit = 20, offset = 0 } = req.query
  const limitNum = Math.min(parseInt(limit) || 20, 50)
  const offsetNum = parseInt(offset) || 0

  const cacheKey = `chat:sessions:${req.user.id}:${limitNum}:${offsetNum}`

  // Try cache first
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  // Get total count
  const countResult = await query(
    'SELECT COUNT(*) as total FROM chat_sessions WHERE user_id = $1',
    [req.user.id]
  )
  const total = parseInt(countResult.rows[0].total)

  // Get sessions with last message
  const sessionsQuery = `
    SELECT 
      s.id, s.user_id, s.title, s.is_active, s.metadata, 
      s.created_at, s.updated_at,
      m.content as last_message,
      m.created_at as last_message_at,
      (SELECT COUNT(*) FROM chat_messages WHERE session_id = s.id) as message_count
    FROM chat_sessions s
    LEFT JOIN LATERAL (
      SELECT content, created_at 
      FROM chat_messages 
      WHERE session_id = s.id 
      ORDER BY created_at DESC 
      LIMIT 1
    ) m ON true
    WHERE s.user_id = $1
    ORDER BY s.updated_at DESC
    LIMIT $2 OFFSET $3
  `

  const sessionsResult = await query(sessionsQuery, [req.user.id, limitNum, offsetNum])

  const sessions = sessionsResult.rows.map(session => ({
    id: session.id,
    userId: session.user_id,
    title: session.title || generateSessionTitle(session.last_message),
    isActive: session.is_active,
    metadata: session.metadata || {},
    messageCount: parseInt(session.message_count),
    lastMessage: session.last_message,
    lastMessageAt: session.last_message_at,
    createdAt: session.created_at,
    updatedAt: session.updated_at
  }))

  const responseData = {
    sessions,
    total,
    hasMore: offsetNum + sessions.length < total,
    pagination: {
      limit: limitNum,
      offset: offsetNum,
      total
    }
  }

  // Cache for 5 minutes
  await cache.set(cacheKey, responseData, 300)

  res.json({
    success: true,
    data: responseData
  })
}))

/**
 * @swagger
 * /api/chat/sessions/{sessionId}/messages:
 *   get:
 *     summary: Get messages from a chat session
 *     tags: [Chat]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: sessionId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: Session ID
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 50
 *         description: Number of messages to return
 *       - in: query
 *         name: before
 *         schema:
 *           type: string
 *           format: date-time
 *         description: Get messages before this timestamp
 *     responses:
 *       200:
 *         description: Chat messages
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
 *                     messages:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/ChatMessage'
 *                     session:
 *                       $ref: '#/components/schemas/ChatSession'
 *                     hasMore:
 *                       type: boolean
 */
router.get('/sessions/:sessionId/messages', asyncHandler(async (req, res) => {
  const { sessionId } = req.params
  const { limit = 50, before } = req.query
  const limitNum = Math.min(parseInt(limit) || 50, 100)

  // Validate session ownership
  const sessionResult = await query(
    'SELECT * FROM chat_sessions WHERE id = $1 AND user_id = $2',
    [sessionId, req.user.id]
  )

  if (sessionResult.rows.length === 0) {
    throw new AppError('Chat session not found', 404, 'SESSION_NOT_FOUND')
  }

  const session = sessionResult.rows[0]

  // Build messages query
  let whereConditions = ['session_id = $1']
  let queryParams = [sessionId]
  let paramIndex = 2

  if (before) {
    whereConditions.push(`created_at < $${paramIndex}`)
    queryParams.push(before)
    paramIndex++
  }

  const whereClause = whereConditions.join(' AND ')

  const messagesQuery = `
    SELECT id, session_id, user_id, message_type, content, intent, 
           entities, confidence, response_time_ms, metadata, created_at
    FROM chat_messages 
    WHERE ${whereClause}
    ORDER BY created_at DESC
    LIMIT $${paramIndex}
  `
  queryParams.push(limitNum)

  const messagesResult = await query(messagesQuery, queryParams)

  const messages = messagesResult.rows.reverse().map(message => ({
    id: message.id,
    sessionId: message.session_id,
    userId: message.user_id,
    messageType: message.message_type,
    content: message.content,
    intent: message.intent,
    entities: message.entities || {},
    confidence: message.confidence,
    responseTimeMs: message.response_time_ms,
    metadata: message.metadata || {},
    createdAt: message.created_at
  }))

  res.json({
    success: true,
    data: {
      messages,
      session: {
        id: session.id,
        title: session.title,
        isActive: session.is_active,
        metadata: session.metadata || {},
        createdAt: session.created_at,
        updatedAt: session.updated_at
      },
      hasMore: messages.length === limitNum
    }
  })
}))

/**
 * @swagger
 * /api/chat/message:
 *   post:
 *     summary: Send a message to the chatbot
 *     tags: [Chat]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ChatRequest'
 *     responses:
 *       200:
 *         description: Chat response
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
 *                     userMessage:
 *                       $ref: '#/components/schemas/ChatMessage'
 *                     botResponse:
 *                       $ref: '#/components/schemas/ChatMessage'
 *                     sessionId:
 *                       type: string
 *                       format: uuid
 */
router.post('/message', asyncHandler(async (req, res) => {
  const {
    message,
    sessionId,
    language = req.user?.preferredLanguage || 'en',
    context = {}
  } = req.body

  if (!message || message.trim().length === 0) {
    throw new AppError('Message cannot be empty', 400, 'EMPTY_MESSAGE')
  }

  if (message.length > 1000) {
    throw new AppError('Message too long (max 1000 characters)', 400, 'MESSAGE_TOO_LONG')
  }

  const startTime = Date.now()

  await transaction(async (client) => {
    let currentSessionId = sessionId

    // Create new session if not provided
    if (!currentSessionId) {
      const newSessionId = uuidv4()
      await client.query(
        `INSERT INTO chat_sessions (id, user_id, title, metadata)
         VALUES ($1, $2, $3, $4)`,
        [newSessionId, req.user.id, null, JSON.stringify({ language, context })]
      )
      currentSessionId = newSessionId
    } else {
      // Validate session ownership
      const sessionCheck = await client.query(
        'SELECT id FROM chat_sessions WHERE id = $1 AND user_id = $2',
        [currentSessionId, req.user.id]
      )
      
      if (sessionCheck.rows.length === 0) {
        throw new AppError('Invalid session ID', 400, 'INVALID_SESSION')
      }
    }

    // Store user message
    const userMessageId = uuidv4()
    await client.query(
      `INSERT INTO chat_messages 
       (id, session_id, user_id, message_type, content, metadata)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userMessageId, currentSessionId, req.user.id, 'user', message.trim(), JSON.stringify(context)]
    )

    // Process message through ML service
    const mlResponse = await processMessageWithML(message, language, context, req.user)
    const processingTime = Date.now() - startTime

    // Store bot response
    const botMessageId = uuidv4()
    await client.query(
      `INSERT INTO chat_messages 
       (id, session_id, user_id, message_type, content, intent, entities, confidence, response_time_ms, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        botMessageId, currentSessionId, req.user.id, 'bot', mlResponse.response,
        mlResponse.intent, JSON.stringify(mlResponse.entities),
        mlResponse.confidence, processingTime, JSON.stringify(mlResponse.metadata)
      ]
    )

    // Update session timestamp
    await client.query(
      'UPDATE chat_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = $1',
      [currentSessionId]
    )

    // Clear session cache
    await cache.del(`chat:sessions:${req.user.id}:*`)

    const userMessage = {
      id: userMessageId,
      sessionId: currentSessionId,
      userId: req.user.id,
      messageType: 'user',
      content: message.trim(),
      metadata: context,
      createdAt: new Date().toISOString()
    }

    const botResponse = {
      id: botMessageId,
      sessionId: currentSessionId,
      userId: req.user.id,
      messageType: 'bot',
      content: mlResponse.response,
      intent: mlResponse.intent,
      entities: mlResponse.entities,
      confidence: mlResponse.confidence,
      responseTimeMs: processingTime,
      metadata: mlResponse.metadata,
      createdAt: new Date().toISOString()
    }

    res.json({
      success: true,
      data: {
        userMessage,
        botResponse,
        sessionId: currentSessionId,
        processingTime
      }
    })
  })
}))

/**
 * @swagger
 * /api/chat/sessions/{sessionId}:
 *   delete:
 *     summary: Delete a chat session
 *     tags: [Chat]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: sessionId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: Session ID to delete
 *     responses:
 *       200:
 *         description: Session deleted successfully
 */
router.delete('/sessions/:sessionId', asyncHandler(async (req, res) => {
  const { sessionId } = req.params

  // Verify session ownership and delete
  const result = await query(
    'DELETE FROM chat_sessions WHERE id = $1 AND user_id = $2 RETURNING id',
    [sessionId, req.user.id]
  )

  if (result.rows.length === 0) {
    throw new AppError('Chat session not found', 404, 'SESSION_NOT_FOUND')
  }

  // Clear related cache
  await cache.del(`chat:sessions:${req.user.id}:*`)

  logger.info('Chat session deleted', {
    sessionId,
    userId: req.user.id
  })

  res.json({
    success: true,
    message: 'Chat session deleted successfully'
  })
}))

/**
 * @swagger
 * /api/chat/sessions/{sessionId}/title:
 *   put:
 *     summary: Update chat session title
 *     tags: [Chat]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: sessionId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - title
 *             properties:
 *               title:
 *                 type: string
 *                 minLength: 1
 *                 maxLength: 100
 *     responses:
 *       200:
 *         description: Title updated successfully
 */
router.put('/sessions/:sessionId/title', asyncHandler(async (req, res) => {
  const { sessionId } = req.params
  const { title } = req.body

  if (!title || title.trim().length === 0) {
    throw new AppError('Title cannot be empty', 400, 'EMPTY_TITLE')
  }

  if (title.length > 100) {
    throw new AppError('Title too long (max 100 characters)', 400, 'TITLE_TOO_LONG')
  }

  const result = await query(
    `UPDATE chat_sessions 
     SET title = $1, updated_at = CURRENT_TIMESTAMP 
     WHERE id = $2 AND user_id = $3 
     RETURNING id, title, updated_at`,
    [title.trim(), sessionId, req.user.id]
  )

  if (result.rows.length === 0) {
    throw new AppError('Chat session not found', 404, 'SESSION_NOT_FOUND')
  }

  // Clear cache
  await cache.del(`chat:sessions:${req.user.id}:*`)

  res.json({
    success: true,
    message: 'Session title updated successfully',
    data: {
      id: result.rows[0].id,
      title: result.rows[0].title,
      updatedAt: result.rows[0].updated_at
    }
  })
}))

// Helper functions
async function processMessageWithML(message, language, context, user) {
  try {
    // Call ML service
    const mlServiceUrl = `${config.ml.serviceUrl}/chat/process`
    const response = await axios.post(mlServiceUrl, {
      message,
      language,
      context,
      user: {
        id: user.id,
        preferredLanguage: user.preferredLanguage
      }
    }, {
      timeout: config.ml.timeout,
      headers: {
        'Content-Type': 'application/json'
      }
    })

    return response.data
  } catch (error) {
    logger.warn('ML service unavailable, using fallback response:', error)
    
    // Fallback response when ML service is unavailable
    return {
      response: getFallbackResponse(message, language),
      intent: 'general',
      entities: {},
      confidence: 0.5,
      metadata: {
        fallback: true,
        originalMessage: message
      }
    }
  }
}

function getFallbackResponse(message, language) {
  const responses = {
    en: "I'm sorry, I'm having trouble understanding your request right now. Please try again later or contact support if the issue persists.",
    rw: "Ihangane, nfite ikibazo mu gusobanura icyo usaba. Nyabuneka ongere ugerageze nyuma cyangwa uvugane n'abafasha niba ikibazo gikomeje.",
    fr: "Je suis désolé, j'ai des difficultés à comprendre votre demande en ce moment. Veuillez réessayer plus tard ou contacter le support si le problème persiste."
  }
  
  return responses[language] || responses.en
}

function generateSessionTitle(lastMessage) {
  if (!lastMessage) return 'New Chat'
  
  // Generate title from first message (max 50 chars)
  const title = lastMessage.length > 50 
    ? lastMessage.substring(0, 47) + '...'
    : lastMessage
    
  return title || 'New Chat'
}

export default router