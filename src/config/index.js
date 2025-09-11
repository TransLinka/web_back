import dotenv from 'dotenv'

dotenv.config()

const config = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT) || 8000,
  
  // Database configuration
  database: {
    url: process.env.DATABASE_URL || 'postgresql://postgres:%23nelprox92@localhost:5432/translinka_db',
    pool: {
      min: 2,
      max: 10,
      acquire: 30000,
      idle: 10000
    }
  },
  
  // Redis configuration
  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
    retryDelayOnFailover: 100,
    maxRetriesPerRequest: 3
  },
  
  // JWT configuration
  jwt: {
    secret: process.env.JWT_SECRET || 'your-super-secret-jwt-key',
    expiresIn: process.env.JWT_EXPIRES_IN || '15d',
    refreshExpiresIn: '20d'
  },
  
  // External APIs
  apis: {
    openai: {
      apiKey: process.env.OPENAI_API_KEY,
      model: 'gpt-3.5-turbo',
      maxTokens: 1000
    },
    transport: {
      baseUrl: process.env.TRANSPORT_API_BASE_URL || 'https://api.transport.rw',
      apiKey: process.env.TRANSPORT_API_KEY
    },
    entertainment: {
      baseUrl: process.env.ENTERTAINMENT_API_BASE_URL || 'https://api.entertainment.com',
      newsApiKey: process.env.NEWS_API_KEY,
      weatherApiKey: process.env.WEATHER_API_KEY
    },
    googleTranslate: {
      apiKey: process.env.GOOGLE_TRANSLATE_API_KEY
    }
  },
  
  // ML Service configuration
  ml: {
    serviceUrl: process.env.ML_SERVICE_URL || 'http://localhost:5000',
    timeout: 30000
  },
  
  // Frontend configuration
  frontend: {
    url: process.env.FRONTEND_URL || 'http://localhost:3000'
  },
  
  // Logging configuration
  logging: {
    level: process.env.LOG_LEVEL || 'info',
    file: process.env.LOG_FILE || 'logs/app.log'
  },
  
  // File upload configuration
  upload: {
    maxFileSize: 10 * 1024 * 1024, // 10MB
    allowedTypes: ['image/jpeg', 'image/png', 'image/gif', 'audio/mpeg', 'audio/wav']
  },
  
  // Rate limiting
  rateLimiting: {
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100, // requests per window
    skipSuccessfulRequests: false
  },
  
  // Cache settings
  cache: {
    defaultTTL: 300, // 5 minutes
    transportTTL: 180, // 3 minutes
    entertainmentTTL: 600, // 10 minutes
    supportTTL: 3600 // 1 hour
  },
  
  // Supported languages
  languages: {
    supported: ['en', 'rw', 'fr'],
    default: 'en'
  },
  
  // Business logic constants
  business: {
    maxChatHistory: 50,
    defaultPageSize: 20,
    maxPageSize: 100
  }
}

// Validation
if (!config.jwt.secret || config.jwt.secret === 'your-super-secret-jwt-key') {
  if (config.env === 'production') {
    throw new Error('JWT_SECRET must be set in production environment')
  }
  console.warn('⚠️  Warning: Using default JWT secret. Set JWT_SECRET in production!')
}

export default config