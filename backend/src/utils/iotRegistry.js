/**
 * Registro en memoria + persistencia best-effort (Prisma `IotDevice`) de telemetría
 * y salud de controladoras físicas/virtuales IoT
 * (Tótems ESP32 + Lector Óptico GM65 + Relés de Barreras FAAC y Cerraduras).
 */
const { prisma } = require('../config/database')

const devicesByHotel = new Map()
const lastDbWriteByKey = new Map()

const ONLINE_TTL_MS = 45000
const STALE_TTL_MS = 60 * 60 * 1000 // 1 hora
const MAX_DEVICES_PER_HOTEL = 50
const DB_WRITE_THROTTLE_MS = 30 * 1000 // 30 segundos
const MAX_HOTELS_IN_MEMORY = 500

function makeWriteKey(hotelId, deviceId) {
  return `${String(hotelId)}:${String(deviceId)}`
}

function getHotelMap(hotelId) {
  const key = String(hotelId)
  if (!devicesByHotel.has(key)) {
    if (devicesByHotel.size >= MAX_HOTELS_IN_MEMORY) {
      const oldestHotelKey = devicesByHotel.keys().next().value
      if (oldestHotelKey !== undefined) {
        const evictedMap = devicesByHotel.get(oldestHotelKey)
        if (evictedMap) {
          for (const deviceId of evictedMap.keys()) {
            lastDbWriteByKey.delete(makeWriteKey(oldestHotelKey, deviceId))
          }
        }
        devicesByHotel.delete(oldestHotelKey)
      }
    }
    devicesByHotel.set(key, new Map())
  }
  return devicesByHotel.get(key)
}

function evictStaleDevices(hotelId, map, nowMs = Date.now()) {
  const hKey = String(hotelId)
  for (const [deviceId, entry] of map.entries()) {
    if (nowMs - Number(entry.lastSeenMs || 0) > STALE_TTL_MS) {
      map.delete(deviceId)
      lastDbWriteByKey.delete(makeWriteKey(hKey, deviceId))
    }
  }
}

function ensureDeviceCapacity(hotelId, map, incomingDeviceId, nowMs = Date.now()) {
  evictStaleDevices(hotelId, map, nowMs)
  const hKey = String(hotelId)
  while (!map.has(incomingDeviceId) && map.size >= MAX_DEVICES_PER_HOTEL) {
    let oldestId = null
    let oldestSeenMs = Infinity
    for (const [deviceId, entry] of map.entries()) {
      const seen = Number(entry.lastSeenMs || 0)
      if (seen < oldestSeenMs) {
        oldestSeenMs = seen
        oldestId = deviceId
      }
    }
    if (oldestId === null) break
    map.delete(oldestId)
    lastDbWriteByKey.delete(makeWriteKey(hKey, oldestId))
  }
}

function buildStateSignature(d) {
  return [
    d.zone,
    d.firmware,
    d.opticalReader,
    d.safePhotocell,
    d.relayState,
    d.ip || '',
    Boolean(d.emulated),
  ].join('|')
}

function recordDeviceHeartbeat({
  hotelId,
  deviceId,
  zone = 'FAAC_ENTRY',
  firmware = 'ESP32-StayPass-1.0',
  rssiDbm = -48,
  opticalReader = 'GM65_READY',
  safePhotocell = 'CLEAR',
  relayState = 'OPEN_NO',
  uptimeSec = 0,
  ip = null,
  emulated = false,
}) {
  const nowMs = Date.now()
  const map = getHotelMap(hotelId)
  ensureDeviceCapacity(hotelId, map, deviceId, nowMs)
  const prev = map.get(deviceId) || {}
  const nowIso = new Date(nowMs).toISOString()

  const updated = {
    hotelId,
    deviceId,
    zone,
    firmware,
    rssiDbm: Number(rssiDbm ?? -50),
    opticalReader,
    safePhotocell,
    relayState,
    uptimeSec: Number(uptimeSec ?? 0),
    ip: ip || prev.ip || null,
    emulated: Boolean(emulated),
    pulseCount: Number(prev.pulseCount || 0),
    lastPulseAt: prev.lastPulseAt || null,
    lastLatencyMs: prev.lastLatencyMs ?? null,
    lastSeenAt: nowIso,
    lastSeenMs: nowMs,
  }

  map.set(deviceId, updated)
  return formatDevice(updated, nowMs)
}

/**
 * Actualiza caché en memoria de forma síncrona y persiste en Prisma `IotDevice`
 * con throttling: escribe en BD solo si cambió el estado operativo o si pasaron >=30s
 * desde la última escritura confirmada. Hace fallback silencioso si la tabla no existe.
 */
async function recordDeviceHeartbeatPersistent(input) {
  const formatted = recordDeviceHeartbeat(input)
  const nowMs = Date.now()
  const hotelId = String(input.hotelId)
  const deviceId = String(input.deviceId)
  const writeKey = makeWriteKey(hotelId, deviceId)
  const signature = buildStateSignature(formatted)
  const prevWrite = lastDbWriteByKey.get(writeKey)

  const stateChanged = !prevWrite || prevWrite.signature !== signature
  const throttleElapsed = !prevWrite || (nowMs - prevWrite.ms) >= DB_WRITE_THROTTLE_MS

  if (!stateChanged && !throttleElapsed) {
    return formatted
  }

  try {
    if (!prisma || !prisma.iotDevice || typeof prisma.iotDevice.upsert !== 'function') {
      return formatted
    }

    const rssiInt = Number.isFinite(formatted.rssiDbm) ? Math.round(formatted.rssiDbm) : null
    const uptimeInt = Number.isFinite(formatted.uptimeSec) ? Math.max(0, Math.round(formatted.uptimeSec)) : 0
    const pulseInt = Number.isFinite(formatted.pulseCount) ? Math.max(0, Math.round(formatted.pulseCount)) : 0
    const latencyInt = formatted.lastLatencyMs !== null && Number.isFinite(Number(formatted.lastLatencyMs))
      ? Math.max(0, Math.round(Number(formatted.lastLatencyMs)))
      : null
    const seenDate = new Date(formatted.lastSeenAt)

    const updateData = {
      zone: String(formatted.zone),
      firmware: String(formatted.firmware),
      rssiDbm: rssiInt,
      opticalReader: String(formatted.opticalReader),
      safePhotocell: String(formatted.safePhotocell),
      relayState: String(formatted.relayState),
      uptimeSec: uptimeInt,
      ipAddress: formatted.ip || null,
      emulated: Boolean(formatted.emulated),
      lastSeenAt: seenDate,
    }
    if (formatted.lastPulseAt) updateData.lastPulseAt = new Date(formatted.lastPulseAt)
    if (latencyInt !== null) updateData.lastLatencyMs = latencyInt
    if (pulseInt > 0) updateData.pulseCount = pulseInt

    await prisma.iotDevice.upsert({
      where: { hotelId_deviceId: { hotelId, deviceId } },
      create: {
        hotelId,
        deviceId,
        zone: String(formatted.zone),
        firmware: String(formatted.firmware),
        rssiDbm: rssiInt,
        opticalReader: String(formatted.opticalReader),
        safePhotocell: String(formatted.safePhotocell),
        relayState: String(formatted.relayState),
        uptimeSec: uptimeInt,
        ipAddress: formatted.ip || null,
        emulated: Boolean(formatted.emulated),
        pulseCount: pulseInt,
        lastPulseAt: formatted.lastPulseAt ? new Date(formatted.lastPulseAt) : null,
        lastLatencyMs: latencyInt,
        lastSeenAt: seenDate,
      },
      update: updateData,
    })

    lastDbWriteByKey.set(writeKey, { ms: nowMs, signature })
  } catch (err) {
    console.warn(`[iotRegistry] Fallback to in-memory cache for ${hotelId}/${deviceId}:`, err?.code || err?.message || 'unknown error')
  }

  return formatted
}

function recordDevicePulse({ hotelId, deviceId, latencyMs = null }) {
  if (!hotelId || !deviceId) return
  const nowMs = Date.now()
  const map = getHotelMap(hotelId)
  ensureDeviceCapacity(hotelId, map, deviceId, nowMs)
  const prev = map.get(deviceId)
  const nowIso = new Date(nowMs).toISOString()
  if (prev) {
    prev.pulseCount = Number(prev.pulseCount || 0) + 1
    prev.lastPulseAt = nowIso
    if (latencyMs !== null) prev.lastLatencyMs = latencyMs
    prev.lastSeenMs = nowMs
    prev.lastSeenAt = nowIso
  } else {
    map.set(deviceId, {
      hotelId,
      deviceId,
      zone: deviceId.includes('salida') ? 'FAAC_EXIT' : 'FAAC_ENTRY',
      firmware: 'Webhook-IP-Relay',
      rssiDbm: -45,
      opticalReader: 'EXTERNAL_TOTEM',
      safePhotocell: 'CLEAR',
      relayState: 'OPEN_NO',
      uptimeSec: 0,
      ip: null,
      emulated: false,
      pulseCount: 1,
      lastPulseAt: nowIso,
      lastLatencyMs: latencyMs,
      lastSeenAt: nowIso,
      lastSeenMs: nowMs,
    })
  }
}

function formatDevice(d, nowMs = Date.now()) {
  const seenMs = Number(d.lastSeenMs ?? (d.lastSeenAt ? new Date(d.lastSeenAt).getTime() : 0))
  const ageMs = nowMs - seenMs
  const { lastSeenMs, ...rest } = d
  return {
    ...rest,
    online: ageMs <= ONLINE_TTL_MS,
    secondsSinceHeartbeat: Math.max(0, Math.round(ageMs / 1000)),
  }
}

function listHotelDevices(hotelId) {
  const key = String(hotelId)
  const map = devicesByHotel.get(key)
  if (!map) return []
  const nowMs = Date.now()
  evictStaleDevices(key, map, nowMs)
  if (map.size === 0) {
    devicesByHotel.delete(key)
    return []
  }
  return Array.from(map.values())
    .map((d) => formatDevice(d, nowMs))
    .sort((a, b) => String(a.deviceId).localeCompare(String(b.deviceId)))
}

/**
 * Lista dispositivos combinando caché en memoria y tabla `iot_devices`.
 * Si la base de datos falla o la tabla aún no existe, retorna el estado en memoria.
 */
async function listHotelDevicesPersistent(hotelId) {
  const key = String(hotelId)
  const nowMs = Date.now()
  const localDevices = listHotelDevices(key)

  try {
    if (!prisma || !prisma.iotDevice || typeof prisma.iotDevice.findMany !== 'function') {
      return localDevices
    }

    const cutoff = new Date(nowMs - STALE_TTL_MS)
    const rows = await prisma.iotDevice.findMany({
      where: {
        hotelId: key,
        lastSeenAt: { gte: cutoff },
      },
      orderBy: { deviceId: 'asc' },
      take: MAX_DEVICES_PER_HOTEL,
    })

    if (!rows || rows.length === 0) {
      return localDevices
    }

    const merged = new Map()
    for (const d of localDevices) {
      merged.set(d.deviceId, d)
    }

    for (const row of rows) {
      const rowSeenMs = row.lastSeenAt ? new Date(row.lastSeenAt).getTime() : 0
      const formattedRow = formatDevice({
        hotelId: row.hotelId,
        deviceId: row.deviceId,
        zone: row.zone,
        firmware: row.firmware,
        rssiDbm: Number(row.rssiDbm ?? -50),
        opticalReader: row.opticalReader,
        safePhotocell: row.safePhotocell,
        relayState: row.relayState,
        uptimeSec: Number(row.uptimeSec ?? 0),
        ip: row.ipAddress || null,
        emulated: Boolean(row.emulated),
        pulseCount: Number(row.pulseCount || 0),
        lastPulseAt: row.lastPulseAt ? new Date(row.lastPulseAt).toISOString() : null,
        lastLatencyMs: row.lastLatencyMs ?? null,
        lastSeenAt: row.lastSeenAt ? new Date(row.lastSeenAt).toISOString() : null,
        lastSeenMs: rowSeenMs,
      }, nowMs)

      const existing = merged.get(row.deviceId)
      const existingSeenMs = existing?.lastSeenAt ? new Date(existing.lastSeenAt).getTime() : 0
      if (!existing || rowSeenMs >= existingSeenMs) {
        merged.set(row.deviceId, {
          ...formattedRow,
          pulseCount: Math.max(formattedRow.pulseCount, existing?.pulseCount || 0),
        })
      }
    }

    return Array.from(merged.values())
      .sort((a, b) => String(a.deviceId).localeCompare(String(b.deviceId)))
      .slice(0, MAX_DEVICES_PER_HOTEL)
  } catch (err) {
    console.warn(`[iotRegistry] DB read failed for hotel ${key}, using memory cache:`, err?.code || err?.message || 'unknown error')
    return localDevices
  }
}

module.exports = {
  MAX_DEVICES_PER_HOTEL,
  STALE_TTL_MS,
  DB_WRITE_THROTTLE_MS,
  recordDeviceHeartbeat,
  recordDeviceHeartbeatPersistent,
  recordDevicePulse,
  listHotelDevices,
  listHotelDevicesPersistent,
}
