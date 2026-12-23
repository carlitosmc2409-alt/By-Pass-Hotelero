/**
 * Fase 2 — Backfill CLI idempotente y por lotes para la migración Prisma v2 de StayPass.
 *
 * Uso CLI:
 *   node prisma/backfill-v2.js --dry-run
 *   node prisma/backfill-v2.js --batch-size=100 --only=members,reviews,subscriptions
 *
 * Seguridad:
 *   - Nunca registra hashes (pinHash/passwordHash/credentialHash), códigos OTP,
 *     rawText bancario, teléfonos, correos, nombres completos ni cédulas.
 *   - Seguro de re-ejecutar: cada paso omite filas ya migradas o duplicadas.
 *   - Requiere que los planes (`starter`, `pro`, `enterprise`) hayan sido sembrados
 *     previamente vía `node prisma/seed-plans.js` si se ejecuta `subscriptions`.
 */

const path = require('path')
const {
  EXTENSION_PREFIX,
  ROOM_SERVICE_PREFIX,
  parseRoomServiceNote,
} = require('../src/utils/hotelSettings')
const { getVenezuelaParts } = require('../src/utils/timezone')

const ALL_STEPS = Object.freeze([
  'members',
  'reviews',
  'reservations',
  'payments',
  'bank_events',
  'otps',
  'access_logs',
  'subscriptions',
])

const DEFAULT_BATCH_SIZE = 50
const MIN_BATCH_SIZE = 1
const MAX_BATCH_SIZE = 500
const TRIAL_DAYS = 14
const PRO_ROOM_THRESHOLD = 16
const DEFAULT_BANK_CODE = '0102'
const DISCRETE_GUEST_LABEL = 'Huésped verificado'
const BCRYPT_HASH_RE = /^\$2[aby]\$\d{2}\$/
const SUDEBAN_CODE_RE = /^\d{4}$/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clampBatchSize(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) {
    return DEFAULT_BATCH_SIZE
  }
  return Math.min(MAX_BATCH_SIZE, Math.max(MIN_BATCH_SIZE, Math.trunc(num)))
}

function parseCliArgs(argv = []) {
  let dryRun = false
  let batchSize = DEFAULT_BATCH_SIZE
  let only = [...ALL_STEPS]

  for (const rawArg of argv) {
    const arg = String(rawArg || '').trim()
    if (!arg) continue

    if (arg === '--dry-run') {
      dryRun = true
      continue
    }

    if (arg.startsWith('--batch-size=')) {
      const rawValue = arg.slice('--batch-size='.length).trim()
      if (!rawValue || !/^-?\d+$/.test(rawValue)) {
        throw new Error(`Invalid --batch-size value: "${rawValue}" (expected integer)`)
      }
      batchSize = clampBatchSize(parseInt(rawValue, 10))
      continue
    }

    if (arg.startsWith('--only=')) {
      const rawList = arg.slice('--only='.length).trim()
      const requested = rawList
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)

      if (requested.length === 0) {
        throw new Error(`Invalid --only value. Allowed steps: ${ALL_STEPS.join(', ')}`)
      }

      const invalid = requested.filter((step) => !ALL_STEPS.includes(step))
      if (invalid.length > 0) {
        throw new Error(`Unknown backfill step(s): ${invalid.join(', ')}. Allowed: ${ALL_STEPS.join(', ')}`)
      }

      // Preservar orden canónico evitando duplicados.
      only = ALL_STEPS.filter((step) => requested.includes(step))
      continue
    }

    throw new Error(`Unknown flag: ${arg}`)
  }

  return { dryRun, batchSize, only }
}

function safeParseSettings(rawSettings) {
  if (rawSettings === null || rawSettings === undefined) {
    return { ok: true, value: {}, reason: null }
  }
  if (isPlainObject(rawSettings)) {
    return { ok: true, value: rawSettings, reason: null }
  }
  if (typeof rawSettings === 'string') {
    try {
      const parsed = JSON.parse(rawSettings)
      if (isPlainObject(parsed)) {
        return { ok: true, value: parsed, reason: null }
      }
      return { ok: false, value: {}, reason: 'invalid_settings_type' }
    } catch (_) {
      return { ok: false, value: {}, reason: 'malformed_settings_json' }
    }
  }
  return { ok: false, value: {}, reason: 'invalid_settings_type' }
}

function parseOptionalDate(value) {
  if (!value) return null
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date
}

/**
 * Convierte un instante UTC a Date en medianoche UTC del día calendario VET (America/Caracas, UTC-4),
 * para que PostgreSQL `@db.Date` almacene exactamente la fecha operativa venezolana.
 */
function parseVetEventDay(value) {
  const date = parseOptionalDate(value)
  if (!date) return null
  const { year, month, day } = getVenezuelaParts(date)
  return new Date(Date.UTC(year, month, day))
}

function extractReferenceLast6(rawRef) {
  if (rawRef === null || rawRef === undefined) return null
  const digits = String(rawRef).replace(/\D/g, '')
  if (digits.length < 6) return null
  return digits.slice(-6)
}

function isBcryptHash(value) {
  return typeof value === 'string' && BCRYPT_HASH_RE.test(value.trim())
}

function normalizeStaffEntry(hotelId, item, role) {
  if (!isPlainObject(item)) {
    return { member: null }
  }

  const rawAlias = role === 'RECEPTIONIST'
    ? (item.username ?? item.alias)
    : item.alias
  const alias = typeof rawAlias === 'string' ? rawAlias.trim().toLowerCase() : ''
  if (!alias) {
    return { member: null }
  }

  const rawHash = role === 'RECEPTIONIST'
    ? (item.passwordHash ?? item.pinHash)
    : (item.pinHash ?? item.passwordHash)
  if (!isBcryptHash(rawHash)) {
    return { member: null }
  }

  const rawName = item.name ?? item.fullName
  const fullName = typeof rawName === 'string' && rawName.trim()
    ? rawName.trim()
    : alias

  const email = typeof item.email === 'string' && item.email.trim()
    ? item.email.trim().toLowerCase()
    : null
  const phone = typeof item.phone === 'string' && item.phone.trim()
    ? item.phone.trim()
    : null
  const isActive = item.active !== false && item.isActive !== false
  const createdAt = parseOptionalDate(item.createdAt)
  const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : null

  const member = {
    ...(id ? { id } : {}),
    hotelId,
    role,
    fullName,
    alias,
    email,
    phone,
    credentialHash: rawHash.trim(),
    isActive,
    ...(createdAt ? { createdAt } : {}),
  }

  return { member }
}

/**
 * Transforma `hotel.settings.cleaningStaff` y `receptionStaff` en registros `HotelMember`.
 * Nunca incluye hashes ni PII en conteos o errores devueltos.
 */
function mapLegacyStaff(hotelId, rawSettings) {
  const parsed = safeParseSettings(rawSettings)
  if (!parsed.ok) {
    return { members: [], quarantined: 1, duplicates: 0, malformedSettings: true }
  }

  const settings = parsed.value
  const members = []
  const seenAliases = new Set()
  let quarantined = 0
  let duplicates = 0

  const groups = [
    { key: 'cleaningStaff', role: 'CLEANING' },
    { key: 'receptionStaff', role: 'RECEPTIONIST' },
  ]

  for (const { key, role } of groups) {
    const rawList = settings[key]
    if (rawList === undefined || rawList === null) continue
    if (!Array.isArray(rawList)) {
      quarantined += 1
      continue
    }

    for (const item of rawList) {
      const { member } = normalizeStaffEntry(hotelId, item, role)
      if (!member) {
        quarantined += 1
        continue
      }
      if (seenAliases.has(member.alias)) {
        duplicates += 1
        continue
      }
      seenAliases.add(member.alias)
      members.push(member)
    }
  }

  return { members, quarantined, duplicates, malformedSettings: false }
}

function parseLegacyReservationKind(notes) {
  if (!notes || typeof notes !== 'string') {
    return { kind: 'STAY', parentReservationId: null }
  }

  if (notes.startsWith(EXTENSION_PREFIX)) {
    const rest = notes.slice(EXTENSION_PREFIX.length)
    const sepIdx = rest.indexOf('|')
    const rawParent = sepIdx === -1 ? rest : rest.slice(0, sepIdx)
    const parentReservationId = rawParent.trim() || null
    return { kind: 'EXTENSION', parentReservationId }
  }

  if (notes.startsWith(ROOM_SERVICE_PREFIX)) {
    const parsed = parseRoomServiceNote(notes)
    const parentReservationId = parsed?.parentReservationId
      ? String(parsed.parentReservationId).trim() || null
      : null
    return { kind: 'ROOM_SERVICE', parentReservationId }
  }

  return { kind: 'STAY', parentReservationId: null }
}

function extractOtpMigration(otp) {
  const rawPhone = typeof otp?.phone === 'string' ? otp.phone.trim() : ''
  const rawRecipient = typeof otp?.recipient === 'string' ? otp.recipient.trim() : ''
  const destination = rawPhone || rawRecipient
  const isEmailReset = otp?.purpose === 'PASSWORD_RESET' && destination.includes('@')
  const channel = isEmailReset ? 'EMAIL' : 'WHATSAPP'
  const recipient = destination
    ? (isEmailReset ? destination.toLowerCase() : destination)
    : null
  const clearLegacyCode = typeof otp?.code === 'string' && otp.code.length > 0

  return {
    channel,
    recipient,
    needsOwnerLookup: isEmailReset && Boolean(recipient) && !otp?.ownerId,
    clearLegacyCode,
  }
}

function createStepStats() {
  return {
    scanned: 0,
    planned: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    quarantined: 0,
  }
}

function isUniqueConstraintError(err) {
  return err?.code === 'P2002'
}

function roundAvg2(value) {
  if (value === null || value === undefined) return null
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  return Math.round(num * 100) / 100
}

function sanitizeReviewTags(rawTags) {
  if (!Array.isArray(rawTags)) return []
  return rawTags
    .filter((tag) => typeof tag === 'string')
    .map((tag) => tag.trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 6)
}

async function forEachBatch(batchSize, fetchPage, handleBatch) {
  let lastId = null
  for (;;) {
    const rows = await fetchPage(lastId, batchSize)
    if (!Array.isArray(rows) || rows.length === 0) break
    await handleBatch(rows)
    lastId = rows[rows.length - 1].id
    if (rows.length < batchSize) break
  }
}

async function backfillMembers(prisma, { dryRun, batchSize }) {
  const stats = createStepStats()

  await forEachBatch(
    batchSize,
    (lastId, take) => prisma.hotel.findMany({
      where: {
        deletedAt: null,
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      select: { id: true, settings: true },
      orderBy: { id: 'asc' },
      take,
    }),
    async (hotels) => {
      for (const hotel of hotels) {
        stats.scanned += 1
        const mapped = mapLegacyStaff(hotel.id, hotel.settings)
        stats.quarantined += mapped.quarantined
        stats.skipped += mapped.duplicates

        if (mapped.members.length === 0) continue

        const existingRows = await prisma.hotelMember.findMany({
          where: { hotelId: hotel.id },
          select: { alias: true },
        })
        const existingAliases = new Set(existingRows.map((row) => String(row.alias).toLowerCase()))

        for (const member of mapped.members) {
          if (existingAliases.has(member.alias)) {
            stats.skipped += 1
            continue
          }

          if (dryRun) {
            stats.planned += 1
            existingAliases.add(member.alias)
            continue
          }

          try {
            await prisma.hotelMember.create({ data: member })
            stats.created += 1
            existingAliases.add(member.alias)
          } catch (err) {
            if (isUniqueConstraintError(err)) {
              stats.skipped += 1
              continue
            }
            throw err
          }
        }
      }
    }
  )

  return stats
}

async function backfillReviews(prisma, { dryRun, batchSize }) {
  const stats = createStepStats()

  await forEachBatch(
    batchSize,
    (lastId, take) => prisma.hotel.findMany({
      where: {
        deletedAt: null,
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      select: { id: true, settings: true, ratingAvg: true, reviewsCount: true },
      orderBy: { id: 'asc' },
      take,
    }),
    async (hotels) => {
      for (const hotel of hotels) {
        stats.scanned += 1
        const parsed = safeParseSettings(hotel.settings)
        const plannedRatingsForHotel = []

        if (!parsed.ok) {
          stats.quarantined += 1
        } else {
          const rawReviews = parsed.value.reviews
          if (rawReviews !== undefined && rawReviews !== null && !Array.isArray(rawReviews)) {
            stats.quarantined += 1
          } else if (Array.isArray(rawReviews) && rawReviews.length > 0) {
            const seenReservationIds = new Set()
            const candidates = []

            for (const item of rawReviews) {
              if (!isPlainObject(item)) {
                stats.quarantined += 1
                continue
              }

              const reservationId = typeof item.reservationId === 'string'
                ? item.reservationId.trim()
                : ''
              if (!reservationId) {
                stats.quarantined += 1
                continue
              }

              const numericRating = Number(item.rating)
              if (
                !Number.isFinite(numericRating) ||
                !Number.isInteger(numericRating) ||
                numericRating < 1 ||
                numericRating > 5
              ) {
                stats.quarantined += 1
                continue
              }

              if (seenReservationIds.has(reservationId)) {
                stats.skipped += 1
                continue
              }
              seenReservationIds.add(reservationId)

              candidates.push({ item, reservationId, rating: numericRating })
            }

            if (candidates.length > 0) {
              const candidateResIds = candidates.map((c) => c.reservationId)
              const [reservations, existingReviews] = await Promise.all([
                prisma.reservation.findMany({
                  where: { id: { in: candidateResIds } },
                  select: {
                    id: true,
                    guestId: true,
                    room: { select: { name: true, hotelId: true } },
                  },
                }),
                prisma.review.findMany({
                  where: { reservationId: { in: candidateResIds } },
                  select: { reservationId: true },
                }),
              ])

              const reservationById = new Map(reservations.map((r) => [r.id, r]))
              const existingResIds = new Set(existingReviews.map((r) => r.reservationId))

              for (const { item, reservationId, rating } of candidates) {
                const reservation = reservationById.get(reservationId)
                if (
                  !reservation ||
                  !reservation.guestId ||
                  reservation.room?.hotelId !== hotel.id
                ) {
                  stats.quarantined += 1
                  continue
                }

                if (existingResIds.has(reservationId)) {
                  stats.skipped += 1
                  continue
                }

                const createdAt = parseOptionalDate(item.createdAt)
                const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : null
                const isPublished = item.isPublished !== false
                const roomNameSnapshot = typeof item.roomName === 'string' && item.roomName.trim()
                  ? item.roomName.trim()
                  : (reservation.room?.name || null)
                const comment = typeof item.comment === 'string'
                  ? item.comment.trim().slice(0, 500)
                  : ''

                const data = {
                  ...(id ? { id } : {}),
                  hotelId: hotel.id,
                  reservationId: reservation.id,
                  guestId: reservation.guestId,
                  rating,
                  tags: sanitizeReviewTags(item.tags),
                  comment,
                  roomNameSnapshot,
                  guestDisplayLabel: DISCRETE_GUEST_LABEL,
                  isPublished,
                  ...(createdAt ? { createdAt } : {}),
                }

                if (dryRun) {
                  stats.planned += 1
                  existingResIds.add(reservationId)
                  if (isPublished) plannedRatingsForHotel.push(rating)
                  continue
                }

                try {
                  await prisma.review.create({ data })
                  stats.created += 1
                  existingResIds.add(reservationId)
                } catch (err) {
                  if (isUniqueConstraintError(err)) {
                    stats.skipped += 1
                    continue
                  }
                  throw err
                }
              }
            }
          }
        }

        // Recalcular caché de reputación únicamente desde reseñas reales publicadas.
        const agg = await prisma.review.aggregate({
          where: { hotelId: hotel.id, isPublished: true, deletedAt: null },
          _count: { _all: true },
          _avg: { rating: true },
        })

        const dbCount = Number(agg?._count?._all || 0)
        const dbAvg = agg?._avg?.rating
        let nextCount = dbCount
        let nextAvg = dbCount > 0 ? roundAvg2(dbAvg) : null

        if (dryRun && plannedRatingsForHotel.length > 0) {
          const dbSum = dbCount > 0 && Number.isFinite(Number(dbAvg))
            ? Number(dbAvg) * dbCount
            : 0
          const plannedSum = plannedRatingsForHotel.reduce((acc, val) => acc + val, 0)
          nextCount = dbCount + plannedRatingsForHotel.length
          nextAvg = roundAvg2((dbSum + plannedSum) / nextCount)
        }

        const currentCount = Number(hotel.reviewsCount || 0)
        const currentAvg = roundAvg2(hotel.ratingAvg)

        if (currentCount !== nextCount || currentAvg !== nextAvg) {
          if (dryRun) {
            stats.planned += 1
          } else {
            await prisma.hotel.update({
              where: { id: hotel.id },
              data: {
                ratingAvg: nextAvg,
                reviewsCount: nextCount,
              },
            })
            stats.updated += 1
          }
        }
      }
    }
  )

  return stats
}

async function backfillReservations(prisma, { dryRun, batchSize }) {
  const stats = createStepStats()

  await forEachBatch(
    batchSize,
    (lastId, take) => prisma.reservation.findMany({
      where: {
        OR: [
          { notes: { startsWith: EXTENSION_PREFIX } },
          { notes: { startsWith: ROOM_SERVICE_PREFIX } },
        ],
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      select: {
        id: true,
        kind: true,
        parentReservationId: true,
        notes: true,
      },
      orderBy: { id: 'asc' },
      take,
    }),
    async (rows) => {
      stats.scanned += rows.length

      const parsedRows = rows.map((row) => ({
        row,
        parsed: parseLegacyReservationKind(row.notes),
      }))

      const candidateParentIds = [
        ...new Set(
          parsedRows
            .map(({ row, parsed }) => (
              parsed.parentReservationId && parsed.parentReservationId !== row.id
                ? parsed.parentReservationId
                : null
            ))
            .filter(Boolean)
        ),
      ]

      const existingParentIds = new Set()
      if (candidateParentIds.length > 0) {
        const parents = await prisma.reservation.findMany({
          where: { id: { in: candidateParentIds } },
          select: { id: true },
        })
        for (const parent of parents) {
          existingParentIds.add(parent.id)
        }
      }

      for (const { row, parsed } of parsedRows) {
        if (parsed.kind === 'STAY') {
          stats.skipped += 1
          continue
        }

        let resolvedParentId = null
        if (parsed.parentReservationId) {
          if (parsed.parentReservationId !== row.id && existingParentIds.has(parsed.parentReservationId)) {
            resolvedParentId = parsed.parentReservationId
          } else {
            stats.quarantined += 1
          }
        }

        const patch = {}
        if (row.kind !== parsed.kind) {
          patch.kind = parsed.kind
        }
        if (resolvedParentId !== null && row.parentReservationId !== resolvedParentId) {
          patch.parentReservationId = resolvedParentId
        }

        if (Object.keys(patch).length === 0) {
          stats.skipped += 1
          continue
        }

        if (dryRun) {
          stats.planned += 1
          continue
        }

        await prisma.reservation.update({
          where: { id: row.id },
          data: patch,
        })
        stats.updated += 1
      }
    }
  )

  return stats
}

async function backfillPayments(prisma, { dryRun, batchSize }) {
  const stats = createStepStats()

  await forEachBatch(
    batchSize,
    (lastId, take) => prisma.payment.findMany({
      where: {
        OR: [
          { hotelId: null },
          { gatewayRef: { not: null }, referenceLast6: null },
        ],
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      select: {
        id: true,
        hotelId: true,
        gatewayRef: true,
        referenceLast6: true,
        reservation: {
          select: {
            room: { select: { hotelId: true } },
          },
        },
      },
      orderBy: { id: 'asc' },
      take,
    }),
    async (rows) => {
      stats.scanned += rows.length

      for (const row of rows) {
        const patch = {}
        const targetHotelId = row.reservation?.room?.hotelId || null
        const targetRefLast6 = extractReferenceLast6(row.gatewayRef)

        if (!row.hotelId) {
          if (targetHotelId) {
            patch.hotelId = targetHotelId
          } else {
            stats.quarantined += 1
          }
        }
        if (!row.referenceLast6 && targetRefLast6) {
          patch.referenceLast6 = targetRefLast6
        }

        if (Object.keys(patch).length === 0) {
          stats.skipped += 1
          continue
        }

        if (dryRun) {
          stats.planned += 1
          continue
        }

        await prisma.payment.update({
          where: { id: row.id },
          data: patch,
        })
        stats.updated += 1
      }
    }
  )

  return stats
}

async function backfillBankEvents(prisma, { dryRun, batchSize }) {
  const stats = createStepStats()

  await forEachBatch(
    batchSize,
    (lastId, take) => prisma.bankEvent.findMany({
      where: {
        OR: [
          { bankCode: '' },
          { referenceLast6: null },
          { eventDay: null },
        ],
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      select: {
        id: true,
        bankCode: true,
        reference: true,
        referenceLast6: true,
        receivedAt: true,
        eventDay: true,
      },
      orderBy: { id: 'asc' },
      take,
    }),
    async (rows) => {
      stats.scanned += rows.length

      for (const row of rows) {
        const patch = {}
        const hasValidBankCode = typeof row.bankCode === 'string' && SUDEBAN_CODE_RE.test(row.bankCode.trim())
        if (!hasValidBankCode) {
          patch.bankCode = DEFAULT_BANK_CODE
        }

        const targetRefLast6 = extractReferenceLast6(row.reference)
        if (!row.referenceLast6 && targetRefLast6) {
          patch.referenceLast6 = targetRefLast6
        }

        if (!row.eventDay) {
          const targetEventDay = parseVetEventDay(row.receivedAt)
          if (targetEventDay) {
            patch.eventDay = targetEventDay
          } else {
            stats.quarantined += 1
          }
        }

        if (Object.keys(patch).length === 0) {
          stats.skipped += 1
          continue
        }

        if (dryRun) {
          stats.planned += 1
          continue
        }

        await prisma.bankEvent.update({
          where: { id: row.id },
          data: patch,
        })
        stats.updated += 1
      }
    }
  )

  return stats
}

async function backfillOtps(prisma, { dryRun, batchSize }) {
  const stats = createStepStats()

  await forEachBatch(
    batchSize,
    (lastId, take) => prisma.otpCode.findMany({
      where: {
        OR: [
          { recipient: null },
          { code: { not: '' } },
          { purpose: 'PASSWORD_RESET', ownerId: null },
          { purpose: 'PASSWORD_RESET', channel: { not: 'EMAIL' } },
        ],
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      // No seleccionar `codeHash` — no es necesario para el backfill.
      select: {
        id: true,
        purpose: true,
        channel: true,
        phone: true,
        recipient: true,
        code: true,
        ownerId: true,
      },
      orderBy: { id: 'asc' },
      take,
    }),
    async (rows) => {
      stats.scanned += rows.length

      const prepared = rows.map((row) => ({
        row,
        info: extractOtpMigration(row),
      }))

      const emailsToLookup = [
        ...new Set(
          prepared
            .filter(({ info }) => info.needsOwnerLookup && info.recipient)
            .map(({ info }) => info.recipient)
        ),
      ]

      const ownerIdByEmail = new Map()
      if (emailsToLookup.length > 0) {
        const owners = await prisma.owner.findMany({
          where: { email: { in: emailsToLookup } },
          select: { id: true, email: true },
        })
        for (const owner of owners) {
          if (owner.email) {
            ownerIdByEmail.set(String(owner.email).trim().toLowerCase(), owner.id)
          }
        }
      }

      for (const { row, info } of prepared) {
        const patch = {}

        if (row.channel !== info.channel) {
          patch.channel = info.channel
        }
        if (info.recipient && row.recipient !== info.recipient) {
          patch.recipient = info.recipient
        }
        if (info.clearLegacyCode) {
          patch.code = ''
        }
        if (info.needsOwnerLookup) {
          const matchedOwnerId = ownerIdByEmail.get(info.recipient)
          if (matchedOwnerId) {
            patch.ownerId = matchedOwnerId
          } else {
            stats.quarantined += 1
          }
        }

        if (Object.keys(patch).length === 0) {
          stats.skipped += 1
          continue
        }

        if (dryRun) {
          stats.planned += 1
          continue
        }

        await prisma.otpCode.update({
          where: { id: row.id },
          data: patch,
        })
        stats.updated += 1
      }
    }
  )

  return stats
}

async function backfillAccessLogs(prisma, { dryRun, batchSize }) {
  const stats = createStepStats()

  await forEachBatch(
    batchSize,
    (lastId, take) => prisma.accessLog.findMany({
      where: {
        hotelId: null,
        accessTokenId: { not: null },
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      select: {
        id: true,
        hotelId: true,
        accessToken: {
          select: {
            reservation: {
              select: {
                room: { select: { hotelId: true } },
              },
            },
          },
        },
      },
      orderBy: { id: 'asc' },
      take,
    }),
    async (rows) => {
      stats.scanned += rows.length

      for (const row of rows) {
        const targetHotelId = row.accessToken?.reservation?.room?.hotelId || null
        if (!targetHotelId) {
          stats.quarantined += 1
          continue
        }

        if (dryRun) {
          stats.planned += 1
          continue
        }

        await prisma.accessLog.update({
          where: { id: row.id },
          data: { hotelId: targetHotelId },
        })
        stats.updated += 1
      }
    }
  )

  return stats
}

async function backfillSubscriptions(prisma, { dryRun, batchSize, now }) {
  const stats = createStepStats()
  const plans = await prisma.plan.findMany({
    where: { id: { in: ['starter', 'pro'] } },
    select: {
      id: true,
      monthlyUsd: true,
      pricePerExtraRoomUsd: true,
      includedRooms: true,
    },
  })
  const planById = new Map(plans.map((p) => [p.id, p]))

  const missingPlans = ['starter', 'pro'].filter((id) => !planById.has(id))
  if (missingPlans.length > 0) {
    throw new Error(
      `Missing SaaS plan(s): ${missingPlans.join(', ')}. Run "node prisma/seed-plans.js" before backfilling subscriptions.`
    )
  }

  const periodStart = parseOptionalDate(now) || new Date()
  const periodEnd = new Date(periodStart.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000)

  await forEachBatch(
    batchSize,
    (lastId, take) => prisma.hotel.findMany({
      where: {
        deletedAt: null,
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      select: {
        id: true,
        subscription: { select: { id: true } },
      },
      orderBy: { id: 'asc' },
      take,
    }),
    async (hotels) => {
      for (const hotel of hotels) {
        stats.scanned += 1
        if (hotel.subscription) {
          stats.skipped += 1
          continue
        }

        const roomCount = await prisma.room.count({
          where: { hotelId: hotel.id, deletedAt: null },
        })
        const planId = roomCount >= PRO_ROOM_THRESHOLD ? 'pro' : 'starter'
        const plan = planById.get(planId)
        const includedRooms = Number(plan.includedRooms)
        const extraRoomsCount = Math.max(0, roomCount - includedRooms)
        const monthlyAmountUsd = (
          Number(plan.monthlyUsd) + extraRoomsCount * Number(plan.pricePerExtraRoomUsd)
        ).toFixed(2)

        if (dryRun) {
          stats.planned += 1
          continue
        }

        try {
          await prisma.subscription.create({
            data: {
              hotelId: hotel.id,
              planId: plan.id,
              status: 'TRIALING',
              billingCycle: 'MONTHLY',
              currency: 'USD',
              monthlyAmountUsd,
              includedRoomsSnapshot: includedRooms,
              extraRoomsCount,
              trialEndsAt: periodEnd,
              currentPeriodStart: periodStart,
              currentPeriodEnd: periodEnd,
              metadata: { source: 'backfill-v2', nonBlocking: true },
            },
          })
          stats.created += 1
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            stats.skipped += 1
            continue
          }
          throw err
        }
      }
    }
  )

  return stats
}

const STEP_HANDLERS = {
  members: backfillMembers,
  reviews: backfillReviews,
  reservations: backfillReservations,
  payments: backfillPayments,
  bank_events: backfillBankEvents,
  otps: backfillOtps,
  access_logs: backfillAccessLogs,
  subscriptions: backfillSubscriptions,
}

async function runBackfill(prisma, options = {}) {
  const dryRun = Boolean(options.dryRun)
  const batchSize = clampBatchSize(options.batchSize ?? DEFAULT_BATCH_SIZE)
  const logger = options.logger || console
  const now = options.now || new Date()
  const requested = Array.isArray(options.only) && options.only.length > 0
    ? options.only.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : [...ALL_STEPS]

  const invalidSteps = requested.filter((s) => !ALL_STEPS.includes(s))
  if (invalidSteps.length > 0) {
    throw new Error(`Unknown backfill step(s): ${invalidSteps.join(', ')}`)
  }

  const selectedSteps = ALL_STEPS.filter((step) => requested.includes(step))
  const modeLabel = dryRun ? 'DRY-RUN' : 'APPLY'
  const summary = {
    dryRun,
    batchSize,
    steps: {},
  }

  logger.log(
    `[backfill-v2] mode=${modeLabel} batchSize=${batchSize} steps=${selectedSteps.join(',')}`
  )

  for (const step of selectedSteps) {
    const handler = STEP_HANDLERS[step]
    const stats = await handler(prisma, { dryRun, batchSize, now })
    summary.steps[step] = stats
    logger.log(
      `[backfill-v2] step=${step} mode=${modeLabel} scanned=${stats.scanned} planned=${stats.planned} created=${stats.created} updated=${stats.updated} skipped=${stats.skipped} quarantined=${stats.quarantined}`
    )
  }

  return summary
}

async function main() {
  require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') })
  require('dotenv').config()
  const { PrismaClient } = require('@prisma/client')

  const options = parseCliArgs(process.argv.slice(2))
  const prisma = new PrismaClient()
  try {
    await runBackfill(prisma, options)
  } finally {
    await prisma.$disconnect()
  }
}

if (require.main === module) {
  main().catch((err) => {
    const code = err?.code ? ` code=${err.code}` : ''
    console.error(`[backfill-v2] failed${code}: ${err?.message || 'unexpected error'}`)
    process.exitCode = 1
  })
}

module.exports = {
  ALL_STEPS,
  DEFAULT_BATCH_SIZE,
  MIN_BATCH_SIZE,
  MAX_BATCH_SIZE,
  TRIAL_DAYS,
  DEFAULT_BANK_CODE,
  DISCRETE_GUEST_LABEL,
  clampBatchSize,
  parseCliArgs,
  safeParseSettings,
  parseVetEventDay,
  extractReferenceLast6,
  mapLegacyStaff,
  parseLegacyReservationKind,
  extractOtpMigration,
  runBackfill,
}
