-- ============================================================================
-- StayPass PMS v2 — Phase 1 (ZERO-DOWNTIME EXPAND)
-- Migration: 20261223_v2_expand_saas_tables
-- ============================================================================
-- Purely additive PostgreSQL DDL safe to run inside Prisma's transaction
-- (`prisma migrate deploy`).
--
-- IMPORTANT:
--   1. NO `CREATE INDEX CONCURRENTLY` here (cannot run inside a transaction).
--      Non-blocking indexes on existing tables, FK validations, NOT VALID CHECK
--      constraints, and Supabase RLS lockdown live in:
--        backend/prisma/migrations/manual_v2_concurrent_indexes.sql
--   2. Existing timestamp columns remain `TIMESTAMP(3)` in Phase 1. Only
--      brand-new timestamp columns use `TIMESTAMPTZ(3)`.
--   3. New FKs on existing tables are added with `NOT VALID` to avoid full-table
--      validating scans inside the migration transaction; validate them in
--      `manual_v2_concurrent_indexes.sql`.
--   4. If `bank_events` or `access_logs` already have >100k rows in production,
--      pre-create `bank_events_idempotencyKey_key` and
--      `access_logs_idempotencyKey_key` CONCURRENTLY before `migrate deploy`.
--      (The `IF NOT EXISTS` clauses below make them safe no-ops in that case.)
--   5. Requires PostgreSQL 12+ for transactional `ALTER TYPE ... ADD VALUE`.
--      (Supabase runs PostgreSQL 15+.)
-- ============================================================================

-- ── 1. CreateEnum (new v2 enums) ─────────────────────────────────────────────
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'PAUSED', 'CANCELLED', 'EXPIRED');

CREATE TYPE "BillingCycle" AS ENUM ('MONTHLY', 'QUARTERLY', 'ANNUAL');

CREATE TYPE "HotelMemberRole" AS ENUM ('CLEANING', 'RECEPTIONIST', 'MANAGER');

CREATE TYPE "OtpChannel" AS ENUM ('WHATSAPP', 'SMS', 'EMAIL');

CREATE TYPE "ReservationKind" AS ENUM ('STAY', 'EXTENSION', 'ROOM_SERVICE');

CREATE TYPE "AuditActorType" AS ENUM ('OWNER', 'HOTEL_MEMBER', 'GUEST', 'SYSTEM', 'IOT_DEVICE', 'BANK_BRIDGE', 'WEBHOOK', 'CRON');

CREATE TYPE "AuditAction" AS ENUM (
    'PAYMENT_CONFIRMED_MANUAL',
    'PAYMENT_CONFIRMED_AUTO',
    'PAYMENT_REJECTED',
    'PAYMENT_REFUNDED',
    'BANK_EVENT_RECEIVED',
    'RESERVATION_CANCELLED',
    'RESERVATION_EXPIRED',
    'RESERVATION_CHECKOUT',
    'FAAC_PULSE_OWNER',
    'FAAC_PULSE_GUEST',
    'FAAC_RELAY_CONFIG_UPDATED',
    'STAFF_CREATED',
    'STAFF_UPDATED',
    'STAFF_DEACTIVATED',
    'HOTEL_UPDATED',
    'HOTEL_DELETED',
    'ROOM_CREATED',
    'ROOM_UPDATED',
    'ROOM_DELETED',
    'ROOM_STATUS_CHANGED',
    'SUBSCRIPTION_CHANGED',
    'AUTH_LOGIN',
    'AUTH_LOGOUT',
    'AUTH_REFRESH_REUSE_DETECTED',
    'AUTH_PASSWORD_RESET',
    'OTP_VERIFIED',
    'OTP_LOCKED',
    'REVIEW_CREATED',
    'OTHER'
);

-- ── 2. Extend existing BankEventSource enum (backward-compatible) ────────────
ALTER TYPE "BankEventSource" ADD VALUE IF NOT EXISTS 'BANESCO_NOTIFICATION';
ALTER TYPE "BankEventSource" ADD VALUE IF NOT EXISTS 'MERCANTIL_NOTIFICATION';
ALTER TYPE "BankEventSource" ADD VALUE IF NOT EXISTS 'PROVINCIAL_NOTIFICATION';
ALTER TYPE "BankEventSource" ADD VALUE IF NOT EXISTS 'BNC_NOTIFICATION';
ALTER TYPE "BankEventSource" ADD VALUE IF NOT EXISTS 'BANK_API_WEBHOOK';

-- ── 3. AlterTable (additive nullable / defaulted columns on existing tables) ─
-- PostgreSQL 11+ adds constant-default NOT NULL columns and drops NOT NULL
-- as instant metadata-only operations (no table rewrite).

ALTER TABLE "hotels"
    ADD COLUMN "ratingAvg" DECIMAL(3,2),
    ADD COLUMN "reviewsCount" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "deletedAt" TIMESTAMPTZ(3);

ALTER TABLE "rooms"
    ADD COLUMN "deletedAt" TIMESTAMPTZ(3);

ALTER TABLE "otp_codes"
    ADD COLUMN "ownerId" TEXT,
    ADD COLUMN "channel" "OtpChannel" NOT NULL DEFAULT 'WHATSAPP',
    ADD COLUMN "recipient" TEXT,
    ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    ALTER COLUMN "phone" DROP NOT NULL,
    ALTER COLUMN "code" DROP NOT NULL;

ALTER TABLE "refresh_tokens"
    ADD COLUMN "hotelMemberId" TEXT,
    ADD COLUMN "replacedByTokenHash" TEXT;

ALTER TABLE "reservations"
    ADD COLUMN "kind" "ReservationKind" NOT NULL DEFAULT 'STAY',
    ADD COLUMN "parentReservationId" TEXT;

ALTER TABLE "payments"
    ADD COLUMN "hotelId" TEXT,
    ADD COLUMN "referenceLast6" TEXT,
    ADD COLUMN "confirmedByType" TEXT,
    ADD COLUMN "confirmedById" TEXT;

ALTER TABLE "bank_events"
    ADD COLUMN "bankCode" TEXT NOT NULL DEFAULT '0102',
    ADD COLUMN "externalEventId" TEXT,
    ADD COLUMN "idempotencyKey" TEXT,
    ADD COLUMN "referenceLast6" TEXT,
    ADD COLUMN "eventDay" DATE;

ALTER TABLE "access_logs"
    ADD COLUMN "hotelId" TEXT,
    ADD COLUMN "idempotencyKey" TEXT,
    ALTER COLUMN "accessTokenId" DROP NOT NULL;

-- ── 4. CreateTable (new normalized SaaS & serverless-safe tables) ────────────

CREATE TABLE "plans" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "badge" TEXT,
    "monthlyUsd" DECIMAL(10,2) NOT NULL,
    "pricePerExtraRoomUsd" DECIMAL(10,2) NOT NULL,
    "includedRooms" INTEGER NOT NULL,
    "recommendedFor" TEXT NOT NULL,
    "hardwareRequired" BOOLEAN NOT NULL DEFAULT false,
    "directBookingCommissionPct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "marketplaceDiscoveryCommissionPct" DECIMAL(5,2) NOT NULL,
    "features" JSONB NOT NULL DEFAULT '[]',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "subscriptions" (
    "id" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'TRIALING',
    "billingCycle" "BillingCycle" NOT NULL DEFAULT 'MONTHLY',
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "monthlyAmountUsd" DECIMAL(10,2) NOT NULL,
    "includedRoomsSnapshot" INTEGER NOT NULL,
    "extraRoomsCount" INTEGER NOT NULL DEFAULT 0,
    "haasAddonId" TEXT,
    "haasLanes" INTEGER NOT NULL DEFAULT 0,
    "haasUpfrontUsd" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "haasMonthlyUsd" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "trialEndsAt" TIMESTAMPTZ(3),
    "currentPeriodStart" TIMESTAMPTZ(3) NOT NULL,
    "currentPeriodEnd" TIMESTAMPTZ(3) NOT NULL,
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelReason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "hotel_members" (
    "id" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "role" "HotelMemberRole" NOT NULL,
    "fullName" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "credentialHash" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastLoginAt" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "hotel_members_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "reviews" (
    "id" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "tags" JSONB NOT NULL DEFAULT '[]',
    "comment" TEXT NOT NULL DEFAULT '',
    "roomNameSnapshot" TEXT,
    "guestDisplayLabel" TEXT,
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "iot_devices" (
    "id" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "zone" TEXT NOT NULL DEFAULT 'FAAC_ENTRY',
    "firmware" TEXT NOT NULL DEFAULT 'ESP32-StayPass-1.0',
    "rssiDbm" INTEGER,
    "opticalReader" TEXT NOT NULL DEFAULT 'GM65_READY',
    "safePhotocell" TEXT NOT NULL DEFAULT 'CLEAR',
    "relayState" TEXT NOT NULL DEFAULT 'OPEN_NO',
    "uptimeSec" INTEGER NOT NULL DEFAULT 0,
    "ipAddress" TEXT,
    "emulated" BOOLEAN NOT NULL DEFAULT false,
    "pulseCount" INTEGER NOT NULL DEFAULT 0,
    "lastPulseAt" TIMESTAMPTZ(3),
    "lastLatencyMs" INTEGER,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "iot_devices_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "bdv_bridge_states" (
    "id" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "bankCode" TEXT NOT NULL DEFAULT '0102',
    "pendingQueueCount" INTEGER NOT NULL DEFAULT 0,
    "forwardedCount" INTEGER NOT NULL DEFAULT 0,
    "appVersion" TEXT,
    "lastIpAddress" TEXT,
    "lastHeartbeatAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastEventAt" TIMESTAMPTZ(3),
    "lastError" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "bdv_bridge_states_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "hotelId" TEXT,
    "actorType" "AuditActorType" NOT NULL,
    "actorId" TEXT,
    "action" "AuditAction" NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- ── 5. CreateIndex on NEW (empty) tables — instant, zero production contention ─

CREATE UNIQUE INDEX "subscriptions_hotelId_key" ON "subscriptions"("hotelId");
CREATE INDEX "subscriptions_planId_idx" ON "subscriptions"("planId");
CREATE INDEX "subscriptions_status_currentPeriodEnd_idx" ON "subscriptions"("status", "currentPeriodEnd");

CREATE UNIQUE INDEX "hotel_members_hotelId_alias_key" ON "hotel_members"("hotelId", "alias");
CREATE INDEX "hotel_members_hotelId_role_isActive_idx" ON "hotel_members"("hotelId", "role", "isActive");

CREATE UNIQUE INDEX "reviews_reservationId_key" ON "reviews"("reservationId");
CREATE INDEX "reviews_hotelId_isPublished_createdAt_idx" ON "reviews"("hotelId", "isPublished", "createdAt");
CREATE INDEX "reviews_guestId_idx" ON "reviews"("guestId");

CREATE UNIQUE INDEX "iot_devices_hotelId_deviceId_key" ON "iot_devices"("hotelId", "deviceId");
CREATE INDEX "iot_devices_hotelId_lastSeenAt_idx" ON "iot_devices"("hotelId", "lastSeenAt");

CREATE UNIQUE INDEX "bdv_bridge_states_hotelId_bankCode_key" ON "bdv_bridge_states"("hotelId", "bankCode");
CREATE INDEX "bdv_bridge_states_lastHeartbeatAt_idx" ON "bdv_bridge_states"("lastHeartbeatAt");

CREATE INDEX "audit_logs_hotelId_createdAt_idx" ON "audit_logs"("hotelId", "createdAt");
CREATE INDEX "audit_logs_entityType_entityId_idx" ON "audit_logs"("entityType", "entityId");
CREATE INDEX "audit_logs_actorType_actorId_createdAt_idx" ON "audit_logs"("actorType", "actorId", "createdAt");

-- Required @unique indexes on existing tables (all values are NULL on expand).
-- For very large production tables, pre-create these CONCURRENTLY using
-- manual_v2_concurrent_indexes.sql before running `prisma migrate deploy`.
CREATE UNIQUE INDEX IF NOT EXISTS "bank_events_idempotencyKey_key" ON "bank_events"("idempotencyKey");
CREATE UNIQUE INDEX IF NOT EXISTS "access_logs_idempotencyKey_key" ON "access_logs"("idempotencyKey");

-- Non-unique hot-path indexes on existing tables are intentionally deferred to
-- manual_v2_concurrent_indexes.sql (CREATE INDEX CONCURRENTLY).

-- ── 6. AddForeignKey ─────────────────────────────────────────────────────────
-- New (empty) tables: immediate validation (0 rows).
ALTER TABLE "subscriptions"
    ADD CONSTRAINT "subscriptions_hotelId_fkey"
    FOREIGN KEY ("hotelId") REFERENCES "hotels"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "subscriptions"
    ADD CONSTRAINT "subscriptions_planId_fkey"
    FOREIGN KEY ("planId") REFERENCES "plans"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "hotel_members"
    ADD CONSTRAINT "hotel_members_hotelId_fkey"
    FOREIGN KEY ("hotelId") REFERENCES "hotels"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "reviews"
    ADD CONSTRAINT "reviews_hotelId_fkey"
    FOREIGN KEY ("hotelId") REFERENCES "hotels"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "reviews"
    ADD CONSTRAINT "reviews_reservationId_fkey"
    FOREIGN KEY ("reservationId") REFERENCES "reservations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "reviews"
    ADD CONSTRAINT "reviews_guestId_fkey"
    FOREIGN KEY ("guestId") REFERENCES "guests"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "iot_devices"
    ADD CONSTRAINT "iot_devices_hotelId_fkey"
    FOREIGN KEY ("hotelId") REFERENCES "hotels"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bdv_bridge_states"
    ADD CONSTRAINT "bdv_bridge_states_hotelId_fkey"
    FOREIGN KEY ("hotelId") REFERENCES "hotels"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "audit_logs"
    ADD CONSTRAINT "audit_logs_hotelId_fkey"
    FOREIGN KEY ("hotelId") REFERENCES "hotels"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

-- Existing tables: added NOT VALID to avoid blocking validating table scans;
-- validate online via `VALIDATE CONSTRAINT` in manual_v2_concurrent_indexes.sql.
ALTER TABLE "otp_codes"
    ADD CONSTRAINT "otp_codes_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "owners"("id")
    ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

ALTER TABLE "refresh_tokens"
    ADD CONSTRAINT "refresh_tokens_hotelMemberId_fkey"
    FOREIGN KEY ("hotelMemberId") REFERENCES "hotel_members"("id")
    ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

ALTER TABLE "reservations"
    ADD CONSTRAINT "reservations_parentReservationId_fkey"
    FOREIGN KEY ("parentReservationId") REFERENCES "reservations"("id")
    ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

ALTER TABLE "payments"
    ADD CONSTRAINT "payments_hotelId_fkey"
    FOREIGN KEY ("hotelId") REFERENCES "hotels"("id")
    ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

ALTER TABLE "access_logs"
    ADD CONSTRAINT "access_logs_hotelId_fkey"
    FOREIGN KEY ("hotelId") REFERENCES "hotels"("id")
    ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
