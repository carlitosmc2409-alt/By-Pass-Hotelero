const { prisma } = require('../../config/database')
const { round2 } = require('../../utils/rates')
const { getVenezuelaParts } = require('../../utils/timezone')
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
  calculateRoiProjection,
  handleGetPlans,
  handleRoiCalculator,
  handleHotelAnalytics,
  handleRunScheduledJobs,
}
