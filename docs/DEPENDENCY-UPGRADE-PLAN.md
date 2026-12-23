# StayPass Backend — Plan de Actualización de Dependencias y Auditoría `npm audit`

> **Snapshot capturado (solo lectura):** `npm.cmd audit --audit-level=moderate --json` en `backend/` (Node `v26.13.0`, npm `11.20.0`).
> **Resumen reportado:** **9 paquetes afectados** — **1 Critical · 3 High · 5 Moderate · 0 Low · 0 Info** (149 prod · 44 dev · 80 optional · 272 total).
> **Nota:** Este documento no modifica `backend/package.json` ni `backend/package-lock.json`. Cada salto mayor debe ejecutarse en una rama dedicada con su propia validación.

---

## 1. Resumen de Paquetes Afectados (`npm audit`)

| Paquete | Versión instalada | Rango afectado | Tipo | Severidad agregada | Fix reportado |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `fast-jwt` | `4.0.5` | `<=6.3.3` | Transitiva (`@fastify/jwt`) | **Critical** | `@fastify/jwt@10.2.10` (major) |
| `@fastify/jwt` | `8.0.1` | `<=9.0.1` | Directa (`dependencies`) | Moderate (vía `fast-jwt`) | `@fastify/jwt@10.2.10` (major) |
| `fastify` | `4.29.1` | `<=5.12.4` | Directa (`dependencies`) | **High** | `fastify@5.12.10` (major) |
| `find-my-way` | `8.2.2` | `<=9.6.0` | Transitiva (`fastify`) | **High** | `fastify@5.12.10` (major) |
| `zod` | `3.25.76` | `<4.6.6` | Directa (`dependencies`) | **High** | `zod@4.6.7` (major) |
| `uuid` | `10.0.0` (raíz) / `8.3.2` (bajo `node-cron`) | `<11.1.1` | Directa + Transitiva (`node-cron`) | Moderate | `uuid@14.0.3` (major; CVE corregido desde `11.1.1`) |
| `node-cron` | `3.0.3` | `3.0.2 - 3.0.3` | Directa (`dependencies`) | Moderate (vía `uuid`) | `node-cron@4.6.0` (major) |
| `nodemon` | `3.1.14` | `>=3.1.12` | Directa (`devDependencies`) | Moderate (vía `minimatch`) | `fixAvailable: true` |
| `minimatch` | `10.2.6` / `11.0.9` (bajo `glob`) | `7.0.0 - 11.0.9` | Transitiva dev (`nodemon` / `glob`) | Moderate | `fixAvailable: true` |

---

## 2. Tabla Detallada de Advisories (GHSA / CVSS / Explotabilidad Real en StayPass)

| Paquete | Directa / Transitiva | Severidad | GHSA | CVSS / CWE | Título del advisory | Rango vulnerable | Explotabilidad real en StayPass |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `fast-jwt` | Transitiva (`@fastify/jwt@8.0.1`) | **Critical** | [GHSA-mvf2-f6gm-w987](https://github.com/advisories/GHSA-mvf2-f6gm-w987) | **9.1** (`CWE-20`, `CWE-327`) | Algorithm Confusion vía clave pública RSA con whitespace | `<=6.1.0` | **Baja / Mitigada hoy:** `app.js:74-78` usa secreto simétrico `HS256` (`verify: { algorithms: ['HS256'] }`), no claves públicas RSA. |
| `fast-jwt` | Transitiva (`@fastify/jwt@8.0.1`) | **Critical** | [GHSA-rp9m-7r4c-75qg](https://github.com/advisories/GHSA-rp9m-7r4c-75qg) | **9.1** (`CWE-345`, `CWE-706`, `CWE-1289`) | Cache Confusion vía colisiones en `cacheKeyBuilder` | `>=0.0.1 <6.2.0` | **Baja hoy:** StayPass no configura `cache` ni `cacheKeyBuilder` en `@fastify/jwt`. |
| `fast-jwt` | Transitiva (`@fastify/jwt@8.0.1`) | **Critical** | [GHSA-gmvf-9v4p-v8jc](https://github.com/advisories/GHSA-gmvf-9v4p-v8jc) | **9.1** (`CWE-287`, `CWE-326`, `CWE-1391`) | Bypass de auth JWT por secreto HMAC vacío en key resolver async | `<=6.2.3` | **Baja hoy:** `env.js:74-85` exige `JWT_SECRET` no vacío en arranque y `app.js:75` usa string estático (sin async resolver). |
| `fast-jwt` | Transitiva (`@fastify/jwt@8.0.1`) | **High** | [GHSA-5hjw-83fp-phq9](https://github.com/advisories/GHSA-5hjw-83fp-phq9) | **8.1** (`CWE-1287`) | Bypass silencioso de validación de claims cuando payload es un JSON array | `<=6.2.4` | **Baja-Media:** Todo token es firmado con `HS256` usando `JWT_SECRET`; no se aceptan tokens externos, pero sigue siendo riesgo si un secret se rota/expone o se habilitan validadores de claims. |
| `fast-jwt` | Transitiva (`@fastify/jwt@8.0.1`) | **High** | [GHSA-hm7r-c7qw-ghp6](https://github.com/advisories/GHSA-hm7r-c7qw-ghp6) | **7.5** (`CWE-345`, `CWE-636`) | Acepta extensiones `crit` desconocidas (RFC 7515) | `<=6.1.0` | **Baja hoy:** Emisor y verificador son la misma API (`HS256` propio); no federa JWTs de terceros. |
| `fast-jwt` | Transitiva (`@fastify/jwt@8.0.1`) | **High** | [GHSA-8wpc-h4q6-8fxv](https://github.com/advisories/GHSA-8wpc-h4q6-8fxv) | **7.4** (`CWE-20`, `CWE-347`) | `createVerifier` acepta JWT sin firma si `key` es `''`/`null` y `algorithms` está definido | `<=6.3.0` | **Baja hoy:** `env.js:74-85` impide iniciar con `JWT_SECRET` vacío o ausente. |
| `fast-jwt` | Transitiva (`@fastify/jwt@8.0.1`) | Moderate | [GHSA-gm45-q3v2-6cf8](https://github.com/advisories/GHSA-gm45-q3v2-6cf8) | **6.5** (`CWE-290`) | Validación incorrecta de claim `iss` | `<5.0.6` | **No explotable hoy:** StayPass no valida `iss` (`app.js:74-78`, `events.routes.js:36`). |
| `fast-jwt` | Transitiva (`@fastify/jwt@8.0.1`) | Moderate | [GHSA-687g-22h4-j4w4](https://github.com/advisories/GHSA-687g-22h4-j4w4) | **5.9** (`CWE-613`, `CWE-682`) | `clockTolerance: Infinity` omite `exp`/`nbf` | `<=6.2.4` | **No explotable hoy:** No se configura `clockTolerance`. |
| `fast-jwt` | Transitiva (`@fastify/jwt@8.0.1`) | Moderate | [GHSA-3j8v-cgw4-2g6q](https://github.com/advisories/GHSA-3j8v-cgw4-2g6q) | **5.3** (`CWE-440`, `CWE-697`) | RegExp con flags `/g` o `/y` causa validación no determinista | `<6.2.1` | **No explotable hoy:** No se usan RegExp en validación de claims JWT. |
| `fast-jwt` | Transitiva (`@fastify/jwt@8.0.1`) | Moderate | [GHSA-x937-hj6v-793p](https://github.com/advisories/GHSA-x937-hj6v-793p) | **4.2** (`CWE-613`) | Caché del verifier acepta JWTs expirados sin `iat` | `<=6.3.3` | **No explotable hoy:** Caché del verifier desactivada. |
| `fastify` | Directa (`4.29.1`) | **High** | [GHSA-667r-xxjv-c9mm](https://github.com/advisories/GHSA-667r-xxjv-c9mm) | **8.1** (`CWE-20`) | Reemplazo de body vía colisión en resultado de validación async | `<5.12.2` | **Baja hoy:** StayPass valida payloads con Zod dentro de controllers (`schema.parse(request.body)`), no con JSON Schema async de Fastify. |
| `fastify` | Directa (`4.29.1`) | **High** | [GHSA-p68q-wchp-6fh7](https://github.com/advisories/GHSA-p68q-wchp-6fh7) | **7.5** (`CWE-288`) | Bypass de auth vía URLs malformadas hacia handlers `notFound` encapsulados | `>=4.0.0 <5.12.2` | **Media-Baja:** Hay un solo `setNotFoundHandler` global en `app.js:243` y el auth corre en `preHandler` por ruta, no en hooks encapsulados `onRequest` de `notFound`. Aun así conviene parchear por exposición pública en internet. |
| `fastify` | Directa (`4.29.1`) | **High** | [GHSA-jx2c-rxcm-jvmq](https://github.com/advisories/GHSA-jx2c-rxcm-jvmq) | **7.5** (`CWE-436`) | Tab en `Content-Type` omite validación de body | `<5.7.2` | **Baja hoy:** Validación principal ocurre manualmente con Zod en controllers, no vía schema AJV de Fastify. |
| `fastify` | Directa (`4.29.1`) | **High** | [GHSA-hwr6-493r-vm6h](https://github.com/advisories/GHSA-hwr6-493r-vm6h) | **7.5** (`CWE-20`) | Omisión de validación de request con schemas booleanos `false` | `<5.12.2` | **No explotable hoy:** No se definen schemas booleanos `false` en rutas. |
| `fastify` | Directa (`4.29.1`) | **High** | [GHSA-9q9j-q6p8-xq58](https://github.com/advisories/GHSA-9q9j-q6p8-xq58) | **7.5** (`CWE-178`) | Bypass de validación de headers por normalización incompleta de casing | `<5.12.2` | **No explotable hoy:** No se usan `schema.headers` de Fastify; headers se leen en minúsculas (`request.headers[...]`). |
| `fastify` | Directa (`4.29.1`) | Moderate | [GHSA-444r-cwp2-x5xf](https://github.com/advisories/GHSA-444r-cwp2-x5xf) | **6.1** (`CWE-348`) | `request.protocol` y `request.host` spoofeables vía `X-Forwarded-Proto/Host` | `<=5.8.2` | **Media (revisar proxy):** `app.js:19` activa `trustProxy: true`. No se leen `request.protocol`/`request.host` hoy, pero detrás de proxy/sin whitelist sí afecta la confiabilidad de `request.ip` (rate-limit y auditoría en `auth.controller.js:42,108`, `access.controller.js:358,463`). |
| `fastify` | Directa (`4.29.1`) | Moderate | [GHSA-4mh8-r7rc-xpvc](https://github.com/advisories/GHSA-4mh8-r7rc-xpvc) | **5.9** (`CWE-248`) | DoS por excepción no controlada en HTTP/2 trailer responses | `<5.12.5` | **No explotable hoy:** El servidor escucha HTTP/1.1 (`app.js:11`). |
| `fastify` | Directa (`4.29.1`) | Moderate | [GHSA-w2qp-rph6-63g4](https://github.com/advisories/GHSA-w2qp-rph6-63g4) | **5.4** (`CWE-20`) | Bypass de validación de schema por coerción de primitivos raíz | `<5.12.1` | **No explotable hoy:** No se usan schemas AJV de Fastify para validar body raíz. |
| `fastify` | Directa (`4.29.1`) | Low | [GHSA-mrq3-vjjr-p77c](https://github.com/advisories/GHSA-mrq3-vjjr-p77c) | **3.7** (`CWE-770`) | DoS por asignación de memoria sin límite en `sendWebStream` | `<=5.7.2` | **No explotable hoy:** No se usa `sendWebStream`. |
| `find-my-way` | Transitiva (`fastify@4.29.1`) | **High** | [GHSA-c96f-x56v-gq3h](https://github.com/advisories/GHSA-c96f-x56v-gq3h) | **7.5** (`CWE-1321`) | DDoS con HTTP/2 | `<=9.6.0` | **Baja / No explotable en HTTP/1.1:** StayPass no habilita `http2: true` en Fastify (`app.js:11`). |
| `zod` | Directa (`3.25.76`) | **High** | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) | **7.5** (`CWE-770`) | Agotamiento de memoria al validar colecciones con restricciones sobredimensionadas | `<4.6.6` | **Media-Alta (prioridad real):** `app.js:12` permite `bodyLimit: 12 MB` y existen arrays con `.min(1)` sin `.max(...)` (`reservations.controller.js:28-35` en `roomServiceOrderSchema.items`), además de arrays sin `.max(...)` en `hotels.controller.js:63-74` (`roomServiceMenu`) y `rooms.controller.js:14` (`amenities`). |
| `uuid` | Directa (`10.0.0`) + Transitiva (`node-cron` → `8.3.2`) | Moderate | [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq) | **7.5** (`CWE-787`, `CWE-1285`) | Falta validación de límites de buffer en `v3`/`v5`/`v6` cuando se pasa `buf` | `<11.1.1` | **No explotable hoy:** Solo se invoca `uuidv4()` sin argumento `buf` (`auth.service.js:439`, `hotels.controller.js:336,352`, `reviews.controller.js:80`). |
| `minimatch` | Transitiva dev (`nodemon` / `glob`) | Moderate | [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) | N/A (`0`, `CWE-405`) | DoS vía amplificación en `globparts` | `>=7.0.0 <11.0.1` | **No explotable en producción:** Solo en `devDependencies` (`nodemon`). |
| `minimatch` | Transitiva dev (`nodemon` / `glob`) | Moderate | [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) | **5.4** (`CWE-116`) | `minimatch.escape()` produce salida distinta al literal | `>=7.4.0 <=11.0.7` | **No explotable en producción:** Solo en `devDependencies` (`nodemon`). |
| `minimatch` | Transitiva dev (`nodemon` / `glob`) | Low | [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w) | **3.7** (`CWE-1321`) | Clave proto evade ponderación de caché compartida | `>=11.0.6 <=11.0.9` | **No explotable en producción:** Solo en `devDependencies` (`nodemon`). |

---

## 3. Higiene Adicional Detectada en `backend/package.json`

- **Plugins no importados en `backend/src/`:** `@fastify/multipart` (`^8.3.0`) y `@fastify/static` (`^10.1.12`) aparecen en `dependencies` pero no tienen ningún `require()` en `backend/src/`. Antes de subir a Fastify 5, confirmar si siguen siendo necesarios (si no, removerlos evita conflictos de peer dependencies).
- **`trustProxy: true` (`backend/src/config/app.js:19`):** Al migrar a Fastify 5, evaluar restringir `trustProxy` a los hops/CIDRs reales del proxy reverso (Vercel/Render/Railway/Nginx) para endurecer `request.ip` y evitar evasión de `@fastify/rate-limit`.

---

## 4. Plan Paso a Paso en Ramas Seguras (PRs Independientes)

### Rama 1 — `chore/deps-uuid-cron` (Bajo riesgo; cierra `uuid` + `node-cron` + `nodemon`/`minimatch`)

**Objetivo:** Subir `uuid@10 → 11` (o superior `14.x` / `node:crypto.randomUUID()`), `node-cron@3 → 4`, y actualizar `nodemon` (dev).

1. **Sitios exactos en `backend/src/`:**
   - `uuid` (solo usa `v4` sin argumentos):
     - `backend/src/modules/auth/auth.service.js:3,439` (`const { v4: uuidv4 } = require('uuid')` → `const rawRefresh = uuidv4()`)
     - `backend/src/modules/hotels/hotels.controller.js:23,336,352` (`id: uuidv4()`)
     - `backend/src/modules/reviews/reviews.controller.js:4,80` (`id: uuidv4()`)
     - *Nota:* En Node `>=20`, `uuid@11+` funciona igual para CommonJS en `v11.1.1+`; si se evalúa `uuid@14.0.3` (marcado por `npm audit`), verificar compatibilidad CommonJS (`require('uuid')`) porque `uuid` v12+ es ESM-only — **alternativa más limpia y cero-dependencia:** reemplazar esos 3 imports por `const { randomUUID } = require('node:crypto')`.
   - `node-cron@3 → 4`:
     - `backend/src/utils/cron.js:1,13,20,27,34,37` (`cron.schedule('* * * * *', ...)`, `cron.schedule('0 * * * *', ...)`)
     - En `node-cron@4`, validar que el import CommonJS (`const cron = require('node-cron')`) y la firma `cron.schedule(expr, fn)` se mantengan compatibles, y que el handler retorne/capture errores de promesas rechazadas sin cambiar el comportamiento de `startCronJobs()`.
     - Verificar que la copia anidada `node_modules/node-cron/node_modules/uuid` desaparezca tras el upgrade (`npm ls uuid`).
2. **Comandos (en la rama):**
   ```powershell
   cd backend
   npm.cmd install uuid@^11.1.1 node-cron@^4.6.0
   npm.cmd install -D nodemon@latest
   npm.cmd ls uuid node-cron minimatch
   npm.cmd test
   ```
   *(O si se elimina `uuid` usando `node:crypto.randomUUID()`: `npm.cmd uninstall uuid` + `npm.cmd install node-cron@^4.6.0`).*

---

### Rama 2 — `chore/deps-zod-v4` (Prioridad alta real; cierra `GHSA-mrhx-c7xc-m3w5`)

**Objetivo:** Subir `zod@3 → 4` (`3.25.76` → `^4.6.7`) y corregir breaking changes en errores y definiciones de schema.

1. **Sitios exactos en `backend/src/`:**
   - **CRÍTICO — Handler de errores Zod (`backend/src/config/app.js:224-230`):**
     - Actualmente lee `error.errors`. En Zod v4, la propiedad canónica es **`error.issues`** (`error.errors` fue deprecada/removida en v4). Actualizar `details: error.issues` (y validar `error instanceof ZodError || error.name === 'ZodError'`).
   - **Strings de formato (revisar compatibilidad `z.string().email()`, `.uuid()`, `.datetime()`):**
     - `backend/src/modules/auth/auth.schema.js`:
       - Líneas `11, 16`: `z.string({ required_error: ... })` → en Zod v4 `required_error` se reemplaza por `{ error: (iss) => ... }` o `{ error: '...' }`.
       - Líneas `73-77, 81, 102`: `.email(...)` (`normalizedEmailSchema`, `registerOwnerSchema`, `loginOwnerSchema`).
       - Líneas `21-116`: todos los schemas de auth (`registerGuestSchema`, `updatePaymentProfileSchema`, `verifyOtpSchema`, `loginGuestSchema`, `refreshTokenSchema`, `requestOtpSchema`, `registerOwnerSchema`, `forgotPasswordSchema`, `resetPasswordSchema`, `loginOwnerSchema`, `loginCleaningSchema`, `loginReceptionistSchema`).
     - `backend/src/modules/access/access.controller.js`: líneas `17-36, 324-340, 408-419` (`.uuid()` en `hotelId`, `reservationId`; `events` ya tiene `.min(1).max(100)`).
     - `backend/src/modules/hotels/hotels.controller.js`: líneas `26-88` (`paymentInfoSchema`, `createHotelSchema`, `operationsSchema`, `createStaffSchema`; considerar añadir `.max(100)` a `roomServiceMenu` en líneas `63-74`).
     - `backend/src/modules/payments/bdvAiExtractor.js`: líneas `45-52` (`extractedPayloadZodSchema`).
     - `backend/src/modules/payments/payments.controller.js`: líneas `14-30` (`submitProofSchema`, `bdvNotificationSchema` con `.uuid()`).
     - `backend/src/modules/reservations/reservations.controller.js`: líneas `15-38` (`.uuid()` en `roomId`, `.datetime()` en `checkIn`; añadir `.max(50)` a `roomServiceOrderSchema.items` en líneas `28-35`).
     - `backend/src/modules/reviews/reviews.controller.js`: líneas `6-10` (`createReviewSchema`).
     - `backend/src/modules/rooms/rooms.controller.js`: líneas `5-18, 113-115, 185-187` (`createRoomSchema` con `.uuid()`; considerar añadir `.max(40)` a `amenities` en línea `14`).
     - `backend/src/modules/saas/saas.controller.js`: líneas `88-94` (`roiQuerySchema` usando `z.coerce.number()`).
   - **Pruebas:** revisar `backend/tests/wave3-auth-rooms.test.js` y tests de pagos/BDV para asegurar que los mensajes de validación y respuestas `422` (`details`) mantengan contrato estable.
2. **Comandos (en la rama):**
   ```powershell
   cd backend
   npm.cmd install zod@^4.6.7
   npm.cmd test
   # Smoke manual opcional de validación 422 (body inválido en /api/v1/auth/login-owner)
   ```

---

### Rama 3 — `chore/deps-fastify-v5` (Cierra `fastify`, `find-my-way`, `@fastify/jwt`/`fast-jwt` — 1 Critical + 2 High)

**Objetivo:** Migrar `fastify@4 → 5` **junto con todos los plugins `@fastify/*` en un solo commit atómico**, porque los plugins de Fastify 4 y Fastify 5 no son interoperables por verificación de versión de Fastify.

| Paquete | Actual | Destino compatible Fastify 5 |
| :--- | :--- | :--- |
| `fastify` | `^4.28.1` (`4.29.1`) | `^5.12.10` |
| `@fastify/cors` | `^9.0.1` | `^10.x` o `^11.x` (validar peer `fastify@^5`) |
| `@fastify/helmet` | `^11.1.1` | `^12.x` o `^13.x` (validar peer `fastify@^5`) |
| `@fastify/jwt` | `^8.0.1` | `^10.2.10` (actualiza `fast-jwt` y elimina sus 10 advisories: 3 Critical, 3 High, 4 Moderate) |
| `@fastify/rate-limit` | `^9.1.0` | `^10.x` (validar peer `fastify@^5`) |
| `@fastify/multipart` | `^8.3.0` | Auditar: **no se importa en `backend/src/`**; desinstalar o subir a `^9.x` |
| `@fastify/static` | `^10.1.12` | Auditar: **no se importa en `backend/src/`**; desinstalar o verificar peer `fastify@^5` |

1. **Sitios exactos en `backend/src/` que requieren atención:**
   - **Arranque y registro de plugins (`backend/src/config/app.js`):**
     - Líneas `11-20`: configuración `Fastify({ bodyLimit, logger, trustProxy })` — en Fastify 5 validar `trustProxy` explícito (recomendado: lista de IPs/hops o env var en vez de `true` incondicional) y logger `pino-pretty` (`devDependencies: pino-pretty@^11.3.0`).
     - Líneas `23-25`: `@fastify/helmet` (`contentSecurityPolicy: false`).
     - Líneas `39-60`: `@fastify/cors` (callback `(origin, cb) => cb(...)`, `credentials: true`, `methods`, `allowedHeaders`). Verificar que orígenes bloqueados sigan rechazando limpiamente sin provocar 500 inesperado.
     - Líneas `62-71`: `@fastify/rate-limit` (`global: true`, `max`, `timeWindow`, `errorResponseBuilder`). Confirmar que `errorResponseBuilder` siga devolviendo `statusCode: 429` y respete límites por ruta en `auth.routes.js:7,12,17,22,48,53,64,70,76,81` y `access.routes.js:6,31,36`.
     - Líneas `74-78`: `@fastify/jwt@8 → 10` (`secret`, `sign: { algorithm: 'HS256', expiresIn }`, `verify: { algorithms: ['HS256'] }`). En `@fastify/jwt@10` confirmar que `HS256` explícito siga rechazando tokens con `alg: none` u otros algoritmos.
     - Líneas `82-147`: decorators `authenticate`, `authorizeOwner`, `authorizeCleaningOrOwner`, `authorizeReceptionistOrOwner`, `authorizeStaffOrOwner`, `authorizeGuest` (funciones `async` con `reply.status(...).send(...)` — patrón compatible en Fastify 5; confirmar que no se encadene `done`).
     - Líneas `216-249`: `setErrorHandler` y `setNotFoundHandler`.
   - **Firma/verificación JWT:**
     - `backend/src/config/app.js:84`: `await request.jwtVerify()`.
     - `backend/src/modules/auth/auth.service.js:335,401,436,495`: `app.jwt.sign(...)`.
     - `backend/src/modules/events/events.routes.js:36`: `fastify.jwt.verify(rawJwt)`.
   - **Streaming SSE con `reply.raw` (`backend/src/modules/events/events.routes.js:83-99,173-185`):**
     - En Fastify 5, al escribir directamente sobre `reply.raw.writeHead(...)` / `reply.raw.write(...)`, llamar `reply.hijack()` antes de `reply.raw.writeHead(200, sseHeaders)` (y verificar que `query.once === '1'` y el cierre en `request.raw.on('close', ...)` no disparen warnings `ERR_HTTP_HEADERS_SENT` ni doble envío).
   - **Escucha de red (`backend/src/server.js:16-21`):**
     - Verificar `app.listen({ port: env.PORT, host: listenHost })` en dual-stack Windows (`'::'` / `env.HOST`) y graceful shutdown (`await app.close()`).
   - **Verificación de `request.ip`:**
     - `backend/src/modules/access/access.controller.js:358,463` y `backend/src/modules/auth/auth.controller.js:42,108`.
2. **Comandos (en la rama):**
   ```powershell
   cd backend
   # 1) Revisar últimos compatibles con Fastify 5 antes de fijar rangos exactos
   npm.cmd view @fastify/cors versions --json
   npm.cmd view @fastify/helmet versions --json
   npm.cmd view @fastify/rate-limit versions --json
   npm.cmd view @fastify/jwt versions --json

   # 2) Instalar stack Fastify 5 en un solo comando (ajustar versiones mayores tras revisar peers)
   npm.cmd install fastify@^5.12.10 @fastify/jwt@^10.2.10 @fastify/cors@latest @fastify/helmet@latest @fastify/rate-limit@latest

   # 3) Suite completa + auditoría + smoke de servidor
   npm.cmd test
   npm.cmd audit --audit-level=moderate
   node --check src/server.js
   ```

---

## 5. Criterio de Aceptación Global tras las 3 Ramas

- `npm.cmd audit --audit-level=moderate` en `backend/` reporta **0 Critical, 0 High, 0 Moderate**.
- `npm.cmd test` pasa al 100% (incluyendo `api-health.test.js`, `security-saas.test.js`, `wave3-auth-rooms.test.js`, `wave3-saas-iot.test.js` y `wave4-door-scanner.test.js`).
- Smoke E2E verificado manualmente o en staging:
  - Login GUEST / OWNER / CLEANING / RECEPTIONIST → recepción de `accessToken` + `refreshToken`.
  - Validación de `Authorization: Bearer` y rechazo de token expirado/manipulado (`401`).
  - Stream SSE `/api/v1/events/stream?once=1` con JWT válido (`200 text/event-stream`) y sin credenciales (`401`).
  - Validación `422` en payload inválido (comprobando `details` desde `error.issues` en Zod v4).
  - Rate limit `429` en `/api/v1/auth/*` y `/api/v1/access/validate`.
