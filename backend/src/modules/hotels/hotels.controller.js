const { prisma } = require('../../config/database')
const env = require('../../config/env')
const {
  generateHotelBridgeToken,
  generateHotelIotToken,
  generateHotelIcalToken,
} = require('../../utils/crypto')
const { listHotelDevices } = require('../../utils/iotRegistry')
const { getRate } = require('../../utils/rates')
const { getVenezuelaStartOfDay, getVenezuelaStartOfMonth } = require('../../utils/timezone')
const { validateRelayWebhookUrl } = require('../../utils/urlGuard')
const { maskTail } = require('../../utils/fieldCrypto')
const {
  normalizeHotelSettings,
  sanitizeStaffList,
  sanitizeHotelSettingsForOwner,
  EXTENSION_PREFIX,
  ROOM_SERVICE_PREFIX,
  parseRoomServiceNote,
} = require('../../utils/hotelSettings')
const { BANK_CODES } = require('../../utils/banks')
const { computeHotelReviewsData } = require('../reviews/reviews.controller')
const bcrypt = require('bcryptjs')
const { v4: uuidv4 } = require('uuid')
const { z } = require('zod')

const paymentInfoSchema = z.object({
  bank: z
    .string()
    .min(4)
    .max(4)
    .refine((code) => BANK_CODES.includes(code), 'Código de banco venezolano inválido'),
  bankName: z.string().min(2).max(100).optional(),
  phone: z.string().min(10).max(20),
  idNumber: z.string().min(5).max(25),
  holderName: z.string().min(2).max(120).optional(),
  fallbackExchangeRate: z.number().positive().max(1000000).optional(),
}).optional()

const createHotelSchema = z.object({
  name: z.string().min(2).max(100),
  address: z.string().min(5),
  city: z.string().min(2),
  phone: z.string().optional(),
  description: z.string().optional(),
  coverPhoto: z.string().nullable().optional(),
  photos: z.array(z.string()).max(12).optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  paymentInfo: paymentInfoSchema,
})

const updateHotelSchema = createHotelSchema.partial()

const operationsSchema = z.object({
  faac: z
    .object({
      enabled: z.boolean().optional(),
      model: z.string().min(2).max(120).optional(),
      entryDeviceId: z.string().min(2).max(80).optional(),
      exitDeviceId: z.string().min(2).max(80).optional(),
      contactType: z.string().max(80).optional(),
      pulseDurationMs: z.number().int().min(200).max(10000).optional(),
      exitGraceMinutes: z.number().int().min(0).max(120).optional(),
      relayWebhookUrl: z.string().max(250).optional(),
    })
    .optional(),
  roomServiceMenu: z
    .array(
      z.object({
        id: z.string().min(1).max(60),
        name: z.string().min(2).max(100),
        category: z.string().min(2).max(40).default('SNACKS'),
        priceUsd: z.number().positive(),
        description: z.string().max(200).optional(),
        available: z.boolean().default(true),
      })
    )
    .max(100)
    .optional(),
})

const createStaffSchema = z.object({
  role: z.enum(['CLEANING', 'RECEPTIONIST']).default('CLEANING'),
  name: z.string().min(2).max(80),
  alias: z
    .string()
    .min(2)
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/, 'El alias o usuario solo puede contener letras, números, puntos o guiones'),
  pin: z.string().min(4, 'El PIN o contraseña debe tener al menos 4 caracteres').max(100),
  phone: z.string().optional(),
  email: z.string().optional(),
})

// POST /api/v1/hotels
async function handleCreate(request, reply) {
  const data = createHotelSchema.parse(request.body)
  const slug = data.name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '') + '-' + Date.now()

  const hotel = await prisma.hotel.create({
    data: { ...data, ownerId: request.user.id, slug },
  })
  return reply.status(201).send(hotel)
}

// GET /api/v1/hotels  — lista pública de hoteles activos (para app del huésped, incluye rooms sin N+1)
async function handleListPublic(request, reply) {
  const { city } = request.query
  const page = Math.max(1, parseInt(request.query.page, 10) || 1)
  const limit = Math.min(50, Math.max(1, parseInt(request.query.limit, 10) || 20))
  const skip = (page - 1) * limit

  const where = {
    status: 'ACTIVE',
    ...(city && { city: { contains: city, mode: 'insensitive' } }),
  }

  const [hotels, total] = await prisma.$transaction([
    prisma.hotel.findMany({
      where,
      select: {
        id: true,
        name: true,
        slug: true,
        address: true,
        city: true,
        latitude: true,
        longitude: true,
        coverPhoto: true,
        photos: true,
        description: true,
        settings: true,
        rooms: {
          where: { status: { in: ['AVAILABLE', 'OCCUPIED'] } },
          select: {
            id: true,
            name: true,
            type: true,
            pricePerHour: true,
            pricePerNight: true,
            currency: true,
            amenities: true,
            photos: true,
            status: true,
            maxGuests: true,
          },
          orderBy: { sortOrder: 'asc' },
        },
        _count: { select: { rooms: true } },
      },
      skip,
      take: Number(limit),
    }),
    prisma.hotel.count({ where }),
  ])

  const formatted = hotels.map(({ settings, ...h }) => {
    const norm = normalizeHotelSettings(settings)
    const reviewData = computeHotelReviewsData(settings)
    return {
      ...h,
      latitude: h.latitude || 10.4806,
      longitude: h.longitude || -66.9036,
      rating: reviewData.averageRating,
      reviewsCount: reviewData.reviewsCount,
      faacEnabled: norm.faac.enabled !== false,
    }
  })

  return reply.send({ data: formatted, total, page: Number(page), limit: Number(limit) })
}

// GET /api/v1/hotels/:id  — detalle público de un hotel
async function handleGetPublic(request, reply) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: request.params.id, status: 'ACTIVE' },
    include: {
      rooms: {
        where: { status: { in: ['AVAILABLE', 'OCCUPIED'] } },
        select: {
          id: true,
          name: true,
          type: true,
          pricePerHour: true,
          pricePerNight: true,
          currency: true,
          amenities: true,
          photos: true,
          status: true,
          maxGuests: true,
        },
        orderBy: { sortOrder: 'asc' },
      },
    },
  })

  if (!hotel) return reply.status(404).send({ message: 'Hotel no encontrado' })

  const norm = normalizeHotelSettings(hotel.settings)
  const reviewData = computeHotelReviewsData(hotel.settings)
  const { settings, ...publicHotel } = hotel
  return reply.send({
    ...publicHotel,
    latitude: publicHotel.latitude || 10.4806,
    longitude: publicHotel.longitude || -66.9036,
    rating: reviewData.averageRating,
    reviewsCount: reviewData.reviewsCount,
    reviews: reviewData.reviews,
    faac: {
      enabled: norm.faac.enabled !== false,
      model: norm.faac.model,
      entryDeviceId: norm.faac.entryDeviceId,
      exitDeviceId: norm.faac.exitDeviceId,
    },
    roomServiceMenu: norm.roomServiceMenu.filter(m => m.available !== false),
  })
}

// GET /api/v1/hotels/:id/menu  — catálogo discreto Room Service + configuración pública FAAC
async function handleGetMenu(request, reply) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: request.params.id },
    select: { id: true, name: true, settings: true, paymentInfo: true },
  })
  if (!hotel) return reply.status(404).send({ message: 'Hotel no encontrado' })

  const norm = normalizeHotelSettings(hotel.settings)
  const currentExchangeRate = await getRate({
    fallbackRate: hotel.paymentInfo?.fallbackExchangeRate,
  }).catch(() => null)

  return reply.send({
    hotelId: hotel.id,
    hotelName: hotel.name,
    currentExchangeRate,
    faac: {
      enabled: norm.faac.enabled !== false,
      model: norm.faac.model,
      entryDeviceId: norm.faac.entryDeviceId,
      exitDeviceId: norm.faac.exitDeviceId,
      exitGraceMinutes: norm.faac.exitGraceMinutes,
    },
    items: norm.roomServiceMenu.filter(m => m.available !== false),
  })
}

// GET /api/v1/hotels/my  — hoteles del propietario autenticado (sin hashes de staff)
async function handleListOwner(request, reply) {
  const hotels = await prisma.hotel.findMany({
    where: { ownerId: request.user.id },
    include: {
      _count: { select: { rooms: true } },
    },
    orderBy: { createdAt: 'desc' },
  })
  return reply.send(hotels.map(h => ({
    ...h,
    settings: sanitizeHotelSettingsForOwner(h.settings),
  })))
}

// PUT /api/v1/hotels/:id
async function handleUpdate(request, reply) {
  const data = updateHotelSchema.parse(request.body)
  const hotel = await prisma.hotel.findUnique({ where: { id: request.params.id } })

  if (!hotel || hotel.ownerId !== request.user.id) {
    return reply.status(403).send({ message: 'Sin acceso a este hotel' })
  }

  const updated = await prisma.hotel.update({
    where: { id: request.params.id },
    data,
  })
  return reply.send({
    ...updated,
    settings: sanitizeHotelSettingsForOwner(updated.settings),
  })
}

// PUT /api/v1/hotels/:id/operations  — actualiza Barreras FAAC y/o Menú Room Service
async function handleUpdateOperations(request, reply) {
  const data = operationsSchema.parse(request.body)
  const hotel = await prisma.hotel.findUnique({ where: { id: request.params.id } })

  if (!hotel || hotel.ownerId !== request.user.id) {
    return reply.status(403).send({ message: 'Sin acceso a este hotel' })
  }

  if (data.faac?.relayWebhookUrl && data.faac.relayWebhookUrl.trim()) {
    const check = await validateRelayWebhookUrl(data.faac.relayWebhookUrl.trim())
    if (!check.ok) {
      return reply.status(400).send({
        statusCode: 400,
        error: 'Invalid Relay URL',
        message: check.reason,
      })
    }
    data.faac.relayWebhookUrl = check.url
  }

  const current = normalizeHotelSettings(hotel.settings)
  const nextSettings = {
    ...current,
    ...(data.faac ? { faac: { ...current.faac, ...data.faac } } : {}),
    ...(data.roomServiceMenu ? { roomServiceMenu: data.roomServiceMenu } : {}),
  }

  await prisma.hotel.update({
    where: { id: hotel.id },
    data: { settings: nextSettings },
  })

  return reply.send({
    message: 'Configuración operativa actualizada',
    faac: nextSettings.faac,
    roomServiceMenu: nextSettings.roomServiceMenu,
  })
}

// POST /api/v1/hotels/:id/staff  — crear cuenta para recepcionista (RECEPTIONIST) o camarera (CLEANING)
async function handleCreateStaff(request, reply) {
  const { role, name, alias, pin, phone, email } = createStaffSchema.parse(request.body)
  const hotel = await prisma.hotel.findUnique({ where: { id: request.params.id } })

  if (!hotel || hotel.ownerId !== request.user.id) {
    return reply.status(403).send({ message: 'Sin acceso a este hotel' })
  }

  const current = normalizeHotelSettings(hotel.settings)
  const normalizedAlias = alias.trim().toLowerCase()
  const hash = await bcrypt.hash(pin, env.BCRYPT_ROUNDS)

  const nextSettings = { ...current }

  if (role === 'RECEPTIONIST') {
    if ((current.receptionStaff || []).some(s => String(s.username).toLowerCase() === normalizedAlias)) {
      return reply.status(409).send({ message: 'Ya existe un recepcionista con ese usuario/alias en este hotel' })
    }
    const member = {
      id: uuidv4(),
      name: name.trim(),
      username: normalizedAlias,
      email: email?.trim() || `${normalizedAlias}@hotel.local`,
      phone: phone?.trim() || '',
      passwordHash: hash,
      role: 'RECEPTIONIST',
      active: true,
      createdAt: new Date().toISOString(),
    }
    nextSettings.receptionStaff = [...(current.receptionStaff || []), member]
  } else {
    if ((current.cleaningStaff || []).some(s => String(s.alias).toLowerCase() === normalizedAlias)) {
      return reply.status(409).send({ message: 'Ya existe un integrante de limpieza con ese alias en este hotel' })
    }
    const member = {
      id: uuidv4(),
      name: name.trim(),
      alias: normalizedAlias,
      pinHash: hash,
      role: 'CLEANING',
      active: true,
      createdAt: new Date().toISOString(),
    }
    nextSettings.cleaningStaff = [...(current.cleaningStaff || []), member]
  }

  await prisma.hotel.update({
    where: { id: hotel.id },
    data: { settings: nextSettings },
  })

  return reply.status(201).send({
    message: role === 'RECEPTIONIST' ? 'Cuenta de recepcionista creada exitosamente' : 'Personal de limpieza creado exitosamente',
    hotelCode: hotel.slug,
    cleaningStaff: sanitizeStaffList(nextSettings.cleaningStaff),
    receptionStaff: sanitizeStaffList(nextSettings.receptionStaff),
  })
}

// DELETE /api/v1/hotels/:id/staff/:staffId
async function handleDeleteStaff(request, reply) {
  const { id, staffId } = request.params
  const hotel = await prisma.hotel.findUnique({ where: { id } })

  if (!hotel || hotel.ownerId !== request.user.id) {
    return reply.status(403).send({ message: 'Sin acceso a este hotel' })
  }

  const current = normalizeHotelSettings(hotel.settings)
  const nextCleaning = (current.cleaningStaff || []).filter(s => s.id !== staffId)
  const nextReception = (current.receptionStaff || []).filter(s => s.id !== staffId)

  const nextSettings = {
    ...current,
    cleaningStaff: nextCleaning,
    receptionStaff: nextReception,
  }

  await prisma.hotel.update({
    where: { id: hotel.id },
    data: { settings: nextSettings },
  })

  return reply.send({
    message: 'Cuenta revocada exitosamente',
    cleaningStaff: sanitizeStaffList(nextCleaning),
    receptionStaff: sanitizeStaffList(nextReception),
  })
}

async function fetchPendingRoomServiceDeliveries(hotelId) {
  const paidOrders = await prisma.reservation.findMany({
    where: {
      room: { hotelId },
      notes: { startsWith: ROOM_SERVICE_PREFIX },
      payment: { status: 'APPROVED' },
    },
    orderBy: { createdAt: 'desc' },
    take: 30,
    select: {
      id: true,
      notes: true,
      createdAt: true,
      room: { select: { id: true, name: true, floorNumber: true } },
      payment: { select: { metadata: true } },
    },
  })

  return paidOrders
    .map(o => {
      const parsed = parseRoomServiceNote(o.notes)
      const meta = (o.payment?.metadata && typeof o.payment.metadata === 'object')
        ? o.payment.metadata
        : {}
      const deliveryStatus = meta.deliveryStatus || 'PENDING_DELIVERY'
      return {
        orderId: o.id,
        roomId: o.room.id,
        roomName: o.room.name,
        floorNumber: o.room.floorNumber,
        items: (parsed?.items || meta.items || []).map(it => ({
          id: it.id,
          name: it.name,
          qty: it.qty,
        })),
        guestNote: parsed?.guestNote || meta.guestNote || '',
        deliveryStatus,
        deliveredAt: meta.deliveredAt || null,
        createdAt: o.createdAt,
      }
    })
    .filter(o => o.deliveryStatus !== 'DELIVERED_PASATURNO')
}

// GET /api/v1/hotels/:id/cleaning-board  — tablero operativo CERO FINANZAS para rol CLEANING u OWNER
async function handleCleaningBoard(request, reply) {
  const { id } = request.params
  const hotel = await prisma.hotel.findUnique({
    where: { id },
    include: {
      rooms: {
        orderBy: { sortOrder: 'asc' },
        include: {
          reservations: {
            where: { status: 'ACTIVE' },
            orderBy: { checkIn: 'desc' },
            take: 1,
            select: {
              checkOut: true,
            },
          },
        },
      },
    },
  })

  if (!hotel) return reply.status(404).send({ message: 'Hotel no encontrado' })

  const isOwner = request.user.role === 'OWNER' && hotel.ownerId === request.user.id
  const isCleaning = request.user.role === 'CLEANING' && request.user.hotelId === hotel.id
  if (!isOwner && !isCleaning) {
    return reply.status(403).send({ message: 'Sin permiso para ver el tablero operativo de este hotel' })
  }

  const nowMs = Date.now()
  const rooms = hotel.rooms.map(r => {
    const active = r.reservations[0] || null
    let minutesRemaining = null
    if (active?.checkOut) {
      minutesRemaining = Math.max(
        0,
        Math.ceil((new Date(active.checkOut).getTime() - nowMs) / 60000)
      )
    }
    return {
      id: r.id,
      name: r.name,
      type: r.type,
      floorNumber: r.floorNumber,
      status: r.status,
      minutesRemaining,
      expiringSoon: minutesRemaining !== null && minutesRemaining <= 15,
      updatedAt: r.updatedAt,
    }
  })

  const pendingDeliveries = await fetchPendingRoomServiceDeliveries(id)

  const dirtyRooms = rooms.filter(r => r.status === 'CLEANING')
  const availableRooms = rooms.filter(r => r.status === 'AVAILABLE')
  const occupiedRooms = rooms.filter(r => r.status === 'OCCUPIED')
  const maintenanceRooms = rooms.filter(r => r.status === 'MAINTENANCE')
  const expiringSoon = rooms.filter(r => r.expiringSoon)

  return reply.send({
    hotel: {
      id: hotel.id,
      name: hotel.name,
    },
    summary: {
      cleaningCount: dirtyRooms.length,
      availableCount: availableRooms.length,
      occupiedCount: occupiedRooms.length,
      maintenanceCount: maintenanceRooms.length,
      expiringSoonCount: expiringSoon.length,
      pendingDeliveriesCount: pendingDeliveries.length,
    },
    rooms,
    dirtyRooms,
    availableRooms,
    occupiedRooms,
    maintenanceRooms,
    expiringSoon,
    pendingDeliveries,
  })
}

// GET /api/v1/hotels/:id/reception-board  — tablero de recepción y asistencia al cliente (RECEPTIONIST u OWNER)
async function handleReceptionBoard(request, reply) {
  const { id } = request.params
  const hotel = await prisma.hotel.findUnique({
    where: { id },
    include: {
      rooms: {
        orderBy: { sortOrder: 'asc' },
        include: {
          reservations: {
            where: { status: { in: ['ACTIVE', 'PENDING_PAYMENT', 'PAYMENT_PENDING_REVIEW'] } },
            orderBy: { checkIn: 'desc' },
            take: 1,
            select: {
              id: true,
              checkIn: true,
              checkOut: true,
              durationHours: true,
              totalAmount: true,
              status: true,
              guest: {
                select: {
                  id: true,
                  fullName: true,
                  phone: true,
                },
              },
              payment: {
                select: {
                  id: true,
                  status: true,
                  gateway: true,
                  gatewayRef: true,
                  amount: true,
                  amountVes: true,
                },
              },
            },
          },
        },
      },
    },
  })

  if (!hotel) return reply.status(404).send({ message: 'Hotel no encontrado' })

  const isOwner = request.user.role === 'OWNER' && hotel.ownerId === request.user.id
  const isReceptionist = request.user.role === 'RECEPTIONIST' && request.user.hotelId === hotel.id
  if (!isOwner && !isReceptionist) {
    return reply.status(403).send({ message: 'Sin permiso para ver el tablero de recepción de este hotel' })
  }

  const nowMs = Date.now()
  const rooms = hotel.rooms.map(r => {
    const active = r.reservations[0] || null
    let minutesRemaining = null
    if (active?.checkOut && active.status === 'ACTIVE') {
      minutesRemaining = Math.max(
        0,
        Math.ceil((new Date(active.checkOut).getTime() - nowMs) / 60000)
      )
    }
    return {
      id: r.id,
      name: r.name,
      type: r.type,
      floorNumber: r.floorNumber,
      status: r.status,
      pricePerHour: Number(r.pricePerHour),
      pricePerNight: Number(r.pricePerNight),
      minutesRemaining,
      expiringSoon: minutesRemaining !== null && minutesRemaining <= 15,
      currentReservation: active
        ? {
            id: active.id,
            status: active.status,
            checkIn: active.checkIn,
            checkOut: active.checkOut,
            durationHours: active.durationHours,
            totalAmount: Number(active.totalAmount),
            guestName: active.guest?.fullName || 'Huésped',
            guestPhone: active.guest?.phone || '',
            payment: active.payment
              ? {
                  ...active.payment,
                  amount: Number(active.payment.amount),
                  amountVes: active.payment.amountVes ? Number(active.payment.amountVes) : null,
                }
              : null,
          }
        : null,
      updatedAt: r.updatedAt,
    }
  })

  const pendingReservations = await prisma.reservation.findMany({
    where: {
      room: { hotelId: id },
      status: { in: ['PENDING_PAYMENT', 'PAYMENT_PENDING_REVIEW'] },
    },
    include: {
      room: { select: { id: true, name: true, type: true } },
      guest: { select: { id: true, fullName: true, phone: true } },
      payment: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
  })

  const pendingPayments = pendingReservations.map(res => ({
    reservationId: res.id,
    roomName: res.room.name,
    guestName: res.guest.fullName,
    guestPhone: res.guest.phone,
    totalUsd: Number(res.totalAmount),
    paymentId: res.payment?.id || null,
    paymentStatus: res.payment?.status || res.status,
    amountVes: res.payment?.amountVes ? Number(res.payment.amountVes) : null,
    gateway: res.payment?.gateway || 'PAGO_MOVIL',
    gatewayRef: res.payment?.gatewayRef || null,
    createdAt: res.createdAt,
  }))

  const pendingDeliveries = await fetchPendingRoomServiceDeliveries(id)
  const normSettings = normalizeHotelSettings(hotel.settings)

  return reply.send({
    hotel: {
      id: hotel.id,
      name: hotel.name,
      slug: hotel.slug,
      address: hotel.address,
      phone: hotel.phone,
      faac: normSettings.faac,
    },
    summary: {
      totalRooms: rooms.length,
      availableCount: rooms.filter(r => r.status === 'AVAILABLE').length,
      occupiedCount: rooms.filter(r => r.status === 'OCCUPIED').length,
      cleaningCount: rooms.filter(r => r.status === 'CLEANING').length,
      pendingPaymentsCount: pendingPayments.length,
      pendingDeliveriesCount: pendingDeliveries.length,
    },
    rooms,
    pendingPayments,
    pendingDeliveries,
  })
}

// GET /api/v1/hotels/:id/dashboard  — vista integral en tiempo real para el propietario
async function handleOwnerDashboard(request, reply) {
  const { id } = request.params
  const hotel = await prisma.hotel.findUnique({
    where: { id },
    include: {
      rooms: {
        orderBy: { sortOrder: 'asc' },
        include: {
          reservations: {
            where: { status: 'ACTIVE' },
            orderBy: { checkIn: 'desc' },
            take: 1,
            select: {
              id: true,
              checkIn: true,
              checkOut: true,
              durationHours: true,
              totalAmount: true,
            },
          },
        },
      },
    },
  })

  if (!hotel || hotel.ownerId !== request.user.id) {
    return reply.status(403).send({ message: 'Sin acceso a este hotel' })
  }

  const now = new Date()
  const startOfDay = getVenezuelaStartOfDay(now)
  const startOfMonth = getVenezuelaStartOfMonth(now)

  const [
    approvedToday,
    approvedMonth,
    pendingPayments,
    recentBankEvents,
    recentReservations,
    recentAccessLogs,
  ] = await prisma.$transaction([
    prisma.payment.findMany({
      where: {
        status: 'APPROVED',
        confirmedAt: { gte: startOfDay },
        reservation: { room: { hotelId: id } },
      },
      select: { amount: true, amountVes: true },
    }),
    prisma.payment.findMany({
      where: {
        status: 'APPROVED',
        confirmedAt: { gte: startOfMonth },
        reservation: { room: { hotelId: id } },
      },
      select: { amount: true, amountVes: true },
    }),
    prisma.payment.count({
      where: {
        status: { in: ['PENDING', 'PENDING_REVIEW'] },
        reservation: { room: { hotelId: id } },
      },
    }),
    prisma.bankEvent.findMany({
      where: { hotelId: id },
      orderBy: { receivedAt: 'desc' },
      take: 20,
    }),
    prisma.reservation.findMany({
      where: { room: { hotelId: id } },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        checkIn: true,
        checkOut: true,
        durationHours: true,
        totalAmount: true,
        currency: true,
        status: true,
        notes: true,
        createdAt: true,
        room: { select: { id: true, name: true, type: true } },
        payment: {
          select: {
            id: true,
            gateway: true,
            gatewayRef: true,
            amount: true,
            amountVes: true,
            status: true,
            confirmedBy: true,
            confirmedAt: true,
            metadata: true,
          },
        },
      },
    }),
    prisma.accessLog.findMany({
      where: {
        accessToken: { reservation: { room: { hotelId: id } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 15,
      select: {
        id: true,
        event: true,
        deviceId: true,
        metadata: true,
        createdAt: true,
        accessToken: {
          select: {
            reservation: { select: { room: { select: { name: true } } } },
          },
        },
      },
    }),
  ])

  const sumUsd = list => list.reduce((acc, p) => acc + Number(p.amount || 0), 0)
  const sumVes = list => list.reduce((acc, p) => acc + Number(p.amountVes || 0), 0)

  const nowMs = Date.now()
  const roomsFormatted = hotel.rooms.map(r => {
    const activeRes = r.reservations[0] || null
    const { reservations, ...roomRest } = r
    let minutesRemaining = null
    if (activeRes?.checkOut) {
      minutesRemaining = Math.max(
        0,
        Math.ceil((new Date(activeRes.checkOut).getTime() - nowMs) / 60000)
      )
    }
    return {
      ...roomRest,
      pricePerHour: Number(r.pricePerHour),
      pricePerNight: Number(r.pricePerNight),
      minutesRemaining,
      expiringSoon: minutesRemaining !== null && minutesRemaining <= 15,
      activeReservation: activeRes
        ? {
            ...activeRes,
            totalAmount: Number(activeRes.totalAmount),
          }
        : null,
    }
  })

  const currentExchangeRate = await getRate({
    fallbackRate: hotel.paymentInfo?.fallbackExchangeRate,
  }).catch(() => null)

  const normSettings = normalizeHotelSettings(hotel.settings)
  const reviewData = computeHotelReviewsData(hotel.settings)
  const pendingDeliveries = await fetchPendingRoomServiceDeliveries(id)

  return reply.send({
    hotel: {
      id: hotel.id,
      name: hotel.name,
      slug: hotel.slug,
      address: hotel.address,
      city: hotel.city,
      latitude: hotel.latitude || 10.4806,
      longitude: hotel.longitude || -66.9036,
      description: hotel.description,
      coverPhoto: hotel.coverPhoto,
      photos: Array.isArray(hotel.photos) ? hotel.photos : [],
      status: hotel.status,
      paymentInfo: hotel.paymentInfo,
      bdvBridgeToken: generateHotelBridgeToken(hotel.id),
      iotHardwareToken: generateHotelIotToken(hotel.id),
      icalFeedToken: generateHotelIcalToken(hotel.id),
      icalFeedUrl: `${env.PUBLIC_APP_URL}${env.API_PREFIX}/integrations/ical/${hotel.id}.ics?key=${generateHotelIcalToken(hotel.id)}`,
      currentExchangeRate,
      faac: normSettings.faac,
      roomServiceMenu: normSettings.roomServiceMenu,
      cleaningStaff: sanitizeStaffList(normSettings.cleaningStaff),
      receptionStaff: sanitizeStaffList(normSettings.receptionStaff),
      rating: reviewData.averageRating,
      reviewsCount: reviewData.reviewsCount,
      reviews: reviewData.reviews,
    },
    iotDevices: listHotelDevices(id),
    metrics: {
      totalRooms: roomsFormatted.length,
      availableRooms: roomsFormatted.filter(r => r.status === 'AVAILABLE').length,
      occupiedRooms: roomsFormatted.filter(r => r.status === 'OCCUPIED').length,
      cleaningRooms: roomsFormatted.filter(r => r.status === 'CLEANING').length,
      expiringSoonRooms: roomsFormatted.filter(r => r.expiringSoon).length,
      pendingDeliveriesCount: pendingDeliveries.length,
      revenueTodayUsd: Math.round(sumUsd(approvedToday) * 100) / 100,
      revenueTodayVes: Math.round(sumVes(approvedToday) * 100) / 100,
      approvedCountToday: approvedToday.length,
      revenueMonthUsd: Math.round(sumUsd(approvedMonth) * 100) / 100,
      revenueMonthVes: Math.round(sumVes(approvedMonth) * 100) / 100,
      pendingReviewCount: pendingPayments,
    },
    rooms: roomsFormatted,
    pendingDeliveries,
    recentAccessLogs: recentAccessLogs.map(l => ({
      id: l.id,
      event: l.event,
      deviceId: l.deviceId,
      roomName: l.accessToken?.reservation?.room?.name || 'N/D',
      metadata: l.metadata,
      createdAt: l.createdAt,
    })),
    recentBankEvents: recentBankEvents.map(ev => ({
      id: ev.id,
      hotelId: ev.hotelId,
      source: ev.source,
      amountVes: Number(ev.amountVes),
      reference: ev.reference,
      payerPhoneMasked: ev.payerPhone ? maskTail(ev.payerPhone, 4) : null,
      payerBank: ev.payerBank || null,
      receivedAt: ev.receivedAt,
      matchedPaymentId: ev.matchedPaymentId,
    })),
    recentReservations: recentReservations.map(({ notes, ...res }) => ({
      ...res,
      kind: notes?.startsWith(ROOM_SERVICE_PREFIX)
        ? 'ROOM_SERVICE'
        : notes?.startsWith(EXTENSION_PREFIX)
          ? 'EXTENSION'
          : 'STAY',
      totalAmount: Number(res.totalAmount),
      payment: res.payment
        ? {
            ...res.payment,
            amount: Number(res.payment.amount),
            amountVes: res.payment.amountVes ? Number(res.payment.amountVes) : null,
            autoVerified: Boolean(res.payment.confirmedBy?.startsWith('system:bank-event:')),
          }
        : null,
    })),
  })
}

module.exports = {
  handleCreate,
  handleListPublic,
  handleGetPublic,
  handleGetMenu,
  handleListOwner,
  handleUpdate,
  handleUpdateOperations,
  handleCreateStaff,
  handleDeleteStaff,
  handleCleaningBoard,
  handleReceptionBoard,
  handleOwnerDashboard,
}
