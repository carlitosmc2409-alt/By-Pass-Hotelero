const DEFAULT_FAAC_CONFIG = {
  enabled: true,
  model: 'FAAC 615 BPR / Placa E615',
  entryDeviceId: 'faac-entrada-1',
  exitDeviceId: 'faac-salida-1',
  contactType: 'NO (OPEN-A + GND)',
  pulseDurationMs: 1000,
  exitGraceMinutes: 15,
  relayWebhookUrl: '',
}

const DEFAULT_ROOM_SERVICE_MENU = [
  {
    id: 'agua-x2',
    name: 'Agua Mineral Fría (x2)',
    category: 'BEBIDAS',
    priceUsd: 3,
    description: 'Dos botellas de 500 ml entregadas por esclusa privada.',
    available: true,
  },
  {
    id: 'refrescos-hielo',
    name: 'Pack Refrescos + Cubeta de Hielo',
    category: 'BEBIDAS',
    priceUsd: 5,
    description: 'Dos refrescos en lata más cubeta térmica sellada.',
    available: true,
  },
  {
    id: 'combo-snacks',
    name: 'Combo Snacks Nocturno',
    category: 'SNACKS',
    priceUsd: 8,
    description: 'Mix salado gourmet, chocolates e hidratación para dos.',
    available: true,
  },
  {
    id: 'kit-discreto',
    name: 'Kit Íntimo & Cuidado Personal',
    category: 'BIENESTAR',
    priceUsd: 10,
    description: 'Empaque neutro sellado entregado sin contacto en pasaplatos.',
    available: true,
  },
  {
    id: 'espumante-vip',
    name: 'Botella Espumante Fría + 2 Copas',
    category: 'VIP',
    priceUsd: 22,
    description: 'Servicio frío listo en esclusa privada de tu suite.',
    available: true,
  },
]

function normalizeHotelSettings(rawSettings) {
  const base = rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings)
    ? rawSettings
    : {}

  const faac = {
    ...DEFAULT_FAAC_CONFIG,
    ...(base.faac && typeof base.faac === 'object' ? base.faac : {}),
  }

  const roomServiceMenu = Array.isArray(base.roomServiceMenu) && base.roomServiceMenu.length > 0
    ? base.roomServiceMenu
    : DEFAULT_ROOM_SERVICE_MENU

  const cleaningStaff = Array.isArray(base.cleaningStaff)
    ? base.cleaningStaff
    : []

  const receptionStaff = Array.isArray(base.receptionStaff)
    ? base.receptionStaff
    : []

  return {
    ...base,
    faac,
    roomServiceMenu,
    cleaningStaff,
    receptionStaff,
  }
}

function sanitizeStaffList(staff = []) {
  return staff.map(({ pinHash, passwordHash, ...rest }) => rest)
}

const EXTENSION_PREFIX = 'EXTENSION_OF:'
const ROOM_SERVICE_PREFIX = 'ROOM_SERVICE_OF:'

function parseRoomServiceNote(notes) {
  if (!notes || typeof notes !== 'string' || !notes.startsWith(ROOM_SERVICE_PREFIX)) {
    return null
  }
  const rest = notes.slice(ROOM_SERVICE_PREFIX.length)
  const sepIdx = rest.indexOf('|')
  if (sepIdx === -1) {
    return { parentReservationId: rest, items: [], guestNote: '' }
  }
  const parentReservationId = rest.slice(0, sepIdx)
  try {
    const parsed = JSON.parse(rest.slice(sepIdx + 1))
    return {
      parentReservationId,
      items: Array.isArray(parsed.items) ? parsed.items : [],
      guestNote: parsed.guestNote || '',
    }
  } catch (_) {
    return { parentReservationId, items: [], guestNote: '' }
  }
}

function sanitizeHotelSettingsForOwner(rawSettings) {
  const norm = normalizeHotelSettings(rawSettings)
  return {
    ...norm,
    cleaningStaff: sanitizeStaffList(norm.cleaningStaff),
    receptionStaff: sanitizeStaffList(norm.receptionStaff),
  }
}

module.exports = {
  DEFAULT_FAAC_CONFIG,
  DEFAULT_ROOM_SERVICE_MENU,
  EXTENSION_PREFIX,
  ROOM_SERVICE_PREFIX,
  parseRoomServiceNote,
  normalizeHotelSettings,
  sanitizeStaffList,
  sanitizeHotelSettingsForOwner,
}
