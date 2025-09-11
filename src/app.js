import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import morgan from 'morgan'
import compression from 'compression'
import rateLimit from 'express-rate-limit'
import { createServer } from 'http'
import { Server } from 'socket.io'
import swaggerUi from 'swagger-ui-express'
import swaggerJsdoc from 'swagger-jsdoc'

import config from './config/index.js'
import logger from './utils/logger.js'
import { connectDatabase } from './database/connection.js'
import { connectRedis } from './cache/redis.js'
import errorHandler from './middleware/errorHandler.js'
import authMiddleware from './middleware/auth.js'

// Import routes
import authRoutes from './routes/auth.js'
import transportRoutes from './routes/transport.js'
import entertainmentRoutes from './routes/entertainment.js'
import supportRoutes from './routes/support.js'
import chatRoutes from './routes/chat.js'
import healthRoutes from './routes/health.js'

const app = express()
const server = createServer(app)

// Socket.IO setup for real-time chat
const io = new Server(server, {
  cors: {
    origin: config.frontend.url,
    methods: ['GET', 'POST']
  }
})

// Swagger configuration
const swaggerOptions = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Translinka AI Chatbot API',
      version: '1.0.0',
      description: 'AI-powered chatbot for transport, entertainment, and support services'
    },
    servers: [
      {
        url: `http://localhost:${config.port}`,
        description: 'Development server'
      }
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT'
        }
      }
    }
  },
  apis: ['./src/routes/*.js', './src/models/*.js']
}

const specs = swaggerJsdoc(swaggerOptions)

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'https:'],
      scriptSrc: ["'self'"]
    }
  }
}))

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
  message: 'Too many requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false
})

app.use(limiter)

// CORS configuration
app.use(cors({
  origin: [config.frontend.url, 'http://localhost:3000'],
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization']
}))

// Body parsing middleware
app.use(express.json({ limit: '10mb' }))
app.use(express.urlencoded({ extended: true, limit: '10mb' }))

// Compression middleware
app.use(compression())

// Logging middleware
app.use(morgan('combined', {
  stream: {
    write: (message) => logger.info(message.trim())
  }
}))

// API documentation
app.use('/docs', swaggerUi.serve, swaggerUi.setup(specs))

// Health check (no auth required)
app.use('/health', healthRoutes)

// Public routes
app.use('/api/auth', authRoutes)

// Protected routes
app.use('/api/transport', authMiddleware, transportRoutes)
app.use('/api/entertainment', authMiddleware, entertainmentRoutes)
app.use('/api/support', authMiddleware, supportRoutes)
app.use('/api/chat', authMiddleware, chatRoutes)

// Socket.IO connection handling
io.use((socket, next) => {
  // Add socket authentication if needed
  next()
})

io.on('connection', (socket) => {
  logger.info(`Client connected: ${socket.id}`)
  
  socket.on('join_chat', (data) => {
    socket.join(data.userId)
    logger.info(`User ${data.userId} joined chat`)
  })
  
  socket.on('send_message', async (data) => {
    try {
      // Process message through ML service
      // This would typically integrate with the chat service
      socket.to(data.userId).emit('receive_message', {
        message: data.message,
        timestamp: new Date(),
        type: 'user'
      })
    } catch (error) {
      logger.error('Socket message error:', error)
      socket.emit('error', { message: 'Failed to process message' })
    }
  })
  
  socket.on('disconnect', () => {
    logger.info(`Client disconnected: ${socket.id}`)
  })
})

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    message: 'Route not found',
    path: req.originalUrl
  })
})

// Global error handler
app.use(errorHandler)

// Graceful shutdown
process.on('SIGTERM', () => {
  logger.info('SIGTERM received, shutting down gracefully')
  server.close(() => {
    logger.info('Process terminated')
    process.exit(0)
  })
})

process.on('SIGINT', () => {
  logger.info('SIGINT received, shutting down gracefully')
  server.close(() => {
    logger.info('Process terminated')
    process.exit(0)
  })
})

// Start server
async function startServer() {
  try {
    // Connect to database
    await connectDatabase()
    logger.info('Database connected successfully')
    
    // Connect to Redis
    await connectRedis()
    logger.info('Redis connected successfully')
    
    // Start server
    server.listen(config.port, () => {
      logger.info(`Translinka API Server running on port ${config.port}`)
      logger.info(`API Documentation: http://localhost:${config.port}/docs`)
      logger.info(`Health Check: http://localhost:${config.port}/health`)
      logger.info(`Environment: ${config.env}`)
    })
  } catch (error) {
    logger.error('Failed to start server:', error)
    process.exit(1)
  }
}

// Start the server
startServer()

export { app, io }