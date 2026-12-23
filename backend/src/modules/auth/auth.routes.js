const ctrl = require('./auth.controller')

async function authRoutes(fastify) {
  // ── Huésped ──────────────────────────────────────────────
  // POST /api/v1/auth/guest/register
  fastify.post('/guest/register', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, ctrl.handleRegisterGuest)

  // POST /api/v1/auth/guest/verify-otp
  fastify.post('/guest/verify-otp', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, ctrl.handleVerifyOtp)

  // POST /api/v1/auth/guest/request-otp
  fastify.post('/guest/request-otp', {
    config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
  }, ctrl.handleRequestOtp)

  // POST /api/v1/auth/guest/login
  fastify.post('/guest/login', {
    config: { rateLimit: { max: 15, timeWindow: '15 minutes' } },
  }, ctrl.handleLoginGuest)

  // GET /api/v1/auth/guest/me  (requiere JWT)
  fastify.get('/guest/me', {
    preHandler: [fastify.authenticate, fastify.authorizeGuest],
  }, ctrl.handleGuestProfile)

  // PUT /api/v1/auth/guest/payment-profile  (requiere JWT)
  fastify.put('/guest/payment-profile', {
    preHandler: [fastify.authenticate, fastify.authorizeGuest],
  }, ctrl.handleUpdatePaymentProfile)

  // GET /api/v1/auth/banks  (pública: catálogo de bancos de Venezuela)
  fastify.get('/banks', ctrl.handleListBanks)

  // ── Tokens ───────────────────────────────────────────────
  // POST /api/v1/auth/refresh
  fastify.post('/refresh', ctrl.handleRefreshToken)

  // POST /api/v1/auth/logout
  fastify.post('/logout', ctrl.handleLogout)

  // ── Propietario ──────────────────────────────────────────
  // POST /api/v1/auth/owner/register
  fastify.post('/owner/register', {
    config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
  }, ctrl.handleRegisterOwner)

  // POST /api/v1/auth/owner/login
  fastify.post('/owner/login', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, ctrl.handleLoginOwner)

  // GET /api/v1/auth/owner/me  (requiere JWT)
  fastify.get('/owner/me', {
    preHandler: [fastify.authenticate, fastify.authorizeOwner],
  }, ctrl.handleOwnerProfile)

  // ── Personal Operativo / Limpieza (sin acceso financiero) ──
  // POST /api/v1/auth/cleaning/login
  fastify.post('/cleaning/login', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, ctrl.handleLoginCleaning)

  // ── Recepcionista / Asistencia al Huésped ──
  // POST /api/v1/auth/receptionist/login
  fastify.post('/receptionist/login', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, ctrl.handleLoginReceptionist)

  // ── Recuperación de Contraseña por Correo (Resend) ─────────
  // POST /api/v1/auth/forgot-password
  fastify.post('/forgot-password', {
    config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
  }, ctrl.handleForgotPassword)

  // POST /api/v1/auth/reset-password
  fastify.post('/reset-password', {
    config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
  }, ctrl.handleResetPassword)
}

module.exports = authRoutes
