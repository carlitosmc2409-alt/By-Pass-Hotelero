const bdvAdapter = require('./bdvAdapter')
const banescoAdapter = require('./banescoAdapter')
const mercantilAdapter = require('./mercantilAdapter')
const provincialAdapter = require('./provincialAdapter')
const bncAdapter = require('./bncAdapter')

const ADAPTERS = Object.freeze({
  '0102': bdvAdapter,
  '0134': banescoAdapter,
  '0105': mercantilAdapter,
  '0108': provincialAdapter,
  '0191': bncAdapter,
})

const HEADER_BRAND_PATTERNS = Object.freeze({
  '0102': /\b(?:bdv|bdvapp|pagomovilbdv|banco\s+de\s+venezuela)\b/i,
  '0134': /\b(?:banesco(?:movil|pagomovil)?|banesco\s+online)\b/i,
  '0105': /\b(?:mercantil(?:\s+movil)?|tpago)\b/i,
  '0108': /\b(?:provincial|bbva|dinero\s+rapido|provinet)\b/i,
  '0191': /\b(?:bnc(?:net)?|banco\s+nacional\s+de\s+credito)\b/i,
})

const CONCEPT_PATTERN = /\b(?:Concepto|Motivo|Descripci[oó]n|Observaci[oó]n)\s*[:.-]\s*([\s\S]*)$/i

function stripAccents(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

function getHeaderText(rawText) {
  const match = rawText.match(CONCEPT_PATTERN)
  return match ? rawText.slice(0, match.index).trim() : rawText.trim()
}

function detectAdapter(rawText) {
  const normalizedHeader = stripAccents(getHeaderText(rawText))
  let bestAdapter = null
  let bestIndex = Number.POSITIVE_INFINITY

  for (const adapter of Object.values(ADAPTERS)) {
    const pattern = HEADER_BRAND_PATTERNS[adapter.bankCode]
    if (!pattern) continue
    const match = pattern.exec(normalizedHeader)
    if (match && match.index < bestIndex) {
      bestIndex = match.index
      bestAdapter = adapter
    }
  }

  if (bestAdapter) return bestAdapter

  for (const adapter of Object.values(ADAPTERS)) {
    if (adapter.canHandle(rawText)) return adapter
  }

  return null
}

function emptyResult(preferredAdapter = null, preferredBankCode = null) {
  return {
    bankCode: preferredAdapter ? preferredAdapter.bankCode : preferredBankCode,
    source: preferredAdapter ? preferredAdapter.sourceEnum : null,
    isIncomingCredit: false,
    amountVes: null,
    reference: null,
    payerPhone: null,
    payerCedula: null,
    payerBank: null,
    concept: null,
  }
}

/**
 * Parsea una notificación push/SMS bancaria venezolana usando el adaptador
 * correspondiente a `preferredBankCode` o detectando automáticamente el banco
 * emisor de la notificación a partir del encabezado (con Concepto/Motivo aislado).
 */
function parseBankNotification(rawText, preferredBankCode = null) {
  const code = preferredBankCode !== null && preferredBankCode !== undefined
    ? String(preferredBankCode).trim()
    : ''
  const preferredAdapter = code && Object.prototype.hasOwnProperty.call(ADAPTERS, code)
    ? ADAPTERS[code]
    : null

  if (!rawText || typeof rawText !== 'string') {
    return emptyResult(preferredAdapter, null)
  }

  if (preferredAdapter) {
    return preferredAdapter.parse(rawText)
  }

  const detected = detectAdapter(rawText)
  if (!detected) {
    return emptyResult(null, null)
  }

  return detected.parse(rawText)
}

function listSupportedBanks() {
  return Object.values(ADAPTERS).map((adapter) => ({
    bankCode: adapter.bankCode,
    bankName: adapter.bankName,
    sourceEnum: adapter.sourceEnum,
  }))
}

module.exports = {
  ADAPTERS,
  parseBankNotification,
  listSupportedBanks,
}
