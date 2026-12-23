# StayPass — Guía de Integración Empresarial y Hardware (IoT / Pagos / Canales)

> **Audiencia:** Integradores bancarios, instaladores de barreras vehiculares **FAAC**, desarrolladores de firmware **ESP32**, agencias de channel management (Booking.com / Airbnb) y contadores/ERP en Venezuela.
> **Fuente de verdad:** [openapi.yaml](./openapi.yaml) y el código en vivo bajo `backend/src/` y `hardware_iot/`.

---

## 0. URLs Base y Separación de Credenciales

| Entorno | Base URL |
| :--- | :--- |
| Producción (host persistente) | `https://api.tudominio.com` |
| Producción / Preview Vercel | `https://by-pass-hotelero.vercel.app` |
| Desarrollo local | `http://localhost:3000` |

Todos los endpoints de negocio usan el prefijo `/api/v1` (excepto `/health` y `/health/ready`).

### Credenciales por dominio (nunca mezclar)

Obtén los tokens específicos de tu hotel desde `GET /api/v1/hotels/{id}/dashboard` (autenticado con JWT de `OWNER`):

| Credencial | Header / Query | Derivación HMAC en Backend | Uso exclusivo |
| :--- | :--- | :--- | :--- |
| `bdvBridgeToken` (64 hex) | `x-hotel-bridge-token` | `HMAC-SHA256(PAGO_MOVIL_WEBHOOK_SECRET, "bdv-bridge:<hotelId>")` | Webhook de pagos y heartbeat del puente Android |
| `iotHardwareToken` (64 hex) | `x-hotel-iot-token` | `HMAC-SHA256(QR_SECRET_KEY, "iot-faac:<hotelId>")` | ESP32, lector GM65, `validate`, `heartbeat`, `offline-sync` y `/rpc/pulse` |
| `icalFeedToken` (32 hex) | `?key=<token>` | `HMAC-SHA256(QR_SECRET_KEY, "ical-feed:<hotelId>").slice(0, 32)` | Feeds `.ics` (Booking.com, Airbnb, Google Calendar) |
| Secreto global webhook | `x-webhook-secret` | `PAGO_MOVIL_WEBHOOK_SECRET` | Integraciones servidor-a-servidor de pagos |
| Secreto cron | `x-cron-secret` o `Bearer` | `CRON_SECRET` | `POST /api/v1/internal/cron` |

> **Separación estricta de dominio:** Un `x-hotel-bridge-token` comprometido en el teléfono receptor de Pago Móvil **no puede** abrir barreras FAAC ni validar QRs (`validateHotelIotToken` rechaza tokens de otro dominio). Aunque `POST /api/v1/access/iot/heartbeat` lee `x-hotel-bridge-token` como header alternativo de transporte, lo valida igualmente contra `iotHardwareToken`.

---

## 1. Puente Bancario Android Multi-Banco (Pago Móvil Venezuela)

### 1.1 Bancos soportados en el parser del backend

`backend/src/modules/payments/adapters/index.js` detecta automáticamente el banco desde el **encabezado** de `rawText` (aislando `Concepto`/`Motivo`/`Descripción`/`Observación` para neutralizar referencias o montos falsos escritos por el pagador):

| Código | Banco | Enum `BankEventSource` | Patrones de encabezado |
| :---: | :--- | :--- | :--- |
| `0102` | Banco de Venezuela | `BDV_NOTIFICATION` | `bdv`, `bdvapp`, `pagomovilbdv`, `banco de venezuela` |
| `0134` | Banesco | `BANESCO_NOTIFICATION` | `banesco`, `banescomovil`, `banescopagomovil`, `banesco online` |
| `0105` | Mercantil | `MERCANTIL_NOTIFICATION` | `mercantil`, `mercantil movil`, `tpago` |
| `0108` | BBVA Provincial | `PROVINCIAL_NOTIFICATION` | `provincial`, `bbva`, `dinero rapido`, `provinet` |
| `0191` | BNC | `BNC_NOTIFICATION` | `bnc`, `bncnet`, `banco nacional de credito` |

Si el parser Regex no logra extraer referencia (>=4 dígitos) ni monto en Bs (>0), el backend activa opcionalmente el extractor estructurado Gemini (`bdvAiExtractor.js`, con `GEMINI_API_KEY`) en modo `temperature: 0` y anti-prompt-injection.

> **Estado actual del cliente Android y schema HTTP:**
> - El servicio nativo incluido en `owner_panel/android/.../BdvNotificationListenerService.kt` escucha actualmente los paquetes oficiales de **BDV** (`ve.com.bdv.bdvdigital`, `com.banvenez.solucionesmoviles`, `com.bdv.app`), mantiene cola offline FIFO de hasta `100` eventos, reintenta cada `20 s` y envía heartbeat cada `45 s`.
> - Si integras un puente Android propio para **Banesco (`0134`)**, **Mercantil (`0105`)**, **Provincial (`0108`)** o **BNC (`0191`)**, envía `rawText` completo (incluyendo la marca del banco en el encabezado) con `source: "BDV_NOTIFICATION"` (el schema Zod HTTP de `POST /api/v1/payments/webhook/bdv-notification` acepta actualmente `'BDV_NOTIFICATION' | 'SIMULATED'`; `SIMULATED` retorna `403` en producción).

### 1.2 Ingesta de notificación (`POST /api/v1/payments/webhook/bdv-notification`)

```bash
curl -X POST "https://api.tudominio.com/api/v1/payments/webhook/bdv-notification" \
  -H "Content-Type: application/json" \
  -H "x-hotel-bridge-token: <64_HEX_BRIDGE_TOKEN>" \
  -d '{
    "hotelId": "11111111-1111-4111-8111-111111111111",
    "rawText": "PagomovilBDV recibido por Bs. 1.000,00 del 0412-1234567 (0102) CI V-24567890 Ref: 00984512 Concepto: reserva",
    "source": "BDV_NOTIFICATION"
  }'
```

También se admite payload estructurado (`amountVes` numérico positivo, `reference`, `payerPhone`, `payerCedula`, `payerBank`).

### 1.3 Idempotencia, conciliación Zero-Click y reintentos

- **Idempotencia (24 h):** Si llega nuevamente el mismo `(hotelId, reference, amountVes)` en las últimas **24 horas**, el backend no duplica `bank_events` ni re-dispara la activación; devuelve el registro existente (`201`).
- **Céntimos únicos Zero-Click:** Al crear reservas concurrentes con igual tarifa base en el mismo hotel, el backend asigna `+0.01 .. +0.99` Bs dentro de un lock transaccional (`pg_advisory_xact_lock`). Si llega una notificación con ese monto exacto e identidad coincidente (`payerPhone` o `payerCedula` descifrados de AES-256-GCM) y existe **exactamente 1** pago abierto candidato, se auto-aprueba sin que el huésped digite la referencia.
- **Anti-double-spend:** La activación reclama tanto el `Payment` como el `BankEvent` (`matchedPaymentId: null`) de forma atómica; un mismo Pago Móvil jamás aprueba dos reservas.
- **Política de reintentos del cliente Android:**
  - Conservar en cola FIFO offline ante timeout, caída de red o HTTP `401`, `403`, `404`, `429` y `5xx`.
  - Descartar (no reintentar en bucle) ante HTTP `400` o `422` (texto no bancario / sin monto o referencia válida).

### 1.4 Heartbeat de salud del puente (`POST /api/v1/payments/webhook/bdv-bridge/heartbeat`)

Enviar cada `45 s` (el backend marca el puente como `online: false` si transcurren `>= 120 s` sin heartbeat):

```bash
curl -X POST "https://api.tudominio.com/api/v1/payments/webhook/bdv-bridge/heartbeat" \
  -H "Content-Type: application/json" \
  -H "x-hotel-bridge-token: <64_HEX_BRIDGE_TOKEN>" \
  -d '{
    "hotelId": "11111111-1111-4111-8111-111111111111",
    "pendingQueueCount": 0,
    "forwardedCount": 42,
    "version": "StayPass-BDV-Bridge-2.0"
  }'
```

El propietario consulta la salud en vivo con `GET /api/v1/payments/bdv-bridge/status/{hotelId}` (JWT `OWNER`).

---

## 2. Barreras Vehiculares FAAC y Controladora ESP32

Referencia de firmware oficial: [`hardware_iot/esp32_faac_totem/esp32_faac_totem.ino`](../hardware_iot/esp32_faac_totem/esp32_faac_totem.ino) y emulador local [`hardware_iot/virtual_faac_controller.js`](../hardware_iot/virtual_faac_controller.js).

### 2.1 Cableado eléctrico (Contacto Seco `OPEN-A + GND`)

> **PELIGRO ELÉCTRICO:** Jamás inyectes `12 V` ni `5 V` en la bornera lógica de la central FAAC (E615 / E024S / E680 / B614 / 620 / B680H). Usa siempre un **relé optoacoplado de contacto seco Normalmente Abierto (`NO`)** con resistencia pull-down física de `10 kΩ` a `GND` en `GPIO26`.

| Componente | Pin ESP32-WROOM-32 | Conexión destino |
| :--- | :--- | :--- |
| Lector QR UART GM65 / GM67 (`9600 bps`, 3.3V TTL) | `GPIO 16` (`RX2`) / `GPIO 17` (`TX2`) | `GM65 TX` → `GPIO 16`, `GM65 RX` → `GPIO 17`, `5V` / `GND` |
| Relé optoacoplado (High-Level Trigger) | `GPIO 26` | `COM` → **`GND`** (J5 FAAC), `NO` → **`OPEN-A`** (J5 FAAC) |
| Fotocélula de seguridad `SAFE` (opcional) | `GPIO 33` (`INPUT_PULLUP`) | Contacto auxiliar (`LOW = CLEAR`, `HIGH = OBSTRUCTED`) |
| LED Verde / LED Rojo / Buzzer activo 3.3V | `GPIO 25` / `GPIO 27` / `GPIO 14` | Señalización en tótem exterior |

- **Hardware Target:** No compilar este mapa de pines en `ESP32-S3` sin remapear `GPIO26`/`GPIO33` (conflicto con flash/PSRAM; protegido por `#error` en el firmware).
- **Límites de seguridad del pulso:** el firmware recorta la duración a `[200 ms, 3000 ms]` mediante `esp_timer` hardware (corte duro anti-enclavamiento), aplica `RELAY_COOLDOWN_MS = 2000 ms`, antirrebote UART de `2800 ms` y watchdog hardware de `15 s`.

### 2.2 Heartbeat de telemetría (`POST /api/v1/access/iot/heartbeat`)

Enviar cada **`15 s`** (el registro `iotRegistry.js` marca `online: false` si pasan `> 45 s` sin heartbeat; rate limit `60 req/min`):

```bash
curl -X POST "https://api.tudominio.com/api/v1/access/iot/heartbeat" \
  -H "Content-Type: application/json" \
  -H "x-hotel-iot-token: <64_HEX_IOT_TOKEN>" \
  -d '{
    "hotelId": "11111111-1111-4111-8111-111111111111",
    "deviceId": "faac-entrada-1",
    "zone": "FAAC_ENTRY",
    "firmware": "ESP32-StayPass-FAAC-1.2.0",
    "rssiDbm": -48,
    "opticalReader": "GM65_UART_READY",
    "safePhotocell": "CLEAR",
    "relayState": "OPEN_NO",
    "uptimeSec": 3640
  }'
```

### 2.3 Validación QR de 180 bytes (`POST /api/v1/access/validate`)

Cada QR rotativo emitido por `GET /api/v1/access/qr/{reservationId}` tiene exactamente **180 bytes**:

```text
<reservationId:36>:<randomHex:64>:<timestampMs:13>:<hmacSha256Hex:64>
```

Al recibir la trama por UART2, el ESP32 consulta (rate limit `60 req/min`):

```bash
curl -X POST "https://api.tudominio.com/api/v1/access/validate" \
  -H "Content-Type: application/json" \
  -H "x-hotel-id: 11111111-1111-4111-8111-111111111111" \
  -H "x-hotel-iot-token: <64_HEX_IOT_TOKEN>" \
  -d '{
    "hotelId": "11111111-1111-4111-8111-111111111111",
    "deviceId": "faac-entrada-1",
    "token": "<TOKEN_HMAC_180_BYTES>"
  }'
```

- `200 OK` con `allowed: true`: pulsar relé `OPEN-A + GND` por `faacPulse.pulseDurationMs` (recortado a máx. `3000 ms` en firmware).
- Si `deviceId` corresponde a salida FAAC (`exitDeviceId`, `faac-salida*`, `faac-exit*`, `barrera-salida*`), el backend honra la ventana de cortesía `exitGraceMinutes` (por defecto `15 min`), cierra la estadía (`COMPLETED`), desactiva el QR y pone la habitación en `CLEANING`.
- `401 Unauthorized` / `403 Forbidden`: LED rojo + buzzer largo, **sin pulsar relé**.

### 2.4 Sincronización diferida (`POST /api/v1/access/iot/offline-sync`)

El firmware opera en modo **fail-closed** cuando no hay red o el backend responde `5xx`/timeout: **no abre la barrera sin validación criptográfica**, encola el intento en `offlineQueue` (hasta `20` eventos, con búfer `char token[196]` para cubrir los **180 bytes** HMAC sin truncamiento) y lo envía al reconectar (`rate limit: 30 req/min`, máximo `100` eventos por lote):

```bash
curl -X POST "https://api.tudominio.com/api/v1/access/iot/offline-sync" \
  -H "Content-Type: application/json" \
  -H "x-hotel-iot-token: <64_HEX_IOT_TOKEN>" \
  -d '{
    "hotelId": "11111111-1111-4111-8111-111111111111",
    "deviceId": "faac-entrada-1",
    "events": [
      {
        "token": "<TOKEN_HMAC_180_BYTES>",
        "timestamp": 1766470000000,
        "granted": false,
        "reason": "offline_local_validation"
      }
    ]
  }'
```

El servidor ignora tokens de otros hoteles y los reporta en `skippedCrossTenant`.

### 2.5 Webhook de relé IP y diagnóstico SSRF (`POST /api/v1/access/iot/test-relay`)

Para abrir la barrera de forma remota (app del huésped o panel del propietario), configura `faac.relayWebhookUrl` vía `PUT /api/v1/hotels/{id}/operations` (por ejemplo, hacia un túnel TLS/reverse proxy que apunte al endpoint `/rpc/pulse` del ESP32).

**Reglas estrictas anti-SSRF (`backend/src/utils/urlGuard.js`):**
- En **producción**, `relayWebhookUrl` **debe usar `https://`** (HTTP plano rechazado).
- Se prohíben credenciales incrustadas (`https://user:pass@...`), hosts `.local`/`.internal`, loopback (`localhost`, `127.0.0.1`, `::1`), redes privadas RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), CGNAT (`100.64.0.0/10`), link-local / cloud metadata (`169.254.0.0/16`), `0.0.0.0/8`, multicast (`>=224`), IPv6 ULA (`fc00::/7`), link-local (`fe80::/10`) y `::ffff:` mapeado a IPv4 privada.
- El servidor resuelve DNS y rechaza dominios si **cualquier** IP resuelta es privada o reservada.
- Las llamadas salientes usan `redirect: "manual"`, headers `x-hotel-id` + `x-hotel-iot-token`, timeout `3000 ms` en `test-relay` y `2500 ms` en pulso en vivo.
- Solo en **`NODE_ENV=development`** se permite `http://localhost` / `http://127.0.0.1` para probar con `node hardware_iot/virtual_faac_controller.js` en `:3090`.

Diagnóstico sin mover el brazo de la barrera (`dryRun: true`):

```bash
curl -X POST "https://api.tudominio.com/api/v1/access/iot/test-relay" \
  -H "Authorization: Bearer <OWNER_OR_RECEPTIONIST_JWT>" \
  -H "Content-Type: application/json" \
  -d '{
    "hotelId": "11111111-1111-4111-8111-111111111111",
    "direction": "ENTRY",
    "dryRun": true
  }'
```

---

## 3. Sincronización de Canales iCal Protegida (Booking.com / Airbnb / Google Calendar)

StayPass expone feeds **RFC 5545** de solo lectura (sin PII de huéspedes; `UID` hasheado y `SUMMARY:Ocupado - Suite <nombre>`):

- **Todas las suites del hotel:**
  `https://api.tudominio.com/api/v1/integrations/ical/{hotelId}.ics?key={icalFeedToken}`
- **Una suite específica:**
  `https://api.tudominio.com/api/v1/integrations/ical/{hotelId}/{roomId}.ics?key={icalFeedToken}`

### Pasos de configuración
1. Obtén `hotel.icalFeedUrl` y `hotel.icalFeedToken` (32 hex) desde `GET /api/v1/hotels/{id}/dashboard` (rol `OWNER`).
2. En **Booking.com Extranet**, **Airbnb** (*Disponibilidad → Sincronizar calendarios → Importar calendario*) o **Google Calendar** (*Desde una URL*), pega la URL completa **incluyendo `?key=`**.
3. En producción, cualquier solicitud sin `?key=` válido recibe **`401 Unauthorized`**.
4. Solo incluye reservas con estado `ACTIVE`, `PENDING_PAYMENT` o `PAYMENT_PENDING_REVIEW` cuyo `checkOut >= ahora`.

> **Rotación:** Si se sospecha exposición de una URL `.ics`, rotar `QR_SECRET_KEY` en el servidor invalida todos los `icalFeedToken` (y también los `iotHardwareToken` y QRs activos); vuelve a pegar la nueva `icalFeedUrl` en cada OTA.

---

## 4. Exportación Contable / SENIAT (`CSV UTF-8 BOM`, `UTC-4`)

Endpoint exclusivo para **`OWNER`**:

```bash
curl -o staypass-cierre-30d.csv \
  -H "Authorization: Bearer <OWNER_JWT>" \
  "https://api.tudominio.com/api/v1/saas/hotels/11111111-1111-4111-8111-111111111111/export.csv?days=30"
```

### Características garantizadas por el backend
- **Rango:** parámetro `days` acotado a `1..365` (por defecto `30`).
- **Codificación:** `text/csv; charset=utf-8` con **BOM (`\uFEFF`)** y saltos `\r\n` para apertura directa sin problemas de acentos en Microsoft Excel, LibreOffice Calc y Google Sheets.
- **Zona horaria fiscal Venezuela:** todas las fechas (`fecha_hora_vet`, `check_in_vet`, `check_out_vet`) se formatean en **`America/Caracas` (`UTC-4` fijo sin horario de verano)** como `YYYY-MM-DD HH:mm:ss`.
- **Cero PII:** nunca exporta nombre, cédula ni teléfono del huésped.
- **Seguridad contra Formula Injection (CSV):** cualquier celda cuyo texto comience con `=`, `+`, `-`, `@`, `\t` o `\r` se prefija con `'`. Además responde `X-Content-Type-Options: nosniff` y `Cache-Control: no-store`.

### Esquema de columnas (17 columnas)

| Columna | Descripción |
| :--- | :--- |
| `tipo_registro` | `PAGO_APROBADO` o `ESTADIA` |
| `fecha_hora_vet` | Fecha/hora de confirmación del pago o creación de estadía (`UTC-4`) |
| `id_registro` / `id_reserva` | UUIDs para cruce contable y auditoría |
| `categoria` | `STAY`, `EXTENSION` o `ROOM_SERVICE` |
| `habitacion` / `tipo_habitacion` | Nombre y tipo (`STANDARD`, `DELUXE`, `SUITE`, `PREMIUM`) |
| `estado` | `APPROVED`, `ACTIVE`, `COMPLETED` o `EXPIRED` |
| `duracion_horas` | Horas contratadas |
| `check_in_vet` / `check_out_vet` | Ventana de la estadía en `UTC-4` |
| `metodo_pago` | `PAGO_MOVIL`, `ZELLE`, `BINANCE_PAY`, `CASH` (vacío en filas `ESTADIA`) |
| `referencia_bancaria` | Referencia numérica normalizada (vacío en `ESTADIA`) |
| `monto_usd` | Monto en USD con 2 decimales |
| `tasa_bcv` | Tasa Bs/USD bloqueada con 4 decimales (solo `PAGO_APROBADO`) |
| `monto_ves` | Monto en Bolívares con 2 decimales (solo `PAGO_APROBADO`) |
| `verificacion` | `AUTO` (conciliado por evento bancario) o `MANUAL` |

---

## 5. Checklist Rápido de Puesta en Producción

1. Verificar `GET /health/ready` → `200 {"status":"ready","database":"ok"}`.
2. Confirmar variables críticas (`DATABASE_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `QR_SECRET_KEY`, `DATA_ENCRYPTION_KEY` de 64 hex, `PAGO_MOVIL_WEBHOOK_SECRET`, `CRON_SECRET`, `PAYMENT_MODE=bdv_notification`).
3. Activar puente Android sin ahorro de batería y comprobar `online: true` en `GET /api/v1/payments/bdv-bridge/status/{hotelId}`.
4. Ejecutar `POST /api/v1/access/iot/test-relay` con `dryRun: true` contra URL `https://` y luego prueba real con multímetro en continuidad `COM`–`NO` antes de conectar la bornera `OPEN-A + GND` de la barrera FAAC.
5. Suscribir `icalFeedUrl` (con `?key=`) en Booking.com / Airbnb.
6. Programar cron externo cada `1 min` hacia `POST /api/v1/internal/cron` con header `x-cron-secret`.
