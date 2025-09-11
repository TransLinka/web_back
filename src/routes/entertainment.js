import express from 'express'
import { query } from '../database/connection.js'
import { cache, cacheKeys } from '../cache/redis.js'
import { AppError, asyncHandler } from '../middleware/errorHandler.js'
import logger from '../utils/logger.js'
import axios from 'axios'
import config from '../config/index.js'

const router = express.Router()

/**
 * @swagger
 * components:
 *   schemas:
 *     EntertainmentContent:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         contentType:
 *           type: string
 *           enum: [joke, fact, quiz, news, motivation]
 *         title:
 *           type: string
 *         content:
 *           type: string
 *         language:
 *           type: string
 *         category:
 *           type: string
 *         difficulty:
 *           type: string
 *         source:
 *           type: string
 *         metadata:
 *           type: object
 *         createdAt:
 *           type: string
 *           format: date-time
 *     Quiz:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         question:
 *           type: string
 *         options:
 *           type: array
 *           items:
 *             type: string
 *         correctAnswer:
 *           type: integer
 *         explanation:
 *           type: string
 *         difficulty:
 *           type: string
 *           enum: [easy, medium, hard]
 *         category:
 *           type: string
 */

/**
 * @swagger
 * /api/entertainment/jokes:
 *   get:
 *     summary: Get random jokes
 *     tags: [Entertainment]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: language
 *         schema:
 *           type: string
 *           enum: [en, rw, fr]
 *           default: en
 *         description: Language preference
 *       - in: query
 *         name: category
 *         schema:
 *           type: string
 *         description: Joke category
 *       - in: query
 *         name: count
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 10
 *           default: 1
 *         description: Number of jokes to return
 *     responses:
 *       200:
 *         description: Random jokes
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
 *                     jokes:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/EntertainmentContent'
 */
router.get('/jokes', asyncHandler(async (req, res) => {
  const { 
    language = req.user?.preferredLanguage || 'en', 
    category, 
    count = 1 
  } = req.query

  const countNum = Math.min(parseInt(count) || 1, 10)
  const cacheKey = cacheKeys.entertainment('jokes', language) + `:${category || 'all'}:${countNum}`

  // Try cache first
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  // Build query
  let whereConditions = ['content_type = $1', 'is_active = true', 'language = $2']
  let queryParams = ['joke', language]
  let paramIndex = 3

  if (category) {
    whereConditions.push(`category = $${paramIndex}`)
    queryParams.push(category)
    paramIndex++
  }

  const whereClause = whereConditions.join(' AND ')

  // Get jokes from database
  const jokesQuery = `
    SELECT id, content_type, title, content, language, category, 
           source, metadata, created_at
    FROM entertainment_content 
    WHERE ${whereClause}
    ORDER BY RANDOM()
    LIMIT $${paramIndex}
  `
  queryParams.push(countNum)

  let jokesResult = await query(jokesQuery, queryParams)

  // If no jokes found in preferred language, fallback to English
  if (jokesResult.rows.length === 0 && language !== 'en') {
    queryParams[1] = 'en' // Change language parameter
    jokesResult = await query(jokesQuery, queryParams)
  }

  // If still no jokes, try to get from external API
  if (jokesResult.rows.length === 0) {
    try {
      const externalJokes = await fetchExternalJokes(countNum, category)
      // Store external jokes in database for future use
      await storeExternalContent(externalJokes, 'joke', language)
      
      const responseData = {
        jokes: externalJokes,
        source: 'external'
      }
      
      await cache.set(cacheKey, responseData, config.cache.entertainmentTTL)
      return res.json({
        success: true,
        data: responseData
      })
    } catch (error) {
      logger.warn('Failed to fetch external jokes:', error)
      throw new AppError('No jokes available at the moment', 404, 'NO_JOKES_FOUND')
    }
  }

  const jokes = jokesResult.rows.map(formatEntertainmentContent)

  const responseData = {
    jokes,
    source: 'database'
  }

  // Cache for 10 minutes
  await cache.set(cacheKey, responseData, config.cache.entertainmentTTL)

  res.json({
    success: true,
    data: responseData
  })
}))

/**
 * @swagger
 * /api/entertainment/facts:
 *   get:
 *     summary: Get interesting facts
 *     tags: [Entertainment]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: language
 *         schema:
 *           type: string
 *           enum: [en, rw, fr]
 *           default: en
 *         description: Language preference
 *       - in: query
 *         name: category
 *         schema:
 *           type: string
 *         description: Fact category (transport, general, rwanda, etc.)
 *       - in: query
 *         name: count
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 5
 *           default: 1
 *         description: Number of facts to return
 *     responses:
 *       200:
 *         description: Interesting facts
 */
router.get('/facts', asyncHandler(async (req, res) => {
  const { 
    language = req.user?.preferredLanguage || 'en', 
    category = 'general', 
    count = 1 
  } = req.query

  const countNum = Math.min(parseInt(count) || 1, 5)
  const cacheKey = cacheKeys.entertainment('facts', language) + `:${category}:${countNum}`

  // Try cache first
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  // Get facts from database
  const factsQuery = `
    SELECT id, content_type, title, content, language, category, 
           source, metadata, created_at
    FROM entertainment_content 
    WHERE content_type = 'fact' 
      AND is_active = true 
      AND language = $1
      AND ($2 = 'general' OR category = $2)
    ORDER BY RANDOM()
    LIMIT $3
  `

  let factsResult = await query(factsQuery, [language, category, countNum])

  // Fallback to English if no facts in preferred language
  if (factsResult.rows.length === 0 && language !== 'en') {
    factsResult = await query(factsQuery, ['en', category, countNum])
  }

  // If still no facts, try external API
  if (factsResult.rows.length === 0) {
    try {
      const externalFacts = await fetchExternalFacts(countNum, category)
      await storeExternalContent(externalFacts, 'fact', language)
      
      const responseData = {
        facts: externalFacts,
        source: 'external'
      }
      
      await cache.set(cacheKey, responseData, config.cache.entertainmentTTL)
      return res.json({
        success: true,
        data: responseData
      })
    } catch (error) {
      logger.warn('Failed to fetch external facts:', error)
      throw new AppError('No facts available at the moment', 404, 'NO_FACTS_FOUND')
    }
  }

  const facts = factsResult.rows.map(formatEntertainmentContent)

  const responseData = {
    facts,
    source: 'database'
  }

  await cache.set(cacheKey, responseData, config.cache.entertainmentTTL)

  res.json({
    success: true,
    data: responseData
  })
}))

/**
 * @swagger
 * /api/entertainment/quiz:
 *   get:
 *     summary: Get quiz questions
 *     tags: [Entertainment]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: language
 *         schema:
 *           type: string
 *           enum: [en, rw, fr]
 *           default: en
 *         description: Language preference
 *       - in: query
 *         name: difficulty
 *         schema:
 *           type: string
 *           enum: [easy, medium, hard]
 *           default: easy
 *         description: Quiz difficulty
 *       - in: query
 *         name: category
 *         schema:
 *           type: string
 *           default: general
 *         description: Quiz category
 *       - in: query
 *         name: count
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 10
 *           default: 5
 *         description: Number of questions
 *     responses:
 *       200:
 *         description: Quiz questions
 */
router.get('/quiz', asyncHandler(async (req, res) => {
  const { 
    language = req.user?.preferredLanguage || 'en', 
    difficulty = 'easy',
    category = 'general',
    count = 5 
  } = req.query

  const countNum = Math.min(parseInt(count) || 5, 10)
  const cacheKey = cacheKeys.entertainment('quiz', language) + `:${difficulty}:${category}:${countNum}`

  // Try cache first
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  // Get quiz questions from database
  const quizQuery = `
    SELECT id, content_type, title, content, language, category, 
           difficulty, source, metadata, created_at
    FROM entertainment_content 
    WHERE content_type = 'quiz' 
      AND is_active = true 
      AND language = $1
      AND difficulty = $2
      AND category = $3
    ORDER BY RANDOM()
    LIMIT $4
  `

  let quizResult = await query(quizQuery, [language, difficulty, category, countNum])

  // Fallback strategies
  if (quizResult.rows.length < countNum) {
    // Try different difficulty
    const fallbackQuery = `
      SELECT id, content_type, title, content, language, category, 
             difficulty, source, metadata, created_at
      FROM entertainment_content 
      WHERE content_type = 'quiz' 
        AND is_active = true 
        AND language = $1
        AND category = $2
      ORDER BY RANDOM()
      LIMIT $3
    `
    quizResult = await query(fallbackQuery, [language, category, countNum])
  }

  // If still insufficient, try external API
  if (quizResult.rows.length === 0) {
    try {
      const externalQuiz = await fetchExternalQuiz(countNum, difficulty, category)
      await storeExternalContent(externalQuiz, 'quiz', language)
      
      const responseData = {
        questions: externalQuiz,
        quizId: generateQuizId(),
        difficulty,
        category,
        totalQuestions: externalQuiz.length,
        source: 'external'
      }
      
      await cache.set(cacheKey, responseData, config.cache.entertainmentTTL)
      return res.json({
        success: true,
        data: responseData
      })
    } catch (error) {
      logger.warn('Failed to fetch external quiz:', error)
      throw new AppError('No quiz questions available', 404, 'NO_QUIZ_FOUND')
    }
  }

  const questions = quizResult.rows.map(row => {
    const metadata = row.metadata || {}
    return {
      id: row.id,
      question: row.title || row.content,
      options: metadata.options || [],
      correctAnswer: metadata.correctAnswer || 0,
      explanation: metadata.explanation || '',
      difficulty: row.difficulty,
      category: row.category,
      points: getQuizPoints(row.difficulty)
    }
  })

  const responseData = {
    questions,
    quizId: generateQuizId(),
    difficulty,
    category,
    totalQuestions: questions.length,
    source: 'database'
  }

  await cache.set(cacheKey, responseData, config.cache.entertainmentTTL)

  res.json({
    success: true,
    data: responseData
  })
}))

/**
 * @swagger
 * /api/entertainment/news:
 *   get:
 *     summary: Get breaking news and updates
 *     tags: [Entertainment]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: category
 *         schema:
 *           type: string
 *           enum: [transport, general, technology, sports]
 *           default: general
 *         description: News category
 *       - in: query
 *         name: language
 *         schema:
 *           type: string
 *           enum: [en, rw, fr]
 *           default: en
 *         description: Language preference
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 20
 *           default: 10
 *         description: Number of news items
 *     responses:
 *       200:
 *         description: Latest news
 */
router.get('/news', asyncHandler(async (req, res) => {
  const { 
    category = 'general',
    language = req.user?.preferredLanguage || 'en',
    limit = 10 
  } = req.query

  const limitNum = Math.min(parseInt(limit) || 10, 20)
  const cacheKey = cacheKeys.entertainment('news', language) + `:${category}:${limitNum}`

  // Try cache first (news should be cached for shorter time)
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  try {
    // Fetch from external news API
    const news = await fetchExternalNews(category, language, limitNum)
    
    // Store in database for caching
    await storeExternalContent(news, 'news', language)
    
    const responseData = {
      articles: news,
      category,
      language,
      timestamp: new Date().toISOString(),
      source: 'external'
    }
    
    // Cache for 30 minutes (news changes frequently)
    await cache.set(cacheKey, responseData, 1800)
    
    res.json({
      success: true,
      data: responseData
    })
  } catch (error) {
    logger.warn('Failed to fetch external news:', error)
    
    // Fallback to database news
    const newsQuery = `
      SELECT id, content_type, title, content, language, category, 
             source, metadata, created_at
      FROM entertainment_content 
      WHERE content_type = 'news' 
        AND is_active = true 
        AND language = $1
        AND category = $2
      ORDER BY created_at DESC
      LIMIT $3
    `

    const newsResult = await query(newsQuery, [language, category, limitNum])
    
    if (newsResult.rows.length === 0) {
      throw new AppError('No news available at the moment', 404, 'NO_NEWS_FOUND')
    }

    const articles = newsResult.rows.map(formatEntertainmentContent)

    const responseData = {
      articles,
      category,
      language,
      timestamp: new Date().toISOString(),
      source: 'database'
    }

    await cache.set(cacheKey, responseData, 1800)

    res.json({
      success: true,
      data: responseData
    })
  }
}))

/**
 * @swagger
 * /api/entertainment/motivation:
 *   get:
 *     summary: Get motivational quotes and messages
 *     tags: [Entertainment]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: language
 *         schema:
 *           type: string
 *           enum: [en, rw, fr]
 *           default: en
 *         description: Language preference
 *       - in: query
 *         name: type
 *         schema:
 *           type: string
 *           enum: [motivation, relaxation, inspiration]
 *           default: motivation
 *         description: Type of content
 *     responses:
 *       200:
 *         description: Motivational content
 */
router.get('/motivation', asyncHandler(async (req, res) => {
  const { 
    language = req.user?.preferredLanguage || 'en',
    type = 'motivation'
  } = req.query

  const cacheKey = cacheKeys.entertainment(type, language)

  // Try cache first
  let cachedData = await cache.get(cacheKey)
  if (cachedData) {
    return res.json({
      success: true,
      data: cachedData,
      cached: true
    })
  }

  const motivationQuery = `
    SELECT id, content_type, title, content, language, category, 
           source, metadata, created_at
    FROM entertainment_content 
    WHERE content_type = $1 
      AND is_active = true 
      AND language = $2
    ORDER BY RANDOM()
    LIMIT 1
  `

  let motivationResult = await query(motivationQuery, [type, language])

  // Fallback to English
  if (motivationResult.rows.length === 0 && language !== 'en') {
    motivationResult = await query(motivationQuery, [type, 'en'])
  }

  if (motivationResult.rows.length === 0) {
    // Generate a simple motivational message
    const defaultMessages = {
      motivation: 'Every journey begins with a single step. Keep moving forward!',
      relaxation: 'Take a deep breath and enjoy the moment. You are exactly where you need to be.',
      inspiration: 'Your potential is endless. Believe in yourself and amazing things will happen.'
    }

    const responseData = {
      message: {
        id: 'default',
        content: defaultMessages[type] || defaultMessages.motivation,
        type,
        language,
        source: 'system'
      }
    }

    await cache.set(cacheKey, responseData, config.cache.entertainmentTTL)
    return res.json({
      success: true,
      data: responseData
    })
  }

  const message = formatEntertainmentContent(motivationResult.rows[0])

  const responseData = {
    message,
    type,
    language
  }

  await cache.set(cacheKey, responseData, config.cache.entertainmentTTL)

  res.json({
    success: true,
    data: responseData
  })
}))

// Helper functions
function formatEntertainmentContent(row) {
  return {
    id: row.id,
    contentType: row.content_type,
    title: row.title,
    content: row.content,
    language: row.language,
    category: row.category,
    difficulty: row.difficulty,
    source: row.source,
    metadata: row.metadata || {},
    createdAt: row.created_at
  }
}

async function fetchExternalJokes(count, category) {
  // Mock implementation - integrate with real joke APIs
  const jokes = [
    {
      id: 'ext-joke-1',
      title: 'Transport Joke',
      content: 'Why don\'t buses ever get lost? Because they always follow their route!',
      category: category || 'transport',
      source: 'external-api'
    }
  ]
  
  return jokes.slice(0, count)
}

async function fetchExternalFacts(count, category) {
  // Mock implementation - integrate with fact APIs
  const facts = [
    {
      id: 'ext-fact-1',
      title: 'Rwanda Transport Fact',
      content: 'Rwanda has one of the most efficient public transport systems in East Africa, with modern buses and digital payment systems.',
      category: category || 'transport',
      source: 'external-api'
    }
  ]
  
  return facts.slice(0, count)
}

async function fetchExternalQuiz(count, difficulty, category) {
  // Mock implementation - integrate with quiz APIs
  const questions = [
    {
      id: 'ext-quiz-1',
      question: 'What is the capital city of Rwanda?',
      options: ['Kigali', 'Butare', 'Gisenyi', 'Ruhengeri'],
      correctAnswer: 0,
      explanation: 'Kigali is the capital and largest city of Rwanda.',
      difficulty,
      category,
      source: 'external-api'
    }
  ]
  
  return questions.slice(0, count)
}

async function fetchExternalNews(category, language, limit) {
  // Mock implementation - integrate with news APIs
  const articles = [
    {
      id: 'ext-news-1',
      title: 'New Electric Buses Introduced in Kigali',
      content: 'The city of Kigali has introduced new electric buses to promote sustainable transportation and reduce carbon emissions.',
      category: category || 'transport',
      language,
      source: 'news-api',
      publishedAt: new Date().toISOString()
    }
  ]
  
  return articles.slice(0, limit)
}

async function storeExternalContent(content, type, language) {
  // Store external content in database for future use
  try {
    for (const item of content) {
      await query(
        `INSERT INTO entertainment_content 
         (content_type, title, content, language, category, source, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT DO NOTHING`,
        [
          type,
          item.title || '',
          item.content,
          language,
          item.category || 'general',
          item.source || 'external',
          JSON.stringify(item.metadata || {})
        ]
      )
    }
  } catch (error) {
    logger.warn('Failed to store external content:', error)
  }
}

function generateQuizId() {
  return `quiz_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
}

function getQuizPoints(difficulty) {
  const points = {
    easy: 10,
    medium: 20,
    hard: 30
  }
  return points[difficulty] || 10
}

export default router