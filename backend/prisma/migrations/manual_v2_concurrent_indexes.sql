-- ============================================================================
-- StayPass PMS v2 — Phase 1 Manual Non-Transactional Post-Expand Script
-- File: backend/prisma/migrations/manual_v2_concurrent_indexes.sql
-- ============================================================================
-- DO NOT place this file inside a Prisma migration folder (`migration.sql`),
-- and DO NOT wrap it in `BEGIN; ... COMMIT;`.
-- `CREATE INDEX CONCURRENTLY` cannot execute inside a transaction block.
--
-- HOW TO RUN:
--   Connect via DIRECT_URL (port 5432 — NEVER PgBouncer port 6543!):
--     psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f backend/prisma/migrations/manual_v2_concurrent_indexes.sql
--
-- Run AFTER `prisma migrate deploy` (except section 0, which may optionally be
-- run BEFORE `migrate deploy` on very large production tables).
-- ============================================================================

-- ── 0. Optional pre-create for @unique idempotencyKey indexes ────────────────
-- Safe to re-run (IF NOT EXISTS). If a concurrent build previously failed and
-- left an INVALID index, inspect `pg_index.indisvalid = false`, drop it with
-- `DROP INDEX CONCURRENTLY "<name>";`, and re-run this statement.

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "bank_events_idempotencyKey_key"
    ON "bank_events" ("idempotencyKey");

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "access_logs_idempotencyKey_key"
    ON "access_logs" ("idempotencyKey");

-- ── 1. Non-blocking B-tree & partial indexes on EXISTING tables ──────────────
-- Names match `@@index(..., map: "...")` in backend/prisma/schema.prisma where
-- expressible in Prisma 5.22; partial indexes (WHERE ...) live solely here.

-- hotels
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_hotels_owner_id"
    ON "hotels" ("ownerId");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_hotels_deleted_created"
    ON "hotels" ("deletedAt", "createdAt");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_hotels_active_city"
    ON "hotels" ("status", "city")
    WHERE "deletedAt" IS NULL;

-- rooms
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_rooms_hotel_deleted"
    ON "rooms" ("hotelId", "deletedAt");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_rooms_hotel_status_sort"
    ON "rooms" ("hotelId", "status", "sortOrder")
    WHERE "deletedAt" IS NULL;

-- reservations
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_reservations_room_status_checkin"
    ON "reservations" ("roomId", "status", "checkIn");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_reservations_guest_created"
    ON "reservations" ("guestId", "createdAt" DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_reservations_status_checkout"
    ON "reservations" ("status", "checkOut");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_reservations_kind_status"
    ON "reservations" ("kind", "status");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_reservations_parent_id"
    ON "reservations" ("parentReservationId")
    WHERE "parentReservationId" IS NOT NULL;

-- payments
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_payments_hotel_status_created"
    ON "payments" ("hotelId", "status", "createdAt");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_payments_status_expires"
    ON "payments" ("status", "expiresAt");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_payments_status_confirmed"
    ON "payments" ("status", "confirmedAt" DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_payments_hotel_ref_last6"
    ON "payments" ("hotelId", "referenceLast6")
    WHERE "referenceLast6" IS NOT NULL;

-- bank_events
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_bank_events_match_lookup"
    ON "bank_events" ("hotelId", "bankCode", "referenceLast6", "eventDay");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_bank_events_unmatched_recent"
    ON "bank_events" ("hotelId", "receivedAt" DESC)
    WHERE "matchedPaymentId" IS NULL;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "uq_bank_events_hotel_bank_ext_id"
    ON "bank_events" ("hotelId", "bankCode", "externalEventId")
    WHERE "externalEventId" IS NOT NULL;

-- otp_codes
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_otp_codes_recipient_lookup"
    ON "otp_codes" ("recipient", "purpose", "isUsed", "expiresAt");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_otp_codes_phone_lookup"
    ON "otp_codes" ("phone", "purpose", "isUsed", "expiresAt");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_otp_codes_owner_id"
    ON "otp_codes" ("ownerId");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_otp_codes_guest_id"
    ON "otp_codes" ("guestId");

-- refresh_tokens
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_refresh_tokens_guest_active"
    ON "refresh_tokens" ("guestId")
    WHERE "revokedAt" IS NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_refresh_tokens_owner_active"
    ON "refresh_tokens" ("ownerId")
    WHERE "revokedAt" IS NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_refresh_tokens_member_active"
    ON "refresh_tokens" ("hotelMemberId")
    WHERE "revokedAt" IS NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_refresh_tokens_expires_active"
    ON "refresh_tokens" ("expiresAt")
    WHERE "revokedAt" IS NULL;

-- access_tokens
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_access_tokens_valid_active"
    ON "access_tokens" ("validUntil")
    WHERE "isActive" = true;

-- access_logs
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_access_logs_token_created"
    ON "access_logs" ("accessTokenId", "createdAt" DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_access_logs_hotel_created"
    ON "access_logs" ("hotelId", "createdAt" DESC);

-- ── 2. Validate NOT VALID foreign keys added in Phase 1 EXPAND ───────────────
-- `VALIDATE CONSTRAINT` acquires only SHARE UPDATE EXCLUSIVE (does not block
-- concurrent reads or writes).

ALTER TABLE "otp_codes"      VALIDATE CONSTRAINT "otp_codes_ownerId_fkey";
ALTER TABLE "refresh_tokens" VALIDATE CONSTRAINT "refresh_tokens_hotelMemberId_fkey";
ALTER TABLE "reservations"   VALIDATE CONSTRAINT "reservations_parentReservationId_fkey";
ALTER TABLE "payments"       VALIDATE CONSTRAINT "payments_hotelId_fkey";
ALTER TABLE "access_logs"    VALIDATE CONSTRAINT "access_logs_hotelId_fkey";

-- ── 3. Data-integrity CHECK constraints (NOT VALID — zero blocking scan) ─────
-- Wrapped in DO blocks so this script can be safely re-run idempotently.
-- Run `VALIDATE CONSTRAINT` below once existing rows are audited clean.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_plans_pricing_valid') THEN
        ALTER TABLE "plans"
            ADD CONSTRAINT "chk_plans_pricing_valid"
            CHECK (
                "monthlyUsd" >= 0
                AND "pricePerExtraRoomUsd" >= 0
                AND "includedRooms" >= 0
                AND "directBookingCommissionPct" BETWEEN 0 AND 100
                AND "marketplaceDiscoveryCommissionPct" BETWEEN 0 AND 100
            ) NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_subscriptions_amounts_nonneg') THEN
        ALTER TABLE "subscriptions"
            ADD CONSTRAINT "chk_subscriptions_amounts_nonneg"
            CHECK (
                "monthlyAmountUsd" >= 0
                AND "extraRoomsCount" >= 0
                AND "haasLanes" >= 0
                AND "haasUpfrontUsd" >= 0
                AND "haasMonthlyUsd" >= 0
                AND "includedRoomsSnapshot" >= 0
                AND "currentPeriodEnd" >= "currentPeriodStart"
            ) NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_hotels_reputation_bounds') THEN
        ALTER TABLE "hotels"
            ADD CONSTRAINT "chk_hotels_reputation_bounds"
            CHECK (
                ("ratingAvg" IS NULL OR ("ratingAvg" >= 0 AND "ratingAvg" <= 5))
                AND "reviewsCount" >= 0
            ) NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_rooms_pricing_valid') THEN
        ALTER TABLE "rooms"
            ADD CONSTRAINT "chk_rooms_pricing_valid"
            CHECK (
                "pricePerHour" >= 0
                AND "pricePerNight" >= 0
                AND "maxGuests" > 0
            ) NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_reservations_bounds') THEN
        ALTER TABLE "reservations"
            ADD CONSTRAINT "chk_reservations_bounds"
            CHECK (
                "durationHours" > 0
                AND "totalAmount" >= 0
                AND "checkOut" >= "checkIn"
            ) NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_payments_amounts_valid') THEN
        ALTER TABLE "payments"
            ADD CONSTRAINT "chk_payments_amounts_valid"
            CHECK (
                "amount" >= 0
                AND ("amountVes" IS NULL OR "amountVes" >= 0)
                AND ("exchangeRate" IS NULL OR "exchangeRate" > 0)
            ) NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bank_events_amount_positive') THEN
        ALTER TABLE "bank_events"
            ADD CONSTRAINT "chk_bank_events_amount_positive"
            CHECK ("amountVes" > 0) NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_reviews_rating_range') THEN
        ALTER TABLE "reviews"
            ADD CONSTRAINT "chk_reviews_rating_range"
            CHECK ("rating" BETWEEN 1 AND 5) NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_otp_codes_attempts_valid') THEN
        ALTER TABLE "otp_codes"
            ADD CONSTRAINT "chk_otp_codes_attempts_valid"
            CHECK ("attempts" >= 0 AND "maxAttempts" > 0) NOT VALID;
    END IF;
END $$;

-- Optional validation pass (safe online, SHARE UPDATE EXCLUSIVE only):
-- Run AFTER checking legacy rows satisfy all constraints above.
-- ALTER TABLE "plans"         VALIDATE CONSTRAINT "chk_plans_pricing_valid";
-- ALTER TABLE "subscriptions" VALIDATE CONSTRAINT "chk_subscriptions_amounts_nonneg";
-- ALTER TABLE "hotels"        VALIDATE CONSTRAINT "chk_hotels_reputation_bounds";
-- ALTER TABLE "rooms"         VALIDATE CONSTRAINT "chk_rooms_pricing_valid";
-- ALTER TABLE "reservations"  VALIDATE CONSTRAINT "chk_reservations_bounds";
-- ALTER TABLE "payments"      VALIDATE CONSTRAINT "chk_payments_amounts_valid";
-- ALTER TABLE "bank_events"   VALIDATE CONSTRAINT "chk_bank_events_amount_positive";
-- ALTER TABLE "reviews"       VALIDATE CONSTRAINT "chk_reviews_rating_range";
-- ALTER TABLE "otp_codes"     VALIDATE CONSTRAINT "chk_otp_codes_attempts_valid";

-- ── 4. Supabase RLS & anon/authenticated PostgREST Lockdown (RECOMMENDED) ────
-- StayPass accesses PostgreSQL strictly through the Fastify backend (Prisma
-- connecting as the `postgres` role or a dedicated backend service role, NOT
-- via Supabase's public PostgREST Data API).
--
-- Enabling RLS with NO permissive policies for `anon` / `authenticated` plus
-- revoking direct grants ensures that even if the Supabase `anon` key is ever
-- exposed in a mobile/web bundle, ZERO tables (guests, encrypted payment info,
-- OTP hashes, refresh tokens, bank_events, hotel_members, audit_logs) can be
-- read or mutated via PostgREST.
--
-- NOTE: Review before running on non-Supabase PostgreSQL (roles `anon` and
-- `authenticated` exist by default on Supabase, not plain vanilla Postgres).
-- Uncomment and run manually on Supabase:
--
-- DO $$
-- DECLARE
--     tbl TEXT;
-- BEGIN
--     FOREACH tbl IN ARRAY ARRAY[
--         'owners', 'hotels', 'rooms', 'guests', 'otp_codes', 'refresh_tokens',
--         'reservations', 'payments', 'bank_events', 'access_tokens', 'access_logs',
--         'plans', 'subscriptions', 'hotel_members', 'reviews', 'iot_devices',
--         'bdv_bridge_states', 'audit_logs', '_prisma_migrations'
--     ] LOOP
--         IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
--             EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
--             EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated;', tbl);
--         END IF;
--     END LOOP;
-- END $$;
--
-- -- Also prevent future Prisma-created tables from granting access to anon/authenticated:
-- ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
-- ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
-- ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
--
-- -- Verify lock status:
-- -- SELECT tablename, rowsecurity
-- -- FROM pg_tables
-- -- WHERE schemaname = 'public'
-- -- ORDER BY tablename;
-- --
-- -- IMPORTANT: If the backend uses a dedicated non-superuser role (not `postgres`
-- -- and without BYPASSRLS), grant that backend role explicit policies or
-- -- BYPASSRLS before enabling RLS so Fastify requests are not denied.
