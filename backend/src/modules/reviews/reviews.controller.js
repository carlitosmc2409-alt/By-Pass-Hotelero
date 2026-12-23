const { prisma } = require('../../config/database')
const { normalizeHotelSettings } = require('../../utils/hotelSettings')
const { z } = require('zod')
const { v4: uuidv4 } = require('uuid')

const createReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  tags: z.array(z.string().max(40)).max(6).optional().default([]),
  comment: z.string().max(500).optional().default(''),
})

// Cálculo honesto de reputación: únicamente reseñas verificadas reales del hotel (sin inflado artificial ni PII)
function computeHotelReviewsData(hotelSettings) {
  const realReviews = Array.isArray(hotelSettings?.reviews) ? hotelSettings.reviews : []
  const total = realReviews.length
  const sum = realReviews.reduce((acc, r) => acc + (Number(r.rating) || 0), 0)
  const averageRating = total > 0 ? Math.round((sum / total) * 10) / 10 : null

  return {
    averageRating,
    reviewsCount: total,
    reviews: realReviews.slice(0, 20).map(r => ({
      id: r.id,
      guestName: 'Huésped verificado',
      rating: r.rating,
      tags: Array.isArray(r.tags) ? r.tags : [],
      comment: r.comment || '',
      createdAt: r.createdAt,
    })),
  }
}

// POST /api/v1/reviews/reservation/:reservationId
async function handleCreateReview(request, reply) {
  const { reservationId } = request.params
  const { rating, tags, comment } = createReviewSchema.parse(request.body)

  const reservation = await prisma.reservation.findUnique({
    where: { id: reservationId },
    include: {
      room: {
        include: { hotel: true },
      },
      guest: true,
    },
  })

  if (!reservation) {
    return reply.status(404).send({ message: 'Reserva no encontrada' })
  }

  if (reservation.guestId !== request.user.id) {
    return reply.status(403).send({ message: 'Solo el huésped de esta reserva puede calificar' })
  }

  if (
    !['ACTIVE', 'COMPLETED', 'EXPIRED'].includes(reservation.status) ||
    reservation.notes?.startsWith('ROOM_SERVICE_OF:') ||
    reservation.notes?.startsWith('EXTENSION_OF:')
  ) {
    return reply.status(400).send({ message: 'Solo puedes calificar una estadía válida y confirmada' })
  }

  const hotel = reservation.room.hotel
  const currentSettings = typeof hotel.settings === 'object' && hotel.settings !== null
    ? hotel.settings
    : {}

  const existingReviews = Array.isArray(currentSettings.reviews)
    ? currentSettings.reviews
    : []

  // Iniciales discretas para proteger la privacidad del huésped (ej: "Carlos P.")
  const nameParts = (reservation.guest.fullName || 'Huésped').trim().split(/\s+/)
  const safeName = nameParts.length > 1
    ? `${nameParts[0]} ${nameParts[1][0]}.`
    : nameParts[0]

  const newReview = {
    id: uuidv4(),
    reservationId,
    guestName: safeName,
    rating,
    tags,
    comment: comment.trim(),
    roomName: reservation.room.name,
    createdAt: new Date().toISOString(),
  }

  const updatedReviews = [newReview, ...existingReviews.filter(r => r.reservationId !== reservationId)]

  await prisma.hotel.update({
    where: { id: hotel.id },
    data: {
      settings: {
        ...currentSettings,
        reviews: updatedReviews,
      },
    },
  })

  const stats = computeHotelReviewsData({ ...currentSettings, reviews: updatedReviews })

  return reply.status(201).send({
    message: '¡Gracias por tu reseña! Tu opinión fortalece la confianza de la comunidad.',
    review: newReview,
    hotelRating: stats.averageRating,
    totalReviews: stats.reviewsCount,
  })
}

// GET /api/v1/reviews/hotel/:hotelId
async function handleGetHotelReviews(request, reply) {
  const { hotelId } = request.params
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { id: true, name: true, settings: true },
  })

  if (!hotel) {
    return reply.status(404).send({ message: 'Hotel no encontrado' })
  }

  const stats = computeHotelReviewsData(hotel.settings)
  return reply.send({
    hotelId: hotel.id,
    hotelName: hotel.name,
    ...stats,
  })
}

module.exports = {
  handleCreateReview,
  handleGetHotelReviews,
  computeHotelReviewsData,
}
