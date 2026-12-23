const ctrl = require('./saas.controller')

async function saasRoutes(fastify) {
  // Catálogo comercial de planes y simulador ROI (público para app, landing y ventas B2B)
  fastify.get('/plans', ctrl.handleGetPlans)
  fastify.get('/roi-calculator', ctrl.handleRoiCalculator)

  // Analítica comercial y operativa de los últimos 30 días para el propietario
  fastify.get('/hotels/:hotelId/analytics', {
    preHandler: [fastify.authenticate, fastify.authorizeOwner],
  }, ctrl.handleHotelAnalytics)
}

module.exports = saasRoutes
