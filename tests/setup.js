import { jest } from '@jest/globals'

// Mock environment variables
process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = 'test-secret-key'
process.env.DATABASE_URL = 'postgresql://test_user:test_pass@localhost:5432/test_db'
process.env.REDIS_URL = 'redis://localhost:6379/1'

// Mock external services
jest.mock('../src/cache/redis.js', () => ({
  connectRedis: jest.fn().mockResolvedValue(true),
  getRedis: jest.fn().mockReturnValue({
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(true),
    del: jest.fn().mockResolvedValue(true)
  }),
  cache: {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(true),
    del: jest.fn().mockResolvedValue(true)
  }
}))

jest.mock('../src/database/connection.js', () => ({
  connectDatabase: jest.fn().mockResolvedValue(true),
  query: jest.fn(),
  transaction: jest.fn()
}))

// Global test utilities
global.mockRequest = (overrides = {}) => ({
  headers: {},
  body: {},
  params: {},
  query: {},
  user: { id: 'test-user-id', email: 'test@example.com' },
  ...overrides
})

global.mockResponse = () => {
  const res = {}
  res.status = jest.fn().mockReturnValue(res)
  res.json = jest.fn().mockReturnValue(res)
  res.send = jest.fn().mockReturnValue(res)
  res.end = jest.fn().mockReturnValue(res)
  return res
}

// Cleanup after each test
afterEach(() => {
  jest.clearAllMocks()
})