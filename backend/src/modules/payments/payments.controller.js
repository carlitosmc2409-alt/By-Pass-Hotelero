const { prisma } = require('../../config/database')
const env = require('../../config/env')
const { validateHotelBridgeToken, safeCompareStrings } = require('../../utils/crypto')
const { writeAuditLog } = require('../../utils/audit')
const {
  normalizeRef,
  activateApprovedPaymentInTx,
  broadcastActivationEvents,
  reconcilePayment,
  recordBankEvent,
} = require('./paymentVerifier')
const { z } = require('zod')

const submitProofSchema = z.object({
  gatewayRef: z.string().min(4, 'Referencia de pago requerida'),
  notes: z.string().max(500).optional(),
  skipAutoSimulate: z.boolean().optional(),
})

const bdvNotificationSchema = z.object({
  hotelId: z.string().uuid(),
  bankCode: z.enum(['0102', '0134', '0105', '0108', '0191']).optional(),
  rawText: z.string().optional(),
  amountVes: z.number().positive().optional(),
  reference: z.string().optional(),
  payerPhone: z.string().optional(),
  payerCedula: z.string().optional(),
  payerBank: z.string().optional(),
  concept: z.string().optional(),
  source: z
    .enum([
      'SIMULATED',
      'BDV_NOTIFICATION',
      'BANESCO_NOTIFICATION',
      'MERCANTIL_NOTIFICATION',
      'PROVINCIAL_NOTIFICATION',
      'BNC_NOTIFICATION',
      'BANK_API_WEBHOOK',
    ])
    .optional(),
})

// POST /api/v1/payments/:paymentId/submit-proof
// Huésped envía referencia del pago (Pago Móvil) y el sistema intenta conciliarlo al instante
async function handleSubmitProof(request, reply) {
  const { gatewayRef: rawRef, notes, skipAutoSimulate } = submitProofSchema.parse(request.body)
  const gatewayRef = normalizeRef(rawRef)

  if (gatewayRef.length < 4) {
    return reply.status(422).send({
      statusCode: 422,
      error: 'Validation Error',
      message: 'La referencia debe contener al menos 4 dígitos numéricos',
    })
  }

  const payment = await prisma.payment.findUnique({
    where: { id: request.params.paymentId },
    include: { reservation: true },
  })

  if (!payment) return reply.status(404).send({ message: 'Pago no encontrado' })
  if (payment.reservation.guestId !== request.user.id) {
    return reply.status(403).send({ message: 'Acceso denegado' })
  }
  if (!['PENDING', 'PENDING_REVIEW'].includes(payment.status)) {
    return reply.status(400).send({ message: 'Este pago ya fue procesado' })
  }

  // Impedir reutilización de una referencia bancaria en otra reserva
  const duplicate = await prisma.payment.findFirst({
    where: {
      gateway: payment.gateway,
      gatewayRef,
      id: { not: payment.id },
    },
  })
  if (duplicate) {
    return reply.status(409).send({
      message: 'Esta referencia bancaria ya fue utilizada en otro pago',
    })
  }

  try {
    await prisma.$transaction([
      prisma.payment.update({
        where: { id: payment.id },
        data: {
          gatewayRef,
          reportedAt: new Date(),
          status: 'PENDING_REVIEW',
          metadata: { notes: notes || null, submittedAt: new Date() },
        },
      }),
      prisma.reservation.update({
        where: { id: payment.reservationId },
        data: { status: 'PAYMENT_PENDING_REVIEW' },
      }),
    ])
  } catch (err) {
    if (err?.code === 'P2002') {
      return reply.status(409).send({
        message: 'Esta referencia bancaria ya fue utilizada en otro pago',
      })
    }
    throw err
  }

  // Si estamos en modo automático (simulated o bdv_notification), intentar conciliar al instante
  if (env.PAYMENT_MODE !== 'manual' && payment.gateway === 'PAGO_MOVIL') {
    const result = await reconcilePayment(payment.id, {
      skipAutoSimulate: Boolean(skipAutoSimulate),
    })

    if (result.matched) {
      return reply.send({
        status: 'APPROVED',
        autoVerified: true,
        isExtension: Boolean(result.isExtension),
        isRoomService: Boolean(result.isRoomService),
        reservationId: result.reservationId || payment.reservationId,
        orderReservationId: result.orderReservationId || null,
        bankEventId: result.bankEventId,
        message: result.isRoomService
          ? 'Consumo pagado automáticamente. En minutos estará en la esclusa privada de tu habitación.'
          : result.isExtension
            ? 'Extensión verificada automáticamente. El horario de tu llave QR ya fue ampliado.'
            : 'Pago verificado automáticamente. Tu reserva está activa y ya puedes obtener tu QR.',
      })
    }

    return reply.send({
      status: 'PENDING_REVIEW',
      autoVerified: false,
      reason: result.reason,
      expectedVes: result.expectedVes,
      receivedVes: result.receivedVes,
      message: 'Referencia registrada. Aún no coincide con una notificación bancaria válida.',
    })
  }

  return reply.send({
    status: 'PENDING_REVIEW',
    autoVerified: false,
    message: 'Referencia de pago enviada. El propietario confirmará en breve.',
  })
}

// POST /api/v1/payments/webhook/bdv-notification
// Recibe la notificación push capturada en el teléfono receptor (Banco de Venezuela)
// o inyectada por el simulador, y concilia automáticamente si el pago ya fue reportado.
async function handleBdvNotificationWebhook(request, reply) {
  const secret = request.headers['x-webhook-secret']
  const bridgeToken = request.headers['x-hotel-bridge-token']
  const rawHotelId = request.body && typeof request.body.hotelId === 'string'
    ? request.body.hotelId
    : null

  const secretValid = safeCompareStrings(String(secret || ''), String(env.PAGO_MOVIL_WEBHOOK_SECRET || ''))
  const bridgeValid = Boolean(rawHotelId && bridgeToken && validateHotelBridgeToken(rawHotelId, bridgeToken))

  if (!secretValid && !bridgeValid) {
    return reply.status(401).send({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Credenciales de webhook o puente Android BDV inválidas',
    })
  }

  const data = bdvNotificationSchema.parse(request.body)
  if (env.isProd() && data.source === 'SIMULATED') {
    return reply.status(403).send({
      statusCode: 403,
      error: 'Forbidden',
      message: 'Eventos SIMULATED no están permitidos en producción',
    })
  }
  const { bankEvent, reconciliation, usedAiFallback } = await recordBankEvent(data)

  return reply.status(201).send({
    bankEventId: bankEvent.id,
    bankCode: bankEvent.bankCode || data.bankCode || '0102',
    amountVes: Number(bankEvent.amountVes),
    reference: bankEvent.reference,
    usedAiFallback,
    reconciliation,
  })
}

// POST /api/v1/payments/:paymentId/confirm  — PROPIETARIO confirma el pago manualmente (respaldo / contingencia BDV)
async function handleConfirmPayment(request, reply) {
  const body = request.body || {}
  const gatewayRef = body.gatewayRef ? normalizeRef(body.gatewayRef) : null
  const gateway = body.gateway || null
  const notes = body.notes || 'Confirmado manualmente por el administrador'
  const reason = body.reason || null

  const payment = await prisma.payment.findUnique({
    where: { id: request.params.paymentId },
    include: {
      reservation: { include: { room: { include: { hotel: true } } } },
    },
  })

  if (!payment) return reply.status(404).send({ message: 'Pago no encontrado' })

  const hotel = payment.reservation.room.hotel
  const isOwner = request.user.role === 'OWNER' && hotel.ownerId === request.user.id
  const isReceptionist = request.user.role === 'RECEPTIONIST' && request.user.hotelId === hotel.id
  if (!isOwner && !isReceptionist) {
    return reply.status(403).send({ message: 'Sin permiso para confirmar este pago' })
  }

  if (!['PENDING', 'PENDING_REVIEW'].includes(payment.status)) {
    return reply.status(400).send({ message: 'El pago ya fue procesado' })
  }

  if (gatewayRef && gatewayRef !== payment.gatewayRef) {
    const duplicate = await prisma.payment.findFirst({
      where: {
        gateway: gateway || payment.gateway,
        gatewayRef,
        id: { not: payment.id },
      },
    })
    if (duplicate) {
      return reply.status(409).send({
        message: 'Esta referencia bancaria ya fue utilizada en otro pago',
      })
    }
  }

  const actorRole = request.user.role === 'RECEPTIONIST' ? 'receptionist' : 'owner'
  const activation = await prisma.$transaction(async (tx) =>
    activateApprovedPaymentInTx(tx, {
      payment,
      reservation: payment.reservation,
      confirmedBy: `manual:${actorRole}:${request.user.id}`,
      manualData: { gatewayRef, gateway, notes, reason },
    })
  )

  broadcastActivationEvents({
    hotelId: payment.reservation.room.hotelId,
    guestId: payment.reservation.guestId,
    roomId: payment.reservation.roomId,
    roomName: payment.reservation.room.name,
    paymentId: payment.id,
    activation,
  })

  await writeAuditLog({
    hotelId: hotel.id,
    actorType: request.user.role === 'RECEPTIONIST' ? 'HOTEL_MEMBER' : 'OWNER',
    actorId: request.user.id,
    actorRole: request.user.role,
    action: 'PAYMENT_MANUAL_CONFIRM',
    entityType: 'Payment',
    entityId: payment.id,
    reason: reason || null,
    beforeJson: {
      status: payment.status,
      gateway: payment.gateway,
      gatewayRef: payment.gatewayRef || null,
      amountUsd: Number(payment.amount || 0),
      amountVes: payment.amountVes !== null ? Number(payment.amountVes) : null,
    },
    afterJson: {
      status: 'APPROVED',
      gateway: gateway || payment.gateway,
      gatewayRef: gatewayRef || payment.gatewayRef || null,
      reservationId: activation.targetReservationId,
      isExtension: Boolean(activation.isExtension),
      isRoomService: Boolean(activation.isRoomService),
    },
    ipAddress: request.ip,
    userAgent: request.headers['user-agent'],
  })

  return reply.send({
    message: activation.isRoomService
      ? 'Pago de consumo confirmado manualmente. Orden enviada a entrega en pasaplatos.'
      : activation.isExtension
        ? 'Extensión confirmada manualmente. El horario del QR del huésped fue ampliado.'
        : 'Pago confirmado manualmente. La reserva está activa y el huésped ya puede obtener su QR.',
    reservationId: activation.targetReservationId,
    orderReservationId: activation.orderReservationId || null,
    isExtension: activation.isExtension,
    isRoomService: Boolean(activation.isRoomService),
    gateway: gateway || payment.gateway,
    gatewayRef: gatewayRef || payment.gatewayRef,
  })
}

// POST /api/v1/payments/:paymentId/reject  — PROPIETARIO rechaza el pago
async function handleRejectPayment(request, reply) {
  const payment = await prisma.payment.findUnique({
    where: { id: request.params.paymentId },
    include: { reservation: { include: { room: { include: { hotel: true } } } } },
  })

  if (!payment) return reply.status(404).send({ message: 'Pago no encontrado' })
  const hotel = payment.reservation.room.hotel
  const isOwner = request.user.role === 'OWNER' && hotel.ownerId === request.user.id
  const isReceptionist = request.user.role === 'RECEPTIONIST' && request.user.hotelId === hotel.id
  if (!isOwner && !isReceptionist) {
    return reply.status(403).send({ message: 'Sin permiso' })
  }

  if (!['PENDING', 'PENDING_REVIEW'].includes(payment.status)) {
    return reply.status(400).send({ message: 'No se puede rechazar un pago ya procesado o aprobado' })
  }

  const rejected = await prisma.$transaction(async (tx) => {
    const upd = await tx.payment.updateMany({
      where: {
        id: payment.id,
        status: { in: ['PENDING', 'PENDING_REVIEW'] },
      },
      data: { status: 'FAILED' },
    })
    if (upd.count !== 1) return false
    await tx.reservation.update({
      where: { id: payment.reservationId },
      data: { status: 'CANCELLED' },
    })
    return true
  })

  if (!rejected) {
    return reply.status(409).send({ message: 'El pago ya fue procesado concurrentemente' })
  }

  const rejectReason = typeof request.body?.reason === 'string'
    ? request.body.reason.slice(0, 500)
    : null

  await writeAuditLog({
    hotelId: hotel.id,
    actorType: request.user.role === 'RECEPTIONIST' ? 'HOTEL_MEMBER' : 'OWNER',
    actorId: request.user.id,
    actorRole: request.user.role,
    action: 'PAYMENT_REJECT',
    entityType: 'Payment',
    entityId: payment.id,
    reason: rejectReason,
    beforeJson: {
      status: payment.status,
      gateway: payment.gateway,
      amountUsd: Number(payment.amount || 0),
      amountVes: payment.amountVes !== null ? Number(payment.amountVes) : null,
    },
    afterJson: {
      status: 'FAILED',
      reservationId: payment.reservationId,
      reservationStatus: 'CANCELLED',
    },
    ipAddress: request.ip,
    userAgent: request.headers['user-agent'],
  })

  return reply.send({ message: 'Pago rechazado y reserva cancelada.' })
}

// GET /api/v1/payments/pending/:hotelId  — pagos pendientes de un hotel
async function handleListPending(request, reply) {
  const { hotelId } = request.params
  const hotel = await prisma.hotel.findUnique({ where: { id: hotelId } })

  const isOwner = request.user.role === 'OWNER' && hotel?.ownerId === request.user.id
  const isReceptionist = request.user.role === 'RECEPTIONIST' && request.user.hotelId === hotel?.id
  if (!hotel || (!isOwner && !isReceptionist)) {
    return reply.status(403).send({ message: 'Sin acceso' })
  }

  const payments = await prisma.payment.findMany({
    where: {
      status: { in: ['PENDING', 'PENDING_REVIEW'] },
      reservation: { room: { hotelId } },
    },
    include: {
      reservation: {
        select: {
          id: true,
          checkIn: true,
          checkOut: true,
          durationHours: true,
          room: { select: { name: true } },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  })

  return reply.send(payments)
}

// Registro en memoria (acotado) + persistencia best-effort de la salud del puente Android de cada hotel
const bdvBridgeStatusByHotel = new Map()
const MAX_BRIDGE_HOTELS = 500
const BDV_BANK_CODE = '0102'
const BRIDGE_ONLINE_TTL_MS = 120000

function setCachedBridgeStatus(hotelId, statusInfo) {
  const key = String(hotelId)
  if (bdvBridgeStatusByHotel.has(key)) {
    bdvBridgeStatusByHotel.delete(key)
  } else if (bdvBridgeStatusByHotel.size >= MAX_BRIDGE_HOTELS) {
    const oldestKey = bdvBridgeStatusByHotel.keys().next().value
    if (oldestKey !== undefined) {
      bdvBridgeStatusByHotel.delete(oldestKey)
    }
  }
  bdvBridgeStatusByHotel.set(key, statusInfo)
}

// POST /api/v1/payments/webhook/bdv-bridge/heartbeat
async function handleBdvBridgeHeartbeat(request, reply) {
  const token = request.headers['x-hotel-bridge-token']
  const body = request.body || {}
  const hotelId = String(body.hotelId || '')

  if (!hotelId || !token) {
    return reply.status(401).send({ message: 'Credenciales incompletas' })
  }

  const isValid = validateHotelBridgeToken(hotelId, token)
  if (!isValid) {
    return reply.status(401).send({ message: 'Token de puente BDV no válido' })
  }

  const now = Date.now()
  const nowDate = new Date(now)
  const pendingQueueCount = Math.max(0, Math.round(Number(body.pendingQueueCount || 0) || 0))
  const forwardedCount = Math.max(0, Math.round(Number(body.forwardedCount || 0) || 0))
  const version = String(body.version || '2.0').slice(0, 64)
  const statusInfo = {
    hotelId,
    online: true,
    lastHeartbeatMs: now,
    lastHeartbeatAt: nowDate.toISOString(),
    pendingQueueCount,
    forwardedCount,
    version,
    ip: request.ip,
  }
  setCachedBridgeStatus(hotelId, statusInfo)

  // Persistencia serverless-safe best-effort (no falla si la tabla aún no fue migrada)
  try {
    if (prisma?.bdvBridgeState?.upsert) {
      await prisma.bdvBridgeState.upsert({
        where: { hotelId_bankCode: { hotelId, bankCode: BDV_BANK_CODE } },
        create: {
          hotelId,
          bankCode: BDV_BANK_CODE,
          pendingQueueCount,
          forwardedCount,
          appVersion: version,
          lastIpAddress: request.ip ? String(request.ip).slice(0, 64) : null,
          lastHeartbeatAt: nowDate,
        },
        update: {
          pendingQueueCount,
          forwardedCount,
          appVersion: version,
          lastIpAddress: request.ip ? String(request.ip).slice(0, 64) : null,
          lastHeartbeatAt: nowDate,
        },
      })
    }
  } catch (err) {
    console.warn(`[bdvBridge] Fallback to memory cache for hotel ${hotelId}:`, err?.code || err?.message || 'unknown error')
  }

  return reply.send({ status: 'ok', acknowledgedAt: statusInfo.lastHeartbeatAt })
}

// GET /api/v1/payments/bdv-bridge/status/:hotelId
async function handleGetBdvBridgeStatus(request, reply) {
  const { hotelId } = request.params
  const hotel = await prisma.hotel.findUnique({ where: { id: hotelId }, select: { ownerId: true } })

  const isOwner = request.user.role === 'OWNER' && hotel?.ownerId === request.user.id
  const isReceptionist = request.user.role === 'RECEPTIONIST' && request.user.hotelId === hotel?.id
  if (!hotel || (!isOwner && !isReceptionist)) {
    return reply.status(403).send({ message: 'Sin acceso' })
  }

  const now = Date.now()
  let record = bdvBridgeStatusByHotel.get(hotelId) || null
  const memoryOnline = Boolean(record && (now - record.lastHeartbeatMs < BRIDGE_ONLINE_TTL_MS))

  if (!memoryOnline) {
    try {
      if (prisma?.bdvBridgeState?.findUnique) {
        const dbState = await prisma.bdvBridgeState.findUnique({
          where: { hotelId_bankCode: { hotelId, bankCode: BDV_BANK_CODE } },
        })
        if (dbState?.lastHeartbeatAt) {
          const dbHeartbeatMs = new Date(dbState.lastHeartbeatAt).getTime()
          if (!record || dbHeartbeatMs >= record.lastHeartbeatMs) {
            record = {
              hotelId,
              lastHeartbeatMs: dbHeartbeatMs,
              lastHeartbeatAt: new Date(dbState.lastHeartbeatAt).toISOString(),
              pendingQueueCount: Number(dbState.pendingQueueCount || 0),
              forwardedCount: Number(dbState.forwardedCount || 0),
              version: dbState.appVersion || null,
            }
            setCachedBridgeStatus(hotelId, record)
          }
        }
      }
    } catch (err) {
      console.warn(`[bdvBridge] DB read fallback for hotel ${hotelId}:`, err?.code || err?.message || 'unknown error')
    }
  }

  const isOnline = Boolean(record && (now - record.lastHeartbeatMs < BRIDGE_ONLINE_TTL_MS))

  return reply.send({
    hotelId,
    online: isOnline,
    lastHeartbeatAt: record?.lastHeartbeatAt || null,
    pendingQueueCount: record?.pendingQueueCount || 0,
    forwardedCount: record?.forwardedCount || 0,
    version: record?.version || null,
    latencySec: record ? Math.max(0, Math.round((now - record.lastHeartbeatMs) / 1000)) : null,
  })
}

module.exports = {
  handleSubmitProof,
  handleBdvNotificationWebhook,
  handleBdvBridgeHeartbeat,
  handleGetBdvBridgeStatus,
  handleConfirmPayment,
  handleRejectPayment,
  handleListPending,
}
