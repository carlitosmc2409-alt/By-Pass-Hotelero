const { prisma } = require('../../config/database')
const env = require('../../config/env')
const { validateHotelIcalToken, hashValue } = require('../../utils/crypto')

function escapeIcalText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, ' ')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

function safeFilename(value, fallback = 'hotel') {
  const clean = String(value ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
  return clean || fallback
}

function verifyIcalAccess(request, reply, hotelId) {
  const key = request.query?.key ? String(request.query.key) : ''
  if (key) {
    if (!validateHotelIcalToken(hotelId, key)) {
      reply.status(401).send({
        statusCode: 401,
        error: 'Unauthorized',
        message: 'Token de suscripción iCal inválido',
      })
      return false
    }
    return true
  }
  if (env.isProd()) {
    reply.status(401).send({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Se requiere parámetro ?key= válido para acceder al feed iCal en producción',
    })
    return false
  }
  return true
}

function formatIcalDate(date) {
  const d = new Date(date)
  return d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z'
}

/**
 * Genera contenido estándar iCalendar (RFC 5545)
 */
function buildIcsFeed({ hotel, room = null, reservations }) {
  const calName = room
    ? `StayPass - ${escapeIcalText(hotel.name)} (Suite ${escapeIcalText(room.name)})`
    : `StayPass - ${escapeIcalText(hotel.name)} (Todas las suites)`

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//StayPass PMS//Channel Sync iCal 1.0//ES',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${calName}`,
    'X-WR-TIMEZONE:UTC',
  ]

  const nowIcal = formatIcalDate(new Date())

  for (const res of reservations) {
    const roomName = escapeIcalText(res.room?.name || 'Suite')
    const start = formatIcalDate(res.checkIn)
    const end = formatIcalDate(res.checkOut)
    const uid = `${hashValue(`ical:${res.id}`).slice(0, 24)}@staypass.hotel`

    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${nowIcal}`,
      `DTSTART:${start}`,
      `DTEND:${end}`,
      `SUMMARY:Ocupado - Suite ${roomName}`,
      'DESCRIPTION:Reserva bloqueada por StayPass PMS.',
      'STATUS:CONFIRMED',
      'END:VEVENT'
    )
  }

  lines.push('END:VCALENDAR')
  return lines.join('\r\n')
}

// GET /api/v1/integrations/ical/:hotelId.ics
async function handleHotelIcal(request, reply) {
  const { hotelId } = request.params
  if (!verifyIcalAccess(request, reply, hotelId)) return

  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { id: true, name: true, slug: true },
  })

  if (!hotel) {
    return reply.status(404).send({ message: 'Hotel no encontrado' })
  }

  const reservations = await prisma.reservation.findMany({
    where: {
      room: { hotelId },
      status: { in: ['ACTIVE', 'PENDING_PAYMENT', 'PAYMENT_PENDING_REVIEW'] },
      checkOut: { gte: new Date() },
    },
    include: {
      room: { select: { id: true, name: true } },
    },
    orderBy: { checkIn: 'asc' },
  })

  const icsData = buildIcsFeed({ hotel, reservations })

  reply.header('Content-Type', 'text/calendar; charset=utf-8')
  reply.header('Content-Disposition', `inline; filename="${safeFilename(hotel.slug, 'hotel')}-reservations.ics"`)
  return reply.send(icsData)
}

// GET /api/v1/integrations/ical/:hotelId/:roomId.ics
async function handleRoomIcal(request, reply) {
  const { hotelId, roomId } = request.params
  if (!verifyIcalAccess(request, reply, hotelId)) return

  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { id: true, name: true, slug: true },
  })
  if (!hotel) return reply.status(404).send({ message: 'Hotel no encontrado' })

  const room = await prisma.room.findFirst({
    where: { id: roomId, hotelId },
    select: { id: true, name: true },
  })
  if (!room) return reply.status(404).send({ message: 'Habitación no encontrada' })

  const reservations = await prisma.reservation.findMany({
    where: {
      roomId,
      status: { in: ['ACTIVE', 'PENDING_PAYMENT', 'PAYMENT_PENDING_REVIEW'] },
      checkOut: { gte: new Date() },
    },
    include: {
      room: { select: { id: true, name: true } },
    },
    orderBy: { checkIn: 'asc' },
  })

  const icsData = buildIcsFeed({ hotel, room, reservations })

  reply.header('Content-Type', 'text/calendar; charset=utf-8')
  reply.header('Content-Disposition', `inline; filename="room-${safeFilename(room.name, 'suite')}-reservations.ics"`)
  return reply.send(icsData)
}

module.exports = {
  handleHotelIcal,
  handleRoomIcal,
}
