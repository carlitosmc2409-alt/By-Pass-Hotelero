const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') })

const { buildApp } = require('../src/config/app')
const { prisma } = require('../src/config/database')
const {
  forgotPasswordSchema,
  resetPasswordSchema,
  loginReceptionistSchema,
  loginCleaningSchema,
} = require('../src/modules/auth/auth.schema')
const roomsController = require('../src/modules/rooms/rooms.controller')
const { validateRateSanity, getRate, setRateFetcher } = require('../src/utils/rates')
const { sendWhatsAppOtp } = require('../src/utils/whatsapp')

function withEnv(overrides, fn) {
  const previous = {}
  for (const [key, value] of Object.entries(overrides)) {
    previous[key] = Object.prototype.hasOwnProperty.call(process.env, key)
      ? process.env[key]
      : undefined
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    })
}

describe('Wave 3: Auth, Rooms, Meta WhatsApp, Rate Bounds & DB Singleton', () => {
  let app

  before(async () => {
    app = await buildApp()
  })

  after(async () => {
    await app.close()
  })

  test('database.js expone singleton globalThis.__staypassPrisma', () => {
    assert.ok(globalThis.__staypassPrisma)
    assert.strictEqual(prisma, globalThis.__staypassPrisma)
  })

  test('forgotPasswordSchema normaliza email (trim + lowercase) y rechaza inválidos', () => {
    const parsed = forgotPasswordSchema.parse({ email: '  OWNER@Hotel.COM  ' })
    assert.strictEqual(parsed.email, 'owner@hotel.com')

    assert.throws(() => forgotPasswordSchema.parse({ email: 'no-es-email' }))
    assert.throws(() => forgotPasswordSchema.parse({}))
  })

  test('resetPasswordSchema exige contraseña fuerte (min 10, mayúscula, número, especial) y código de 6 dígitos', () => {
    const ok = resetPasswordSchema.parse({
      email: '  Admin@Hotel.VE ',
      code: ' 123456 ',
      newPassword: 'StrongPassword1!',
    })
    assert.deepStrictEqual(ok, {
      email: 'admin@hotel.ve',
      code: '123456',
      newPassword: 'StrongPassword1!',
    })

    // Débil de 8 caracteres debe fallar
    assert.throws(() =>
      resetPasswordSchema.parse({
        email: 'admin@hotel.ve',
        code: '123456',
        newPassword: 'Pass12!@',
      })
    )
    // Sin carácter especial
    assert.throws(() =>
      resetPasswordSchema.parse({
        email: 'admin@hotel.ve',
        code: '123456',
        newPassword: 'StrongPassword1',
      })
    )
    // Sin mayúscula
    assert.throws(() =>
      resetPasswordSchema.parse({
        email: 'admin@hotel.ve',
        code: '123456',
        newPassword: 'strongpassword1!',
      })
    )
    // Sin dígito
    assert.throws(() =>
      resetPasswordSchema.parse({
        email: 'admin@hotel.ve',
        code: '123456',
        newPassword: 'StrongPassword!!',
      })
    )
    // Código inválido
    assert.throws(() =>
      resetPasswordSchema.parse({
        email: 'admin@hotel.ve',
        code: '12345',
        newPassword: 'StrongPassword1!',
      })
    )
    assert.throws(() =>
      resetPasswordSchema.parse({
        email: 'admin@hotel.ve',
        code: '12ab56',
        newPassword: 'StrongPassword1!',
      })
    )
  })

  test('loginReceptionistSchema exige min 8 y loginCleaningSchema mantiene PIN min 4', () => {
    assert.throws(() =>
      loginReceptionistSchema.parse({ username: 'juan.recepcion', password: '1234' })
    )
    assert.doesNotThrow(() =>
      loginReceptionistSchema.parse({ username: 'juan.recepcion', password: 'Recepcion2026*' })
    )
    assert.doesNotThrow(() =>
      loginCleaningSchema.parse({ alias: 'camarera1', pin: '1234' })
    )
  })

  test('validateRateSanity rechaza no finitos, <=0 y saltos >50% respecto a referencia', () => {
    assert.strictEqual(validateRateSanity(45.5, null), true)
    assert.strictEqual(validateRateSanity(60, 40), true) // +50% exacto permitido
    assert.strictEqual(validateRateSanity(20, 40), true) // -50% exacto permitido
    assert.strictEqual(validateRateSanity(60.01, 40), false) // >+50% rechazado
    assert.strictEqual(validateRateSanity(19.99, 40), false) // <-50% rechazado
    assert.strictEqual(validateRateSanity(400, 40), false)
    assert.strictEqual(validateRateSanity(0, 40), false)
    assert.strictEqual(validateRateSanity(-10, 40), false)
    assert.strictEqual(validateRateSanity(NaN, 40), false)
    assert.strictEqual(validateRateSanity(Infinity, 40), false)
    assert.strictEqual(validateRateSanity('', 40), false)
    assert.strictEqual(validateRateSanity(null, 40), false)
  })

  test('getRate rechaza outlier externo (>50%) y usa fallbackRate', async () => {
    const origWarn = console.warn
    console.warn = () => {}
    try {
      setRateFetcher(async () => 250)
      const rate = await getRate({ fallbackRate: 40, forceLive: true })
      assert.strictEqual(rate, 40)
    } finally {
      console.warn = origWarn
      setRateFetcher(async () => {
        throw new Error('offline test fetcher')
      })
    }
  })

  test('whatsapp Meta provider envía payload Graph API v21.0 válido', async () => {
    const origFetch = global.fetch
    let capturedUrl = null
    let capturedOptions = null

    global.fetch = async (url, options) => {
      capturedUrl = url
      capturedOptions = options
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: 'wamid.HBgMtest123' }] }),
      }
    }

    try {
      await withEnv(
        {
          NODE_ENV: 'test',
          WHATSAPP_PROVIDER: 'meta',
          META_WHATSAPP_TOKEN: 'meta-test-token',
          META_PHONE_NUMBER_ID: '123456789012345',
          META_GRAPH_API_VERSION: undefined,
        },
        async () => {
          const res = await sendWhatsAppOtp('+584121234567', '654321', 'PHONE_VERIFICATION')
          assert.deepStrictEqual(res, {
            success: true,
            provider: 'meta',
            messageId: 'wamid.HBgMtest123',
          })
        }
      )

      assert.strictEqual(
        capturedUrl,
        'https://graph.facebook.com/v21.0/123456789012345/messages'
      )
      assert.strictEqual(capturedOptions.method, 'POST')
      assert.strictEqual(capturedOptions.headers.Authorization, 'Bearer meta-test-token')
      const body = JSON.parse(capturedOptions.body)
      assert.strictEqual(body.messaging_product, 'whatsapp')
      assert.strictEqual(body.recipient_type, 'individual')
      assert.strictEqual(body.to, '584121234567')
      assert.strictEqual(body.type, 'text')
      assert.strictEqual(body.text.preview_url, false)
      assert.ok(body.text.body.includes('654321'))
    } finally {
      global.fetch = origFetch
    }
  })

  test('whatsapp Meta provider falla explícitamente sin credenciales fuera de dev y no loguea OTP', async () => {
    const origLog = console.log
    const logs = []
    console.log = (...args) => logs.push(args.join(' '))

    try {
      await withEnv(
        {
          NODE_ENV: 'test',
          WHATSAPP_PROVIDER: 'meta',
          META_WHATSAPP_TOKEN: undefined,
          META_PHONE_NUMBER_ID: undefined,
        },
        async () => {
          await assert.rejects(
            () => sendWhatsAppOtp('+584121234567', '998877', 'LOGIN'),
            /Credenciales de Meta WhatsApp incompletas/
          )
        }
      )
      assert.strictEqual(logs.some(line => line.includes('998877')), false)
    } finally {
      console.log = origLog
    }
  })

  test('whatsapp Meta provider propaga error HTTP 502 sin filtrar OTP ni token', async () => {
    const origFetch = global.fetch
    global.fetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: { code: 190, message: 'Invalid OAuth access token' } }),
    })

    try {
      await withEnv(
        {
          NODE_ENV: 'test',
          WHATSAPP_PROVIDER: 'meta',
          META_WHATSAPP_TOKEN: 'secret-token-value',
          META_PHONE_NUMBER_ID: '1234567890',
        },
        async () => {
          await assert.rejects(
            () => sendWhatsAppOtp('+584121234567', '112233', 'PASSWORD_RESET'),
            (err) => {
              assert.strictEqual(err.statusCode, 502)
              assert.ok(err.message.includes('HTTP 401'))
              assert.strictEqual(err.message.includes('112233'), false)
              assert.strictEqual(err.message.includes('secret-token-value'), false)
              return true
            }
          )
        }
      )
    } finally {
      global.fetch = origFetch
    }
  })

  test('rooms.handleGetOne filtra habitaciones DISABLED / hoteles inactivos y omite lockDeviceId y ownerId', async () => {
    const origFindFirst = prisma.room.findFirst
    let capturedArgs = null
    prisma.room.findFirst = async (args) => {
      capturedArgs = args
      return null
    }

    let statusCode = 200
    let payload = null
    const reply = {
      status(code) {
        statusCode = code
        return this
      },
      send(body) {
        payload = body
        return body
      },
    }

    try {
      await roomsController.handleGetOne(
        { params: { id: '00000000-0000-4000-8000-000000000101' } },
        reply
      )
      assert.strictEqual(statusCode, 404)
      assert.deepStrictEqual(payload, { message: 'Habitación no encontrada' })
      assert.deepStrictEqual(capturedArgs.where.status, { not: 'DISABLED' })
      assert.deepStrictEqual(capturedArgs.where.hotel, { status: 'ACTIVE' })
      assert.strictEqual(capturedArgs.select.lockDeviceId, undefined)
      assert.strictEqual(capturedArgs.select.hotel.select.ownerId, undefined)
      assert.strictEqual(capturedArgs.select.hotel.select.name, true)
    } finally {
      prisma.room.findFirst = origFindFirst
    }
  })

  test('Rutas auth retornan 422 ante payloads malformados de reset y forgot password', async () => {
    const resForgotEmpty = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/forgot-password',
      payload: {},
    })
    assert.strictEqual(resForgotEmpty.statusCode, 422)

    const resForgotBadEmail = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/forgot-password',
      payload: { email: 'not-an-email' },
    })
    assert.strictEqual(resForgotBadEmail.statusCode, 422)

    const resResetWeakPwd = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reset-password',
      payload: {
        email: 'owner@hotel.com',
        code: '123456',
        newPassword: 'WeakPass',
      },
    })
    assert.strictEqual(resResetWeakPwd.statusCode, 422)

    const resResetBadCode = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reset-password',
      payload: {
        email: 'owner@hotel.com',
        code: '12345X',
        newPassword: 'StrongPassword1!',
      },
    })
    assert.strictEqual(resResetBadCode.statusCode, 422)

    const resReceptionShortPwd = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/receptionist/login',
      payload: {
        username: 'juan.recepcion',
        password: '1234',
      },
    })
    assert.strictEqual(resReceptionShortPwd.statusCode, 422)
  })
})
