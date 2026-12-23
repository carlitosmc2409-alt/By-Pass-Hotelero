const dns = require('dns').promises
const net = require('net')
const env = require('../config/env')

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some(n => Number.isNaN(n) || n < 0 || n > 255)) {
    return true
  }
  const [a, b] = parts
  if (a === 0) return true                          // 0.0.0.0/8
  if (a === 10) return true                         // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64.0.0/10
  if (a === 127) return true                        // Loopback 127.0.0.0/8
  if (a === 169 && b === 254) return true           // Link-local / cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true  // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true           // 192.168.0.0/16 RFC1918
  if (a >= 224) return true                         // Multicast / reserved
  return false
}

function isPrivateOrReservedIpv6(ip) {
  const normalized = ip.toLowerCase()
  if (normalized === '::' || normalized === '::1') return true
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true // ULA fc00::/7
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true // fe80::/10
  if (normalized.startsWith('ff')) return true // multicast
  if (normalized.startsWith('::ffff:')) {
    return isPrivateOrReservedIpv4(normalized.slice(7))
  }
  return false
}

function isBlockedIp(ip) {
  const family = net.isIP(ip)
  if (family === 4) return isPrivateOrReservedIpv4(ip)
  if (family === 6) return isPrivateOrReservedIpv6(ip)
  return true
}

/**
 * Valida URL de webhook de relé FAAC contra SSRF.
 * - Producción: exige https:// y bloquea loopback, RFC1918, link-local y metadata cloud.
 * - Desarrollo: permite http://localhost o 127.0.0.1 para el emulador virtual (:3090).
 */
async function validateRelayWebhookUrl(rawUrl, options = {}) {
  const allowDevLoopback = options.allowDevLoopback ?? env.isDev()
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { ok: false, reason: 'URL de relé vacía' }
  }
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return { ok: false, reason: 'URL de relé vacía' }
  }

  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'URL de relé con formato inválido' }
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'No se permiten credenciales incrustadas en la URL' }
  }

  const hostname = parsed.hostname.toLowerCase()
  const isLoopbackHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'

  if (allowDevLoopback && isLoopbackHost && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return { ok: true, url: parsed.toString() }
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'En producción el webhook del relé FAAC debe usar HTTPS' }
  }

  if (isLoopbackHost || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { ok: false, reason: 'Host interno o loopback no permitido en producción' }
  }

  if (net.isIP(hostname)) {
    if (isBlockedIp(hostname)) {
      return { ok: false, reason: 'Dirección IP privada o reservada no permitida' }
    }
    return { ok: true, url: parsed.toString() }
  }

  try {
    const records = await dns.lookup(hostname, { all: true })
    if (!records.length || records.some(r => isBlockedIp(r.address))) {
      return { ok: false, reason: 'El dominio resuelve a una IP privada o reservada no permitida' }
    }
    return { ok: true, url: parsed.toString() }
  } catch {
    return { ok: false, reason: 'No se pudo resolver el host del relé' }
  }
}

module.exports = {
  isBlockedIp,
  validateRelayWebhookUrl,
}
