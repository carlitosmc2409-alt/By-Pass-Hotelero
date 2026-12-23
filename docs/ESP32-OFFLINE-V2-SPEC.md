# StayPass — ESP32 v2 Offline Hardware & Security Specification

> **Document Status:** Engineering Specification (Wave 5 — Target: Firmware `ESP32-StayPass-FAAC-2.0.0`)
> **Baseline Firmware in Repo:** [`hardware_iot/esp32_faac_totem/esp32_faac_totem.ino`](../hardware_iot/esp32_faac_totem/esp32_faac_totem.ino) (`ESP32-StayPass-FAAC-1.2.0`)
> **Related Backend Sources:** [`backend/src/modules/access/access.controller.js`](../backend/src/modules/access/access.controller.js), [`backend/src/utils/crypto.js`](../backend/src/utils/crypto.js), [`backend/src/utils/qr.js`](../backend/src/utils/qr.js), [`backend/prisma/schema.prisma`](../backend/prisma/schema.prisma)

---

## 1. Purpose & Baseline Gap Analysis (v1.2.0 → v2.0.0)

In Venezuela, hotel and motel access lanes face frequent power blackouts, ISP fiber cuts, and intermittent cellular backhaul. Firmware **`ESP32-StayPass-FAAC-1.2.0`** intentionally defaults to **fail-closed** when offline:

| Capability | Current v1.2.0 (Shipped) | Target v2.0.0 (This Spec) |
| :--- | :--- | :--- |
| **Offline QR Validation** | Always denies (`validateOfflineFallback` returns `false`, line `287-290`) | **Two-tier validation:** Tier 1 `tokenHash` whitelist + Tier 2 ECDSA P-256 QR v2 + CRL deltas |
| **Time Source** | Relative uptime `esp_timer_get_time()` only | **DS3231 RTC** (battery-backed CR2032) + NTP sync |
| **Offline Event Queue** | Volatile RAM `offlineQueue[20]` storing raw `token[196]` (lost on power cut) | **Power-loss-safe 71-byte binary ring buffer** in LittleFS storing SHA-256 `tokenHash` only |
| **Secrets & Provisioning** | Hardcoded `WIFI_SSID`, `WIFI_PASSWORD`, `HOTEL_ID`, `IOT_TOKEN` (lines `40-48`) | **SoftAP captive portal** + **NVS `Preferences`** + unique per-device `deviceToken` |
| **Hardware Security** | Unencrypted flash, no signed boot/OTA | **Flash Encryption (Release)** + **Secure Boot v2** + dual-partition signed HTTPS OTA |
| **Device Auth Scope** | Hotel-wide `x-hotel-iot-token = HMAC-SHA256(QR_SECRET_KEY, "iot-faac:<hotelId>")` | Unique **per-device `deviceToken`** bound to `(hotelId, deviceId)` with individual revocation |
| **Power Continuity** | External 5V DIN supply (MeanWell) assumed steady | **12V/5V LiFePO4 Mini-UPS** + voltage telemetry (`upsVoltageMv`) in heartbeat & offline logs |

> **Security invariant:** Zero global symmetric secrets (`QR_SECRET_KEY`, `PAGO_MOVIL_WEBHOOK_SECRET`, `JWT_SECRET`) and zero raw plaintext QR tokens are ever stored on ESP32 flash.

---

## 2. Two-Tier Offline Validation Architecture

```mermaid
flowchart TD
    SCAN["GM65/GM67 or FM430 UART Scan"] --> PARSE{"Frame Valid & Not Debounced?"}
    PARSE -- "No / Overflow" --> DENY_LOG["Enqueue DENIED (71B Ring) + Red LED"]
    PARSE -- "Yes" --> NET{"Wi-Fi + Backend Reachable?"}
    NET -- "Yes (<3.5s)" --> ONLINE["POST /api/v1/access/validate"]
    ONLINE -- "200 allowed=true" --> OPEN["Pulse GPIO26 NO Relay + Enqueue/Audit"]
    ONLINE -- "401/403 Denied" --> DENY_LOG
    ONLINE -- "Timeout / 5xx" --> RTC_CHK{"DS3231 RTC Valid (OSF=0)?"}
    NET -- "No" --> RTC_CHK
    RTC_CHK -- "No (Untrusted Clock)" --> DENY_RTC["Fail-Closed: DENY_RTC_INVALID"]
    RTC_CHK -- "Yes" --> TIER1{"Tier 1: SHA-256 tokenHash in LittleFS Whitelist?"}
    TIER1 -- "Match + Window + Uses + Not Revoked" --> OPEN_T1["Increment local usedCount + Pulse + Enqueue Tier1"]
    TIER1 -- "Revoked / Expired / Max Uses" --> DENY_LOG
    TIER1 -- "Not Found" --> TIER2{"Tier 2: Offline QR v2 Envelope (SP2:...)?"}
    TIER2 -- "No (Legacy v1 HMAC QR)" --> DENY_OFF["Fail-Closed: DENY_OFFLINE_UNSUPPORTED"]
    TIER2 -- "Yes" --> ECDSA{"Verify ECDSA P-256 Sig with Pinned PubKey (kid)"}
    ECDSA -- "Invalid Sig / Wrong Hotel / Expired" --> DENY_LOG
    ECDSA -- "Valid" --> CRL{"Check Signed CRL Delta Cache"}
    CRL -- "Revoked or CRL Too Stale" --> DENY_LOG
    CRL -- "Not Revoked" --> OPEN_T2["Track local use count + Pulse + Enqueue Tier2"]
```

### 2.1 Tier 1 — Cached Active `tokenHash` Whitelist (LittleFS + DS3231 RTC)

Tier 1 serves **already-synced active stays** (including legacy HMAC QR v1 tokens issued by `generateQrToken()` in [`backend/src/utils/crypto.js`](../backend/src/utils/crypto.js#L30-L47)) without storing any raw token or secret on flash.

- **Key Derivation:** Upon scanning a QR, the ESP32 computes `tokenHash = SHA-256(rawToken)` in RAM using `mbedtls_sha256` and immediately zeroes the raw token buffer after validation (`mbedtls_platform_zeroize`).
- **Sync Protocol (Proposed v2 Backend Endpoint):**
  - `GET /api/v1/access/iot/whitelist?sinceSeq=<whitelistSeq>&hotelId=<uuid>` authenticated with per-device `deviceToken`.
  - Runs on boot, every `60 s` while online, and immediately on SSE/MQTT invalidation notification when a checkout or early cancellation occurs.
  - Response contains delta ops (`UPSERT` active tokens, `REVOKE` checked-out/cancelled hashes, `snapshotSeq`, and `serverEpochSec` to discipline the DS3231 RTC).
- **Binary Entry Format (48 bytes fixed, sorted or open-addressed hash table in LittleFS):**

| Offset | Size | Field | Type | Description |
| :---: | :---: | :--- | :--- | :--- |
| `0..31` | `32 B` | `tokenHash` | `uint8_t[32]` | Raw binary SHA-256 digest matching `AccessToken.tokenHash` |
| `32..35` | `4 B` | `validFromSec` | `uint32_t` LE | UTC epoch start (`checkIn`) |
| `36..39` | `4 B` | `validUntilSec` | `uint32_t` LE | UTC epoch end (`checkOut`; exit grace handled by `flags`) |
| `40` | `1 B` | `maxUses` | `uint8_t` | Max allowed openings (mirrors `AccessToken.maxUses`, default `10`) |
| `41` | `1 B` | `usedCount` | `uint8_t` | Last server-synced count + local offline increments |
| `42` | `1 B` | `flags` | `uint8_t` | `bit0`: active, `bit1`: exit-grace allowed, `bit2`: entry lane, `bit3`: exit lane |
| `43` | `1 B` | `exitGraceMin` | `uint8_t` | Minutes past `validUntilSec` allowed on `FAAC_EXIT` (default `15`) |
| `44..47` | `4 B` | `crc32` | `uint32_t` LE | Per-entry IEEE CRC32 integrity check |

- **Atomic Swap & Capacity:** Deltas are applied to `/wl/cache.tmp`, verified via full-file CRC32 + `fsync`, and atomically renamed to `/wl/cache.bin`. At `48 B/entry`, `512` active tokens occupy only **`24 KB`** (sufficient for even a 200-room hotel at peak turnover).
- **DS3231 RTC Discipline & Safety Rules:**
  - DS3231 (`±2 ppm`, ~`1 min/year` drift) is backed by a `CR2032` lithium cell.
  - On boot, firmware checks the DS3231 **Oscillator Stop Flag (`OSF`, reg `0x0F` bit 7)**. If `OSF == 1` or `epoch < 1735689600` (2025-01-01), clock is marked `UNTRUSTED` → **both Tier 1 and Tier 2 fail closed** until NTP or backend `serverEpochSec` resyncs and clears `OSF`.
  - When online, RTC is updated only if drift exceeds `±2 s` and timestamp strictly verifies inside TLS session.
  - Anti-passback/usage cap: local `usedCount` increments persist in a tiny companion delta table `/wl/uses.bin` so a power cycle during an outage cannot reset `usedCount` to `0`.

### 2.2 Tier 2 — Asymmetric ECDSA P-256 Offline QR v2 + CRL Deltas

Tier 2 handles **new guests who paid and received a QR while the totem was already offline**, so their `tokenHash` is not yet in the Tier 1 whitelist. **No global signing key or shared HMAC secret exists on the device**—a physically stolen or dumped ESP32 cannot forge a single QR for its own hotel or any other hotel.

- **Key Architecture:**
  - **Backend (Signing):** Holds ECDSA P-256 (`secp256r1` / `prime256v1`) private key(s) in KMS/env (`QR_ECDSA_PRIVATE_KEY_<KID>`), never shipped to devices or Flutter apps.
  - **Device (Verification only):** Stores a pinned **public key table** (up to 3 active `kid` entries for zero-downtime key rotation: `current`, `next`, `retiring`) provisioned via NVS/signed OTA config.
- **Offline QR v2 Compact Wire Format (`SP2.<base64url(payload)>.<base64url(sig)>`):**
  - Compact payload stays under `~190` ASCII chars so Grow GM65/GM67 and Newland FM430 read it in `<150 ms` even from dim cracked phone screens in sunlight.
  - Binary `payload` (`50 bytes`, big-endian / network order):

| Offset | Size | Field | Type | Description |
| :---: | :---: | :--- | :--- | :--- |
| `0` | `1 B` | `version` | `uint8_t` | `0x02` (QR v2 ECDSA P-256) |
| `1..2` | `2 B` | `kid` | `uint16_t` | Signing key ID matching pinned public key table |
| `3..10` | `8 B` | `hotelIdTag` | `uint8_t[8]` | First 8 bytes of `SHA-256(hotelId_utf8)` — rejects cross-hotel QRs offline |
| `11..26` | `16 B` | `reservationId` | `uint8_t[16]` | Binary UUID of reservation (also serves as revocation `jti`) |
| `27..30` | `4 B` | `validFromSec` | `uint32_t` | UTC epoch start |
| `31..34` | `4 B` | `validUntilSec` | `uint32_t` | UTC epoch end |
| `35` | `1 B` | `maxUses` | `uint8_t` | Opening cap (mirrored locally in `/wl/uses.bin`) |
| `36` | `1 B` | `scopeFlags` | `uint8_t` | `bit0`: `FAAC_ENTRY`, `bit1`: `FAAC_EXIT`, `bit2`: `ROOM_DOOR`, `bit3`: exit-grace `15m` |
| `37..44` | `8 B` | `tokenNonce` | `uint8_t[8]` | CSPRNG nonce preventing linkability/enumeration |
| `45..49` | `5 B` | `reserved` | `uint8_t[5]` | Must be `0x00` (room-group tag reserved for v2.1) |

- **Signature (`64 bytes`):** Raw IEEE P1363 `r || s` ECDSA P-256 signature over `SHA-256("SP2\0" || payload)`, verified on ESP32 via `mbedtls_ecdsa_verify` (~`80–160 ms` at `240 MHz`, well inside the `15 s` task WDT).
- **Signed CRL Deltas (Revocation Without Connectivity):**
  - Proposed endpoint: `GET /api/v1/access/iot/crl?sinceSeq=<crlSeq>&hotelId=<uuid>`.
  - Backend returns a **signed** CRL delta blob (`version`, `hotelIdTag`, `baseSeq`, `newSeq`, `issuedAtSec`, `expiresAtSec`, array of revoked `reservationId` UUIDs, ECDSA P-256 signature over `SHA-256("CRL2\0" || body)`).
  - Monotonic `newSeq > currentSeq` check prevents downgrade/replay attacks with an old CRL.
  - **Freshness policy (configurable per hotel, default fail-safe):**
    - `0–24 h` since `issuedAtSec`: Tier 1 + Tier 2 allowed normally.
    - `24–72 h` offline: Tier 1 allowed; Tier 2 **entry** allowed only if hotel sets `offlineTier2ExtendedMode = true` (default: `ENTRY` fails closed to manual panel/key, `EXIT` remains allowed within grace window so no guest is ever trapped inside).
    - `>72 h` offline without server sync: `ENTRY` requires manual authorization; every scan is logged in the ring buffer.

> **Why Tier 1 + Tier 2 together?** Tier 1 immediately supports existing `HMAC` QRs and tracks real-time checkouts via `tokenHash` revocations; Tier 2 ensures brand-new guests can still enter during extended ISP outages without exposing any symmetric secret inside hardware flash.

---

## 3. Power-Loss-Safe 71-Byte Binary Ring Buffer Spec

Replaces the volatile RAM array `OfflineAccessEvent offlineQueue[20]` (`esp32_faac_totem.ino:225-232`) with a **persistent, LittleFS-backed, fixed-record circular log**.

### 3.1 Exact 71-Byte Record Layout (`OfflineLogRecordV2`)

Compiled with `#pragma pack(push, 1)` (little-endian) and verified with `static_assert(sizeof(OfflineLogRecordV2) == 71, "Record must be 71 bytes");`.

| Offset | Size | Field | Type | Description |
| :---: | :---: | :--- | :--- | :--- |
| `0` | `1 B` | `version` | `uint8_t` | Schema version (`0x02`) |
| `1..4` | `4 B` | `seq` | `uint32_t` | Strictly monotonic event counter per device (`idempotencyKey = "${deviceId}:${seq}"`) |
| `5..8` | `4 B` | `timestampSec` | `uint32_t` | Unix epoch UTC from DS3231 (`0xFFFFFFFF` if RTC invalid/OSF set) |
| `9..12` | `4 B` | `uptimeSec` | `uint32_t` | `esp_timer_get_time() / 1_000_000` (forensic correlation if RTC drifted) |
| `13..44` | `32 B` | `tokenHash` | `uint8_t[32]` | Raw binary SHA-256 of scanned QR token (**zero plaintext token stored**) |
| `45` | `1 B` | `eventType` | `uint8_t` | `1=OPEN`, `2=DENIED`, `3=EXPIRED`, `4=MANUAL_PULSE`, `5=SAFE_OBSTRUCTED` |
| `46` | `1 B` | `reasonCode` | `uint8_t` | `0=OK_TIER1`, `1=OK_TIER2`, `2=NOT_FOUND`, `3=EXPIRED`, `4=REVOKED_CRL`, `5=BAD_SIG`, `6=WRONG_HOTEL`, `7=MAX_USES`, `8=RTC_INVALID`, `9=COOLDOWN`, `10=OFFLINE_UNSUPPORTED`, `11=UART_OVERFLOW` |
| `47` | `1 B` | `flags` | `uint8_t` | `bits[1:0]` tier (`0=ONLINE`, `1=TIER1`, `2=TIER2`), `bit2` granted, `bit3` photocell obstructed, `bits[7:4]` zone (`1=ENTRY`, `2=EXIT`, `3=ROOM`) |
| `48..55` | `8 B` | `reservationPrefix` | `uint8_t[8]` | First 8 bytes of reservation UUID (if parsed via Tier 2), else `0x00` |
| `56..57` | `2 B` | `pulseDurationMs` | `uint16_t` | Actual relay pulse executed (`0` if denied; clamped `200..3000 ms`) |
| `58` | `1 B` | `rssiDbm` | `int8_t` | Wi-Fi RSSI at scan time (`-127` if disconnected) |
| `59..60` | `2 B` | `upsVoltageMv` | `uint16_t` | Mini-UPS rail voltage in mV (e.g., `12400` or `4980`; `0` if unmonitored) |
| `61..62` | `2 B` | `ecdsaKeyId` | `uint16_t` | Pinned key `kid` used for Tier 2 (`0` otherwise) |
| `63..66` | `4 B` | `crlSeq` | `uint32_t` | Active CRL sequence number on device at scan time |
| `67..70` | `4 B` | `crc32` | `uint32_t` | IEEE 802.3 CRC32 over bytes `0..66` |
| **Total** | **`71 B`** | — | — | `1+4+4+4+32+1+1+1+8+2+1+2+2+4+4 = 71` |

### 3.2 Double-Buffered CRC32 `head` / `tail` Metadata

Ring storage uses one fixed-size data file (`/log/ring.bin`, default `capacity = 1024` records = **`72,704 B`**, expandable to `4096` records = **`290,816 B`** on a dedicated LittleFS partition) plus **two** independent metadata slots (`/log/meta_a.bin` and `/log/meta_b.bin`, `32 bytes` each):

| Offset | Size | Field | Type | Description |
| :---: | :---: | :--- | :--- | :--- |
| `0..3` | `4 B` | `magic` | `uint32_t` | `0x53505232` (`"SPR2"`) |
| `4..7` | `4 B` | `generation` | `uint32_t` | Monotonically incremented on every commit |
| `8..11` | `4 B` | `capacity` | `uint32_t` | Slot count (e.g., `1024`) |
| `12..15` | `4 B` | `head` | `uint32_t` | Next write slot index (`0 .. capacity - 1`) |
| `16..19` | `4 B` | `tail` | `uint32_t` | Oldest unsynced slot index (`0 .. capacity - 1`) |
| `20..23` | `4 B` | `nextSeq` | `uint32_t` | Next monotonic `seq` to assign |
| `24..27` | `4 B` | `lastAckedSeq` | `uint32_t` | Highest `seq` confirmed persisted by backend |
| `28..31` | `4 B` | `crc32` | `uint32_t` | IEEE CRC32 over bytes `0..27` |

**Power-Loss-Safe Commit Protocol:**
1. **Enqueue (append):**
   - Seek to `head * 71` in `/log/ring.bin`, write all `71` bytes (with record `crc32`), call `fsync()`.
   - Compute new `head' = (head + 1) % capacity` and `nextSeq' = nextSeq + 1`.
   - Choose inactive metadata slot (`slot = (generation % 2 == 0) ? B : A`). Write `generation + 1`, `head'`, `tail` (if buffer full, drop-oldest policy logs overflow counter and advances `tail' = (tail + 1) % capacity`, **never** silently freezes `OPEN` logs), `nextSeq'`, `crc32`, then `fsync()`.
2. **Recovery on Boot:**
   - Read both `/log/meta_a.bin` and `/log/meta_b.bin`. Validate `magic` and `crc32`.
   - Select the valid slot with the **highest `generation`**. (If power died mid-write on the new slot, the older slot remains completely intact.)
   - Scan pending records from `tail` to `head`; skip and telemetry-count any torn record whose per-record `crc32` fails without losing subsequent valid entries.
3. **Advance `tail` (after server ACK):**
   - Never advance `tail` before receiving HTTP `200` with explicit server acknowledgment.
   - Write updated `tail'` and `lastAckedSeq` to the inactive metadata slot with `generation + 1` and `fsync()`.

### 3.3 Idempotent 25-Event Batch Replay to `POST /api/v1/access/iot/offline-sync`

- **Batch Size:** **`25` records max per HTTP POST** (`25` × `~230 B` JSON ≈ **`5.8 KB`**, keeping TLS/ArduinoJson heap fragmentation negligible on ESP32-WROOM-32).
- **Rate-Limit Alignment:** Current route limit in [`backend/src/modules/access/access.routes.js`](../backend/src/modules/access/access.routes.js#L35-L37) is **`30 req/min`**; flushing `1` batch per `3 s` drains a full `1,024`-event outage backlog in `~2 minutes` without tripping rate limits.
- **Retry Backoff:** Exponential backoff with ±20% jitter: `5 s → 10 s → 20 s → 60 s → 300 s (cap)`. Stop immediately on `401` (revoked `deviceToken`) and raise LED/status alert.
- **Current Backend Contract vs v2 Additive Evolution:**
  - **Current v1 handler** ([`access.controller.js:408-480`](../backend/src/modules/access/access.controller.js#L408-L480)): Zod schema accepts `events` array (`min(1).max(100)`) with `{ token (10..256), timestamp, granted, reason? }`, hashes `item.token` via `hashQrToken()`, checks cross-tenant isolation (`hotelId`), increments `usedCount` if `granted`, and inserts `access_logs` (**does not yet write `idempotencyKey` or `hotelId`**).
  - **Schema already ready in Prisma v2** ([`schema.prisma:601-619`](../backend/prisma/schema.prisma#L601-L619)): `AccessLog` already defines nullable `accessTokenId` (to audit `DENIED` scans with no matching token), additive `hotelId`, and `@unique idempotencyKey`.
  - **v2 additive payload (backwards-compatible):**

```json
{
  "hotelId": "11111111-1111-4111-8111-111111111111",
  "deviceId": "faac-entrada-1",
  "events": [
    {
      "idempotencyKey": "faac-entrada-1:4821",
      "seq": 4821,
      "tokenHash": "<64-hex SHA-256>",
      "timestamp": 1766470512,
      "uptimeSec": 18422,
      "granted": true,
      "eventType": "OPEN",
      "tier": 1,
      "reason": "OK_TIER1",
      "pulseDurationMs": 1000,
      "rssiDbm": -64,
      "upsVoltageMv": 12380,
      "ecdsaKeyId": 0,
      "crlSeq": 19
    }
  ]
}
```

- **Server Idempotency Rule:** Insert into `access_logs` with `ON CONFLICT ("idempotencyKey") DO NOTHING` and increment `access_tokens.usedCount` **only** inside the same transaction when the `access_logs` row was actually inserted (prevents double-counting on retried batches after dropped ACKs). Return `{ ok: true, ackedSeq, syncedCount, deduplicatedCount, skippedCrossTenant }`.

---

## 4. Production Provisioning, Hardening & OTA Flow

### 4.1 Physical-Button SoftAP Captive Portal (Zero Hardcoded Credentials)

Firmware v2 removes hardcoded `WIFI_SSID`, `WIFI_PASSWORD`, `HOTEL_ID`, and `IOT_TOKEN` constants ([`esp32_faac_totem.ino:40-48`](../hardware_iot/esp32_faac_totem/esp32_faac_totem.ino#L40-L48)).

1. **Trigger:** Technician holds the tamper-protected **Setup button** (inside the IP65 enclosure; wired to dedicated GPIO with internal pull-up) for **`5 seconds`** (or device boots with unprovisioned NVS).
2. **SoftAP Mode:** Spawns `StayPass-Setup-<MAC_LAST4>` using a **unique per-unit WPA2 passphrase** printed on the internal PCB label (`192.168.4.1` captive portal). Auto-exits after **`10 minutes`** of inactivity to prevent leaving an exposed AP in the parking lot.
3. **Onboarding Fields:** Wi-Fi SSID/password, `apiBaseUrl` (must start with `https://` in production), `hotelId`, `deviceId`, `zone` (`FAAC_ENTRY` / `FAAC_EXIT` / `ROOM_DOOR`), one-time provisioning claim code (exchanged via HTTPS for the unique per-device `deviceToken`), and pinned ECDSA public key(s).
4. **Storage:** Persisted exclusively in encrypted **NVS (`Preferences` namespace `"sp_cfg"`)** backed by the `nvs_keys` partition encrypted with hardware HMAC/Flash Encryption key. Factory reset requires physical button hold (`10 s`) + enclosure access.

### 4.2 Unique Per-Device `deviceToken`

- **v1 baseline (`crypto.js:112-129`):** Single shared `x-hotel-iot-token` per hotel (`HMAC-SHA256(QR_SECRET_KEY, "iot-faac:<hotelId>")`). Compromising one lane forces rotation on all lanes and doors in the hotel.
- **v2 target:** Each provisioned ESP32 receives a **CSPRNG 256-bit `deviceToken`** (stored **only as SHA-256 hash** on `iot_devices.metadata.tokenHash` or dedicated column in a future expand migration), bound strictly to `(hotelId, deviceId)`.
- Revoking a stolen lane controller disables **only** that single `deviceId` instantly via owner panel without touching other barriers or the `bdvBridgeToken` Android payment bridge (maintaining strict domain separation).

### 4.3 Flash Encryption + Secure Boot v2

| Control | Production Setting | Protection |
| :--- | :--- | :--- |
| **Flash Encryption** | `CONFIG_SECURE_FLASH_ENC_ENABLED=y`, **Release mode** (`AES-256-XTS`, key generated on-device in eFuse block, UART download disabled) | Blocks offline SPI flash readout of NVS `deviceToken`, Wi-Fi credentials, and Tier 1 whitelist metadata |
| **Secure Boot v2** | `CONFIG_SECURE_BOOT_V2_ENABLED=y` (`RSA-3072` signing key held offline in HSM/build vault; public key SHA-256 digest burned into eFuse) | Blocks flashing unsigned/evil-maid firmware onto the totem MCU |
| **JTAG / Download Mode** | Disabled via eFuse (`DIS_PAD_JTAG`, `DIS_USB_JTAG`, `SECURE_BOOT_DISABLE_FAST_REFLASH`) | Prevents physical glitching/memory dumps on street-facing enclosures |
| **Factory QA** | Run full relay `Dry-Run` + GM65 + DS3231 self-test **before** burning Release eFuses (irreversible!) | Avoids bricked hardware units during assembly |

### 4.4 Dual-Partition Signed HTTPS OTA

- **Partition Table (4 MB ESP32-WROOM-32 minimum; 8 MB/16 MB recommended for headroom):**
  - `nvs` (`24 KB`) + `nvs_keys` (`4 KB`) + `otadata` (`8 KB`) + `phy_init` (`4 KB`)
  - `ota_0` (`1.5 MB`) + `ota_1` (`1.5 MB`) — dual active/passive app slots
  - `spiffs`/`littlefs` (`~960 KB`) — Tier 1 whitelist (`/wl/`), CRL cache (`/crl/`), 71-byte ring buffer (`/log/`)
- **Rollout & Anti-Rollback:**
  1. Backend heartbeat response advertises `{ targetFirmware, otaUrl, sha256, minHardwareRev }` for staged canary rollouts (`1% → 10% → 100%` of fleet).
  2. ESP32 fetches firmware via `esp_https_ota` over **TLS 1.2+** with pinned CA bundle (never `setInsecure()`).
  3. Secure Boot v2 verifies RSA-3072 image signature before marking `ota_1` pending boot; hardware anti-rollback checks `secure_version` monotonic counter.
  4. New firmware boots in **`ESP_OTA_IMG_PENDING_VERIFY`** state. It calls `esp_ota_mark_app_valid_cancel_rollback()` **only after**: (a) relay pin initializes safely LOW, (b) DS3231 + LittleFS mount cleanly, and (c) one `POST /api/v1/access/iot/heartbeat` returns `200 OK` within `60 s`. Any crash, WDT timeout, or boot failure automatically rolls back to the previous known-good partition.
  5. **Physical safety interlock:** Never execute OTA reboot while `relayClosed == true` or while the vehicle photocell `SAFE` reads `OBSTRUCTED`.

---

## 5. Hardware BOM & Cost vs HaaS Pricing Analysis

> **Estimate Disclaimer:** Component prices below are **reference market ranges (USD, single-unit to small-lot)** as of late 2026 for estimation only—not binding supplier quotes. Excludes shipping/import duties to Venezuela, assembly labor, mounting pole, tax, and warranty reserve.
>
> **Consistency note vs [`PRODUCT-STRATEGY.md`](PRODUCT-STRATEGY.md#L53):** That document cites **`<$45`** for the *core electronics* (ESP32 + GM65 + dry-contact relay). Adding weatherproof enclosure, LiFePO4 Mini-UPS, DS3231 RTC, MeanWell power supply, and optional FAAC XP20 photocell raises the complete field-ready kit cost as broken down below.

| # | Component | Specification / Model | Qty | Ref. Unit Range (USD) | Notes |
| :---: | :--- | :--- | :---: | :---: | :--- |
| 1 | **MCU Board** | `ESP32-WROOM-32` (4 MB or 8 MB Flash, DevKit or custom PCB, ext. U.FL antenna opt.) | 1 | `$5 – $9` | Official baseline MCU (`esp32_faac_totem.ino:6`) |
| 2 | **2D Optical QR Reader** | **Grow GM65 / GM67** *(budget)* **or Newland FM430** *(sunlight/premium)*, 3.3V TTL UART `9600 bps` | 1 | `$18 – $32` (GM65/67) / `$75 – $115` (FM430) | Reads dim phone screens; FM430 recommended for direct outdoor glare |
| 3 | **Optocoupled NO Relay** | 1-ch High-Level Trigger dry-contact module + **`10 kΩ` pull-down resistor on `GPIO26`** + TVS flyback diode | 1 | `$2 – $5` | Connects to FAAC `J5: OPEN-A + GND` (zero voltage injected) |
| 4 | **Real-Time Clock** | **DS3231** I2C module (`±2 ppm`) + **`CR2032`** lithium backup cell | 1 | `$2 – $5` | Required for Tier 1 & Tier 2 offline expiry enforcement |
| 5 | **Safety Photocell** | **FAAC XP20 D / XP20 W** `SAFE` photocell pair *(aux contact → `GPIO33` `INPUT_PULLUP`)* | 1 *(opt.)* | `$25 – $45` *(or `$0` if reusing existing)* | Many FAAC lanes already include XP20; add only for greenfield lanes |
| 6 | **Mini-UPS Backup** | **12V/5V LiFePO4 Mini-UPS** (e.g., 4–6 Ah pack + charge controller + DIN `5V` MeanWell HDR-15-5 rail) | 1 | `$22 – $45` | Keeps ESP32 + GM65 + photocell running 6–12 h during blackouts |
| 7 | **Enclosure & Mounting** | **IP65 / NEMA 4X** UV-stabilized polycarbonate enclosure, PG7/PG9 glands, AR acrylic scan window, DIN rail | 1 | `$18 – $35` | Rain, dust, and outdoor thermal protection |
| 8 | **HMI & Misc.** | Green/Red 5 mm LEDs, 3.3V active piezo buzzer, tamper/setup tactile button, wiring harness, fuse | 1 lot | `$4 – $8` | Matches `GPIO25`, `GPIO27`, `GPIO14` signaling |

### Total Kit BOM vs StayPass Official Commercial Pricing

Source of commercial pricing verbatim from [`backend/src/modules/saas/saas.controller.js`](../backend/src/modules/saas/saas.controller.js#L77-L86) (`HAAS_ADDONS[0]`, `faac-totem-kit`):
- **HaaS Upfront Installation:** **`$95 USD`**
- **HaaS Monthly Fee:** **`$29/mo USD`** per FAAC lane
- **Direct Purchase Price:** **`$260 USD`** per FAAC lane

| Configuration | Est. Component BOM (USD) | vs Direct Purchase (`$260`) | vs HaaS (`$95` + `$29/mo`) |
| :--- | :---: | :---: | :--- |
| **Core Electronics Only** *(items 1–3, internal test bench)* | **`$25 – $46`** | — | Matches `<$45` benchmark in `PRODUCT-STRATEGY.md` |
| **Standard Field Kit — GM65/GM67** *(items 1–4, 6–8; reuses hotel's existing XP20)* | **`$71 – $139`** | **`$121 – $189`** gross headroom (`47%–73%`) | Upfront `$95` covers most/all low-end BOM; HaaS payback **`0 – 2 months`** on components alone |
| **Standard Field Kit + New FAAC XP20** *(items 1–8, GM65/GM67)* | **`$96 – $184`** | **`$76 – $164`** gross headroom (`29%–63%`) | HaaS payback **`1 – 4 months`** on components alone |
| **Premium Sunlight Kit — Newland FM430** *(items 1–4, 6–8; reuses XP20)* | **`$128 – $222`** | **`$38 – $132`** gross headroom (`15%–51%`) | HaaS payback **`2 – 5 months`**; recommend pricing upgrade option or Enterprise tier |

---

## 6. ESP32-WROOM-32 vs ESP32-S3 Pin Safety Note

> [!CAUTION]
> **Compile-Time Guard in Existing Firmware** ([`hardware_iot/esp32_faac_totem/esp32_faac_totem.ino:35-37`](../hardware_iot/esp32_faac_totem/esp32_faac_totem.ino#L35-L37)):
> ```cpp
> #if defined(CONFIG_IDF_TARGET_ESP32S3)
> #error "GPIO26 (SPICS1) y GPIO33 (SPIIO4) entran en conflicto con flash/PSRAM en ESP32-S3. Remapear pines antes de compilar."
> #endif
> ```
> **Never remove this guard without remapping every conflicting pin below.**

On **ESP32-S3** modules (especially `N8R8`/`N16R8` with Octal Flash/PSRAM), **`GPIO26–GPIO37`** are reserved internally for the SPI/Octal Flash and PSRAM bus. Driving `GPIO26` (relay) or reading `GPIO33` (photocell) on ESP32-S3 causes immediate boot loops, memory corruption, or **spurious barrier actuation**.

| Signal | ESP32-WROOM-32 (Current v1.2 / v2 Default) | ESP32-S3 Safe Remap (Example, Verify Module Datasheet) | Electrical / Boot Safety Rule |
| :--- | :---: | :---: | :--- |
| **GM65/FM430 RX (ESP ← Reader TX)** | `GPIO 16` (`RX2`) | `GPIO 18` | 3.3V TTL only (use divider if 5V TX) |
| **GM65/FM430 TX (ESP → Reader RX)** | `GPIO 17` (`TX2`) | `GPIO 17` | Safe UART2 pin |
| **Relay `OPEN-A` (Active HIGH)** | **`GPIO 26`** ⚠️ | **`GPIO 4`** *(remap required!)* | **Mandatory `10 kΩ` pull-down to GND** + `digitalWrite(LOW)` *before* `pinMode(OUTPUT)` (`ino:387-390`) |
| **FAAC `XP20 SAFE` Photocell** | **`GPIO 33`** ⚠️ (`INPUT_PULLUP`) | **`GPIO 5`** *(remap required!)* | Dry contact only; `LOW = CLEAR`, `HIGH = OBSTRUCTED` |
| **LED Green (Grant)** | `GPIO 25` | `GPIO 6` | Series resistor `220–330 Ω` |
| **LED Red (Deny)** | `GPIO 27` | `GPIO 7` | Series resistor `220–330 Ω` |
| **Active Piezo Buzzer** | `GPIO 14` | `GPIO 15` | 3.3V active piezo or NPN driver |
| **DS3231 I2C `SDA` / `SCL`** *(v2 new)* | `GPIO 21` / `GPIO 22` | `GPIO 8` / `GPIO 9` | `4.7 kΩ` pull-ups to `3.3V` (usually onboard DS3231) |
| **Setup / Provisioning Button** *(v2 new)* | `GPIO 32` *(or `GPIO 0` carefully)* | `GPIO 10` | Active LOW, `INPUT_PULLUP`, debounce `50 ms`, inside enclosure |
| **UPS Voltage Sense (ADC)** *(v2 new)* | `GPIO 34` (input-only ADC1) | `GPIO 1` (ADC1) | Resistive divider scaled `<3.1 V` max; **ADC1** safe with Wi-Fi active |

**Additional WROOM-32 Hardware Pitfalls to Avoid:**
- Avoid strapping pins (`GPIO 0`, `GPIO 2`, `GPIO 12`, `GPIO 15`) for the relay output — boot-time glitches can unintentionally lift the FAAC barrier during brownouts.
- `GPIO 34`, `GPIO 35`, `GPIO 36`, `GPIO 39` are **input-only** on WROOM-32 and lack internal pull-up/pull-down resistors (suitable for ADC voltage divider with external resistors, not for LEDs/relays).
- Keep Wi-Fi enabled **without modem sleep** (`WiFi.setSleep(false)`, line `414`) and preserve hardware `esp_timer` hard cutoff at **`MAX_SAFETY_PULSE_MS = 3000`** (`ino:63`) plus **`esp_task_wdt_init(15, true)`** (`ino:419`).
