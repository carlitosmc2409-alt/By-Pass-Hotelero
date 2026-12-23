const { prisma } = require('../../config/database')
const { round2 } = require('../../utils/rates')
const { getVenezuelaParts, VET_OFFSET_MS } = require('../../utils/timezone')
const { ROOM_SERVICE_PREFIX, EXTENSION_PREFIX } = require('../../utils/hotelSettings')
const {
  expireUnpaidReservations,
  expireReservations,
  autoReleaseCleaningRooms,
  cleanExpiredOtps,
  cleanExpiredRefreshTokens,
} = require('../../utils/cron')
const { z } = require('zod')

/**
 * Catálogo comercial canónico StayPass SaaS (Venezuela -> LATAM).
 * Fuente única de verdad para app web, página comercial y propuestas B2B.
 */
const SAAS_PLANS = [
  {
    id: 'starter',
    name: 'Starter Sin Hardware',
    monthlyUsd: 39,
    pricePerExtraRoomUsd: 2.5,
    includedRooms: 15,
    recommendedFor: 'Posadas, moteles y hoteles boutique (8–15 habitaciones)',
    hardwareRequired: false,
    directBookingCommissionPct: 0,
    marketplaceDiscoveryCommissionPct: 10,
    features: [
      'PMS web + móvil en tiempo real (Propietario, Recepción, Limpieza)',
      'Conciliación automática Pago Móvil BDV Zero-Click + Tasa BCV',
      'Check-in por código QR rotativo HMAC (compatible con tablet/lector USB)',
      'Rol Limpieza aislado (Cero finanzas / Cero datos del huésped)',
      'Tablero operativo e integración iCal protegida (Booking / Airbnb)',
    ],
  },
  {
    id: 'pro',
    name: 'Pro Autónoma',
    badge: 'Más Popular',
    monthlyUsd: 89,
    pricePerExtraRoomUsd: 3.5,
    includedRooms: 35,
    recommendedFor: 'Moteles de alta rotación y hoteles con acceso vehicular (16–35 habitaciones)',
    hardwareRequired: false,
    directBookingCommissionPct: 0,
    marketplaceDiscoveryCommissionPct: 8,
    features: [
      'Todo lo del plan Starter',
      'Integración de barreras vehiculares FAAC (E615 / E614 / E680) + Relé IP',
      'Room Service anónimo por esclusa / pasaplatos',
      'Alertas silenciosas ≤15 min + extensión de estadía en 1 toque',
      'Analítica de rotación, RevPAR, fugas evitadas y horas pico VET',
      'Soporte prioritario por WhatsApp',
    ],
  },
  {
    id: 'enterprise',
    name: 'Enterprise / Cadena',
    monthlyUsd: 179,
    pricePerExtraRoomUsd: 3.0,
    includedRooms: 80,
    recommendedFor: 'Cadenas multi-sede y grupos hoteleros',
    hardwareRequired: false,
    directBookingCommissionPct: 0,
    marketplaceDiscoveryCommissionPct: 6,
    features: [
      'Todo lo del plan Pro Autónoma',
      'Multi-sede con tablero consolidado y reportes exportables',
      'Hardware-as-a-Service (HaaS) financiado por carril FAAC',
      'API abierta, webhooks firmados y SLA 99.9%',
      'Onboarding presencial e integración personalizada',
    ],
  },
]

const HAAS_ADDONS = [
  {
    id: 'faac-totem-kit',
    name: 'Kit Tótem Vehicular StayPass (ESP32 + Lector 2D GM65 + Relé Contacto Seco + Mini-UPS)',
    upfrontUsd: 95,
    monthlyUsd: 29,
    purchasePriceUsd: 260,
    notes: 'Compatible con centrales FAAC 615, B614, 620 y B680H vía bornera OPEN-A + GND.',
  },
]

const roiQuerySchema = z.object({
  rooms: z.coerce.number().int().min(1).max(500).default(20),
  avgRateUsd: z.coerce.number().min(5).max(500).default(18),
  turnsPerDay: z.coerce.number().min(0.1).max(8).default(2.0),
  cashLeakagePct: z.coerce.number().min(0).max(25).default(6),
  staffSalaryMonthlyUsd: z.coerce.number().min(50).max(2000).default(220),
  lanes: z.coerce.number().int().min(0).max(10).default(1),
})

/**
 * Fórmula conservadora de ROI mensual para hoteles/moteles en Venezuela.
 */
function calculateRoiProjection({
  rooms,
  avgRateUsd,
  turnsPerDay,
  cashLeakagePct,
  staffSalaryMonthlyUsd,
  lanes,
}) {
  const monthlyStays = Math.round(rooms * turnsPerDay * 30)
  const monthlyGrossUsd = round2(monthlyStays * avgRateUsd)
  const recoveredLeakageUsd = round2(monthlyGrossUsd * (cashLeakagePct / 100))
  // Mejora conservadora de rotación (+8% por check-in 45s vs 8min + extensión 1-toque en sala)
  const rotationLiftUsd = round2(monthlyGrossUsd * 0.08)
  // Ahorro operativo conservador equivalente a 0.5 turno manual por recepción cada 20 habs
  const laborSavingsUsd = round2(Math.max(1, rooms / 20) * 0.5 * staffSalaryMonthlyUsd)

  const plan = rooms <= 15 ? SAAS_PLANS[0] : rooms <= 35 ? SAAS_PLANS[1] : SAAS_PLANS[2]
  const extraRooms = Math.max(0, rooms - plan.includedRooms)
  const softwareMonthlyUsd = round2(plan.monthlyUsd + extraRooms * plan.pricePerExtraRoomUsd)
  const haasMonthlyUsd = round2(lanes * HAAS_ADDONS[0].monthlyUsd)
  const totalStayPassMonthlyUsd = round2(softwareMonthlyUsd + haasMonthlyUsd)

  const totalMonthlyBenefitUsd = round2(recoveredLeakageUsd + rotationLiftUsd + laborSavingsUsd)
  const netMonthlyGainUsd = round2(totalMonthlyBenefitUsd - totalStayPassMonthlyUsd)
  const roiMultiple = totalStayPassMonthlyUsd > 0
    ? round2(totalMonthlyBenefitUsd / totalStayPassMonthlyUsd)
    : 0
  const paybackDays = totalMonthlyBenefitUsd > 0
    ? Math.max(1, Math.ceil((totalStayPassMonthlyUsd / totalMonthlyBenefitUsd) * 30))
    : 30

  return {
    inputs: { rooms, avgRateUsd, turnsPerDay, cashLeakagePct, staffSalaryMonthlyUsd, lanes },
    recommendedPlan: plan.id,
    recommendedPlanName: plan.name,
    monthlyStays,
    monthlyGrossUsd,
    breakdown: {
      recoveredLeakageUsd,
      rotationLiftUsd,
      laborSavingsUsd,
      totalMonthlyBenefitUsd,
      softwareMonthlyUsd,
      haasMonthlyUsd,
      totalStayPassMonthlyUsd,
    },
    netMonthlyGainUsd,
    roiMultiple,
    paybackDays,
    disclaimer: 'Proyección estimada basada en parámetros ingresados; resultados reales dependen de ocupación y operación del hotel.',
  }
}

// GET /api/v1/saas/plans
async function handleGetPlans(_request, reply) {
  return reply.send({
    currency: 'USD',
    billingCycle: 'monthly',
    pilotOffer: '14 días sin riesgo para los primeros 10 hoteles piloto en Venezuela',
    plans: SAAS_PLANS,
    haasAddons: HAAS_ADDONS,
  })
}

// GET /api/v1/saas/roi-calculator
async function handleRoiCalculator(request, reply) {
  const params = roiQuerySchema.parse(request.query || {})
  return reply.send(calculateRoiProjection(params))
}

// GET /api/v1/saas/hotels/:hotelId/analytics  — KPIs reales últimos 30 días para Propietario / Inversionistas
async function handleHotelAnalytics(request, reply) {
  const { hotelId } = request.params
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: {
      id: true,
      name: true,
      ownerId: true,
      rooms: { select: { id: true, name: true, type: true } },
    },
  })

  if (!hotel || hotel.ownerId !== request.user.id) {
    return reply.status(403).send({ message: 'Sin acceso a este hotel' })
  }

  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)

  const [approvedPayments, reservations] = await prisma.$transaction([
    prisma.payment.findMany({
      where: {
        status: 'APPROVED',
        confirmedAt: { gte: since },
        reservation: { room: { hotelId } },
      },
      select: {
        amount: true,
        amountVes: true,
        confirmedBy: true,
        confirmedAt: true,
        gateway: true,
        metadata: true,
      },
    }),
    prisma.reservation.findMany({
      where: {
        createdAt: { gte: since },
        room: { hotelId },
        status: { in: ['ACTIVE', 'COMPLETED', 'EXPIRED'] },
      },
      select: {
        id: true,
        roomId: true,
        durationHours: true,
        totalAmount: true,
        notes: true,
        createdAt: true,
        room: { select: { name: true, type: true } },
      },
    }),
  ])

  const totalRooms = Math.max(1, hotel.rooms.length)
  const revenue30dUsd = round2(approvedPayments.reduce((s, p) => s + Number(p.amount || 0), 0))
  const revenue30dVes = round2(approvedPayments.reduce((s, p) => s + Number(p.amountVes || 0), 0))
  const autoVerifiedCount = approvedPayments.filter(p =>
    String(p.confirmedBy || '').startsWith('system:bank-event:')
  ).length
  const zeroClickCount = approvedPayments.filter(p =>
    p.metadata && typeof p.metadata === 'object' && p.metadata.autoReportedByZeroClick === true
  ).length
  const autoReconciliationPct = approvedPayments.length > 0
    ? round2((autoVerifiedCount / approvedPayments.length) * 100)
    : 0

  const stayReservations = reservations.filter(
    r => !r.notes?.startsWith(ROOM_SERVICE_PREFIX) && !r.notes?.startsWith(EXTENSION_PREFIX)
  )
  const extensionCount = reservations.filter(r => r.notes?.startsWith(EXTENSION_PREFIX)).length
  const roomServiceCount = reservations.filter(r => r.notes?.startsWith(ROOM_SERVICE_PREFIX)).length

  const totalStayHours = stayReservations.reduce((s, r) => s + Number(r.durationHours || 0), 0)
  const avgStayHours = stayReservations.length > 0
    ? round2(totalStayHours / stayReservations.length)
    : 0
  // RevPAR diario promedio últimos 30 días = ingresos totales / (habitaciones × 30 días)
  const revParDailyUsd = round2(revenue30dUsd / (totalRooms * 30))
  const occupancyPct = round2(Math.min(100, (totalStayHours / (totalRooms * 30 * 24)) * 100))

  // Top habitaciones por ingreso en 30 días
  const roomRevenueMap = new Map()
  for (const r of reservations) {
    const key = r.room?.name || r.roomId
    roomRevenueMap.set(key, round2((roomRevenueMap.get(key) || 0) + Number(r.totalAmount || 0)))
  }
  const topRooms = Array.from(roomRevenueMap.entries())
    .map(([roomName, revenueUsd]) => ({ roomName, revenueUsd }))
    .sort((a, b) => b.revenueUsd - a.revenueUsd)
    .slice(0, 5)

  // Distribución horaria de check-ins (zona horaria Venezuela UTC-4)
  const hourCounts = new Array(24).fill(0)
  for (const r of stayReservations) {
    const { hour } = getVenezuelaParts(new Date(r.createdAt))
    hourCounts[hour]++
  }
  const peakHours = hourCounts
    .map((count, hour) => ({ hour, count }))
    .filter(h => h.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)

  // Tiempo ahorrado estimado: 7.25 min por estadía (de 8 min manual a 45 seg autónomo)
  const estimatedMinutesSaved = Math.round(stayReservations.length * 7.25)

  return reply.send({
    hotelId: hotel.id,
    hotelName: hotel.name,
    windowDays: 30,
    totalRooms: hotel.rooms.length,
    revenue30dUsd,
    revenue30dVes,
    revParDailyUsd,
    occupancyPct,
    staysCount: stayReservations.length,
    extensionCount,
    roomServiceCount,
    roomServiceAttachRatePct: stayReservations.length > 0
      ? round2((roomServiceCount / stayReservations.length) * 100)
      : 0,
    avgStayHours,
    approvedPaymentsCount: approvedPayments.length,
    autoVerifiedCount,
    zeroClickCount,
    autoReconciliationPct,
    estimatedHoursSaved: round2(estimatedMinutesSaved / 60),
    topRooms,
    peakHoursVet: peakHours,
  })
}

/**
 * Escapa una celda CSV y neutraliza inyección de fórmulas en hojas de cálculo
 * (Excel / Google Sheets / LibreOffice) prefijando con apóstrofo valores que
 * inicien con =, +, -, @, tab o CR.
 */
function escapeCsvCell(value) {
  if (value === null || value === undefined) return ''
  let str = String(value)
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

function formatVetDateTime(dateValue) {
  if (!dateValue) return ''
  const d = new Date(dateValue)
  if (Number.isNaN(d.getTime())) return ''
  const shifted = new Date(d.getTime() + VET_OFFSET_MS)
  const pad = (n) => String(n).padStart(2, '0')
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`
}

function classifyReservationCategory(notes) {
  if (typeof notes === 'string' && notes.startsWith(ROOM_SERVICE_PREFIX)) return 'ROOM_SERVICE'
  if (typeof notes === 'string' && notes.startsWith(EXTENSION_PREFIX)) return 'EXTENSION'
  return 'STAY'
}

function buildDefaultStarterTrial(hotel) {
  const starter = SAAS_PLANS[0]
  const currentRoomsCount = Array.isArray(hotel.rooms) ? hotel.rooms.length : 0
  const extraRoomsCount = Math.max(0, currentRoomsCount - starter.includedRooms)
  const monthlyAmountUsd = round2(starter.monthlyUsd + extraRoomsCount * starter.pricePerExtraRoomUsd)
  const start = hotel.createdAt ? new Date(hotel.createdAt) : new Date()
  const trialEndsAt = new Date(start.getTime() + 14 * 24 * 60 * 60 * 1000)

  return {
    hotelId: hotel.id,
    hotelName: hotel.name,
    persisted: false,
    status: 'TRIALING',
    billingCycle: 'MONTHLY',
    currency: 'USD',
    planId: starter.id,
    plan: {
      id: starter.id,
      name: starter.name,
      monthlyUsd: starter.monthlyUsd,
      pricePerExtraRoomUsd: starter.pricePerExtraRoomUsd,
      includedRooms: starter.includedRooms,
      recommendedFor: starter.recommendedFor,
      hardwareRequired: starter.hardwareRequired,
      directBookingCommissionPct: starter.directBookingCommissionPct,
      marketplaceDiscoveryCommissionPct: starter.marketplaceDiscoveryCommissionPct,
      features: starter.features,
    },
    currentRoomsCount,
    includedRoomsSnapshot: starter.includedRooms,
    extraRoomsCount,
    monthlyAmountUsd,
    haasAddonId: null,
    haasLanes: 0,
    haasUpfrontUsd: 0,
    haasMonthlyUsd: 0,
    trialEndsAt: trialEndsAt.toISOString(),
    currentPeriodStart: start.toISOString(),
    currentPeriodEnd: trialEndsAt.toISOString(),
    cancelledAt: null,
  }
}

// GET /api/v1/saas/hotels/:hotelId/export.csv?days=30
// Exportación contable/SENIAT en zona horaria Venezuela (UTC-4), sin PII de huéspedes
async function handleHotelExportCsv(request, reply) {
  const { hotelId } = request.params
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { id: true, name: true, ownerId: true },
  })

  if (!hotel || hotel.ownerId !== request.user.id) {
    return reply.status(403).send({ message: 'Sin acceso a este hotel' })
  }

  const rawDays = Number.parseInt(String(request.query?.days ?? '30'), 10)
  const days = Number.isFinite(rawDays) ? Math.min(365, Math.max(1, rawDays)) : 30
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)

  const [approvedPayments, stays] = await prisma.$transaction([
    prisma.payment.findMany({
      where: {
        status: 'APPROVED',
        confirmedAt: { gte: since },
        reservation: { room: { hotelId } },
      },
      select: {
        id: true,
        reservationId: true,
        gateway: true,
        gatewayRef: true,
        amount: true,
        currency: true,
        amountVes: true,
        exchangeRate: true,
        confirmedAt: true,
        confirmedBy: true,
        reservation: {
          select: {
            durationHours: true,
            checkIn: true,
            checkOut: true,
            notes: true,
            room: { select: { name: true, type: true } },
          },
        },
      },
      orderBy: { confirmedAt: 'desc' },
    }),
    prisma.reservation.findMany({
      where: {
        createdAt: { gte: since },
        room: { hotelId },
        status: { in: ['ACTIVE', 'COMPLETED', 'EXPIRED'] },
      },
      select: {
        id: true,
        status: true,
        durationHours: true,
        totalAmount: true,
        currency: true,
        checkIn: true,
        checkOut: true,
        createdAt: true,
        notes: true,
        room: { select: { name: true, type: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
  ])

  const headers = [
    'tipo_registro',
    'fecha_hora_vet',
    'id_registro',
    'id_reserva',
    'categoria',
    'habitacion',
    'tipo_habitacion',
    'estado',
    'duracion_horas',
    'check_in_vet',
    'check_out_vet',
    'metodo_pago',
    'referencia_bancaria',
    'monto_usd',
    'tasa_bcv',
    'monto_ves',
    'verificacion',
  ]

  const rows = [headers.map(escapeCsvCell).join(',')]

  for (const p of approvedPayments) {
    const isAuto = String(p.confirmedBy || '').startsWith('system:bank-event:')
    const row = [
      'PAGO_APROBADO',
      formatVetDateTime(p.confirmedAt),
      p.id,
      p.reservationId,
      classifyReservationCategory(p.reservation?.notes),
      p.reservation?.room?.name || '',
      p.reservation?.room?.type || '',
      'APPROVED',
      p.reservation?.durationHours ?? '',
      formatVetDateTime(p.reservation?.checkIn),
      formatVetDateTime(p.reservation?.checkOut),
      p.gateway || '',
      p.gatewayRef || '',
      round2(Number(p.amount || 0)).toFixed(2),
      p.exchangeRate !== null && p.exchangeRate !== undefined ? Number(p.exchangeRate).toFixed(4) : '',
      p.amountVes !== null && p.amountVes !== undefined ? round2(Number(p.amountVes)).toFixed(2) : '',
      isAuto ? 'AUTO' : 'MANUAL',
    ]
    rows.push(row.map(escapeCsvCell).join(','))
  }

  for (const s of stays) {
    const row = [
      'ESTADIA',
      formatVetDateTime(s.createdAt),
      s.id,
      s.id,
      classifyReservationCategory(s.notes),
      s.room?.name || '',
      s.room?.type || '',
      s.status || '',
      s.durationHours ?? '',
      formatVetDateTime(s.checkIn),
      formatVetDateTime(s.checkOut),
      '',
      '',
      round2(Number(s.totalAmount || 0)).toFixed(2),
      '',
      '',
      '',
    ]
    rows.push(row.map(escapeCsvCell).join(','))
  }

  const safeDate = formatVetDateTime(new Date()).slice(0, 10)
  const safeHotelId = String(hotel.id).replace(/[^a-zA-Z0-9_-]/g, '')
  const csvBody = `\uFEFF${rows.join('\r\n')}\r\n`

  return reply
    .header('Content-Type', 'text/csv; charset=utf-8')
    .header('Content-Disposition', `attachment; filename="staypass-${safeHotelId}-${days}d-${safeDate}.csv"`)
    .header('X-Content-Type-Options', 'nosniff')
    .header('Cache-Control', 'no-store')
    .send(csvBody)
}

// GET /api/v1/saas/hotels/:hotelId/subscription
// Estado de suscripción SaaS del hotel; hace fallback a trial starter si la tabla aún no está migrada/sembrada
async function handleHotelSubscription(request, reply) {
  const { hotelId } = request.params
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: {
      id: true,
      name: true,
      ownerId: true,
      createdAt: true,
      rooms: { select: { id: true } },
    },
  })

  if (!hotel || hotel.ownerId !== request.user.id) {
    return reply.status(403).send({ message: 'Sin acceso a este hotel' })
  }

  try {
    if (!prisma?.subscription?.findUnique) {
      return reply.send(buildDefaultStarterTrial(hotel))
    }

    const sub = await prisma.subscription.findUnique({
      where: { hotelId },
      include: { plan: true },
    })

    if (!sub) {
      return reply.send(buildDefaultStarterTrial(hotel))
    }

    return reply.send({
      id: sub.id,
      hotelId: hotel.id,
      hotelName: hotel.name,
      persisted: true,
      status: sub.status,
      billingCycle: sub.billingCycle,
      currency: sub.currency,
      planId: sub.planId,
      plan: sub.plan
        ? {
            id: sub.plan.id,
            name: sub.plan.name,
            badge: sub.plan.badge || null,
            monthlyUsd: round2(Number(sub.plan.monthlyUsd || 0)),
            pricePerExtraRoomUsd: round2(Number(sub.plan.pricePerExtraRoomUsd || 0)),
            includedRooms: sub.plan.includedRooms,
            recommendedFor: sub.plan.recommendedFor,
            hardwareRequired: Boolean(sub.plan.hardwareRequired),
            directBookingCommissionPct: round2(Number(sub.plan.directBookingCommissionPct || 0)),
            marketplaceDiscoveryCommissionPct: round2(Number(sub.plan.marketplaceDiscoveryCommissionPct || 0)),
            features: Array.isArray(sub.plan.features) ? sub.plan.features : [],
          }
        : null,
      currentRoomsCount: hotel.rooms.length,
      includedRoomsSnapshot: sub.includedRoomsSnapshot,
      extraRoomsCount: sub.extraRoomsCount,
      monthlyAmountUsd: round2(Number(sub.monthlyAmountUsd || 0)),
      haasAddonId: sub.haasAddonId || null,
      haasLanes: sub.haasLanes,
      haasUpfrontUsd: round2(Number(sub.haasUpfrontUsd || 0)),
      haasMonthlyUsd: round2(Number(sub.haasMonthlyUsd || 0)),
      trialEndsAt: sub.trialEndsAt ? new Date(sub.trialEndsAt).toISOString() : null,
      currentPeriodStart: new Date(sub.currentPeriodStart).toISOString(),
      currentPeriodEnd: new Date(sub.currentPeriodEnd).toISOString(),
      cancelledAt: sub.cancelledAt ? new Date(sub.cancelledAt).toISOString() : null,
    })
  } catch (err) {
    console.warn(`[saas] Subscription lookup fallback for hotel ${hotelId}:`, err?.code || err?.message || 'unknown error')
    return reply.send(buildDefaultStarterTrial(hotel))
  }
}

// POST /api/v1/internal/cron — disparador seguro de jobs para despliegues serverless (Vercel / QStash / GitHub Actions)
async function handleRunScheduledJobs(_request, reply) {
  const [unpaid, expired, cleaning] = await Promise.all([
    expireUnpaidReservations(),
    expireReservations(),
    autoReleaseCleaningRooms(),
  ])
  await Promise.all([
    cleanExpiredOtps(),
    cleanExpiredRefreshTokens(),
  ])

  return reply.send({
    ok: true,
    executedAt: new Date().toISOString(),
    expiredUnpaidReservations: unpaid.expiredCount,
    expiredActiveStays: expired.expiredCount,
    autoReleasedCleaningRooms: cleaning.releasedCount,
  })
}

module.exports = {
  SAAS_PLANS,
  HAAS_ADDONS,
  escapeCsvCell,
  calculateRoiProjection,
  handleGetPlans,
  handleRoiCalculator,
  handleHotelAnalytics,
  handleHotelExportCsv,
  handleHotelSubscription,
  handleRunScheduledJobs,
}
