/**
 * Utilidades de zona horaria para Venezuela (America/Caracas, UTC-4 fijo sin horario de verano).
 * Evita que los cierres diarios/mensuales de ingresos se desplacen 4 horas en servidores UTC (Vercel/AWS).
 */
const VET_OFFSET_MS = -4 * 60 * 60 * 1000

function getVenezuelaParts(date = new Date()) {
  const shifted = new Date(date.getTime() + VET_OFFSET_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(), // 0-indexed
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
  }
}

/**
 * Retorna el instante UTC correspondiente a las 00:00:00.000 de hoy en Venezuela (America/Caracas).
 */
function getVenezuelaStartOfDay(date = new Date()) {
  const { year, month, day } = getVenezuelaParts(date)
  return new Date(Date.UTC(year, month, day, 4, 0, 0, 0))
}

/**
 * Retorna el instante UTC correspondiente al día 1 a las 00:00:00.000 del mes actual en Venezuela.
 */
function getVenezuelaStartOfMonth(date = new Date()) {
  const { year, month } = getVenezuelaParts(date)
  return new Date(Date.UTC(year, month, 1, 4, 0, 0, 0))
}

module.exports = {
  VET_OFFSET_MS,
  getVenezuelaParts,
  getVenezuelaStartOfDay,
  getVenezuelaStartOfMonth,
}
