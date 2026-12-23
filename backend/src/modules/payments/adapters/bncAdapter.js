const { BANKS, bankName } = require('../../../utils/banks')

const BANK_CODE = '0191'
const BANK_NAME = bankName(BANK_CODE) || 'Banco Nacional de Crédito (BNC)'
const SOURCE_ENUM = 'BNC_NOTIFICATION'

const BRAND_PATTERN = /\b(?:bnc(?:net)?|banco\s+nacional\s+de\s+credito)\b/i
const CONCEPT_PATTERN = /\b(?:Concepto|Motivo|Descripci[oó]n|Observaci[oó]n)\s*[:.-]\s*([\s\S]*)$/i
const OUTGOING_PATTERN = /\b(?:enviad[oa]s?|enviaste|debitad[oa]s?|debito|cargo(?:\s+en\s+cuenta|\s+a\s+tu\s+cuenta)?|retir[oa](?:ste)?|compra(?:s|ste)?|consumo|pagaste|transferiste|egreso|transferencia\s+realizada|pago\s+realizado|pago\s+emitido|pago\s+enviado|se\s+ha\s+debitado|se\s+debito|se\s+realizo\s+un\s+(?:cargo|debito|pago|retiro)|has\s+enviado|has\s+realizado\s+un\s+pago|operacion\s+de\s+debito|comision\s+cobrada)\b/i
const INCOMING_PATTERN = /\b(?:recibid[oa]s?|recibiste|abono|abonad[oa]s?|acreditad[oa]s?|credito\s+(?:en\s+(?:tu\s+)?cuenta|recibid[oa])|nota\s+de\s+credito|ingreso|te\s+depositaron|deposito\s+recibido)\b/i

const PAYER_BANK_NAMES = [
  [/^(?:banco\s+de\s+venezuela|bdv)\b/i, '0102'],
  [/^(?:venezolano\s+de\s+credito)\b/i, '0104'],
  [/^mercantil\b/i, '0105'],
  [/^(?:provincial|bbva)\b/i, '0108'],
  [/^bancaribe\b/i, '0114'],
  [/^exterior\b/i, '0115'],
  [/^caroni\b/i, '0128'],
  [/^banesco\b/i, '0134'],
  [/^sofitasa\b/i, '0137'],
  [/^plaza\b/i, '0138'],
  [/^bangente\b/i, '0146'],
  [/^(?:bfc|fondo\s+comun)\b/i, '0151'],
  [/^100%\s*banco\b/i, '0156'],
  [/^delsur\b/i, '0157'],
  [/^(?:del\s+)?tesoro\b/i, '0163'],
  [/^agricola\b/i, '0166'],
  [/^bancrecer\b/i, '0168'],
  [/^mi\s+banco\b/i, '0169'],
  [/^activo\b/i, '0171'],
  [/^bancamiga\b/i, '0172'],
  [/^banplus\b/i, '0174'],
  [/^bicentenario\b/i, '0175'],
  [/^banfanb\b/i, '0177'],
  [/^(?:bnc|nacional\s+de\s+credito)\b/i, '0191'],
]

function stripAccents(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

function stripConcept(rawText) {
  const match = rawText.match(CONCEPT_PATTERN)
  if (!match) {
    return { headerText: rawText.trim(), concept: null }
  }
  return {
    headerText: rawText.slice(0, match.index).trim(),
    concept: match[1].trim() || null,
  }
}

function normalizeAmountVes(headerText) {
  const match = headerText.match(/(?:Bs\.?(?:[SD]\.?)?|VES)\s*([0-9][0-9.,]*)/i)
  if (!match) return null

  const cleaned = match[1].trim().replace(/[.,]+$/, '')
  if (!cleaned) return null

  const hasComma = cleaned.includes(',')
  const hasDot = cleaned.includes('.')
  let normalized

  if (hasComma && hasDot) {
    normalized = cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')
      ? cleaned.replace(/\./g, '').replace(',', '.')
      : cleaned.replace(/,/g, '')
  } else if (hasComma) {
    const parts = cleaned.split(',')
    normalized = parts.length === 2 && parts[1].length <= 2
      ? cleaned.replace(',', '.')
      : /^\d{1,3}(,\d{3})+$/.test(cleaned)
        ? cleaned.replace(/,/g, '')
        : ''
  } else if (hasDot) {
    const parts = cleaned.split('.')
    normalized = parts.length === 2 && parts[1].length <= 2
      ? cleaned
      : /^\d{1,3}(\.\d{3})+$/.test(cleaned)
        ? cleaned.replace(/\./g, '')
        : ''
  } else {
    normalized = cleaned
  }

  if (!normalized) return null
  const parsed = Number.parseFloat(normalized)
  if (!Number.isFinite(parsed) || parsed <= 0) return null
  return Math.round((parsed + Number.EPSILON) * 100) / 100
}

function extractReference(headerText) {
  const normalized = stripAccents(headerText)
  const match = normalized.match(
    /\b(?:Ref(?:erencia)?|Nro\.?\s*(?:de\s*)?(?:Ref(?:erencia)?|Operacion)|Operacion(?:\s*Nro\.?)?|Op|Comprobante)\s*[:.#-]?\s*([0-9][0-9-]{3,24})/i
  )
  if (!match) return null
  const digits = match[1].replace(/\D/g, '')
  return digits.length >= 4 && digits.length <= 20 ? digits : null
}

function extractPayerPhone(headerText) {
  const match = headerText.match(
    /(?<![0-9])(?:\+?58|0)?[\s-]{0,3}(4(?:12|14|24|16|26|22))[\s-]{0,3}([0-9]{3})[\s-]{0,3}([0-9]{4})(?![0-9])/
  )
  if (!match) return null
  return `+58${match[1]}${match[2]}${match[3]}`
}

function extractPayerCedula(headerText) {
  const normalized = stripAccents(headerText)
  const labeled = normalized.match(
    /\b(?:C\.?I\.?|Cedula|Doc(?:umento)?)\s*[:.#-]?\s*([VE])?[\s.-]{0,3}([0-9]{1,3}(?:\.[0-9]{3}){1,2}|[0-9]{6,9})(?![0-9])/i
  )
  if (labeled) {
    const digits = labeled[2].replace(/\D/g, '')
    if (digits.length >= 6 && digits.length <= 9) {
      return labeled[1] ? `${labeled[1].toUpperCase()}${digits}` : digits
    }
  }

  const prefixed = normalized.match(
    /(?<![A-Za-z0-9])([VE])[\s.-]{0,3}([0-9]{1,3}(?:\.[0-9]{3}){1,2}|[0-9]{6,9})(?![0-9])/i
  )
  if (prefixed) {
    const digits = prefixed[2].replace(/\D/g, '')
    if (digits.length >= 6 && digits.length <= 9) {
      return `${prefixed[1].toUpperCase()}${digits}`
    }
  }
  return null
}

function extractPayerBank(headerText) {
  const normalized = stripAccents(headerText)
  const codeMatch = normalized.match(
    /\b(?:banco(?:\s+(?:emisor|origen|de\s+origen))?|bco\.?)\s*[:.#-]?\s*(01[0-9]{2})(?![0-9])/i
  )
  if (codeMatch && BANKS[codeMatch[1]]) {
    return codeMatch[1]
  }

  const parenMatch = normalized.match(/\(\s*(01[0-9]{2})\s*\)/)
  if (parenMatch && BANKS[parenMatch[1]]) {
    return parenMatch[1]
  }

  const namedRegex = /\b(?:banco(?:\s+(?:emisor|origen|de\s+origen))?|bco\.?)\s*[:.#-]?\s*([A-Za-z0-9% ]{2,35})/gi
  for (const namedMatch of normalized.matchAll(namedRegex)) {
    const prefix = normalized.slice(0, namedMatch.index)
    const isHeaderPrefix = namedMatch.index === 0 || /^\s*(?:alerta|aviso|notificacion)(?:\s+de)?\s*[:.-]?\s*$/i.test(prefix)
    if (isHeaderPrefix) continue
    const candidate = namedMatch[1].trim()
    for (const [pattern, code] of PAYER_BANK_NAMES) {
      if (pattern.test(candidate)) {
        return code
      }
    }
  }

  return null
}

function emptyResult() {
  return {
    bankCode: BANK_CODE,
    source: SOURCE_ENUM,
    isIncomingCredit: false,
    amountVes: null,
    reference: null,
    payerPhone: null,
    payerCedula: null,
    payerBank: null,
    concept: null,
  }
}

function canHandle(rawText) {
  if (!rawText || typeof rawText !== 'string') return false
  const { headerText } = stripConcept(rawText)
  return BRAND_PATTERN.test(stripAccents(headerText))
}

function parse(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return emptyResult()
  }

  const { headerText, concept } = stripConcept(rawText)
  if (!headerText) {
    return { ...emptyResult(), concept }
  }

  const normalizedHeader = stripAccents(headerText)
  const isOutgoing = OUTGOING_PATTERN.test(normalizedHeader)
  const hasIncomingKeyword = INCOMING_PATTERN.test(normalizedHeader)
  const amountVes = normalizeAmountVes(headerText)
  const reference = extractReference(headerText)
  const payerPhone = extractPayerPhone(headerText)
  const payerCedula = extractPayerCedula(headerText)
  const payerBank = extractPayerBank(headerText)
  const isIncomingCredit = !isOutgoing && (hasIncomingKeyword || (amountVes !== null && reference !== null))

  return {
    bankCode: BANK_CODE,
    source: SOURCE_ENUM,
    isIncomingCredit,
    amountVes,
    reference,
    payerPhone,
    payerCedula,
    payerBank,
    concept,
  }
}

module.exports = {
  bankCode: BANK_CODE,
  bankName: BANK_NAME,
  sourceEnum: SOURCE_ENUM,
  canHandle,
  parse,
}
