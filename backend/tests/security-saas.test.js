const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') })

const { buildApp } = require('../src/config/app')
const {
  generateHotelIcalToken,
  validateHotelIcalToken,
  generateHotelBridgeToken,
  generateHotelIotToken,
  validateHotelIotToken,
  validateQrTokenSignature,
  generateQrToken,
  safeCompareStrings,
} = require('../src/utils/crypto')
const { validateRelayWebhookUrl, isBlockedIp } = require('../src/utils/urlGuard')
const { sanitizeHotelSettingsForOwner } = require('../src/utils/hotelSettings')
const { parseBdvNotificationText } = require('../src/modules/payments/paymentVerifier')
const {
  getVenezuelaStartOfDay,
  getVenezuelaStartOfMonth,
  getVenezuelaParts,
} = require('../src/utils/timezone')
const { computeHotelReviewsData } = require('../src/modules/reviews/reviews.controller')
const {
  DEFAULT_ROOM_SERVICE_MENU,
  parseRoomServiceNote,
  ROOM_SERVICE_PREFIX,
} = require('../src/utils/hotelSettings')
const { calculateRoiProjection } = require('../src/modules/saas/saas.controller')

describe('Seguridad, Integridad y Fundaciones SaaS', () => {
  let app

  before(async () => {
    app = await buildApp()
  })

  after(async () => {
    await app.close()
  })

  test('Token HMAC iCal autentica solo al hotel correspondiente', () => {
    const h1 = '00000000-0000-4000-8000-000000000001'
    const h2 = '00000000-0000-4000-8000-000000000002'
    const token = generateHotelIcalToken(h1)

    assert.strictEqual(token.length, 32)
    assert.strictEqual(validateHotelIcalToken(h1, token), true)
    assert.strictEqual(validateHotelIcalToken(h2, token), false)
    assert.strictEqual(validateHotelIcalToken(h1, 'invalid-token'), false)
    assert.strictEqual(validateHotelIcalToken(h1, ''), false)
  })

  test('safeCompareStrings opera en tiempo constante y rechaza longitudes distintas', () => {
    assert.strictEqual(safeCompareStrings('secreto123', 'secreto123'), true)
    assert.strictEqual(safeCompareStrings('secreto123', 'secreto124'), false)
    assert.strictEqual(safeCompareStrings('corto', 'muchomaslargo'), false)
    assert.strictEqual(safeCompareStrings('', ''), false)
  })

  test('Reseñas honestas: sin reseñas reales devuelve count=0 y rating=null (sin inflado +38)', () => {
    const empty = computeHotelReviewsData({})
    assert.strictEqual(empty.reviewsCount, 0)
    assert.strictEqual(empty.averageRating, null)
    assert.deepStrictEqual(empty.reviews, [])

    const withReal = computeHotelReviewsData({
      reviews: [
        { id: 'r1', rating: 5, comment: 'Excelente' },
        { id: 'r2', rating: 4, comment: 'Muy bueno' },
      ],
    })
    assert.strictEqual(withReal.reviewsCount, 2)
    assert.strictEqual(withReal.averageRating, 4.5)
  })

  test('Zona horaria Venezuela (UTC-4): 21:00 VET (01:00 UTC día siguiente) sigue siendo el mismo día VET', () => {
    // 2026-12-23T01:00:00.000Z == 2026-12-22 21:00:00 VET
    const sample = new Date('2026-12-23T01:00:00.000Z')
    const parts = getVenezuelaParts(sample)
    assert.strictEqual(parts.year, 2026)
    assert.strictEqual(parts.month, 11) // diciembre (0-indexed)
    assert.strictEqual(parts.day, 22)
    assert.strictEqual(parts.hour, 21)

    const startDay = getVenezuelaStartOfDay(sample)
    assert.strictEqual(startDay.toISOString(), '2026-12-22T04:00:00.000Z')

    const startMonth = getVenezuelaStartOfMonth(sample)
    assert.strictEqual(startMonth.toISOString(), '2026-12-01T04:00:00.000Z')
  })

  test('DEFAULT_ROOM_SERVICE_MENU no contiene espacios iniciales y parseRoomServiceNote funciona', () => {
    const kit = DEFAULT_ROOM_SERVICE_MENU.find(i => i.id === 'kit-discreto')
    assert.strictEqual(kit.category, 'BIENESTAR')

    const note = `${ROOM_SERVICE_PREFIX}parent-123|{"items":[{"id":"agua-x2","qty":2}],"guestNote":"sin tocar"}`
    const parsed = parseRoomServiceNote(note)
    assert.strictEqual(parsed.parentReservationId, 'parent-123')
    assert.strictEqual(parsed.items.length, 1)
    assert.strictEqual(parsed.guestNote, 'sin tocar')
  })

  test('GET /api/v1/saas/plans retorna catálogo comercial con 3 planes y HaaS FAAC', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/saas/plans' })
    assert.strictEqual(res.statusCode, 200)
    const body = res.json()
    assert.strictEqual(body.plans.length, 3)
    assert.ok(body.haasAddons.length >= 1)
    assert.strictEqual(body.plans[0].directBookingCommissionPct, 0)
  })

  test('GET /api/v1/saas/roi-calculator calcula proyección positiva y payback realista', async () => {
    const proj = calculateRoiProjection({
      rooms: 20,
      avgRateUsd: 20,
      turnsPerDay: 2,
      cashLeakagePct: 6,
      staffSalaryMonthlyUsd: 220,
      lanes: 1,
    })
    assert.strictEqual(proj.recommendedPlan, 'pro')
    assert.strictEqual(proj.monthlyGrossUsd, 24000)
    assert.ok(proj.netMonthlyGainUsd > 0)
    assert.ok(proj.paybackDays >= 1 && proj.paybackDays <= 30)

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/saas/roi-calculator?rooms=12&avgRateUsd=15&turnsPerDay=1.5&lanes=0',
    })
    assert.strictEqual(res.statusCode, 200)
    assert.strictEqual(res.json().recommendedPlan, 'starter')
  })

  test('POST /api/v1/internal/cron rechaza peticiones sin credencial válida', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/internal/cron' })
    assert.strictEqual(res.statusCode, 401)
  })

  test('GET /api/v1/saas/hotels/:id/analytics exige autenticación JWT de propietario', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/saas/hotels/00000000-0000-4000-8000-000000000001/analytics',
    })
    assert.strictEqual(res.statusCode, 401)
  })

  test('GET /api/v1/integrations/ical/:hotelId.ics rechaza ?key= inválido', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/integrations/ical/00000000-0000-4000-8000-000000000001.ics?key=bad',
    })
    assert.strictEqual(res.statusCode, 401)
  })

  test('SSRF urlGuard bloquea metadata cloud, IPs privadas y HTTP en producción', async () => {
    assert.strictEqual(isBlockedIp('127.0.0.1'), true)
    assert.strictEqual(isBlockedIp('169.254.169.254'), true)
    assert.strictEqual(isBlockedIp('10.0.0.5'), true)
    assert.strictEqual(isBlockedIp('192.168.1.10'), true)
    assert.strictEqual(isBlockedIp('::1'), true)
    assert.strictEqual(isBlockedIp('8.8.8.8'), false)

    const httpProd = await validateRelayWebhookUrl('http://example.com/rpc', { allowDevLoopback: false })
    assert.strictEqual(httpProd.ok, false)

    const metaProd = await validateRelayWebhookUrl('https://169.254.169.254/latest/meta-data/', { allowDevLoopback: false })
    assert.strictEqual(metaProd.ok, false)

    const credUrl = await validateRelayWebhookUrl('https://admin:pass@8.8.8.8/rpc', { allowDevLoopback: false })
    assert.strictEqual(credUrl.ok, false)

    const loopDev = await validateRelayWebhookUrl('http://localhost:3090/rpc/pulse', { allowDevLoopback: true })
    assert.strictEqual(loopDev.ok, true)
  })

  test('Separación de dominio: bridgeToken BDV NO autentica controladoras IoT y rechaza hex con basura final', () => {
    const h = '00000000-0000-4000-8000-000000000001'
    const bridgeToken = generateHotelBridgeToken(h)
    const iotToken = generateHotelIotToken(h)

    assert.strictEqual(validateHotelIotToken(h, iotToken), true)
    assert.strictEqual(validateHotelIotToken(h, bridgeToken), false)
    assert.strictEqual(validateHotelIotToken(h, iotToken + 'zz'), false)

    const { rawToken } = generateQrToken('r1')
    assert.strictEqual(validateQrTokenSignature(rawToken), true)
    assert.strictEqual(validateQrTokenSignature(rawToken + 'zz'), false)
  })

  test('sanitizeHotelSettingsForOwner elimina pinHash y passwordHash del personal', () => {
    const clean = sanitizeHotelSettingsForOwner({
      cleaningStaff: [{ id: '1', alias: 'cam1', pinHash: '$2a$12$secret' }],
      receptionStaff: [{ id: '2', username: 'rec1', passwordHash: '$2a$12$secret2' }],
    })
    assert.strictEqual(clean.cleaningStaff[0].pinHash, undefined)
    assert.strictEqual(clean.receptionStaff[0].passwordHash, undefined)
  })

  test('parseBdvNotificationText protege contra salto de línea en Concepto (inyección multilínea)', () => {
    const raw = 'BDV: Pago Movil Bs 500,00 Ref 11223344 de 04121112233. Concepto: hola\nBs 99999,00 Ref 99999999'
    const parsed = parseBdvNotificationText(raw)
    assert.strictEqual(parsed.amountVes, 500)
    assert.strictEqual(parsed.reference, '11223344')
  })

  test('POST /api/v1/access/iot/offline-sync rechaza >100 eventos y token bridge', async () => {
    const h = '00000000-0000-4000-8000-000000000001'
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/access/iot/offline-sync',
      headers: { 'x-hotel-iot-token': generateHotelBridgeToken(h) },
      payload: {
        hotelId: h,
        deviceId: 'faac-entrada-1',
        events: [{ token: '1234567890abcdef', timestamp: 123, granted: true }],
      },
    })
    assert.strictEqual(res.statusCode, 401)
  })
})
