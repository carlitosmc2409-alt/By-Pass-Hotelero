const env = require('../config/env')

const DEFAULT_META_GRAPH_VERSION = 'v21.0'

/**
 * Envía un código OTP por WhatsApp.
 * Soporta Meta WhatsApp Cloud API (WHATSAPP_PROVIDER=meta) y Twilio (WHATSAPP_PROVIDER=twilio).
 *
 * En Venezuela, WhatsApp es más confiable que el SMS tradicional.
 * Movilnet/Digitel/Movistar tienen alta tasa de fallo en SMS.
 */
async function sendWhatsAppOtp(phone, code, purpose) {
  const messages = {
    PHONE_VERIFICATION: `🔐 *StayPass*\n\nTu código de verificación es: *${code}*\n\nVálido por ${env.OTP_EXPIRES_MINUTES} minutos.\n\n_No compartas este código con nadie._`,
    LOGIN: `🔐 *StayPass*\n\nCódigo de acceso: *${code}*\n\nVálido por ${env.OTP_EXPIRES_MINUTES} minutos.`,
    PASSWORD_RESET: `🔐 *StayPass*\n\nCódigo para restablecer contraseña: *${code}*\n\nVálido por ${env.OTP_EXPIRES_MINUTES} minutos.\n\n_Si no solicitaste esto, ignora este mensaje._`,
  }

  const message = messages[purpose] || `Tu código es: ${code}`
  const provider = String(process.env.WHATSAPP_PROVIDER || env.WHATSAPP_PROVIDER || 'twilio')
    .trim()
    .toLowerCase()

  const metaToken = process.env.META_WHATSAPP_TOKEN || ''
  const metaPhoneNumberId = process.env.META_PHONE_NUMBER_ID || ''
  const twilioSid = process.env.TWILIO_ACCOUNT_SID || env.TWILIO_ACCOUNT_SID || ''

  const hasAnyCredentials =
    provider === 'meta'
      ? Boolean(metaToken || metaPhoneNumberId)
      : provider === 'twilio'
        ? Boolean(twilioSid)
        : false

  if (env.isDev() && (provider === 'meta' || provider === 'twilio') && !hasAnyCredentials) {
    // Modo desarrollo: solo imprimir en consola (nunca fuera de env.isDev())
    console.log(`\n📱 [WhatsApp OTP - DEV MODE]`)
    console.log(`   Para: ${phone}`)
    console.log(`   Código: ${code}`)
    console.log(`   Propósito: ${purpose}\n`)
    return { success: true, dev: true }
  }

  if (provider === 'meta') {
    return sendViaMeta(phone, message, {
      token: metaToken,
      phoneNumberId: metaPhoneNumberId,
      apiVersion: process.env.META_GRAPH_API_VERSION || DEFAULT_META_GRAPH_VERSION,
    })
  }

  if (provider === 'twilio') {
    return sendViaTwilio(phone, message)
  }

  throw new Error(`Proveedor WhatsApp no soportado: ${provider}`)
}

async function sendViaMeta(phone, message, config = {}) {
  const token = config.token ?? process.env.META_WHATSAPP_TOKEN ?? ''
  const phoneNumberId = config.phoneNumberId ?? process.env.META_PHONE_NUMBER_ID ?? ''
  const rawVersion = config.apiVersion || process.env.META_GRAPH_API_VERSION || DEFAULT_META_GRAPH_VERSION
  const apiVersion = /^v\d+\.\d+$/.test(rawVersion) ? rawVersion : DEFAULT_META_GRAPH_VERSION

  if (!token || !phoneNumberId) {
    throw new Error('Credenciales de Meta WhatsApp incompletas (requiere META_WHATSAPP_TOKEN y META_PHONE_NUMBER_ID)')
  }

  const recipient = String(phone || '').replace(/\D/g, '')
  if (!recipient) {
    throw new Error('Número de teléfono destino inválido para Meta WhatsApp')
  }

  const url = `https://graph.facebook.com/${apiVersion}/${encodeURIComponent(phoneNumberId)}/messages`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: recipient,
      type: 'text',
      text: {
        preview_url: false,
        body: message,
      },
    }),
    signal: AbortSignal.timeout(8000),
  })

  if (!res.ok) {
    let errorDetail = `HTTP ${res.status}`
    try {
      const errBody = await res.json()
      const apiMessage = errBody?.error?.message
      const apiCode = errBody?.error?.code
      if (apiMessage) {
        errorDetail = `HTTP ${res.status} (${apiCode ?? 'meta_error'}): ${apiMessage}`
      }
    } catch (_) {
      // Ignorar cuerpo no-JSON sin exponer tokens ni OTP
    }
    const error = new Error(`Error enviando WhatsApp vía Meta Cloud API: ${errorDetail}`)
    error.statusCode = 502
    throw error
  }

  const data = await res.json().catch(() => ({}))
  return {
    success: true,
    provider: 'meta',
    messageId: data?.messages?.[0]?.id || null,
  }
}

async function sendViaTwilio(phone, message) {
  // Lazy-load del cliente Twilio para no romper si no está instalado en dev
  let twilio
  try {
    twilio = require('twilio')
  } catch {
    throw new Error('Paquete twilio no instalado. Ejecuta: npm install twilio')
  }

  const client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN)

  const result = await client.messages.create({
    from: env.TWILIO_WHATSAPP_FROM,
    to: `whatsapp:${phone}`,
    body: message,
  })

  return { success: true, provider: 'twilio', sid: result.sid }
}

module.exports = { sendWhatsAppOtp, sendViaMeta }
