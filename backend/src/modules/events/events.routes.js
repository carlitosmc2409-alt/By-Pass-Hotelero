const { prisma } = require('../../config/database')
const env = require('../../config/env')
const { validateHotelBridgeToken } = require('../../utils/crypto')
const { subscribeRealtime } = require('../../utils/eventBus')

const CLEANING_ALLOWED_TYPES = new Set([
  'ROOM_STATUS_CHANGED',
  'ROOM_SERVICE_ORDER',
  'ROOM_SERVICE_DELIVERED',
])

const IOT_BRIDGE_ALLOWED_TYPES = new Set([
  'FAAC_BARRIER_PULSE',
  'DOOR_UNLOCK_PULSE',
])

async function eventsRoutes(fastify) {
  // GET /api/v1/events/stream
  // Soporta:
  //  1) JWT vía header Authorization o query ?token=<jwt> (OWNER, CLEANING, GUEST)
  //  2) Controlador físico FAAC / Quiosco IoT vía ?hotelId=<uuid>&bridgeToken=<hmac>
  //  3) Quiosco local de demostración vía ?hotelId=<uuid>&scope=kiosk (solo pulsos físicos sin PII ni finanzas)
  fastify.get('/stream', async (request, reply) => {
    let principal = null
    const query = request.query || {}

    const authHeader = request.headers.authorization
    const rawJwt = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : typeof query.token === 'string'
        ? query.token.trim()
        : null

    if (rawJwt) {
      try {
        principal = fastify.jwt.verify(rawJwt)
      } catch (_) {
        return reply.status(401).send({ message: 'Token de stream inválido o expirado' })
      }
    } else if (query.hotelId && query.bridgeToken) {
      const valid = validateHotelBridgeToken(String(query.hotelId), String(query.bridgeToken))
      if (!valid) {
        return reply.status(401).send({ message: 'Credencial de puente IoT/FAAC inválida' })
      }
      principal = { role: 'IOT_BRIDGE', hotelId: String(query.hotelId) }
    } else if (query.hotelId && query.scope === 'kiosk' && env.isDev()) {
      principal = { role: 'IOT_BRIDGE', hotelId: String(query.hotelId) }
    } else {
      return reply.status(401).send({ message: 'Autenticación requerida para el stream en vivo' })
    }

    let ownerHotelIds = new Set()
    if (principal.role === 'OWNER') {
      const hotels = await prisma.hotel.findMany({
        where: { ownerId: principal.id },
        select: { id: true },
      })
      ownerHotelIds = new Set(hotels.map(h => h.id))
    }

    const origin = request.headers.origin
    const allowedOrigins = env.CORS_ORIGINS.length > 0
      ? env.CORS_ORIGINS
      : [
          env.PUBLIC_APP_URL,
          'http://localhost:8081',
          'http://localhost:8082',
          'http://localhost:8083',
          'http://127.0.0.1:8081',
          'http://127.0.0.1:8082',
          'http://127.0.0.1:8083',
        ]
    const sseHeaders = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    }
    if (origin && (!env.isProd() || allowedOrigins.includes(origin))) {
      sseHeaders['Access-Control-Allow-Origin'] = origin
      sseHeaders['Vary'] = 'Origin'
    }
    reply.raw.writeHead(200, sseHeaders)

    const sendEvent = (eventName, data) => {
      try {
        reply.raw.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
      } catch (_) {}
    }

    sendEvent('connected', {
      role: principal.role,
      timestamp: new Date().toISOString(),
    })

    if (query.once === '1') {
      reply.raw.end()
      return reply
    }

    const unsubscribe = subscribeRealtime(evt => {
      if (principal.role === 'OWNER') {
        if (evt.hotelId && ownerHotelIds.has(evt.hotelId)) {
          sendEvent('message', {
            type: evt.type,
            hotelId: evt.hotelId,
            reservationId: evt.reservationId,
            payload: evt.payload,
            timestamp: evt.timestamp,
          })
        }
        return
      }

      if (principal.role === 'RECEPTIONIST') {
        if (evt.hotelId === principal.hotelId) {
          sendEvent('message', {
            type: evt.type,
            hotelId: evt.hotelId,
            reservationId: evt.reservationId,
            payload: evt.payload,
            timestamp: evt.timestamp,
          })
        }
        return
      }

      if (principal.role === 'CLEANING') {
        if (
          evt.hotelId === principal.hotelId &&
          CLEANING_ALLOWED_TYPES.has(evt.type) &&
          evt.cleaningSafePayload
        ) {
          sendEvent('message', {
            type: evt.type,
            hotelId: evt.hotelId,
            payload: evt.cleaningSafePayload,
            timestamp: evt.timestamp,
          })
        }
        return
      }

      if (principal.role === 'GUEST') {
        if (evt.guestId && evt.guestId === principal.id) {
          sendEvent('message', {
            type: evt.type,
            hotelId: evt.hotelId,
            reservationId: evt.reservationId,
            payload: evt.payload,
            timestamp: evt.timestamp,
          })
        }
        return
      }

      if (principal.role === 'IOT_BRIDGE') {
        if (
          evt.hotelId === principal.hotelId &&
          IOT_BRIDGE_ALLOWED_TYPES.has(evt.type) &&
          evt.cleaningSafePayload
        ) {
          sendEvent('message', {
            type: evt.type,
            hotelId: evt.hotelId,
            payload: evt.cleaningSafePayload,
            timestamp: evt.timestamp,
          })
        }
      }
    })

    const heartbeat = setInterval(() => {
      try {
        reply.raw.write(': ping\n\n')
      } catch (_) {}
    }, 20000)

    request.raw.on('close', () => {
      clearInterval(heartbeat)
      unsubscribe()
    })

    return reply
  })
}

module.exports = eventsRoutes
