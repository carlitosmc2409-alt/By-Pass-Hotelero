const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') })

const { buildApp } = require('../src/config/app')
const { prisma } = require('../src/config/database')
const env = require('../src/config/env')
const { generateHotelBridgeToken } = require('../src/utils/crypto')
const { ROOM_SERVICE_PREFIX } = require('../src/utils/hotelSettings')
const { recordBankEvent } = require('../src/modules/payments/paymentVerifier')

const HOTEL_ID = '00000000-0000-4000-8000-00000000c501'
const OTHER_HOTEL_ID = '00000000-0000-4000-8000-00000000c502'
const OWNER_ID = '00000000-0000-4000-8000-00000000a501'
const GUEST_ID = '00000000-0000-4000-8000-00000000a502'
const ORDER_ID = '00000000-0000-4000-8000-00000000d501'
const PARENT_RES_ID = '00000000-0000-4000-8000-00000000d502'

describe('Wave 5: Webhook multi-banco, paridad RBAC y límites Zod', () => {
  let app

  before(async () => {
    app = await buildApp()
  })

  after(async () => {
    await app.close()
  })

  test('webhook multi-banco acepta los 5 bancos y todos los sources, devuelve bankCode, omite payerPhone y rechaza bankCode inválido', async () => {
    const origFindFirst = prisma.bankEvent.findFirst
    const origCreate = prisma.bankEvent.create
    const origPayFindMany = prisma.payment.findMany
    const origPayFindFirst = prisma.payment.findFirst

    const createdSources = []
    prisma.bankEvent.findFirst = async () => null
    prisma.payment.findMany = async () => []
    prisma.payment.findFirst = async () => null
    prisma.bankEvent.create = async ({ data }) => {
      createdSources.push(data.source)
      // Simular fila legacy sin columna bankCode retornada por Prisma
      return {
        id: `be-${createdSources.length}`,
        hotelId: data.hotelId,
        source: data.source,
        amountVes: data.amountVes,
        reference: data.reference,
        payerPhone: data.payerPhone,
        receivedAt: new Date(),
      }
    }

    const bridgeToken = generateHotelBridgeToken(HOTEL_ID)
    const cases = [
      { bankCode: '0102', source: 'BDV_NOTIFICATION', amountVes: 100.5, reference: '10000001' },
      { bankCode: '0134', source: 'BANESCO_NOTIFICATION', amountVes: 200.5, reference: '10000002' },
      { bankCode: '0105', source: 'MERCANTIL_NOTIFICATION', amountVes: 300.5, reference: '10000003' },
      { bankCode: '0108', source: 'PROVINCIAL_NOTIFICATION', amountVes: 400.5, reference: '10000004' },
      { bankCode: '0191', source: 'BNC_NOTIFICATION', amountVes: 500.5, reference: '10000005' },
      { bankCode: '0134', source: 'BANK_API_WEBHOOK', amountVes: 600.5, reference: '10000006' },
      { bankCode: undefined, source: 'SIMULATED', amountVes: 700.5, reference: '10000007' },
    ]

    try {
      for (const c of cases) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/payments/webhook/bdv-notification',
          headers: { 'x-hotel-bridge-token': bridgeToken },
          payload: {
            hotelId: HOTEL_ID,
            ...(c.bankCode ? { bankCode: c.bankCode } : {}),
            source: c.source,
            amountVes: c.amountVes,
            reference: c.reference,
            payerPhone: '04121234567',
          },
        })
        assert.strictEqual(res.statusCode, 201, `Falló caso ${c.source}/${c.bankCode}: ${res.body}`)
        const body = res.json()
        assert.strictEqual(body.bankCode, c.bankCode || '0102')
        assert.strictEqual(body.payerPhone, undefined)
        assert.strictEqual(body.reference, c.reference)
      }

      assert.deepStrictEqual(createdSources, [
        'BDV_NOTIFICATION',
        'BANESCO_NOTIFICATION',
        'MERCANTIL_NOTIFICATION',
        'PROVINCIAL_NOTIFICATION',
        'BNC_NOTIFICATION',
        'BANK_API_WEBHOOK',
        'SIMULATED',
      ])

      const invalidBank = await app.inject({
        method: 'POST',
        url: '/api/v1/payments/webhook/bdv-notification',
        headers: { 'x-hotel-bridge-token': bridgeToken },
        payload: {
          hotelId: HOTEL_ID,
          bankCode: '9999',
          amountVes: 100,
          reference: '12345678',
        },
      })
      assert.strictEqual(invalidBank.statusCode, 422)

      const invalidSource = await app.inject({
        method: 'POST',
        url: '/api/v1/payments/webhook/bdv-notification',
        headers: { 'x-hotel-bridge-token': bridgeToken },
        payload: {
          hotelId: HOTEL_ID,
          bankCode: '0134',
          source: 'UNKNOWN_SOURCE',
          amountVes: 100,
          reference: '12345678',
        },
      })
      assert.strictEqual(invalidSource.statusCode, 422)

      // Verificar bloqueo de SIMULATED en producción
      const origIsProd = env.isProd
      env.isProd = () => true
      try {
        const prodSim = await app.inject({
          method: 'POST',
          url: '/api/v1/payments/webhook/bdv-notification',
          headers: { 'x-hotel-bridge-token': bridgeToken },
          payload: {
            hotelId: HOTEL_ID,
            source: 'SIMULATED',
            amountVes: 100,
            reference: '12345678',
          },
        })
        assert.strictEqual(prodSim.statusCode, 403)
      } finally {
        env.isProd = origIsProd
      }
    } finally {
      prisma.bankEvent.findFirst = origFindFirst
      prisma.bankEvent.create = origCreate
      prisma.payment.findMany = origPayFindMany
      prisma.payment.findFirst = origPayFindFirst
    }
  })

  test('recordBankEvent resuelve source desde el adaptador y rechaza débito saliente con 422', async () => {
    const origFindFirst = prisma.bankEvent.findFirst
    const origCreate = prisma.bankEvent.create
    const origPayFindMany = prisma.payment.findMany
    const origPayFindFirst = prisma.payment.findFirst

    let createCalls = 0
    let lastCreatedData = null
    prisma.bankEvent.findFirst = async () => null
    prisma.payment.findMany = async () => []
    prisma.payment.findFirst = async () => null
    prisma.bankEvent.create = async ({ data }) => {
      createCalls++
      lastCreatedData = data
      return { id: 'be-resolved', ...data, receivedAt: new Date() }
    }

    try {
      await assert.rejects(
        () => recordBankEvent({
          hotelId: HOTEL_ID,
          rawText: 'Banesco: Pago enviado Bs. 500,00 Ref 12345678',
        }),
        (err) => {
          assert.strictEqual(err.statusCode, 422)
          assert.match(err.message, /débito o transferencia saliente/i)
          return true
        }
      )
      assert.strictEqual(createCalls, 0)

      // Crédito entrante Banesco sin source explícito debe persistirse como BANESCO_NOTIFICATION
      const credit = await recordBankEvent({
        hotelId: HOTEL_ID,
        rawText: 'Banesco: Recibiste un Pago Movil por Bs. 500,00 Ref 87654321 de 0414-1234567',
      })
      assert.strictEqual(createCalls, 1)
      assert.strictEqual(lastCreatedData.source, 'BANESCO_NOTIFICATION')
      assert.strictEqual(credit.bankEvent.source, 'BANESCO_NOTIFICATION')

      // Si el caller provee amountVes y reference explícitos, no bloquea el registro
      await recordBankEvent({
        hotelId: HOTEL_ID,
        rawText: 'Banesco: Pago enviado Bs. 500,00 Ref 12345678',
        amountVes: 500,
        reference: '12345678',
      })
      assert.strictEqual(createCalls, 2)
    } finally {
      prisma.bankEvent.findFirst = origFindFirst
      prisma.bankEvent.create = origCreate
      prisma.payment.findMany = origPayFindMany
      prisma.payment.findFirst = origPayFindFirst
    }
  })

  test('handleDeliverRoomServiceOrder permite RECEPTIONIST del mismo hotel y rechaza 403 a otro hotel', async () => {
    const origFindUnique = prisma.reservation.findUnique
    const origPaymentUpdate = prisma.payment.update

    let updatedMeta = null
    prisma.reservation.findUnique = async ({ where }) => {
      if (where.id !== ORDER_ID) return null
      return {
        id: ORDER_ID,
        guestId: GUEST_ID,
        notes: `${ROOM_SERVICE_PREFIX}${PARENT_RES_ID}|${JSON.stringify({ items: [{ id: 'agua', qty: 1 }], guestNote: 'en puerta' })}`,
        room: {
          id: 'room-1',
          name: 'Suite 101',
          hotelId: HOTEL_ID,
          hotel: { id: HOTEL_ID, ownerId: OWNER_ID },
        },
        payment: {
          id: 'pay-rs-1',
          status: 'APPROVED',
          metadata: { deliveryStatus: 'PENDING_DELIVERY' },
        },
      }
    }
    prisma.payment.update = async ({ data }) => {
      updatedMeta = data.metadata
      return { id: 'pay-rs-1', metadata: data.metadata }
    }

    const sameHotelRecToken = app.jwt.sign({ id: 'rec-1', role: 'RECEPTIONIST', hotelId: HOTEL_ID })
    const otherHotelRecToken = app.jwt.sign({ id: 'rec-2', role: 'RECEPTIONIST', hotelId: OTHER_HOTEL_ID })

    try {
      const denied = await app.inject({
        method: 'PATCH',
        url: `/api/v1/reservations/${ORDER_ID}/deliver-order`,
        headers: { authorization: `Bearer ${otherHotelRecToken}` },
      })
      assert.strictEqual(denied.statusCode, 403)
      assert.strictEqual(updatedMeta, null)

      const allowed = await app.inject({
        method: 'PATCH',
        url: `/api/v1/reservations/${ORDER_ID}/deliver-order`,
        headers: { authorization: `Bearer ${sameHotelRecToken}` },
      })
      assert.strictEqual(allowed.statusCode, 200)
      assert.strictEqual(allowed.json().deliveryStatus, 'DELIVERED_PASATURNO')
      assert.strictEqual(updatedMeta.deliveredByRole, 'RECEPTIONIST')
    } finally {
      prisma.reservation.findUnique = origFindUnique
      prisma.payment.update = origPaymentUpdate
    }
  })

  test('roomServiceOrderSchema rechaza >20 items con 422', async () => {
    const guestToken = app.jwt.sign({ id: GUEST_ID, role: 'GUEST' })
    const items = Array.from({ length: 21 }, (_, i) => ({ id: `item-${i}`, qty: 1 }))

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/reservations/${PARENT_RES_ID}/room-service`,
      headers: { authorization: `Bearer ${guestToken}` },
      payload: { items },
    })
    assert.strictEqual(res.statusCode, 422)
  })

  test('hotels valida paymentInfo.bank contra BANK_CODES, acota fallbackExchangeRate y limita roomServiceMenu a 100 items', async () => {
    const ownerToken = app.jwt.sign({ id: OWNER_ID, role: 'OWNER' })

    const invalidBank = await app.inject({
      method: 'POST',
      url: '/api/v1/hotels',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Hotel Test',
        address: 'Av. Principal 123',
        city: 'Caracas',
        paymentInfo: {
          bank: '9999',
          phone: '04121234567',
          idNumber: 'V-12345678',
        },
      },
    })
    assert.strictEqual(invalidBank.statusCode, 422)

    const excessiveRate = await app.inject({
      method: 'POST',
      url: '/api/v1/hotels',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Hotel Test',
        address: 'Av. Principal 123',
        city: 'Caracas',
        paymentInfo: {
          bank: '0134',
          phone: '04121234567',
          idNumber: 'V-12345678',
          fallbackExchangeRate: 1000001,
        },
      },
    })
    assert.strictEqual(excessiveRate.statusCode, 422)

    const oversizedMenu = Array.from({ length: 101 }, (_, i) => ({
      id: `menu-${i}`,
      name: `Producto ${i}`,
      priceUsd: 5,
    }))
    const menuRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/hotels/${HOTEL_ID}/operations`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { roomServiceMenu: oversizedMenu },
    })
    assert.strictEqual(menuRes.statusCode, 422)
  })
})
