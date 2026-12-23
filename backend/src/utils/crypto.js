const crypto = require('crypto')
const env = require('../config/env')

/**
 * Crea un hash SHA-256 de un valor usando la clave secreta de la app.
 * Se usa para guardar teléfonos, códigos OTP y refresh tokens de forma segura.
 */
function hashValue(value) {
  return crypto
    .createHmac('sha256', env.JWT_SECRET)
    .update(String(value))
    .digest('hex')
}

/**
 * Genera un código OTP numérico de N dígitos.
 */
function generateOtp(length = 6) {
  const max = Math.pow(10, length)
  const code = crypto.randomInt(0, max)
  return String(code).padStart(length, '0')
}

/**
 * Genera un token QR seguro (UUID v4 + timestamp + firma HMAC).
 * Retorna: { rawToken, tokenHash }
 * - rawToken: se envía a la app del huésped (nunca se guarda en BD)
 * - tokenHash: se guarda en BD para validación posterior
 */
function generateQrToken(reservationId) {
  const random = crypto.randomBytes(32).toString('hex')
  const timestamp = Date.now()
  const payload = `${reservationId}:${random}:${timestamp}`

  const signature = crypto
    .createHmac('sha256', env.QR_SECRET_KEY)
    .update(payload)
    .digest('hex')

  const rawToken = `${payload}:${signature}`
  const tokenHash = crypto
    .createHash('sha256')
    .update(rawToken)
    .digest('hex')

  return { rawToken, tokenHash }
}

const HEX64_RE = /^[0-9a-f]{64}$/i
const HEX32_RE = /^[0-9a-f]{32}$/i

/**
 * Valida la firma del token QR (autenticidad del token).
 * No verifica vigencia — eso lo hace la BD.
 */
function validateQrTokenSignature(rawToken) {
  if (typeof rawToken !== 'string') return false
  const parts = rawToken.split(':')
  if (parts.length !== 4) return false

  const [reservationId, random, timestamp, signature] = parts
  if (!HEX64_RE.test(signature)) return false
  const payload = `${reservationId}:${random}:${timestamp}`

  const expectedSignature = crypto
    .createHmac('sha256', env.QR_SECRET_KEY)
    .update(payload)
    .digest('hex')

  const received = Buffer.from(signature, 'hex')
  const expected = Buffer.from(expectedSignature, 'hex')

  if (received.length !== expected.length) return false

  return crypto.timingSafeEqual(received, expected)
}

/**
 * Obtiene el hash de un token QR raw (para buscar en BD).
 */
function hashQrToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex')
}

/**
 * Genera un token HMAC determinista exclusivo por hotel para autenticar
 * el puente Android lector de notificaciones BDV sin exponer el secreto global.
 */
function generateHotelBridgeToken(hotelId) {
  return crypto
    .createHmac('sha256', env.PAGO_MOVIL_WEBHOOK_SECRET)
    .update(`bdv-bridge:${String(hotelId)}`)
    .digest('hex')
}

/**
 * Valida en tiempo constante el token de puente Android para un hotel específico.
 */
function validateHotelBridgeToken(hotelId, receivedToken) {
  if (!hotelId || typeof receivedToken !== 'string' || !HEX64_RE.test(receivedToken)) return false
  const expectedHex = generateHotelBridgeToken(hotelId)
  const received = Buffer.from(receivedToken, 'hex')
  const expected = Buffer.from(expectedHex, 'hex')
  if (received.length !== expected.length) return false
  return crypto.timingSafeEqual(received, expected)
}

/**
 * Genera un token HMAC determinista por hotel para controladoras físicas IoT
 * (ESP32 / Relés IP de barreras FAAC y cerraduras QR).
 */
function generateHotelIotToken(hotelId) {
  return crypto
    .createHmac('sha256', env.QR_SECRET_KEY)
    .update(`iot-faac:${String(hotelId)}`)
    .digest('hex')
}

/**
 * Valida en tiempo constante el token exclusivo de hardware IoT (separación de dominio: no acepta bridgeToken BDV).
 */
function validateHotelIotToken(hotelId, receivedToken) {
  if (!hotelId || typeof receivedToken !== 'string' || !HEX64_RE.test(receivedToken)) return false
  const expectedHex = generateHotelIotToken(hotelId)
  const received = Buffer.from(receivedToken, 'hex')
  const expected = Buffer.from(expectedHex, 'hex')
  if (received.length !== expected.length) return false
  return crypto.timingSafeEqual(received, expected)
}

/**
 * Genera un token HMAC determinista por hotel para feeds iCal (Booking / Airbnb / Google Calendar)
 * evitando que terceros puedan consultar la ocupación real sin autorización.
 */
function generateHotelIcalToken(hotelId) {
  return crypto
    .createHmac('sha256', env.QR_SECRET_KEY)
    .update(`ical-feed:${String(hotelId)}`)
    .digest('hex')
    .slice(0, 32)
}

/**
 * Valida en tiempo constante el token de suscripción iCal de un hotel.
 */
function validateHotelIcalToken(hotelId, receivedToken) {
  if (!hotelId || typeof receivedToken !== 'string' || !HEX32_RE.test(receivedToken.trim())) return false
  const expected = Buffer.from(generateHotelIcalToken(hotelId), 'utf8')
  const received = Buffer.from(receivedToken.trim(), 'utf8')
  if (received.length !== expected.length) return false
  return crypto.timingSafeEqual(received, expected)
}

/**
 * Comparación en tiempo constante para secretos Bearer / headers.
 */
function safeCompareStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

module.exports = {
  hashValue,
  generateOtp,
  generateQrToken,
  validateQrTokenSignature,
  hashQrToken,
  generateHotelBridgeToken,
  validateHotelBridgeToken,
  generateHotelIotToken,
  validateHotelIotToken,
  generateHotelIcalToken,
  validateHotelIcalToken,
  safeCompareStrings,
}
