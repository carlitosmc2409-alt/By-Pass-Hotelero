# Guía de Migración Prisma v2 — SaaS Multi-Tenant (Zero-Downtime Expand)

Esta guía documenta el despliegue seguro de la **Fase 1 (EXPAND)** del esquema v2 de StayPass en PostgreSQL / Supabase Pro sin interrumpir el tráfico del runtime v1.

> **Principio rector:** *Expand → Migrate (Backfill + Dual-Write) → Contract.*  
> En Fase 1 **NO** se elimina ni renombra ninguna columna existente y **NO** se altera el tipo de timestamps existentes (`TIMESTAMP(3)`). Todos los cambios son estrictamente aditivos o relajaciones `DROP NOT NULL`.

---

## 1. Artefactos de Fase 1

| Archivo | Propósito | ¿Transaccional? |
|---|---|---|
| [`backend/prisma/schema.prisma`](../backend/prisma/schema.prisma) | Esquema v2 retrocompatible con v1 (7 tablas nuevas, 7 enums nuevos, columnas aditivas) | N/A |
| [`backend/prisma/migrations/20261223_v2_expand_saas_tables/migration.sql`](../backend/prisma/migrations/20261223_v2_expand_saas_tables/migration.sql) | DDL aditivo ejecutado por `prisma migrate deploy` (FKs en tablas existentes agregadas con `NOT VALID`) | Sí |
| [`backend/prisma/migrations/manual_v2_concurrent_indexes.sql`](../backend/prisma/migrations/manual_v2_concurrent_indexes.sql) | Índices `CONCURRENTLY`, `VALIDATE CONSTRAINT`, `CHECK ... NOT VALID` y bloqueo RLS/PostgREST para Supabase | **No** (ejecutar con `psql` directo) |
| [`backend/prisma/seed-plans.js`](../backend/prisma/seed-plans.js) | Upsert idempotente de `starter`, `pro`, `enterprise` alineado con `SAAS_PLANS` | Sí (idempotente) |

### Resumen de modelos nuevos
- **`plans`** (`Plan`) — catálogo comercial (`starter`, `pro`, `enterprise`).
- **`subscriptions`** (`Subscription`) — suscripción SaaS + add-on HaaS FAAC (`faac-totem-kit`) por hotel (`hotelId @unique`).
- **`hotel_members`** (`HotelMember`) — personal operativo (`CLEANING`, `RECEPTIONIST`, `MANAGER`) con `@@unique([hotelId, alias])`.
- **`reviews`** (`Review`) — reseñas verificadas (`reservationId @unique`, sin PII completa pública).
- **`iot_devices`** (`IotDevice`) — estado persistente de tótems ESP32/GM65/FAAC (`@@unique([hotelId, deviceId])`, reemplaza `Map` en memoria).
- **`bdv_bridge_states`** (`BdvBridgeState`) — heartbeat persistente del puente Android bancario (`@@unique([hotelId, bankCode])`, reemplaza `Map` en memoria).
- **`audit_logs`** (`AuditLog`) — trazabilidad inmutable de acciones críticas multi-tenant.

### Columnas aditivas en tablas existentes
- **`hotels`**: `ratingAvg DECIMAL(3,2)`, `reviewsCount INT DEFAULT 0`, `deletedAt TIMESTAMPTZ(3)`.
- **`rooms`**: `deletedAt TIMESTAMPTZ(3)`.
- **`otp_codes`**: `ownerId TEXT`, `channel OtpChannel DEFAULT 'WHATSAPP'`, `recipient TEXT`, `attempts INT DEFAULT 0`, `maxAttempts INT DEFAULT 5`, y `DROP NOT NULL` en `phone` y `code`.
- **`refresh_tokens`**: `hotelMemberId TEXT`, `replacedByTokenHash TEXT`.
- **`reservations`**: `kind ReservationKind DEFAULT 'STAY'`, `parentReservationId TEXT`.
- **`payments`**: `hotelId TEXT`, `referenceLast6 TEXT`, `confirmedByType TEXT`, `confirmedById TEXT`.
- **`bank_events`**: `bankCode TEXT DEFAULT '0102'`, `externalEventId TEXT`, `idempotencyKey TEXT UNIQUE`, `referenceLast6 TEXT`, `eventDay DATE`. Valores añadidos a `BankEventSource`: `BANESCO_NOTIFICATION`, `MERCANTIL_NOTIFICATION`, `PROVINCIAL_NOTIFICATION`, `BNC_NOTIFICATION`, `BANK_API_WEBHOOK`.
- **`access_logs`**: `hotelId TEXT`, `idempotencyKey TEXT UNIQUE`, y `DROP NOT NULL` en `accessTokenId`.

---

## 2. Configuración Supabase Pro + PgBouncer (Vercel Serverless)

Prisma usa **dos** tipos de conexión en despliegues serverless sobre Supabase Pro:

| Uso | Variable | Puerto | Parámetros obligatorios |
|---|---|---|---|
| **Runtime API (Vercel / Serverless)** | `DATABASE_URL` | `6543` (Supavisor / PgBouncer transaction pooler) | `?pgbouncer=true&connection_limit=1&pool_timeout=20&sslmode=require` |
| **Migraciones, `psql` y scripts `CONCURRENTLY`** | `DIRECT_URL` | `5432` (conexión directa PostgreSQL / session mode) | `?sslmode=require` |

Ejemplo en variables de entorno:

```bash
# Vercel Production (runtime serverless)
DATABASE_URL="postgresql://postgres.<PROJECT_REF>:<PASSWORD>@aws-0-<REGION>.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=1&pool_timeout=20&sslmode=require"

# Solo CI / terminal operador (NO exponer al cliente ni a Vercel si no es necesario)
DIRECT_URL="postgresql://postgres.<PROJECT_REF>:<PASSWORD>@db.<PROJECT_REF>.supabase.co:5432/postgres?sslmode=require"
```

### Por qué `directUrl` está comentado en `schema.prisma`
Si `directUrl = env("DIRECT_URL")` se activa sin definir `DIRECT_URL` en Vercel, **`prisma generate` o `npm run build` fallará** en entornos que solo proveen `DATABASE_URL`.

- **Opción recomendada (por defecto):** mantener `directUrl` comentado y pasar `DIRECT_URL` explícitamente al correr migraciones:
  - Bash: `DATABASE_URL="$DIRECT_URL" npx prisma migrate deploy`
  - PowerShell: `$env:DATABASE_URL = $env:DIRECT_URL; npx prisma migrate deploy`
- **Alternativa:** descomentar `directUrl = env("DIRECT_URL")` únicamente cuando `DIRECT_URL` esté configurada en **todos** los entornos (local, CI, staging y Vercel).

> **Seguridad:** Nunca usar `NEXT_PUBLIC_` / `--dart-define` con `DATABASE_URL`, `DIRECT_URL` ni `service_role`. En Supabase Pro activa **Point-in-Time Recovery (PITR)** o verifica los backups diarios antes de migrar.

---

## 3. Despliegue paso a paso — Fase 1 (EXPAND)

> **Regla crítica:** Nunca ejecutar `prisma migrate dev` contra staging ni producción (puede detectar drift y proponer un reset destructivo). Usar exclusivamente `prisma migrate deploy`.

### Paso 3.1 — Backup previo e inspección (solo lectura)

**Bash:**
```bash
# 1. Backup lógico previo
pg_dump "$DIRECT_URL" --format=custom --no-owner --no-acl -f "staypass_pre_v2_$(date +%Y%m%d_%H%M%S).dump"

# 2. Verificar estado actual de migraciones en producción
cd backend
DATABASE_URL="$DIRECT_URL" npx prisma migrate status
```

**PowerShell:**
```powershell
pg_dump "$env:DIRECT_URL" --format=custom --no-owner --no-acl -f "staypass_pre_v2_$(Get-Date -Format 'yyyyMMdd_HHmmss').dump"

cd backend
$env:DATABASE_URL = $env:DIRECT_URL
npx prisma migrate status
```

### Paso 3.2 — (Opcional para tablas >100k filas) Pre-crear índices `@unique` sin bloqueo

Si `bank_events` o `access_logs` superan ~100.000 filas, crea primero sus índices únicos `idempotencyKey` de forma concurrente antes de `migrate deploy` (el `IF NOT EXISTS` en `migration.sql` hará que sea un no-op instantáneo):

```bash
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -c 'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "bank_events_idempotencyKey_key" ON "bank_events" ("idempotencyKey");'
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -c 'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "access_logs_idempotencyKey_key" ON "access_logs" ("idempotencyKey");'
```

### Paso 3.3 — Aplicar la migración aditiva (`prisma migrate deploy`)

```bash
# Bash
cd backend
DATABASE_URL="$DIRECT_URL" npx prisma migrate deploy
```

```powershell
# PowerShell
cd backend
$env:DATABASE_URL = $env:DIRECT_URL
npx prisma migrate deploy
```

### Paso 3.4 — Crear índices concurrentes, validar FKs y agregar CHECK constraints

Ejecutar **fuera de transacción** usando `DIRECT_URL` (puerto 5432, nunca 6543):

```bash
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f backend/prisma/migrations/manual_v2_concurrent_indexes.sql
```

> Después de confirmar que no hay filas heredadas inválidas, descomenta y ejecuta las sentencias `ALTER TABLE ... VALIDATE CONSTRAINT ...` de la sección 3 de `manual_v2_concurrent_indexes.sql`.

### Paso 3.5 — Activar bloqueo Supabase RLS / `anon` & `authenticated`

StayPass consulta PostgreSQL únicamente desde el backend Fastify. En Supabase:
1. Revisa la sección **4** de `backend/prisma/migrations/manual_v2_concurrent_indexes.sql`.
2. Descomenta y ejecuta el bloque `DO $$ ... END $$;` y `ALTER DEFAULT PRIVILEGES ...` vía `psql "$DIRECT_URL"`.
3. Si el backend usa un rol no-superusuario (distinto de `postgres`), asegúrate de otorgarle `BYPASSRLS` o políticas explícitas **antes** de habilitar RLS.

### Paso 3.6 — Ejecutar seed idempotente de planes SaaS

```bash
cd backend
DATABASE_URL="$DIRECT_URL" node prisma/seed-plans.js
```

Verifica que existan exactamente los 3 planes (`starter`, `pro`, `enterprise`).

### Paso 3.7 — Verificación post-despliegue (smoke checks SQL)

```sql
-- 1. Confirmar que NO hay índices inválidos (fallo en CONCURRENTLY)
SELECT n.nspname AS schemaname, i.indexrelid::regclass AS index_name, i.indisvalid
FROM pg_index i
JOIN pg_class c ON c.oid = i.indrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND NOT i.indisvalid;

-- 2. Verificar estado de FKs y CHECK constraints (convalidated = false indica pendientes)
SELECT conrelid::regclass AS table_name, conname, contype, convalidated
FROM pg_constraint
WHERE connamespace = 'public'::regnamespace
  AND NOT convalidated
ORDER BY table_name, conname;

-- 3. Confirmar RLS activo en todas las tablas (Supabase)
SELECT tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY tablename;

-- 4. Verificar planes sembrados
SELECT id, name, "monthlyUsd", "includedRooms", "pricePerExtraRoomUsd", "sortOrder"
FROM "plans"
ORDER BY "sortOrder";

-- 5. Verificar enums añadidos a BankEventSource
SELECT enumlabel
FROM pg_enum e
JOIN pg_type t ON t.oid = e.enumtypid
WHERE t.typname = 'BankEventSource'
ORDER BY e.enumsortorder;
```

---

## 4. Fase 2 — Backfill por lotes (SEPARADO de DDL)

> **Nunca** mezclar backfills DML dentro de `migration.sql`. Ejecutar en lotes pequeños con script idempotente (`scripts/backfill-v2.js` en Fase 2) o SQL por batches una vez desplegado el código dual-write.

### 4.1 `hotel_members` desde `hotels.settings`
Preservar los UUID existentes de `cleaningStaff` y `receptionStaff` para no invalidar JWTs activos:
```sql
-- Inspección previa de cuántos miembros existen en JSONB
SELECT
    id AS hotel_id,
    COALESCE(jsonb_array_length(settings->'cleaningStaff'), 0) AS cleaning_count,
    COALESCE(jsonb_array_length(settings->'receptionStaff'), 0) AS reception_count
FROM "hotels"
WHERE "deletedAt" IS NULL;
```
- Mapear `cleaningStaff[].pinHash` → `credentialHash` (`role = 'CLEANING'`, `alias = lower(trim(alias))`).
- Mapear `receptionStaff[].passwordHash` → `credentialHash` (`role = 'RECEPTIONIST'`, `alias = lower(trim(username))`).
- Usar `INSERT ... ON CONFLICT ("hotelId", "alias") DO NOTHING`.

### 4.2 `reviews` y caché de reputación (`hotels.ratingAvg`, `hotels.reviewsCount`)
```sql
-- Recalcular agregados desde la tabla normalizada `reviews` (tras poblarla)
UPDATE "hotels" h
SET
    "reviewsCount" = sub.cnt,
    "ratingAvg"    = sub.avg_rating
FROM (
    SELECT
        "hotelId",
        COUNT(*)::int AS cnt,
        ROUND(AVG("rating")::numeric, 2) AS avg_rating
    FROM "reviews"
    WHERE "isPublished" = true AND "deletedAt" IS NULL
    GROUP BY "hotelId"
) sub
WHERE h.id = sub."hotelId";
```

### 4.3 `reservations.kind` y `reservations.parentReservationId`
```sql
-- Lote seguro: actualizar únicamente filas aún en default sin parentReservationId
UPDATE "reservations"
SET
    "kind" = 'EXTENSION'::"ReservationKind",
    "parentReservationId" = NULLIF(split_part(substring("notes" FROM 14), '|', 1), '')
WHERE "notes" LIKE 'EXTENSION_OF:%'
  AND ("kind" = 'STAY' OR "parentReservationId" IS NULL)
  AND EXISTS (
      SELECT 1 FROM "reservations" p
      WHERE p.id = NULLIF(split_part(substring("reservations"."notes" FROM 14), '|', 1), '')
  );

UPDATE "reservations"
SET
    "kind" = 'ROOM_SERVICE'::"ReservationKind",
    "parentReservationId" = NULLIF(split_part(substring("notes" FROM 17), '|', 1), '')
WHERE "notes" LIKE 'ROOM_SERVICE_OF:%'
  AND ("kind" = 'STAY' OR "parentReservationId" IS NULL)
  AND EXISTS (
      SELECT 1 FROM "reservations" p
      WHERE p.id = NULLIF(split_part(substring("reservations"."notes" FROM 17), '|', 1), '')
  );
```
> Para tablas grandes (>10k filas), ejecutar en bloques con `LIMIT 2000 ... FOR UPDATE SKIP LOCKED`.

### 4.4 `payments.hotelId`, `referenceLast6`, `confirmedByType`, `confirmedById`
```sql
UPDATE "payments" p
SET
    "hotelId" = r."hotelId",
    "referenceLast6" = CASE
        WHEN p."gatewayRef" IS NOT NULL AND length(p."gatewayRef") >= 6
            THEN right(p."gatewayRef", 6)
        ELSE p."gatewayRef"
    END,
    "confirmedByType" = CASE
        WHEN p."confirmedBy" LIKE 'system:bank-event:%' THEN 'SYSTEM'
        WHEN p."confirmedBy" LIKE 'manual:owner:%' THEN 'OWNER'
        WHEN p."confirmedBy" LIKE 'manual:receptionist:%' THEN 'RECEPTIONIST'
        ELSE NULL
    END,
    "confirmedById" = CASE
        WHEN p."confirmedBy" LIKE 'system:bank-event:%' THEN substring(p."confirmedBy" FROM 19)
        WHEN p."confirmedBy" LIKE 'manual:owner:%' THEN substring(p."confirmedBy" FROM 14)
        WHEN p."confirmedBy" LIKE 'manual:receptionist:%' THEN substring(p."confirmedBy" FROM 21)
        ELSE NULL
    END
FROM "reservations" res
JOIN "rooms" r ON r.id = res."roomId"
WHERE p."reservationId" = res.id
  AND p."hotelId" IS NULL;
```

### 4.5 `bank_events.referenceLast6`, `eventDay` (hora Venezuela UTC-4) e `idempotencyKey`
```sql
UPDATE "bank_events"
SET
    "referenceLast6" = CASE
        WHEN length("reference") >= 6 THEN right("reference", 6)
        ELSE "reference"
    END,
    "eventDay" = ("receivedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Caracas')::date,
    "idempotencyKey" = COALESCE("idempotencyKey", 'backfill:' || "id")
WHERE "referenceLast6" IS NULL
   OR "eventDay" IS NULL
   OR "idempotencyKey" IS NULL;
```
> **Nota zona horaria:** las columnas heredadas `receivedAt` son `TIMESTAMP(3)` sin zona guardadas en UTC por Prisma. Por eso se aplica primero `AT TIME ZONE 'UTC'` y luego `AT TIME ZONE 'America/Caracas'` (`UTC-4`).

### 4.6 `otp_codes.recipient` y `access_logs.hotelId`
```sql
UPDATE "otp_codes"
SET "recipient" = "phone"
WHERE "recipient" IS NULL AND "phone" IS NOT NULL;

UPDATE "access_logs" al
SET "hotelId" = r."hotelId"
FROM "access_tokens" at
JOIN "reservations" res ON res.id = at."reservationId"
JOIN "rooms" r ON r.id = res."roomId"
WHERE al."accessTokenId" = at.id
  AND al."hotelId" IS NULL;
```

---

## 5. Verificación de paridad (previo a Fase 3)

```sql
-- Conteo de paridad: miembros en JSON vs hotel_members
SELECT
    h.id,
    COALESCE(jsonb_array_length(h.settings->'cleaningStaff'), 0)
      + COALESCE(jsonb_array_length(h.settings->'receptionStaff'), 0) AS json_count,
    COUNT(hm.id) AS table_count
FROM "hotels" h
LEFT JOIN "hotel_members" hm ON hm."hotelId" = h.id AND hm."deletedAt" IS NULL
GROUP BY h.id, h.settings
HAVING (
    COALESCE(jsonb_array_length(h.settings->'cleaningStaff'), 0)
    + COALESCE(jsonb_array_length(h.settings->'receptionStaff'), 0)
) <> COUNT(hm.id);

-- Conteo de paridad: reseñas en JSON vs reviews
SELECT
    h.id,
    COALESCE(jsonb_array_length(h.settings->'reviews'), 0) AS json_reviews,
    COUNT(rv.id) AS table_reviews,
    h."reviewsCount" AS cached_count
FROM "hotels" h
LEFT JOIN "reviews" rv ON rv."hotelId" = h.id AND rv."deletedAt" IS NULL
GROUP BY h.id, h.settings, h."reviewsCount";

-- Verificar cero NULLs inesperados tras backfill
SELECT
    (SELECT COUNT(*) FROM "payments" WHERE "hotelId" IS NULL) AS payments_missing_hotel,
    (SELECT COUNT(*) FROM "bank_events" WHERE "eventDay" IS NULL OR "referenceLast6" IS NULL) AS bank_events_incomplete,
    (SELECT COUNT(*) FROM "access_logs" WHERE "accessTokenId" IS NOT NULL AND "hotelId" IS NULL) AS access_logs_missing_hotel,
    (SELECT COUNT(*) FROM "otp_codes" WHERE "phone" IS NOT NULL AND "recipient" IS NULL) AS otps_missing_recipient;
```

También verifica cero drift contra el esquema Prisma (solo lectura, contra un shadow DB):
```bash
cd backend
npx prisma migrate diff \
  --from-url "$DIRECT_URL" \
  --to-schema-datamodel prisma/schema.prisma \
  --script
```
> Los únicos elementos esperables fuera de `schema.prisma` son los índices parciales (`WHERE ...`) y `CHECK` constraints creados manualmente en `manual_v2_concurrent_indexes.sql`.

---

## 6. Plan de Rollback y Recuperación

### Caso A — Error en despliegue de aplicación v2 (BD ya expandida)
Como la Fase 1 es 100% aditiva y compatible con v1:
- **No tocar la base de datos.**
- Simplemente hacer rollback del despliegue de Fastify / Vercel a la versión v1 anterior. Las columnas/tablas nuevas quedan inactivas de forma segura.

### Caso B — Índice concurrente fallido (`indisvalid = false`)
```sql
DROP INDEX CONCURRENTLY IF EXISTS "<nombre_del_indice_invalido>";
-- Luego re-ejecutar la sentencia CREATE [UNIQUE] INDEX CONCURRENTLY correspondiente
```

### Caso C — `prisma migrate deploy` interrumpido
Nunca editar un archivo de migración ya aplicado (rompe el checksum `P3006`). Si la migración falló parcialmente antes de completarse:
```bash
# Inspeccionar estado exacto en _prisma_migrations y psql
cd backend
DATABASE_URL="$DIRECT_URL" npx prisma migrate status

# Solo tras confirmar que la transacción hizo rollback limpio en PostgreSQL:
DATABASE_URL="$DIRECT_URL" npx prisma migrate resolve --rolled-back 20261223_v2_expand_saas_tables
# Corregir mediante nueva migración forward-only y volver a ejecutar migrate deploy
```

### Caso D — Reversión de emergencia de tablas/columnas vacías (solo antes de escrituras v2)
Únicamente en staging o si nunca se escribieron datos v2 ni existen suscripciones reales: restaurar desde el backup `staypass_pre_v2_*.dump` creado en el paso 3.1 o aplicar una **nueva** migración forward-only que elimine los objetos vacíos. *(Nota: los valores añadidos con `ALTER TYPE "BankEventSource" ADD VALUE` no se eliminan en PostgreSQL; son inofensivos).*
