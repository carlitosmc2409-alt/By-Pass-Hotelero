const { prisma } = require('../config/database')

const VALID_ACTOR_TYPES = new Set([
  'OWNER',
  'HOTEL_MEMBER',
  'GUEST',
  'SYSTEM',
  'IOT_DEVICE',
  'BANK_BRIDGE',
  'WEBHOOK',
  'CRON',
])

const ACTOR_TYPE_ALIASES = {
  RECEPTIONIST: 'HOTEL_MEMBER',
  CLEANING: 'HOTEL_MEMBER',
  MANAGER: 'HOTEL_MEMBER',
  STAFF: 'HOTEL_MEMBER',
  BRIDGE: 'BANK_BRIDGE',
  IOT: 'IOT_DEVICE',
  DEVICE: 'IOT_DEVICE',
}

const VALID_ACTIONS = new Set([
  'PAYMENT_CONFIRMED_MANUAL',
  'PAYMENT_CONFIRMED_AUTO',
  'PAYMENT_REJECTED',
  'PAYMENT_REFUNDED',
  'BANK_EVENT_RECEIVED',
  'RESERVATION_CANCELLED',
  'RESERVATION_EXPIRED',
  'RESERVATION_CHECKOUT',
  'FAAC_PULSE_OWNER',
  'FAAC_PULSE_GUEST',
  'FAAC_RELAY_CONFIG_UPDATED',
  'STAFF_CREATED',
  'STAFF_UPDATED',
  'STAFF_DEACTIVATED',
  'HOTEL_UPDATED',
  'HOTEL_DELETED',
  'ROOM_CREATED',
  'ROOM_UPDATED',
  'ROOM_DELETED',
  'ROOM_STATUS_CHANGED',
  'SUBSCRIPTION_CHANGED',
  'AUTH_LOGIN',
  'AUTH_LOGOUT',
  'AUTH_REFRESH_REUSE_DETECTED',
  'AUTH_PASSWORD_RESET',
  'OTP_VERIFIED',
  'OTP_LOCKED',
  'REVIEW_CREATED',
  'OTHER',
])

const ACTION_ALIASES = {
  PAYMENT_MANUAL_CONFIRM: 'PAYMENT_CONFIRMED_MANUAL',
  PAYMENT_AUTO_CONFIRM: 'PAYMENT_CONFIRMED_AUTO',
  PAYMENT_REJECT: 'PAYMENT_REJECTED',
  PAYMENT_REFUND: 'PAYMENT_REFUNDED',
}

const SENSITIVE_KEY_PATTERN = /(password|pin|credential|token|secret|otp|rawtext|payerphone|payercedula|phone|cedula|fullname|guestname|email|qrcode|^qr$|^code$)/i

function truncateString(value, maxLen) {
  if (value === null || value === undefined) return null
  const str = String(value)
  return str.length > maxLen ? str.slice(0, maxLen) : str
}

function normalizeActorType(actorType, actorRole) {
  const candidates = [actorType, actorRole]
  for (const raw of candidates) {
    if (!raw) continue
    const upper = String(raw).trim().toUpperCase()
    if (VALID_ACTOR_TYPES.has(upper)) return upper
    if (ACTOR_TYPE_ALIASES[upper]) return ACTOR_TYPE_ALIASES[upper]
  }
  return 'SYSTEM'
}

function normalizeAction(action) {
  const upper = String(action || '').trim().toUpperCase()
  if (VALID_ACTIONS.has(upper)) {
    return { action: upper, requestedAction: null }
  }
  if (ACTION_ALIASES[upper]) {
    return { action: ACTION_ALIASES[upper], requestedAction: upper }
  }
  return { action: 'OTHER', requestedAction: upper || null }
}

/**
 * Elimina recursivamente campos sensibles o PII antes de guardar JSON en audit_logs.metadata.
 */
function sanitizeAuditValue(value, depth = 0) {
  if (value === null || value === undefined) return value
  if (depth > 4) return '[TRUNCATED]'
  if (typeof value === 'string') return truncateString(value, 500)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeAuditValue(item, depth + 1))
  }
  if (typeof value === 'object') {
    const clean = {}
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) continue
      clean[key] = sanitizeAuditValue(val, depth + 1)
    }
    return clean
  }
  return truncateString(value, 200)
}

/**
 * Registra un evento en la tabla audit_logs de forma segura (fail-open):
 * nunca lanza excepciones ni interrumpe flujos financieros o de acceso si
 * la base de datos no está disponible o la tabla aún no ha sido migrada.
 */
async function writeAuditLog({
  hotelId = null,
  actorType = null,
  actorId = null,
  actorRole = null,
  action,
  entityType = 'Unknown',
  entityId = null,
  reason = null,
  beforeJson = null,
  afterJson = null,
  ipAddress = null,
  userAgent = null,
}) {
  try {
    if (!prisma || !prisma.auditLog || typeof prisma.auditLog.create !== 'function') {
      console.warn('[audit] Prisma auditLog model unavailable; skipping audit write')
      return null
    }

    const normalizedActorType = normalizeActorType(actorType, actorRole)
    const { action: normalizedAction, requestedAction } = normalizeAction(action)

    const metadata = {}
    if (actorRole) metadata.actorRole = truncateString(actorRole, 60)
    if (requestedAction) metadata.requestedAction = truncateString(requestedAction, 80)
    if (reason !== null && reason !== undefined && String(reason).trim() !== '') {
      metadata.reason = truncateString(reason, 500)
    }
    if (beforeJson !== null && beforeJson !== undefined) {
      metadata.before = sanitizeAuditValue(beforeJson)
    }
    if (afterJson !== null && afterJson !== undefined) {
      metadata.after = sanitizeAuditValue(afterJson)
    }

    return await prisma.auditLog.create({
      data: {
        hotelId: hotelId ? String(hotelId) : null,
        actorType: normalizedActorType,
        actorId: truncateString(actorId, 128),
        action: normalizedAction,
        entityType: truncateString(entityType, 80) || 'Unknown',
        entityId: truncateString(entityId, 128),
        ipAddress: truncateString(ipAddress, 64),
        userAgent: truncateString(userAgent, 300),
        metadata,
      },
    })
  } catch (err) {
    console.warn(`[audit] Failed to write audit log (${action}):`, err?.code || err?.message || 'unknown error')
    return null
  }
}

module.exports = {
  writeAuditLog,
  sanitizeAuditValue,
}
