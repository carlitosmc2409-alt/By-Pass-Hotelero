const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')

const {
  ALL_STEPS,
  DISCRETE_GUEST_LABEL,
  clampBatchSize,
  parseCliArgs,
  parseVetEventDay,
  extractReferenceLast6,
  mapLegacyStaff,
  parseLegacyReservationKind,
  extractOtpMigration,
  runBackfill,
} = require('../prisma/backfill-v2')

function matchesFilter(value, condition) {
  if (condition === undefined) return true
  if (condition !== null && typeof condition === 'object' && !(condition instanceof Date) && !Array.isArray(condition)) {
    if ('gt' in condition && !(value !== null && value !== undefined && value > condition.gt)) return false
    if ('in' in condition && !condition.in.includes(value)) return false
    if ('not' in condition) {
      if (condition.not === null) {
        if (value === null || value === undefined) return false
      } else if (value === null || value === undefined || value === condition.not) {
        return false
      }
    }
    if ('startsWith' in condition) {
      if (typeof value !== 'string' || !value.startsWith(condition.startsWith)) return false
    }
    return true
  }
  if (condition === null) return value === null || value === undefined
  return value === condition
}

function matchesWhere(row, where) {
  if (!where) return true
  for (const [key, condition] of Object.entries(where)) {
    if (key === 'OR') {
      if (!condition.some((sub) => matchesWhere(row, sub))) return false
      continue
    }
    if (key === 'AND') {
      if (!condition.every((sub) => matchesWhere(row, sub))) return false
      continue
    }
    if (!matchesFilter(row[key], condition)) return false
  }
  return true
}

function applySelect(row, select, db) {
  if (!select) return { ...row }
  const out = {}
  for (const [key, spec] of Object.entries(select)) {
    if (!spec) continue
    if (spec === true) {
      out[key] = row[key]
      continue
    }
    if (key === 'subscription' && row.__table === 'hotels') {
      const sub = db.subscriptions.find((s) => s.hotelId === row.id) || null
      out[key] = sub ? applySelect(sub, spec.select, db) : null
      continue
    }
    if (key === 'room' && row.__table === 'reservations') {
      const room = db.rooms.find((r) => r.id === row.roomId) || null
      out[key] = room ? applySelect(room, spec.select, db) : null
      continue
    }
    if (key === 'reservation' && (row.__table === 'payments' || row.__table === 'accessTokens')) {
      const res = db.reservations.find((r) => r.id === row.reservationId) || null
      out[key] = res ? applySelect(res, spec.select, db) : null
      continue
    }
    if (key === 'accessToken' && row.__table === 'accessLogs') {
      const tok = db.accessTokens.find((t) => t.id === row.accessTokenId) || null
      out[key] = tok ? applySelect(tok, spec.select, db) : null
      continue
    }
    out[key] = row[key]
  }
  return out
}

function sortByIdAsc(rows) {
  return [...rows].sort((a, b) => (a.id > b.id ? 1 : a.id < b.id ? -1 : 0))
}

function createFakePrisma(seed) {
  const db = {
    plans: seed.plans.map((r) => ({ ...r, __table: 'plans' })),
    subscriptions: seed.subscriptions.map((r) => ({ ...r, __table: 'subscriptions' })),
    owners: seed.owners.map((r) => ({ ...r, __table: 'owners' })),
    hotels: seed.hotels.map((r) => ({ ...r, __table: 'hotels' })),
    hotelMembers: seed.hotelMembers.map((r) => ({ ...r, __table: 'hotelMembers' })),
    rooms: seed.rooms.map((r) => ({ ...r, __table: 'rooms' })),
    reservations: seed.reservations.map((r) => ({ ...r, __table: 'reservations' })),
    reviews: seed.reviews.map((r) => ({ ...r, __table: 'reviews' })),
    payments: seed.payments.map((r) => ({ ...r, __table: 'payments' })),
    bankEvents: seed.bankEvents.map((r) => ({ ...r, __table: 'bankEvents' })),
    otpCodes: seed.otpCodes.map((r) => ({ ...r, __table: 'otpCodes' })),
    accessTokens: seed.accessTokens.map((r) => ({ ...r, __table: 'accessTokens' })),
    accessLogs: seed.accessLogs.map((r) => ({ ...r, __table: 'accessLogs' })),
  }

  const writeCounts = {
    create: 0,
    upsert: 0,
    update: 0,
    updateMany: 0,
  }

  function makeModel(tableName, uniqueChecks = []) {
    return {
      async findMany({ where, select, orderBy, take } = {}) {
        let rows = db[tableName].filter((row) => matchesWhere(row, where))
        if (orderBy?.id === 'asc') rows = sortByIdAsc(rows)
        if (typeof take === 'number') rows = rows.slice(0, take)
        return rows.map((row) => applySelect(row, select, db))
      },
      async count({ where } = {}) {
        return db[tableName].filter((row) => matchesWhere(row, where)).length
      },
      async create({ data }) {
        writeCounts.create += 1
        for (const check of uniqueChecks) {
          if (check(db[tableName], data)) {
            const err = new Error('Unique constraint failed')
            err.code = 'P2002'
            throw err
          }
        }
        const record = {
          id: data.id || crypto.randomUUID(),
          deletedAt: null,
          ...data,
          __table: tableName,
        }
        db[tableName].push(record)
        return { ...record }
      },
      async upsert() {
        writeCounts.upsert += 1
        throw new Error('upsert should not be called')
      },
      async update({ where, data }) {
        writeCounts.update += 1
        const idx = db[tableName].findIndex((row) => row.id === where.id)
        if (idx === -1) throw new Error(`Record not found in ${tableName}`)
        db[tableName][idx] = { ...db[tableName][idx], ...data }
        return { ...db[tableName][idx] }
      },
      async updateMany() {
        writeCounts.updateMany += 1
        throw new Error('updateMany should not be called')
      },
      async aggregate({ where, _count, _avg }) {
        const rows = db[tableName].filter((row) => matchesWhere(row, where))
        const result = {}
        if (_count?._all) result._count = { _all: rows.length }
        if (_avg?.rating) {
          const avg = rows.length > 0
            ? rows.reduce((sum, r) => sum + Number(r.rating), 0) / rows.length
            : null
          result._avg = { rating: avg }
        }
        return result
      },
    }
  }

  return {
    db,
    writeCounts,
    plan: makeModel('plans'),
    subscription: makeModel('subscriptions', [
      (rows, data) => rows.some((r) => r.hotelId === data.hotelId),
    ]),
    owner: makeModel('owners'),
    hotel: makeModel('hotels'),
    hotelMember: makeModel('hotelMembers', [
      (rows, data) => rows.some((r) => r.hotelId === data.hotelId && r.alias === data.alias),
      (rows, data) => Boolean(data.id) && rows.some((r) => r.id === data.id),
    ]),
    room: makeModel('rooms'),
    reservation: makeModel('reservations'),
    review: makeModel('reviews', [
      (rows, data) => rows.some((r) => r.reservationId === data.reservationId),
    ]),
    payment: makeModel('payments'),
    bankEvent: makeModel('bankEvents'),
    otpCode: makeModel('otpCodes'),
    accessToken: makeModel('accessTokens'),
    accessLog: makeModel('accessLogs'),
  }
}

function buildSeedFixture() {
  const cleaningHash = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy'
  const receptionHash = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWz'
  const secretPhone = '+584149998877'
  const secretEmail = 'owner-secret@staypass.test'
  const secretOtp = '482910'
  const secretRawText = 'BDV Pago Movil recibido Bs 1500 ref 0012345678 tel 04125551122 V12345678'

  const proRooms = Array.from({ length: 16 }, (_, i) => ({
    id: `room-b-${String(i + 1).padStart(2, '0')}`,
    hotelId: 'hotel-b',
    name: `Suite ${i + 1}`,
    deletedAt: null,
  }))

  return {
    secrets: [cleaningHash, receptionHash, secretPhone, secretEmail, secretOtp, secretRawText, 'V12345678'],
    data: {
      plans: [
        { id: 'starter', monthlyUsd: '39.00', pricePerExtraRoomUsd: '2.50', includedRooms: 15 },
        { id: 'pro', monthlyUsd: '89.00', pricePerExtraRoomUsd: '3.50', includedRooms: 35 },
      ],
      subscriptions: [],
      owners: [
        { id: 'owner-1', email: secretEmail },
      ],
      hotels: [
        {
          id: 'hotel-a',
          ratingAvg: null,
          reviewsCount: 0,
          deletedAt: null,
          settings: {
            cleaningStaff: [
              {
                id: 'staff-clean-1',
                name: 'Maria Gomez',
                alias: ' Maria_01 ',
                pinHash: cleaningHash,
                active: true,
                createdAt: '2026-10-01T12:00:00.000Z',
              },
              {
                id: 'staff-clean-dup',
                name: 'Maria Duplicada',
                alias: 'maria_01',
                pinHash: cleaningHash,
                active: true,
              },
              {
                id: 'staff-clean-plain',
                name: 'Invalido Plaintext',
                alias: 'bad_pin',
                pinHash: '1234',
                active: true,
              },
            ],
            receptionStaff: [
              {
                id: 'staff-rec-1',
                name: 'Luis Perez',
                username: 'Recep_Norte',
                email: 'Recep@Hotel.local',
                phone: '+584141112233',
                passwordHash: receptionHash,
                active: true,
              },
            ],
            reviews: [
              {
                id: 'rev-1',
                reservationId: 'res-stay-1',
                guestName: 'Carlos Perez Completo',
                rating: 5,
                tags: ['Limpio', 'Discreto'],
                comment: 'Excelente estadia',
                roomName: '101',
                createdAt: '2026-11-10T02:00:00.000Z',
              },
              {
                id: 'rev-bad-rating',
                reservationId: 'res-stay-2',
                guestName: 'Otro Huesped',
                rating: 9,
                comment: 'Rating invalido',
              },
              {
                id: 'rev-orphan',
                reservationId: 'res-missing-999',
                rating: 4,
                comment: 'Sin reserva',
              },
              {
                id: 'rev-no-guest',
                reservationId: 'res-no-guest',
                rating: 4,
                comment: 'Sin guestId',
              },
              {
                id: 'rev-cross-tenant',
                reservationId: 'res-hotel-b',
                rating: 5,
                comment: 'De otro hotel',
              },
            ],
          },
        },
        {
          id: 'hotel-b',
          ratingAvg: null,
          reviewsCount: 0,
          deletedAt: null,
          // JSON malformado deliberado para probar cuarentena sin crash
          settings: '{malformed-json',
        },
      ],
      hotelMembers: [],
      rooms: [
        { id: 'room-a-1', hotelId: 'hotel-a', name: '101', deletedAt: null },
        ...proRooms,
      ],
      reservations: [
        { id: 'res-stay-1', guestId: 'guest-1', roomId: 'room-a-1', kind: 'STAY', parentReservationId: null, notes: null },
        { id: 'res-stay-2', guestId: 'guest-2', roomId: 'room-a-1', kind: 'STAY', parentReservationId: null, notes: 'Llegada tarde' },
        { id: 'res-no-guest', guestId: null, roomId: 'room-a-1', kind: 'STAY', parentReservationId: null, notes: null },
        { id: 'res-ext-1', guestId: 'guest-1', roomId: 'room-a-1', kind: 'STAY', parentReservationId: null, notes: 'EXTENSION_OF:res-stay-1' },
        { id: 'res-rs-1', guestId: 'guest-1', roomId: 'room-a-1', kind: 'STAY', parentReservationId: null, notes: 'ROOM_SERVICE_OF:res-stay-1|{"items":[{"id":"agua-x2"}]}' },
        { id: 'res-ext-orphan', guestId: 'guest-1', roomId: 'room-a-1', kind: 'STAY', parentReservationId: null, notes: 'EXTENSION_OF:does-not-exist' },
        { id: 'res-hotel-b', guestId: 'guest-3', roomId: 'room-b-01', kind: 'STAY', parentReservationId: null, notes: null },
      ],
      reviews: [],
      payments: [
        { id: 'pay-1', reservationId: 'res-stay-1', hotelId: null, gatewayRef: '0012-3456-7890', referenceLast6: null },
        { id: 'pay-2', reservationId: 'res-stay-2', hotelId: null, gatewayRef: '12345', referenceLast6: null },
      ],
      bankEvents: [
        {
          id: 'be-1',
          bankCode: '',
          reference: '000099887766',
          referenceLast6: null,
          // 2026-12-23T02:30Z corresponde a 2026-12-22 22:30 VET (UTC-4)
          receivedAt: new Date('2026-12-23T02:30:00.000Z'),
          eventDay: null,
          rawText: secretRawText,
        },
        {
          id: 'be-2',
          bankCode: '0134',
          reference: '55443322',
          referenceLast6: null,
          // 2026-12-23T04:00Z corresponde a 2026-12-23 00:00 VET (UTC-4)
          receivedAt: new Date('2026-12-23T04:00:00.000Z'),
          eventDay: null,
          rawText: secretRawText,
        },
      ],
      otpCodes: [
        {
          id: 'otp-email',
          purpose: 'PASSWORD_RESET',
          channel: 'WHATSAPP',
          phone: 'OWNER-SECRET@staypass.test',
          recipient: null,
          code: secretOtp,
          ownerId: null,
        },
        {
          id: 'otp-wa',
          purpose: 'LOGIN',
          channel: 'WHATSAPP',
          phone: secretPhone,
          recipient: null,
          code: '654321',
          ownerId: null,
        },
      ],
      accessTokens: [
        { id: 'tok-1', reservationId: 'res-stay-1' },
      ],
      accessLogs: [
        { id: 'log-1', accessTokenId: 'tok-1', hotelId: null },
        { id: 'log-denied-no-token', accessTokenId: null, hotelId: null },
      ],
    },
  }
}

function createCapturingLogger() {
  const lines = []
  return {
    lines,
    log(msg) {
      lines.push(String(msg))
    },
  }
}

describe('backfill-v2 pure helpers', () => {
  test('parseCliArgs handles flags, clamping and rejects invalid values', () => {
    assert.deepStrictEqual(parseCliArgs([]), {
      dryRun: false,
      batchSize: 50,
      only: [...ALL_STEPS],
    })
    assert.deepStrictEqual(
      parseCliArgs(['--dry-run', '--batch-size=9999', '--only=subscriptions,members']),
      {
        dryRun: true,
        batchSize: 500,
        only: ['members', 'subscriptions'],
      }
    )
    assert.strictEqual(clampBatchSize(0), 1)
    assert.strictEqual(clampBatchSize(-5), 1)
    assert.strictEqual(clampBatchSize(501), 500)
    assert.strictEqual(clampBatchSize('abc'), 50)
    assert.throws(() => parseCliArgs(['--only=unknown_step']), /Unknown backfill step/)
    assert.throws(() => parseCliArgs(['--batch-size=nope']), /Invalid --batch-size/)
    assert.throws(() => parseCliArgs(['--wat']), /Unknown flag/)
  })

  test('parseVetEventDay shifts instants into fixed America/Caracas (UTC-4) calendar day', () => {
    const lateEveningVet = parseVetEventDay(new Date('2026-12-23T02:30:00.000Z'))
    assert.strictEqual(lateEveningVet.toISOString(), '2026-12-22T00:00:00.000Z')

    const exactMidnightVet = parseVetEventDay(new Date('2026-12-23T04:00:00.000Z'))
    assert.strictEqual(exactMidnightVet.toISOString(), '2026-12-23T00:00:00.000Z')

    const oneMsBeforeMidnight = parseVetEventDay('2026-12-23T03:59:59.999Z')
    assert.strictEqual(oneMsBeforeMidnight.toISOString(), '2026-12-22T00:00:00.000Z')

    assert.strictEqual(parseVetEventDay('not-a-date'), null)
    assert.strictEqual(parseVetEventDay(null), null)
  })

  test('extractReferenceLast6 normalizes digits and requires >= 6 digits', () => {
    assert.strictEqual(extractReferenceLast6('0012-3456-7890'), '567890')
    assert.strictEqual(extractReferenceLast6('123456'), '123456')
    assert.strictEqual(extractReferenceLast6('12345'), null)
    assert.strictEqual(extractReferenceLast6('ABC-12-3'), null)
    assert.strictEqual(extractReferenceLast6(null), null)
  })

  test('mapLegacyStaff normalizes roles/aliases, keeps bcrypt hashes, and quarantines invalid rows', () => {
    const hash = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy'
    const result = mapLegacyStaff('hotel-1', {
      cleaningStaff: [
        { id: 'c1', name: 'Ana', alias: ' Ana_01 ', pinHash: hash, active: true },
        { id: 'c2', name: 'Dup', alias: 'ana_01', pinHash: hash },
        { id: 'c3', name: 'Plain', alias: 'plain', pinHash: '9999' },
        'corrupt',
      ],
      receptionStaff: [
        { id: 'r1', name: 'Bob', username: 'Bob_Front', passwordHash: hash, email: 'BOB@Test.local' },
      ],
    })

    assert.strictEqual(result.malformedSettings, false)
    assert.strictEqual(result.duplicates, 1)
    assert.strictEqual(result.quarantined, 2)
    assert.strictEqual(result.members.length, 2)
    assert.deepStrictEqual(
      result.members.map((m) => ({ role: m.role, alias: m.alias, credentialHash: m.credentialHash })),
      [
        { role: 'CLEANING', alias: 'ana_01', credentialHash: hash },
        { role: 'RECEPTIONIST', alias: 'bob_front', credentialHash: hash },
      ]
    )
    assert.strictEqual(result.members[1].email, 'bob@test.local')

    const malformed = mapLegacyStaff('hotel-2', '{bad-json')
    assert.strictEqual(malformed.malformedSettings, true)
    assert.strictEqual(malformed.quarantined, 1)
    assert.strictEqual(malformed.members.length, 0)
  })

  test('parseLegacyReservationKind parses EXTENSION_OF, ROOM_SERVICE_OF and fallback STAY', () => {
    assert.deepStrictEqual(parseLegacyReservationKind('EXTENSION_OF:parent-1'), {
      kind: 'EXTENSION',
      parentReservationId: 'parent-1',
    })
    assert.deepStrictEqual(parseLegacyReservationKind('EXTENSION_OF:parent-1|extra'), {
      kind: 'EXTENSION',
      parentReservationId: 'parent-1',
    })
    assert.deepStrictEqual(
      parseLegacyReservationKind('ROOM_SERVICE_OF:parent-2|{"items":[{"id":"x"}]}'),
      { kind: 'ROOM_SERVICE', parentReservationId: 'parent-2' }
    )
    assert.deepStrictEqual(parseLegacyReservationKind('ROOM_SERVICE_OF:parent-2|{broken'), {
      kind: 'ROOM_SERVICE',
      parentReservationId: 'parent-2',
    })
    assert.deepStrictEqual(parseLegacyReservationKind('Nota normal'), {
      kind: 'STAY',
      parentReservationId: null,
    })
    assert.deepStrictEqual(parseLegacyReservationKind(null), {
      kind: 'STAY',
      parentReservationId: null,
    })
  })

  test('extractOtpMigration classifies EMAIL password reset vs WHATSAPP and flags plaintext code clearing', () => {
    assert.deepStrictEqual(
      extractOtpMigration({
        purpose: 'PASSWORD_RESET',
        phone: 'USER@Example.COM',
        code: '123456',
        ownerId: null,
      }),
      {
        channel: 'EMAIL',
        recipient: 'user@example.com',
        needsOwnerLookup: true,
        clearLegacyCode: true,
      }
    )

    assert.deepStrictEqual(
      extractOtpMigration({
        purpose: 'LOGIN',
        phone: '+584141234567',
        code: '',
        ownerId: null,
      }),
      {
        channel: 'WHATSAPP',
        recipient: '+584141234567',
        needsOwnerLookup: false,
        clearLegacyCode: false,
      }
    )
  })
})

describe('runBackfill end-to-end (in-memory fake Prisma)', () => {
  test('dry-run performs ZERO database writes and logs no secrets/PII', async () => {
    const fixture = buildSeedFixture()
    const prisma = createFakePrisma(fixture.data)
    const logger = createCapturingLogger()

    const summary = await runBackfill(prisma, {
      dryRun: true,
      batchSize: 2,
      now: new Date('2026-12-23T12:00:00.000Z'),
      logger,
    })

    assert.deepStrictEqual(prisma.writeCounts, {
      create: 0,
      upsert: 0,
      update: 0,
      updateMany: 0,
    })
    assert.strictEqual(summary.dryRun, true)
    assert.strictEqual(summary.steps.members.planned, 2)
    assert.strictEqual(summary.steps.members.quarantined, 2)
    assert.strictEqual(summary.steps.reviews.planned, 2) // 1 review + 1 hotel reputation update
    assert.strictEqual(summary.steps.reviews.quarantined, 5) // 4 bad reviews + 1 malformed hotel-b settings
    assert.strictEqual(summary.steps.reservations.planned, 3)
    assert.strictEqual(summary.steps.reservations.quarantined, 1)
    assert.strictEqual(summary.steps.payments.planned, 2)
    assert.strictEqual(summary.steps.bank_events.planned, 2)
    assert.strictEqual(summary.steps.otps.planned, 2)
    assert.strictEqual(summary.steps.access_logs.planned, 1)
    assert.strictEqual(summary.steps.subscriptions.planned, 2)

    const output = logger.lines.join('\n')
    for (const secret of fixture.secrets) {
      assert.strictEqual(output.includes(secret), false, `Log leaked sensitive value`)
    }
  })

  test('apply migrates all 8 entities cleanly and re-run is idempotent', async () => {
    const fixture = buildSeedFixture()
    const prisma = createFakePrisma(fixture.data)
    const logger = createCapturingLogger()
    const fixedNow = new Date('2026-12-23T12:00:00.000Z')

    const run1 = await runBackfill(prisma, {
      dryRun: false,
      batchSize: 1,
      now: fixedNow,
      logger,
    })

    // Members
    assert.strictEqual(prisma.db.hotelMembers.length, 2)
    assert.strictEqual(run1.steps.members.created, 2)
    assert.strictEqual(run1.steps.members.quarantined, 2)
    assert.strictEqual(prisma.db.hotelMembers[0].alias, 'maria_01')
    assert.strictEqual(prisma.db.hotelMembers[0].role, 'CLEANING')
    assert.strictEqual(prisma.db.hotelMembers[1].alias, 'recep_norte')
    assert.strictEqual(prisma.db.hotelMembers[1].role, 'RECEPTIONIST')

    // Reviews + hotel reputation cache
    assert.strictEqual(prisma.db.reviews.length, 1)
    assert.strictEqual(prisma.db.reviews[0].guestDisplayLabel, DISCRETE_GUEST_LABEL)
    assert.strictEqual(prisma.db.reviews[0].rating, 5)
    const hotelA = prisma.db.hotels.find((h) => h.id === 'hotel-a')
    assert.strictEqual(hotelA.ratingAvg, 5)
    assert.strictEqual(hotelA.reviewsCount, 1)
    const hotelB = prisma.db.hotels.find((h) => h.id === 'hotel-b')
    assert.strictEqual(hotelB.ratingAvg, null)
    assert.strictEqual(hotelB.reviewsCount, 0)

    // Reservations
    assert.strictEqual(prisma.db.reservations.find((r) => r.id === 'res-ext-1').kind, 'EXTENSION')
    assert.strictEqual(prisma.db.reservations.find((r) => r.id === 'res-ext-1').parentReservationId, 'res-stay-1')
    assert.strictEqual(prisma.db.reservations.find((r) => r.id === 'res-rs-1').kind, 'ROOM_SERVICE')
    assert.strictEqual(prisma.db.reservations.find((r) => r.id === 'res-rs-1').parentReservationId, 'res-stay-1')
    assert.strictEqual(prisma.db.reservations.find((r) => r.id === 'res-ext-orphan').kind, 'EXTENSION')
    assert.strictEqual(prisma.db.reservations.find((r) => r.id === 'res-ext-orphan').parentReservationId, null)

    // Payments
    assert.strictEqual(prisma.db.payments.find((p) => p.id === 'pay-1').hotelId, 'hotel-a')
    assert.strictEqual(prisma.db.payments.find((p) => p.id === 'pay-1').referenceLast6, '567890')
    assert.strictEqual(prisma.db.payments.find((p) => p.id === 'pay-2').hotelId, 'hotel-a')
    assert.strictEqual(prisma.db.payments.find((p) => p.id === 'pay-2').referenceLast6, null)

    // Bank events (VET UTC-4)
    const be1 = prisma.db.bankEvents.find((b) => b.id === 'be-1')
    assert.strictEqual(be1.bankCode, '0102')
    assert.strictEqual(be1.referenceLast6, '887766')
    assert.strictEqual(be1.eventDay.toISOString(), '2026-12-22T00:00:00.000Z')
    const be2 = prisma.db.bankEvents.find((b) => b.id === 'be-2')
    assert.strictEqual(be2.bankCode, '0134')
    assert.strictEqual(be2.referenceLast6, '443322')
    assert.strictEqual(be2.eventDay.toISOString(), '2026-12-23T00:00:00.000Z')

    // OTPs
    const otpEmail = prisma.db.otpCodes.find((o) => o.id === 'otp-email')
    assert.strictEqual(otpEmail.channel, 'EMAIL')
    assert.strictEqual(otpEmail.recipient, 'owner-secret@staypass.test')
    assert.strictEqual(otpEmail.ownerId, 'owner-1')
    assert.strictEqual(otpEmail.code, '')
    const otpWa = prisma.db.otpCodes.find((o) => o.id === 'otp-wa')
    assert.strictEqual(otpWa.channel, 'WHATSAPP')
    assert.strictEqual(otpWa.recipient, '+584149998877')
    assert.strictEqual(otpWa.ownerId, null)
    assert.strictEqual(otpWa.code, '')

    // Access logs
    assert.strictEqual(prisma.db.accessLogs.find((l) => l.id === 'log-1').hotelId, 'hotel-a')
    assert.strictEqual(prisma.db.accessLogs.find((l) => l.id === 'log-denied-no-token').hotelId, null)

    // Subscriptions (1 room -> starter, 16 rooms -> pro, 14-day trial window)
    assert.strictEqual(prisma.db.subscriptions.length, 2)
    const subA = prisma.db.subscriptions.find((s) => s.hotelId === 'hotel-a')
    const subB = prisma.db.subscriptions.find((s) => s.hotelId === 'hotel-b')
    assert.strictEqual(subA.planId, 'starter')
    assert.strictEqual(subA.status, 'TRIALING')
    assert.strictEqual(subA.monthlyAmountUsd, '39.00')
    assert.strictEqual(subB.planId, 'pro')
    assert.strictEqual(subB.status, 'TRIALING')
    assert.strictEqual(subB.monthlyAmountUsd, '89.00')
    assert.strictEqual(
      subA.trialEndsAt.getTime() - subA.currentPeriodStart.getTime(),
      14 * 24 * 60 * 60 * 1000
    )

    // Snapshot before re-run
    const snapshotBefore = {
      hotelMembers: prisma.db.hotelMembers.length,
      reviews: prisma.db.reviews.length,
      subscriptions: prisma.db.subscriptions.length,
      hotelARating: hotelA.ratingAvg,
      hotelACount: hotelA.reviewsCount,
      writesAfterRun1: { ...prisma.writeCounts },
    }

    const run2 = await runBackfill(prisma, {
      dryRun: false,
      batchSize: 1,
      now: fixedNow,
      logger,
    })

    // Second run performs zero additional writes and preserves exact totals.
    assert.deepStrictEqual(prisma.writeCounts, snapshotBefore.writesAfterRun1)
    assert.strictEqual(prisma.db.hotelMembers.length, snapshotBefore.hotelMembers)
    assert.strictEqual(prisma.db.reviews.length, snapshotBefore.reviews)
    assert.strictEqual(prisma.db.subscriptions.length, snapshotBefore.subscriptions)
    assert.strictEqual(prisma.db.hotels.find((h) => h.id === 'hotel-a').ratingAvg, snapshotBefore.hotelARating)
    assert.strictEqual(prisma.db.hotels.find((h) => h.id === 'hotel-a').reviewsCount, snapshotBefore.hotelACount)
    for (const step of ALL_STEPS) {
      assert.strictEqual(run2.steps[step].created, 0, `${step} should create 0 on re-run`)
      assert.strictEqual(run2.steps[step].updated, 0, `${step} should update 0 on re-run`)
    }

    const output = logger.lines.join('\n')
    for (const secret of fixture.secrets) {
      assert.strictEqual(output.includes(secret), false, `Log leaked sensitive value`)
    }
  })
})
