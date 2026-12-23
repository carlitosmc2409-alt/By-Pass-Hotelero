/**
 * Seed idempotente de planes comerciales StayPass SaaS (tabla `plans`).
 *
 * Fuente canónica sincronizada verbatim con `SAAS_PLANS` y `HAAS_ADDONS` en:
 *   backend/src/modules/saas/saas.controller.js
 *
 * Uso (requiere únicamente DATABASE_URL):
 *   node prisma/seed-plans.js
 */

const path = require('path')
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') })
require('dotenv').config()

const { PrismaClient } = require('@prisma/client')

const SAAS_PLANS = [
  {
    id: 'starter',
    name: 'Starter Sin Hardware',
    badge: null,
    monthlyUsd: '39.00',
    pricePerExtraRoomUsd: '2.50',
    includedRooms: 15,
    recommendedFor: 'Posadas, moteles y hoteles boutique (8–15 habitaciones)',
    hardwareRequired: false,
    directBookingCommissionPct: '0.00',
    marketplaceDiscoveryCommissionPct: '10.00',
    features: [
      'PMS web + móvil en tiempo real (Propietario, Recepción, Limpieza)',
      'Conciliación automática Pago Móvil BDV Zero-Click + Tasa BCV',
      'Check-in por código QR rotativo HMAC (compatible con tablet/lector USB)',
      'Rol Limpieza aislado (Cero finanzas / Cero datos del huésped)',
      'Tablero operativo e integración iCal protegida (Booking / Airbnb)',
    ],
    isActive: true,
    sortOrder: 1,
  },
  {
    id: 'pro',
    name: 'Pro Autónoma',
    badge: 'Más Popular',
    monthlyUsd: '89.00',
    pricePerExtraRoomUsd: '3.50',
    includedRooms: 35,
    recommendedFor: 'Moteles de alta rotación y hoteles con acceso vehicular (16–35 habitaciones)',
    hardwareRequired: false,
    directBookingCommissionPct: '0.00',
    marketplaceDiscoveryCommissionPct: '8.00',
    features: [
      'Todo lo del plan Starter',
      'Integración de barreras vehiculares FAAC (E615 / E614 / E680) + Relé IP',
      'Room Service anónimo por esclusa / pasaplatos',
      'Alertas silenciosas ≤15 min + extensión de estadía en 1 toque',
      'Analítica de rotación, RevPAR, fugas evitadas y horas pico VET',
      'Soporte prioritario por WhatsApp',
    ],
    isActive: true,
    sortOrder: 2,
  },
  {
    id: 'enterprise',
    name: 'Enterprise / Cadena',
    badge: null,
    monthlyUsd: '179.00',
    pricePerExtraRoomUsd: '3.00',
    includedRooms: 80,
    recommendedFor: 'Cadenas multi-sede y grupos hoteleros',
    hardwareRequired: false,
    directBookingCommissionPct: '0.00',
    marketplaceDiscoveryCommissionPct: '6.00',
    features: [
      'Todo lo del plan Pro Autónoma',
      'Multi-sede con tablero consolidado y reportes exportables',
      'Hardware-as-a-Service (HaaS) financiado por carril FAAC',
      'API abierta, webhooks firmados y SLA 99.9%',
      'Onboarding presencial e integración personalizada',
    ],
    isActive: true,
    sortOrder: 3,
  },
]

// Referencia de add-ons HaaS (mapeados en `subscriptions.haasAddonId`, `haasUpfrontUsd`, `haasMonthlyUsd`)
const HAAS_ADDONS = [
  {
    id: 'faac-totem-kit',
    name: 'Kit Tótem Vehicular StayPass (ESP32 + Lector 2D GM65 + Relé Contacto Seco + Mini-UPS)',
    upfrontUsd: '95.00',
    monthlyUsd: '29.00',
    purchasePriceUsd: '260.00',
    notes: 'Compatible con centrales FAAC 615, B614, 620 y B680H vía bornera OPEN-A + GND.',
  },
]

async function seedPlans(prismaClient) {
  const results = []
  for (const plan of SAAS_PLANS) {
    const saved = await prismaClient.plan.upsert({
      where: { id: plan.id },
      update: {
        name: plan.name,
        badge: plan.badge,
        monthlyUsd: plan.monthlyUsd,
        pricePerExtraRoomUsd: plan.pricePerExtraRoomUsd,
        includedRooms: plan.includedRooms,
        recommendedFor: plan.recommendedFor,
        hardwareRequired: plan.hardwareRequired,
        directBookingCommissionPct: plan.directBookingCommissionPct,
        marketplaceDiscoveryCommissionPct: plan.marketplaceDiscoveryCommissionPct,
        features: plan.features,
        isActive: plan.isActive,
        sortOrder: plan.sortOrder,
      },
      create: plan,
    })
    results.push(saved)
  }
  return results
}

async function main() {
  const prisma = new PrismaClient()
  try {
    console.log('🌱 Sincronizando catálogo de planes StayPass SaaS...')
    const seeded = await seedPlans(prisma)
    for (const p of seeded) {
      console.log(`✅ Plan upsert: ${p.id} — ${p.name} ($${p.monthlyUsd}/mes, ${p.includedRooms} habs incluidas)`)
    }
    console.log(`🎉 ${seeded.length} planes sincronizados correctamente.`)
  } finally {
    await prisma.$disconnect()
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ Error ejecutando seed-plans:', err)
    process.exitCode = 1
  })
}

module.exports = { SAAS_PLANS, HAAS_ADDONS, seedPlans }
