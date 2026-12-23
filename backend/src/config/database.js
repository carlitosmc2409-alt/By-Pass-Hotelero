const { PrismaClient } = require('@prisma/client')
const env = require('./env')

function createPrismaClient() {
  const log = process.env.PRISMA_LOG_QUERIES === 'true'
    ? ['query', 'info', 'warn', 'error']
    : env.isDev()
      ? ['warn', 'error']
      : ['error']

  return new PrismaClient({ log })
}

const prisma = globalThis.__staypassPrisma || createPrismaClient()
globalThis.__staypassPrisma = prisma

// Verificar conexión al iniciar
async function connectDB() {
  try {
    await prisma.$connect()
    console.log('✅ Base de datos conectada')
  } catch (error) {
    console.error('❌ Error conectando a la base de datos:', error.message)
    process.exit(1)
  }
}

async function disconnectDB() {
  await prisma.$disconnect()
  console.log('🔌 Base de datos desconectada')
}

module.exports = { prisma, connectDB, disconnectDB }
