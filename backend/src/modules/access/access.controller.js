const {
  validateQrToken,
  generateReservationQr,
  invalidateQrToken,
  triggerFaacBarrierPulse,
  pingFaacRelayWebhook,
} = require('../../utils/qr')
const { validateHotelIotToken } = require('../../utils/crypto')
const env = require('../../config/env')
const { recordDeviceHeartbeat, listHotelDevices } = require('../../utils/iotRegistry')
const { normalizeHotelSettings } = require('../../utils/hotelSettings')
const { emitRealtimeEvent } = require('../../utils/eventBus')
const { prisma } = require('../../config/database')
const dayjs = require('dayjs')
const { z } = require('zod')

const validateSchema = z.object({
  token: z.string().min(10).max(256),
  deviceId: z.string().max(80).optional(),
  hotelId: z.string().uuid().optional(),
})

const checkoutSchema = z.object({
  reservationId: z.string().uuid(),
})

const guestFaacOpenSchema = z.object({
  reservationId: z.string().uuid(),
  direction: z.enum(['ENTRY', 'EXIT']).default('ENTRY'),
})

const ownerFaacPulseSchema = z.object({
  hotelId: z.string().uuid(),
  direction: z.enum(['ENTRY', 'EXIT']).default('ENTRY'),
  reason: z.string().max(120).optional(),
})

// POST /api/v1/access/validate
// Llamado por el tótem óptico de la barrera FAAC o la cerradura IoT al escanear el QR
async function handleValidateQr(request, reply) {
  const { token, deviceId, hotelId } = validateSchema.parse(request.body)
  const iotToken = request.headers['x-hotel-iot-token']
  const headerHotelId = request.headers['x-hotel-id']
  const claimedHotelId = String(hotelId || headerHotelId || '')

  let authenticatedHotelId = null
  if (claimedHotelId && iotToken) {
    if (!validateHotelIotToken(claimedHotelId, String(iotToken))) {
      return reply.status(401).send({ allowed: false, message: 'Token de controladora IoT inválido' })
    }
    authenticatedHotelId = claimedHotelId
  } else if (!env.isDev()) {
    return reply.status(401).send({
      allowed: false,
      message: 'Se requieren hotelId y header x-hotel-iot-token en producción',
    })
  }

  const result = await validateQrToken(token, deviceId, { authenticatedHotelId })
  const statusCode = result.allowed ? 200 : 403
  return reply.status(statusCode).send(result)
}

// POST /api/v1/access/faac/open
// Apertura remota de barrera vehicular FAAC desde el teléfono del huésped con estadía activa
async function handleGuestOpenFaac(request, reply) {
  const { reservationId, direction } = guestFaacOpenSchema.parse(request.body)

  const reservation = await prisma.reservation.findUnique({
    where: { id: reservationId },
    include: {
      accessToken: true,
      room: { include: { hotel: true } },
    },
  })

  if (!reservation) {
    return reply.status(404).send({ message: 'Reserva no encontrada' })
  }
  if (reservation.guestId !== request.user.id) {
    return reply.status(403).send({ message: 'Acceso denegado a esta reserva' })
  }

  const settings = normalizeHotelSettings(reservation.room.hotel.settings)
  const faacConfig = settings.faac
  if (faacConfig.enabled === false) {
    return reply.status(400).send({ message: 'La apertura remota FAAC está deshabilitada en este hotel' })
  }

  const now = dayjs()
  const exitGraceMinutes = Number(faacConfig.exitGraceMinutes ?? 15)
  const canExitWithGrace =
    direction === 'EXIT' &&
    reservation.status === 'EXPIRED' &&
    now.isBefore(dayjs(reservation.checkOut).add(exitGraceMinutes, 'minute'))

  if (reservation.status !== 'ACTIVE' && !canExitWithGrace) {
    return reply.status(400).send({ message: 'Tu estadía no está activa para accionar la barrera FAAC' })
  }

  if (direction === 'ENTRY' && now.isAfter(dayjs(reservation.checkOut))) {
    return reply.status(403).send({ message: 'El horario de estadía ya venció' })
  }

  const deviceId = direction === 'EXIT' ? faacConfig.exitDeviceId : faacConfig.entryDeviceId

  if (reservation.accessToken) {
    const claimed = await prisma.accessToken.updateMany({
      where: {
        id: reservation.accessToken.id,
        ...(canExitWithGrace ? {} : { isActive: true }),
        usedCount: { lt: reservation.accessToken.maxUses },
      },
      data: { usedCount: { increment: 1 } },
    })
    if (claimed.count !== 1) {
      return reply.status(403).send({ message: 'Código QR desactivado o límite de aperturas alcanzado' })
    }
    await prisma.accessLog.create({
      data: {
        accessTokenId: reservation.accessToken.id,
        event: 'OPEN',
        deviceId,
        metadata: { accessZone: direction === 'EXIT' ? 'FAAC_EXIT' : 'FAAC_ENTRY', via: 'GUEST_APP' },
      },
    })
  }

  // Si el huésped acciona la barrera de salida, desocupa la habitación:
  // Se completa la estadía, se invalida el QR y la habitación pasa a 'Requiere Limpieza' (CLEANING)
  if (direction === 'EXIT') {
    await prisma.$transaction([
      prisma.reservation.update({
        where: { id: reservation.id },
        data: { status: 'COMPLETED', checkOut: new Date() },
      }),
      prisma.room.update({
        where: { id: reservation.roomId },
        data: { status: 'CLEANING' },
      }),
    ])
    await invalidateQrToken(reservation.id)

    emitRealtimeEvent({
      hotelId: reservation.room.hotel.id,
      guestId: reservation.guestId,
      reservationId: reservation.id,
      type: 'ROOM_STATUS_CHANGED',
      payload: {
        roomId: reservation.roomId,
        roomName: reservation.room.name,
        status: 'CLEANING',
        reason: 'GUEST_FAAC_EXIT',
      },
      cleaningSafePayload: {
        roomId: reservation.roomId,
        roomName: reservation.room.name,
        status: 'CLEANING',
        reason: 'GUEST_FAAC_EXIT',
      },
    })
  }

  const faacPulse = triggerFaacBarrierPulse({
    hotelId: reservation.room.hotel.id,
    guestId: reservation.guestId,
    reservationId: reservation.id,
    roomName: reservation.room.name,
    direction,
    deviceId,
    faacConfig,
    triggeredBy: 'GUEST_APP',
  })

  return reply.send({
    allowed: true,
    direction,
    roomName: reservation.room.name,
    faacPulse,
    message:
      direction === 'EXIT'
        ? `Barrera FAAC de Salida activada (${faacPulse.pulseDurationMs} ms). Buen viaje.`
        : `Barrera FAAC de Entrada activada (${faacPulse.pulseDurationMs} ms). Avanza a Hab. ${reservation.room.name}.`,
  })
}

// POST /api/v1/access/faac/owner-pulse
// Apertura manual de cortesía/emergencia de barrera FAAC desde el Panel del Propietario
async function handleOwnerPulseFaac(request, reply) {
  const { hotelId, direction, reason } = ownerFaacPulseSchema.parse(request.body)

  const hotel = await prisma.hotel.findUnique({ where: { id: hotelId } })
  const isOwner = request.user.role === 'OWNER' && hotel?.ownerId === request.user.id
  const isReceptionist = request.user.role === 'RECEPTIONIST' && request.user.hotelId === hotel?.id
  if (!hotel || (!isOwner && !isReceptionist)) {
    return reply.status(403).send({ message: 'Sin acceso a este hotel' })
  }

  const settings = normalizeHotelSettings(hotel.settings)
  const faacConfig = settings.faac
  const deviceId = direction === 'EXIT' ? faacConfig.exitDeviceId : faacConfig.entryDeviceId

  const faacPulse = triggerFaacBarrierPulse({
    hotelId: hotel.id,
    direction,
    deviceId,
    faacConfig,
    roomName: reason || (isReceptionist ? 'Apertura Manual Recepción' : 'Apertura Manual Panel'),
    triggeredBy: isReceptionist ? 'RECEPTION_PANEL' : 'OWNER_PANEL',
  })

  return reply.send({
    allowed: true,
    faacPulse,
    message: `Pulso FAAC (${direction === 'EXIT' ? 'Salida' : 'Entrada'}) enviado por ${faacPulse.pulseDurationMs} ms.`,
  })
}

// POST /api/v1/access/checkout
// Check-out manual desde la app del huésped
async function handleCheckout(request, reply) {
  const { reservationId } = checkoutSchema.parse(request.body)

  const reservation = await prisma.reservation.findUnique({
    where: { id: reservationId },
    include: { room: true },
  })

  if (!reservation) {
    return reply.status(404).send({ message: 'Reserva no encontrada' })
  }

  if (reservation.guestId !== request.user.id) {
    return reply.status(403).send({ message: 'No tienes permiso para hacer check-out de esta reserva' })
  }

  if (reservation.status !== 'ACTIVE') {
    return reply.status(400).send({ message: 'La reserva no está activa' })
  }

  await prisma.$transaction([
    prisma.reservation.update({
      where: { id: reservationId },
      data: { status: 'COMPLETED', checkOut: new Date() },
    }),
    prisma.room.update({
      where: { id: reservation.roomId },
      data: { status: 'CLEANING' },
    }),
  ])

  await invalidateQrToken(reservationId)

  emitRealtimeEvent({
    hotelId: reservation.room.hotelId,
    guestId: reservation.guestId,
    reservationId,
    type: 'ROOM_STATUS_CHANGED',
    payload: {
      roomId: reservation.roomId,
      roomName: reservation.room.name,
      status: 'CLEANING',
      reason: 'GUEST_CHECKOUT',
    },
    cleaningSafePayload: {
      roomId: reservation.roomId,
      roomName: reservation.room.name,
      status: 'CLEANING',
      reason: 'GUEST_CHECKOUT',
    },
  })

  return reply.send({ message: 'Check-out realizado exitosamente' })
}

// GET /api/v1/access/qr/:reservationId
// Obtener el QR de una reserva activa (huésped autenticado)
async function handleGetQr(request, reply) {
  const { reservationId } = request.params

  const reservation = await prisma.reservation.findUnique({
    where: { id: reservationId },
    include: { room: { include: { hotel: true } } },
  })

  if (!reservation) {
    return reply.status(404).send({ message: 'Reserva no encontrada' })
  }

  if (reservation.guestId !== request.user.id) {
    return reply.status(403).send({ message: 'Acceso denegado' })
  }

  if (reservation.status !== 'ACTIVE') {
    return reply.status(400).send({ message: 'La reserva no está activa o el pago no ha sido confirmado' })
  }

  const qrData = await generateReservationQr(
    reservationId,
    reservation.checkIn,
    reservation.checkOut
  )

  const settings = normalizeHotelSettings(reservation.room.hotel.settings)

  return reply.send({
    qrDataUrl: qrData.qrDataUrl,
    rawToken: qrData.rawToken,
    validFrom: qrData.validFrom,
    validUntil: qrData.validUntil,
    hotelId: reservation.room.hotel.id,
    hotelName: reservation.room.hotel.name,
    roomName: reservation.room.name,
    faac: {
      enabled: settings.faac.enabled !== false,
      model: settings.faac.model,
      entryDeviceId: settings.faac.entryDeviceId,
      exitDeviceId: settings.faac.exitDeviceId,
      exitGraceMinutes: settings.faac.exitGraceMinutes,
    },
  })
}

const iotHeartbeatSchema = z.object({
  hotelId: z.string().uuid(),
  deviceId: z.string().min(2).max(80),
  zone: z.string().max(40).optional(),
  firmware: z.string().max(60).optional(),
  rssiDbm: z.number().optional(),
  opticalReader: z.string().max(60).optional(),
  safePhotocell: z.string().max(40).optional(),
  relayState: z.string().max(40).optional(),
  uptimeSec: z.number().nonnegative().optional(),
  emulated: z.boolean().optional(),
})

const testRelaySchema = z.object({
  hotelId: z.string().uuid(),
  direction: z.enum(['ENTRY', 'EXIT']).default('ENTRY'),
  dryRun: z.boolean().default(true),
})

// POST /api/v1/access/iot/heartbeat
// Telemetría periódica de controladoras ESP32 + lector óptico GM65 + bornera FAAC
async function handleIotHeartbeat(request, reply) {
  const data = iotHeartbeatSchema.parse(request.body)
  const iotToken =
    request.headers['x-hotel-iot-token'] ||
    request.headers['x-hotel-bridge-token'] ||
    ''

  if (!validateHotelIotToken(data.hotelId, String(iotToken))) {
    return reply.status(401).send({ message: 'Token de controladora IoT inválido' })
  }

  const device = recordDeviceHeartbeat({
    ...data,
    ip: request.ip,
  })

  emitRealtimeEvent({
    hotelId: data.hotelId,
    type: 'IOT_DEVICE_HEARTBEAT',
    payload: { device },
  })

  return reply.send({ ok: true, device })
}

// GET /api/v1/access/iot/devices/:hotelId
// Lista las controladoras FAAC / cerraduras detectadas en línea para el hotel
async function handleListIotDevices(request, reply) {
  const { hotelId } = request.params
  const hotel = await prisma.hotel.findUnique({ where: { id: hotelId } })
  const isOwner = request.user.role === 'OWNER' && hotel?.ownerId === request.user.id
  const isReceptionist = request.user.role === 'RECEPTIONIST' && request.user.hotelId === hotel?.id
  if (!hotel || (!isOwner && !isReceptionist)) {
    return reply.status(403).send({ message: 'Sin acceso a este hotel' })
  }
  return reply.send({
    hotelId,
    devices: listHotelDevices(hotelId),
  })
}

// POST /api/v1/access/iot/test-relay
// Diagnóstico pre-instalación / en vivo del enlace Webhook hacia el relé IP de la barrera FAAC
async function handleTestFaacRelay(request, reply) {
  const { hotelId, direction, dryRun } = testRelaySchema.parse(request.body)
  const hotel = await prisma.hotel.findUnique({ where: { id: hotelId } })
  const isOwner = request.user.role === 'OWNER' && hotel?.ownerId === request.user.id
  const isReceptionist = request.user.role === 'RECEPTIONIST' && request.user.hotelId === hotel?.id
  if (!hotel || (!isOwner && !isReceptionist)) {
    return reply.status(403).send({ message: 'Sin acceso a este hotel' })
  }

  const settings = normalizeHotelSettings(hotel.settings)
  const diagnostic = await pingFaacRelayWebhook({
    hotelId,
    faacConfig: settings.faac,
    direction,
    dryRun,
  })

  return reply.send(diagnostic)
}

const offlineSyncSchema = z.object({
  hotelId: z.string().uuid(),
  deviceId: z.string().min(1).max(80),
  events: z.array(
    z.object({
      token: z.string().min(10).max(256),
      timestamp: z.union([z.string().max(64), z.number().nonnegative()]),
      granted: z.boolean(),
      reason: z.string().max(120).optional(),
    })
  ).min(1).max(100),
})

// POST /api/v1/access/iot/offline-sync
// Recibe eventos de apertura concedidos offline por el ESP32 cuando el tótem no tenía conexión
async function handleIotOfflineSync(request, reply) {
  const data = offlineSyncSchema.parse(request.body)
  const iotToken = String(request.headers['x-hotel-iot-token'] || '')

  if (!validateHotelIotToken(data.hotelId, iotToken)) {
    return reply.status(401).send({ message: 'Token de controladora IoT inválido' })
  }

  const { hashQrToken } = require('../../utils/crypto')
  let syncedCount = 0
  let skippedCrossTenant = 0

  for (const item of data.events) {
    const tokenHash = hashQrToken(item.token)
    const accessToken = await prisma.accessToken.findUnique({
      where: { tokenHash },
      include: {
        reservation: {
          select: { room: { select: { hotelId: true } } },
        },
      },
    })

    if (!accessToken) continue
    if (accessToken.reservation?.room?.hotelId !== data.hotelId) {
      skippedCrossTenant++
      continue
    }

    if (item.granted) {
      await prisma.accessToken.update({
        where: { id: accessToken.id },
        data: { usedCount: { increment: 1 } },
      })
    }
    await prisma.accessLog.create({
      data: {
        accessTokenId: accessToken.id,
        event: item.granted ? 'OPEN' : 'DENIED',
        deviceId: data.deviceId,
        ipAddress: request.ip,
        metadata: {
          offlineBuffered: true,
          offlineTimestamp: item.timestamp,
          reason: item.reason || null,
        },
      },
    })
    syncedCount++
  }

  return reply.send({
    ok: true,
    syncedCount,
    skippedCrossTenant,
    totalReceived: data.events.length,
  })
}

module.exports = {
  handleValidateQr,
  handleGuestOpenFaac,
  handleOwnerPulseFaac,
  handleCheckout,
  handleGetQr,
  handleIotHeartbeat,
  handleIotOfflineSync,
  handleListIotDevices,
  handleTestFaacRelay,
}
