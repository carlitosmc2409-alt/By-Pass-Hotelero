const ctrl = require('./saas.controller')

async function saasRoutes(fastify) {
  // Catálogo comercial de planes y simulador ROI (público para app, landing y ventas B2B)
  fastify.get('/plans', ctrl.handleGetPlans)
  fastify.get('/roi-calculator', ctrl.handleRoiCalculator)

  // Analítica comercial y operativa de los últimos 30 días para el propietario
  fastify.get('/hotels/:hotelId/analytics', {
    preHandler: [fastify.authenticate, fastify.authorizeOwner],
  }, ctrl.handleHotelAnalytics)

  // Exportación contable / SENIAT en CSV UTF-8 BOM (UTC-4, sin PII de huéspedes)
  fastify.get('/hotels/:hotelId/export.csv', {
    preHandler: [fastify.authenticate, fastify.authorizeOwner],
  }, ctrl.handleHotelExportCsv)

  // Estado actual de suscripción SaaS del hotel (con fallback a trial starter)
  fastify.get('/hotels/:hotelId/subscription', {
    preHandler: [fastify.authenticate, fastify.authorizeOwner],
  }, ctrl.handleHotelSubscription)
}

module.exports = saasRoutes
