import express from 'express'
import bcrypt from 'bcryptjs'
import { body, validationResult } from 'express-validator'
import { v4 as uuidv4 } from 'uuid'

import { query, transaction } from '../database/connection.js'
import { cache, cacheKeys } from '../cache/redis.js'
import { generateToken, generateRefreshToken, verifyRefreshToken } from '../middleware/auth.js'
import { AppError, asyncHandler } from '../middleware/errorHandler.js'
import logger from '../utils/logger.js'

const router = express.Router()

/**
 * @swagger
 * components:
 *   schemas:
 *     User:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         email:
 *           type: string
 *           format: email
 *         firstName:
 *           type: string
 *         lastName:
 *           type: string
 *         preferredLanguage:
 *           type: string
 *           enum: [en, rw, fr]
 *         isActive:
 *           type: boolean
 *         isVerified:
 *           type: boolean
 *         createdAt:
 *           type: string
 *           format: date-time
 *     AuthResponse:
 *       type: object
 *       properties:
 *         success:
 *           type: boolean
 *         message:
 *           type: string
 *         data:
 *           type: object
 *           properties:
 *             user:
 *               $ref: '#/components/schemas/User'
 *             token:
 *               type: string
 *             refreshToken:
 *               type: string
 */

// Validation middleware
const registerValidation = [
  body('email')
    .isEmail()
    .normalizeEmail()
    .withMessage('Valid email is required'),
  body('password')
    .isLength({ min: 8 })
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
    .withMessage('Password must be at least 8 characters with uppercase, lowercase, and number'),
  body('firstName')
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage('First name must be 2-50 characters'),
  body('lastName')
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage('Last name must be 2-50 characters'),
  body('phone')
    .optional()
    .isMobilePhone()
    .withMessage('Valid phone number required'),
  body('preferredLanguage')
    .optional()
    .isIn(['en', 'rw', 'fr'])
    .withMessage('Language must be en, rw, or fr')
]

const loginValidation = [
  body('email')
    .isEmail()
    .normalizeEmail()
    .withMessage('Valid email is required'),
  body('password')
    .notEmpty()
    .withMessage('Password is required')
]

/**
 * @swagger
 * /api/auth/register:
 *   post:
 *     summary: Register a new user
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - password
 *               - firstName
 *               - lastName
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *               password:
 *                 type: string
 *                 minLength: 8
 *               firstName:
 *                 type: string
 *               lastName:
 *                 type: string
 *               phone:
 *                 type: string
 *               preferredLanguage:
 *                 type: string
 *                 enum: [en, rw, fr]
 *                 default: en
 *     responses:
 *       201:
 *         description: User registered successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AuthResponse'
 *       400:
 *         description: Validation error
 *       409:
 *         description: User already exists
 */
router.post('/register', registerValidation, asyncHandler(async (req, res) => {
  // Check validation errors
  const errors = validationResult(req)
  if (!errors.isEmpty()) {
    throw new AppError('Validation failed', 400, 'VALIDATION_ERROR', errors.array())
  }

  const { email, password, firstName, lastName, phone, preferredLanguage = 'en' } = req.body

  await transaction(async (client) => {
    // Check if user already exists
    const existingUser = await client.query(
      'SELECT id FROM users WHERE email = $1',
      [email]
    )

    if (existingUser.rows.length > 0) {
      throw new AppError('User already exists with this email', 409, 'USER_EXISTS')
    }

    // Hash password
    const saltRounds = 12
    const passwordHash = await bcrypt.hash(password, saltRounds)

    // Create user
    const userId = uuidv4()
    const userResult = await client.query(
      `INSERT INTO users (id, email, password_hash, first_name, last_name, phone, preferred_language)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, email, first_name, last_name, phone, preferred_language, is_active, is_verified, created_at`,
      [userId, email, passwordHash, firstName, lastName, phone, preferredLanguage]
    )

    const user = userResult.rows[0]

    // Create user preferences
    await client.query(
      `INSERT INTO user_preferences (user_id, language, notification_enabled)
       VALUES ($1, $2, $3)`,
      [userId, preferredLanguage, true]
    )

    // Generate tokens
    const token = generateToken(user)
    const refreshToken = generateRefreshToken(user)

    // Cache user data
    // const cacheKey = cacheKeys.user(userId)
    // await cache.set(cacheKey, {
    //   id: user.id,
    //   email: user.email,
    //   first_name: user.first_name,
    //   last_name: user.last_name,
    //   preferred_language: user.preferred_language,
    //   is_active: user.is_active,
    //   is_verified: user.is_verified
    // }, 900) // 15 minutes

    logger.info(`New user registered: ${email}`)

    res.status(201).json({
      success: true,
      message: 'User registered successfully',
      data: {
        user: {
          id: user.id,
          email: user.email,
          firstName: user.first_name,
          lastName: user.last_name,
          phone: user.phone,
          preferredLanguage: user.preferred_language,
          isActive: user.is_active,
          isVerified: user.is_verified,
          createdAt: user.created_at
        },
        token,
        refreshToken
      }
    })
  })
}))

/**
 * @swagger
 * /api/auth/login:
 *   post:
 *     summary: Login user
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - password
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *               password:
 *                 type: string
 *     responses:
 *       200:
 *         description: Login successful
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AuthResponse'
 *       400:
 *         description: Validation error
 *       401:
 *         description: Invalid credentials
 */
router.post('/login', loginValidation, asyncHandler(async (req, res) => {
  // Check validation errors
  const errors = validationResult(req)
  if (!errors.isEmpty()) {
    throw new AppError('Validation failed', 400, 'VALIDATION_ERROR', errors.array())
  }

  const { email, password } = req.body

  // Find user
  const result = await query(
    `SELECT id, email, password_hash, first_name, last_name, phone, preferred_language, 
            is_active, is_verified, created_at
     FROM users 
     WHERE email = $1`,
    [email]
  )

  if (result.rows.length === 0) {
    throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS')
  }

  const user = result.rows[0]

  // Check if user is active
  if (!user.is_active) {
    throw new AppError('Account is deactivated', 401, 'ACCOUNT_DEACTIVATED')
  }

  // Verify password
  const isPasswordValid = await bcrypt.compare(password, user.password_hash)
  if (!isPasswordValid) {
    throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS')
  }

  // Update last login
  await query(
    'UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = $1',
    [user.id]
  )

  // Generate tokens
  const token = generateToken(user)
  const refreshToken = generateRefreshToken(user)

  // Cache user data
  // const cacheKey = cacheKeys.user(user.id)
  // await cache.set(cacheKey, {
  //   id: user.id,
  //   email: user.email,
  //   first_name: user.first_name,
  //   last_name: user.last_name,
  //   preferred_language: user.preferred_language,
  //   is_active: user.is_active,
  //   is_verified: user.is_verified
  // }, 900) // 15 minutes

  logger.info(`User logged in: ${email}`)

  res.json({
    success: true,
    message: 'Login successful',
    data: {
      user: {
        id: user.id,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
        phone: user.phone,
        preferredLanguage: user.preferred_language,
        isActive: user.is_active,
        isVerified: user.is_verified,
        createdAt: user.created_at
      },
      token,
      refreshToken
    }
  })
}))

/**
 * @swagger
 * /api/auth/refresh:
 *   post:
 *     summary: Refresh access token
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - refreshToken
 *             properties:
 *               refreshToken:
 *                 type: string
 *     responses:
 *       200:
 *         description: Token refreshed successfully
 *       401:
 *         description: Invalid refresh token
 */
router.post('/refresh', asyncHandler(async (req, res) => {
  const { refreshToken } = req.body

  if (!refreshToken) {
    throw new AppError('Refresh token is required', 400, 'REFRESH_TOKEN_REQUIRED')
  }

  // Verify refresh token
  const decoded = verifyRefreshToken(refreshToken)

  // Get user from database
  const result = await query(
    'SELECT id, email, first_name, last_name, preferred_language, is_active, is_verified FROM users WHERE id = $1',
    [decoded.userId]
  )

  if (result.rows.length === 0 || !result.rows[0].is_active) {
    throw new AppError('User not found or inactive', 401, 'USER_NOT_FOUND')
  }

  const user = result.rows[0]

  // Generate new tokens
  const newToken = generateToken(user)
  const newRefreshToken = generateRefreshToken(user)

  res.json({
    success: true,
    message: 'Token refreshed successfully',
    data: {
      token: newToken,
      refreshToken: newRefreshToken
    }
  })
}))

/**
 * @swagger
 * /api/auth/logout:
 *   post:
 *     summary: Logout user
 *     tags: [Authentication]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Logout successful
 */
router.post('/logout', asyncHandler(async (req, res) => {
  // In a more sophisticated implementation, you would:
  // 1. Blacklist the token
  // 2. Clear user session from cache
  // 3. Log the logout event

  res.json({
    success: true,
    message: 'Logout successful'
  })
}))

/**
 * @swagger
 * /api/auth/forgot-password:
 *   post:
 *     summary: Request password reset
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *     responses:
 *       200:
 *         description: Password reset email sent
 */
router.post('/forgot-password', [
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required')
], asyncHandler(async (req, res) => {
  const errors = validationResult(req)
  if (!errors.isEmpty()) {
    throw new AppError('Validation failed', 400, 'VALIDATION_ERROR', errors.array())
  }

  const { email } = req.body

  // Check if user exists
  const result = await query(
    'SELECT id, email, first_name FROM users WHERE email = $1 AND is_active = true',
    [email]
  )

  // Always return success to prevent email enumeration
  if (result.rows.length === 0) {
    logger.warn(`Password reset requested for non-existent email: ${email}`)
  } else {
    // In a real implementation, you would:
    // 1. Generate a password reset token
    // 2. Store it in the database with expiration
    // 3. Send an email with the reset link
    logger.info(`Password reset requested for: ${email}`)
  }

  res.json({
    success: true,
    message: 'If an account with that email exists, a password reset link has been sent'
  })
}))

export default router