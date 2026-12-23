const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') })

const { buildApp } = require('../src/config/app')
const { prisma } = require('../src/config/database')
const { writeAuditLog, sanitizeAuditValue } = require('../src/utils/audit')
const {
  MAX_DEVICES_PER_HOTEL,
  STALE_TTL_MS,
  DB_WRITE_THROTTLE_MS,
  recordDeviceHeartbeat,
  recordDeviceHeartbeatPersistent,
  recordDevicePulse,
  listHotelDevices,
  listHotelDevicesPersistent,
} = require('../src/utils/iotRegistry')
const { escapeCsvCell } = require('../src/modules/saas/saas.controller')

describe('Wave 3: Persistencia serverless-safe, Auditoría, CSV y Suscripciones', () => {
  let app

  before(async () => {
    app = await buildApp()
  })

  after(async () => {
    await app.close()
  })

  test('iotRegistry limita a 50 dispositivos por hotel y descarta entradas >1h', () => {
    const originalNow = Date.now
    let fakeNow = 1_700_000_000_000
    Date.now = () => fakeNow

    try {
      const hotelId = '00000000-0000-4000-8000-00000000w301'
      for (let i = 0; i < 65; i++) {
        fakeNow += 100
        recordDeviceHeartbeat({
          hotelId,
          deviceId: `esp32-${String(i).padStart(3, '0')}`,
          zone: 'FAAC_ENTRY',
        })
      }

      const capped = listHotelDevices(hotelId)
      assert.strictEqual(capped.length, MAX_DEVICES_PER_HOTEL)
      assert.strictEqual(capped.length, 50)
      assert.strictEqual(capped.some((d) => d.deviceId === 'esp32-000'), false)
      assert.strictEqual(capped.some((d) => d.deviceId === 'esp32-014'), false)
      assert.strictEqual(capped.some((d) => d.deviceId === 'esp32-015'), true)
      assert.strictEqual(capped.some((d) => d.deviceId === 'esp32-064'), true)

      // Avanzar > 1 hora: todas las entradas antiguas deben purgarse
      fakeNow += STALE_TTL_MS + 1000
      recordDevicePulse({ hotelId, deviceId: 'esp32-fresh' })
      const afterEvict = listHotelDevices(hotelId)
      assert.strictEqual(afterEvict.length, 1)
      assert.strictEqual(afterEvict[0].deviceId, 'esp32-fresh')

      // Avanzar otra hora sin actividad: lista vacía
      fakeNow += STALE_TTL_MS + 1000
      assert.deepStrictEqual(listHotelDevices(hotelId), [])
    } finally {
      Date.now = originalNow
    }
  })

  test('iotRegistry persiste con throttling (30s o cambio de estado) y hace fallback seguro', async () => {
    const originalNow = Date.now
    const originalUpsert = prisma.iotDevice.upsert
    const originalFindMany = prisma.iotDevice.findMany
    let fakeNow = 1_700_000_500_000
    Date.now = () => fakeNow

    let upsertCalls = 0
    prisma.iotDevice.upsert = async () => {
      upsertCalls++
      return {}
    }

    try {
      const hotelId = '00000000-0000-4000-8000-00000000w302'
      await recordDeviceHeartbeatPersistent({ hotelId, deviceId: 'dev-1', relayState: 'OPEN_NO', uptimeSec: 10 })
      assert.strictEqual(upsertCalls, 1)

      // Mismo estado dentro de 30s -> no escribe en BD
      fakeNow += 5000
      await recordDeviceHeartbeatPersistent({ hotelId, deviceId: 'dev-1', relayState: 'OPEN_NO', uptimeSec: 15 })
      assert.strictEqual(upsertCalls, 1)

      // Cambio de estado dentro de 30s -> escribe de inmediato
      fakeNow += 5000
      await recordDeviceHeartbeatPersistent({ hotelId, deviceId: 'dev-1', relayState: 'PULSED', uptimeSec: 20 })
      assert.strictEqual(upsertCalls, 2)

      // Mismo estado tras >= 30s -> escribe de nuevo
      fakeNow += DB_WRITE_THROTTLE_MS
      await recordDeviceHeartbeatPersistent({ hotelId, deviceId: 'dev-1', relayState: 'PULSED', uptimeSec: 50 })
      assert.strictEqual(upsertCalls, 3)

      // Si BD falla, ni escritura ni lectura lanzan excepción
      prisma.iotDevice.upsert = async () => {
        throw Object.assign(new Error('relation "iot_devices" does not exist'), { code: 'P2021' })
      }
      prisma.iotDevice.findMany = async () => {
        throw Object.assign(new Error('DB unreachable'), { code: 'P1001' })
      }

      const fallbackRes = await recordDeviceHeartbeatPersistent({
        hotelId,
        deviceId: 'dev-1',
        relayState: 'ERROR',
      })
      assert.strictEqual(fallbackRes.relayState, 'ERROR')

      const listFallback = await listHotelDevicesPersistent(hotelId)
      assert.strictEqual(listFallback.length, 1)
      assert.strictEqual(listFallback[0].deviceId, 'dev-1')
    } finally {
      Date.now = originalNow
      prisma.iotDevice.upsert = originalUpsert
      prisma.iotDevice.findMany = originalFindMany
    }
  })

  test('escapeCsvCell neutraliza inyección de fórmulas y escapa comas/comillas', () => {
    assert.strictEqual(escapeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0")
    assert.strictEqual(escapeCsvCell('+1'), "'+1")
    assert.strictEqual(escapeCsvCell('-2'), "'-2")
    assert.strictEqual(escapeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)")
    assert.strictEqual(escapeCsvCell('\t=1+1'), "'\t=1+1")
    assert.strictEqual(escapeCsvCell('\r=1+1'), "\"'\r=1+1\"")
    assert.strictEqual(escapeCsvCell('Suite 101'), 'Suite 101')
    assert.strictEqual(escapeCsvCell('Suite "VIP", Piso 2'), '"Suite ""VIP"", Piso 2"')
    assert.strictEqual(escapeCsvCell('=1+1,2'), "\"'=1+1,2\"")
    assert.strictEqual(escapeCsvCell(null), '')
    assert.strictEqual(escapeCsvCell(undefined), '')
  })

  test('GET /api/v1/saas/hotels/:id/export.csv exige autenticación JWT (401)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/saas/hotels/00000000-0000-4000-8000-000000000001/export.csv',
    })
    assert.strictEqual(res.statusCode, 401)
  })

  test('GET /api/v1/saas/hotels/:id/subscription exige autenticación JWT (401)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/saas/hotels/00000000-0000-4000-8000-000000000001/subscription',
    })
    assert.strictEqual(res.statusCode, 401)
  })

  test('export.csv y subscription aplican aislamiento OWNER, clamping de días, BOM UTF-8, UTC-4 y fallback trial', async () => {
    const ownerId = '00000000-0000-4000-8000-00000000aa01'
    const otherOwnerId = '00000000-0000-4000-8000-00000000aa02'
    const hotelId = '00000000-0000-4000-8000-00000000bb01'
    const ownerToken = app.jwt.sign({ id: ownerId, role: 'OWNER' })
    const otherOwnerToken = app.jwt.sign({ id: otherOwnerId, role: 'OWNER' })
    const guestToken = app.jwt.sign({ id: 'g-1', role: 'GUEST' })

    const origHotelFind = prisma.hotel.findUnique
    const origTx = prisma.$transaction
    const origSubFind = prisma.subscription.findUnique

    prisma.hotel.findUnique = async ({ where }) => {
      if (where.id !== hotelId) return null
      return {
        id: hotelId,
        name: 'Hotel Prueba',
        ownerId,
        createdAt: new Date('2026-12-01T12:00:00.000Z'),
        rooms: [{ id: 'r1' }, { id: 'r2' }],
      }
    }
    prisma.$transaction = async () => ([
      [
        {
          id: 'pay-1',
          reservationId: 'res-1',
          gateway: 'PAGO_MOVIL',
          gatewayRef: '=SUM(1,2)',
          amount: 25,
          currency: 'USD',
          amountVes: 1000,
          exchangeRate: 40,
          confirmedAt: new Date('2026-12-23T01:00:00.000Z'), // 2026-12-22 21:00:00 VET
          confirmedBy: 'system:bank-event:be-1',
          reservation: {
            durationHours: 4,
            checkIn: new Date('2026-12-23T01:00:00.000Z'),
            checkOut: new Date('2026-12-23T05:00:00.000Z'),
            notes: null,
            room: { name: '+Suite A', type: 'SUITE' },
          },
        },
      ],
      [
        {
          id: 'res-1',
          status: 'ACTIVE',
          durationHours: 4,
          totalAmount: 25,
          currency: 'USD',
          checkIn: new Date('2026-12-23T01:00:00.000Z'),
          checkOut: new Date('2026-12-23T05:00:00.000Z'),
          createdAt: new Date('2026-12-23T01:00:00.000Z'),
          notes: 'ROOM_SERVICE_OF:parent|secret note',
          room: { name: '+Suite A', type: 'SUITE' },
        },
      ],
    ])
    prisma.subscription.findUnique = async () => {
      throw Object.assign(new Error('table subscriptions missing'), { code: 'P2021' })
    }

    try {
      // Otro propietario y huésped rechazados con 403
      const deniedOwner = await app.inject({
        method: 'GET',
        url: `/api/v1/saas/hotels/${hotelId}/export.csv`,
        headers: { authorization: `Bearer ${otherOwnerToken}` },
      })
      assert.strictEqual(deniedOwner.statusCode, 403)

      const deniedGuest = await app.inject({
        method: 'GET',
        url: `/api/v1/saas/hotels/${hotelId}/subscription`,
        headers: { authorization: `Bearer ${guestToken}` },
      })
      assert.strictEqual(deniedGuest.statusCode, 403)

      // Exportación CSV válida con clamping de días=999 -> 365d
      const csvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/saas/hotels/${hotelId}/export.csv?days=999`,
        headers: { authorization: `Bearer ${ownerToken}` },
      })
      assert.strictEqual(csvRes.statusCode, 200)
      assert.match(csvRes.headers['content-type'], /text\/csv;\s*charset=utf-8/i)
      assert.match(csvRes.headers['content-disposition'], /365d/)
      assert.ok(csvRes.body.startsWith('\uFEFF'))
      assert.ok(csvRes.body.includes('2026-12-22 21:00:00'))
      assert.ok(csvRes.body.includes('"\'=SUM(1,2)"'))
      assert.ok(csvRes.body.includes("'+Suite A"))
      assert.ok(csvRes.body.includes('ROOM_SERVICE'))
      assert.strictEqual(csvRes.body.includes('secret note'), false)

      // Suscripción con tabla no migrada retorna trial starter limpio
      const subRes = await app.inject({
        method: 'GET',
        url: `/api/v1/saas/hotels/${hotelId}/subscription`,
        headers: { authorization: `Bearer ${ownerToken}` },
      })
      assert.strictEqual(subRes.statusCode, 200)
      const sub = subRes.json()
      assert.strictEqual(sub.persisted, false)
      assert.strictEqual(sub.planId, 'starter')
      assert.strictEqual(sub.status, 'TRIALING')
      assert.strictEqual(sub.monthlyAmountUsd, 39)
    } finally {
      prisma.hotel.findUnique = origHotelFind
      prisma.$transaction = origTx
      prisma.subscription.findUnique = origSubFind
    }
  })

  test('writeAuditLog falla de forma segura sin lanzar si la BD no está disponible y mapea acciones/PII', async () => {
    const origCreate = prisma.auditLog.create
    let captured = null

    try {
      // Caso 1: BD caída / tabla no migrada
      prisma.auditLog.create = async () => {
        throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'P1001' })
      }
      const failedResult = await writeAuditLog({
        hotelId: '00000000-0000-4000-8000-000000000001',
        actorType: 'OWNER',
        actorId: 'owner-1',
        actorRole: 'OWNER',
        action: 'PAYMENT_MANUAL_CONFIRM',
        entityType: 'Payment',
        entityId: 'pay-1',
      })
      assert.strictEqual(failedResult, null)

      // Caso 2: mapeo de alias de acción y sanitización de PII/secretos
      prisma.auditLog.create = async ({ data }) => {
        captured = data
        return { id: 'audit-1', ...data }
      }
      await writeAuditLog({
        hotelId: '00000000-0000-4000-8000-000000000001',
        actorType: 'RECEPTIONIST',
        actorId: 'rec-1',
        actorRole: 'RECEPTIONIST',
        action: 'PAYMENT_MANUAL_CONFIRM',
        entityType: 'Payment',
        entityId: 'pay-2',
        reason: 'Contingencia BDV',
        beforeJson: { status: 'PENDING_REVIEW', rawText: 'secreto', payerPhone: '+584120000000', passwordHash: 'x' },
        afterJson: { status: 'APPROVED', guestName: 'Juan Perez', tokenHash: 'abc' },
      })

      assert.strictEqual(captured.actorType, 'HOTEL_MEMBER')
      assert.strictEqual(captured.action, 'PAYMENT_CONFIRMED_MANUAL')
      assert.strictEqual(captured.metadata.requestedAction, 'PAYMENT_MANUAL_CONFIRM')
      assert.strictEqual(captured.metadata.before.status, 'PENDING_REVIEW')
      assert.strictEqual(captured.metadata.before.rawText, undefined)
      assert.strictEqual(captured.metadata.before.payerPhone, undefined)
      assert.strictEqual(captured.metadata.before.passwordHash, undefined)
      assert.strictEqual(captured.metadata.after.guestName, undefined)
      assert.strictEqual(captured.metadata.after.tokenHash, undefined)

      const sanitized = sanitizeAuditValue({ ok: true, cedula: 'V-12345678', nested: { qr: 'raw', amount: 10 } })
      assert.strictEqual(sanitized.cedula, undefined)
      assert.strictEqual(sanitized.nested.qr, undefined)
      assert.strictEqual(sanitized.nested.amount, 10)
    } finally {
      prisma.auditLog.create = origCreate
    }
  })
})
