# StayPass — Project Master Status Dashboard

> **Last Updated:** `2026-12-23` (Wave 5 in progress)
> **Positioning:** *Infraestructura Autónoma para la Hotelería Moderna* (Venezuela → LATAM)
> **Branch Baseline (HEAD):** `40916a2` (Waves 1–4 committed; Wave 5 documentation & parallel tasks active)

---

## 1. Executive Snapshot

| Metric | Current Evidence | Status |
| :--- | :--- | :---: |
| **Waves Shipped** | Waves **1–4** committed (`f7afe2e`, `7a9284f`, `926ef3d`, `40916a2`) | ✅ Shipped |
| **Current Active Wave** | **Wave 5 running** (ESP32 v2 Offline Spec + Master Status Dashboard + parallel tracks) | 🟡 In Progress |
| **Automated Tests (as of Wave 4)** | **`93/93` backend** + **`9/9` mobile** + **`7/7` owner** = **`109/109` green** | ✅ Passing |
| **Production Readiness Score** | `52/100` *(pre-Wave 1)* → **`70/100`** *(post-Wave 1 baseline; capped pending Founder infra actions)* | 🟡 Pilot-Ready (after DB resume) |
| **Live Production DB** | `GET /api/v1/hotels` returned `500 PrismaClientInitializationError` in prior audit (free-tier Supabase paused) | 🔴 Founder Action Required |
| **Docs & Specs Library** | `12` artifacts under `docs/` (`10` shipped + `2` new in Wave 5) | ✅ Current |

---

## 2. Shipped Engineering Waves (1–4)

| Wave | Commit | Commit Message | Files | Lines (+/−) | Highlights |
| :---: | :---: | :--- | :---: | :---: | :--- |
| **1** | `f7afe2e` | `feat(hardening+saas): multi-agent security, IoT, Flutter and commercial kit` | 40 | `+2,803 / −490` | Fixed multi-tenant IDOR, RBAC (`RECEPTIONIST`), CORS allowlist, SSRF `urlGuard.js`, removed fake `+38` reviews, protected iCal feed with HMAC `?key=`, `America/Caracas` `UTC-4` timezone, `BankEvent` 24h idempotency, timing-safe auth, `POST /internal/cron`, SaaS plans/ROI/analytics API, ESP32 v1.2.0 hardening, commercial kit & pitch landing |
| **2** | `7a9284f` | `feat(db+security): Prisma v2 expand SaaS migration and flutter_secure_storage` | 14 | `+2,362 / −225` | Prisma v2 zero-downtime EXPAND schema (7 new tables: `plans`, `subscriptions`, `hotel_members`, `reviews`, `iot_devices`, `bdv_bridge_states`, `audit_logs`), `manual_v2_concurrent_indexes.sql`, `seed-plans.js`, `PRISMA-V2-MIGRATION-GUIDE.md`, `flutter_secure_storage` (`secure_store.dart`) in both Flutter apps |
| **3** | `926ef3d` | `feat(wave3): multi-bank adapters, audit/CSV/subscription, Meta WA, Docker & Flutter UX/tests` | 33 | `+4,239 / −223` | 5 Venezuelan bank adapters (`BDV`, `Banesco`, `Mercantil`, `Provincial`, `BNC`), `audit.js`, `export.csv` (SENIAT/formula-safe), `subscription` API, Meta WhatsApp Cloud API adapter, `backend/Dockerfile` + `DEPLOY-PERSISTENT-HOST.md`, `smart_photo.dart`, `live_countdown_text.dart`, Wave 3 test suites |
| **4** | `40916a2` | `feat(wave4): backfill CLI, OpenAPI 3.1, runbook, hardened door_scanner and Flutter SaaS/countdown integration` | 16 | `+7,987 / −150` | `backend/prisma/backfill-v2.js` CLI + tests, `docs/openapi.yaml` (OpenAPI 3.1.0, 4,422 lines), `INTEGRATORS-GUIDE.md`, `OPERATIONS-RUNBOOK.md`, `DEPENDENCY-UPGRADE-PLAN.md`, hardened `door_scanner/server.js`, Flutter SaaS billing card + countdown + dashboard integrations |

### Test Suite Inventory (`109/109` Green as of Wave 4)

| Package | Count (Wave 4) | Test Files in Repository |
| :--- | :---: | :--- |
| **`backend`** | **`93 / 93`** | `api-health.test.js`, `bdv-parser.test.js`, `cleaning-lifecycle.test.js`, `crypto-qr.test.js`, `multi-bank-adapters.test.js`, `rates.test.js`, `security-saas.test.js`, `wave3-auth-rooms.test.js`, `wave3-saas-iot.test.js`, `wave4-backfill.test.js`, `wave4-door-scanner.test.js` |
| **`mobile_app`** | **`9 / 9`** | `secure_and_utils_test.dart`, `widget_test.dart` |
| **`owner_panel`** | **`7 / 7`** | `owner_security_test.dart`, `saas_billing_card_test.dart`, `widget_test.dart` |
| **Total** | **`109 / 109`** | **Wave 5 running** *(counts reflect Wave 4 verified baseline)* |

> **CI Hygiene Note:** Untracked `.github/workflows/ci.yml` currently invokes `5` of the `11` backend test files (`api-health`, `bdv-parser`, `crypto-qr`, `rates`, `security-saas`). Expand the CI command to cover all `11` suites + Flutter tests after uploading with `workflow` scope.

---

## 3. Complete Map of Documentation & Specs (`docs/`)

| Document | Category | Primary Audience | Purpose |
| :--- | :--- | :--- | :--- |
| [`PRODUCT-STRATEGY.md`](PRODUCT-STRATEGY.md) | Strategy | Founder / Advisors | Live production audit (`52 → 70/100`), ICP, 4-moat roadmap, ICE prioritization, 30/60/90-day plan |
| [`COMMERCIAL-ONE-PAGER.md`](COMMERCIAL-ONE-PAGER.md) | Sales | Founder / Hotel Owners | Pricing overview, 14-day zero-risk pilot offer, 3-minute live demo script, objection handling, WhatsApp template |
| [`PITCH-1000-EMPRESAS.md`](PITCH-1000-EMPRESAS.md) | Fundraising | *1.000 Empresas (Empresas Polar)* | 10-slide pitch deck, cold outreach cadence, 1-page Founding Hotel agreement, case study template |
| [`pitch-landing.html`](pitch-landing.html) | Marketing | Prospects / Web | Standalone landing page with live ROI calculator *(contains placeholder WhatsApp `584121234567` on lines `372`, `468`)* |
| [`PRISMA-V2-MIGRATION-GUIDE.md`](PRISMA-V2-MIGRATION-GUIDE.md) | Database | Backend / Ops | Zero-downtime Expand → Backfill → Contract playbook, Supabase PgBouncer `:6543` vs `DIRECT_URL` `:5432`, RLS, rollback |
| [`DEPLOY-PERSISTENT-HOST.md`](DEPLOY-PERSISTENT-HOST.md) | Infra | Ops / DevOps | Railway & Docker VPS deployment guide to fix serverless SSE drops, cron execution, and cold starts |
| [`DEPENDENCY-UPGRADE-PLAN.md`](DEPENDENCY-UPGRADE-PLAN.md) | Security | Backend Eng | `npm audit` snapshot (`1 Critical · 3 High · 5 Moderate`, real exploitability) and staged upgrade PR plan |
| [`INTEGRATORS-GUIDE.md`](INTEGRATORS-GUIDE.md) | Integration | Banks / FAAC / Agencies | Domain-separated tokens, multi-bank Android webhook contract, idempotency, Zero-Click, iCal & IoT specs |
| [`OPERATIONS-RUNBOOK.md`](OPERATIONS-RUNBOOK.md) | Ops 24/7 | On-call / Support | SEV-1..4 SLA matrix, Playbooks A–E (Supabase outage, BDV bridge offline, FAAC relay, token leak, fraud), monthly drill |
| [`openapi.yaml`](openapi.yaml) | API Spec | Integrators / QA | Full OpenAPI 3.1.0 contract generated from live Fastify routes (`4,422` lines) |
| [`ESP32-OFFLINE-V2-SPEC.md`](ESP32-OFFLINE-V2-SPEC.md) | Hardware *(new)* | Firmware / Hardware Eng | Wave 5 spec: Tier 1+2 offline validation, 71B CRC32 ring buffer, provisioning/Secure Boot v2/OTA, BOM vs HaaS, S3 pin guard |
| [`PROJECT-MASTER-STATUS.md`](PROJECT-MASTER-STATUS.md) | Executive *(new)* | Founder / Stakeholders | This single-page dashboard of commits, tests, readiness, docs map, manual actions & canonical pricing |

---

## 4. Ownership Split: Completed vs Founder-Only Manual Actions

### Completed by Engineering Agents (Waves 1–4 + Wave 5 Docs)
- [x] Security hardening: IDOR multi-tenant fixes, RBAC alignment (`RECEPTIONIST`), CORS allowlist, SSRF guard (`urlGuard.js`), timing-safe token validation, strict domain separation (`bdvBridgeToken` vs `iotHardwareToken` vs `icalFeedToken`), rate limits.
- [x] Financial & data integrity: `America/Caracas` (`UTC-4`) daily rollups, 24h `BankEvent` idempotency, removed fabricated `+38` reviews, formula-safe `export.csv` (`escapeCsvCell`).
- [x] Multi-bank adapters (`BDV`, `Banesco`, `Mercantil`, `Provincial`, `BNC`), Meta WhatsApp Cloud API adapter, `audit.js`, `subscription` endpoint with graceful fallback.
- [x] Prisma v2 EXPAND schema, SQL migration, `manual_v2_concurrent_indexes.sql`, `seed-plans.js`, `backfill-v2.js` CLI + comprehensive test coverage (`109/109` passing at Wave 4).
- [x] Client & hardware hardening: `flutter_secure_storage` in `mobile_app` & `owner_panel`, `SaaS` billing card, live countdown widget, hardened `door_scanner/server.js`, `esp32_faac_totem.ino` v1.2.0 (`esp_timer` hard cutoff, WDT, S3 `#error` guard), `backend/Dockerfile`.
- [x] Complete commercial, technical, API (OpenAPI 3.1), migration, ops, dependency, and ESP32 v2 Offline specs.

### Founder-Only Manual Actions (Required Before First Paying Hotel)
- [ ] **1. Resume Supabase & upgrade to Supabase Pro** (eliminates free-tier 7-day auto-pause and enables daily backups/PITR). Confirm `GET /health/ready` returns `200 OK`.
- [ ] **2. Execute Prisma v2 DB rollout** (via `DIRECT_URL` port `5432`, following [`PRISMA-V2-MIGRATION-GUIDE.md`](PRISMA-V2-MIGRATION-GUIDE.md)):
  - `pg_dump` pre-migration backup
  - `npx prisma migrate deploy`
  - `psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f backend/prisma/migrations/manual_v2_concurrent_indexes.sql` *(plus uncomment RLS block)*
  - `node backend/prisma/seed-plans.js`
  - `node backend/prisma/backfill-v2.js` *(dry-run first, then batched backfill + parity check)*
- [ ] **3. Deploy persistent API host (Railway or Docker VPS)** using `backend/Dockerfile` ([`DEPLOY-PERSISTENT-HOST.md`](DEPLOY-PERSISTENT-HOST.md)) and configure production env vars including **`CRON_SECRET`**, `DATABASE_URL` (`:6543?pgbouncer=true&connection_limit=5`), unique 64-hex secrets, `PAYMENT_MODE=bdv_notification`, `CORS_ORIGINS`, Meta WhatsApp & Resend credentials.
- [ ] **4. Purchase custom domain** (e.g., `staypass.app` / `getstaypass.com`) to retire `by-pass-hotelero.vercel.app` for customer-facing apps & landing page.
- [ ] **5. Replace placeholder WhatsApp `584121234567`** in [`docs/pitch-landing.html`](pitch-landing.html#L372) (lines `372` and `468`) with verified WhatsApp Business number before publishing.
- [ ] **6. Push `.github/workflows/ci.yml` with GitHub `workflow` scope** (file is currently untracked locally; also consider expanding its test command from `5` to all `11` backend suites).
- [ ] **7. Fill `[MONTO SOLICITADO USD]`** in [`docs/PITCH-1000-EMPRESAS.md`](PITCH-1000-EMPRESAS.md#L22) (Slide 10 / checklist line `75`) before submitting to *1.000 Empresas (Empresas Polar)*.
- [ ] **8. Execute field sales sprint:** Visit first **20 hotels/moteles** using the [`COMMERCIAL-ONE-PAGER.md`](COMMERCIAL-ONE-PAGER.md) script (target: **3 active Starter pilots** within Days 1–30).

---

## 5. Production Readiness Scorecard Breakdown

> **Audited Score Anchor ([`PRODUCT-STRATEGY.md`](PRODUCT-STRATEGY.md#L10)):** **`52/100`** *(pre-Wave 1, blocked)* → **`70/100`** *(post-Wave 1, ready for controlled pilot once DB resumed)*.
> Code/test readiness advanced substantially in Waves 2–4, **but live production readiness cannot clear pilot-gate / scale-gate until Founder infra actions are executed**.

| Dimension | Status | Current State & Remaining Blocker |
| :--- | :---: | :--- |
| **Auth, RBAC, Multi-Tenant & SSRF** | 🟢 Strong | IDOR fixed, `RECEPTIONIST` scoped, timing-safe checks, `urlGuard.js`, `flutter_secure_storage`, strict token domain separation |
| **Payments & Reconciliation** | 🟢 Code-Ready | 5 bank adapters (`BDV`, `Banesco`, `Mercantil`, `Provincial`, `BNC`), 24h idempotency, advisory-locked Zero-Click; *pending live multi-bank Android listener expansion beyond BDV* |
| **Database Schema & Migrations** | 🟡 Ready to Run | Prisma v2 EXPAND SQL + concurrent indexes + `seed-plans.js` + `backfill-v2.js` shipped; **not yet applied to live Supabase** |
| **Runtime Hosting & Real-Time SSE** | 🔴 Blocked | Free-tier Supabase paused; Vercel serverless still breaks long-lived SSE & background cron → **move to Railway/Docker** |
| **Messaging (WhatsApp OTP)** | 🟡 Code-Ready | Meta WhatsApp Cloud API adapter implemented; **awaiting live `META_WHATSAPP_TOKEN` + `META_PHONE_NUMBER_ID`** |
| **Dependencies (`npm audit`)** | 🟡 Tracked | `1 Critical · 3 High · 5 Moderate` triaged in [`DEPENDENCY-UPGRADE-PLAN.md`](DEPENDENCY-UPGRADE-PLAN.md) (mostly mitigated; `zod` array `.max()` is top priority) |
| **IoT / FAAC Hardware** | 🟡 v1.2 Hardened | Fail-closed v1.2.0 firmware + `door_scanner` hardened + v2 offline spec written; **field pilot of 1–2 physical HaaS kits pending** |
| **CI/CD & Test Coverage** | 🟡 Partial CI | `109/109` local tests green at Wave 4; `.github/workflows/ci.yml` untracked locally and only runs `5/11` backend test files |
| **Brand, Commercial & Go-To-Market** | 🟡 Pre-Launch | One-pager, pitch deck, landing & OpenAPI ready; **pending custom domain, real WhatsApp number, `[MONTO SOLICITADO USD]`, first 20 visits** |

---

## 6. Canonical Commercial Pricing Table (Verbatim from `saas.controller.js`)

Source: [`backend/src/modules/saas/saas.controller.js`](../backend/src/modules/saas/saas.controller.js#L18-L86) (`SAAS_PLANS`, `HAAS_ADDONS`, `handleGetPlans`).
- **Currency / Billing Cycle:** `USD` / `monthly`
- **Pilot Offer (verbatim):** `"14 días sin riesgo para los primeros 10 hoteles piloto en Venezuela"`
- **Founding Hotel Offer** ([`PITCH-1000-EMPRESAS.md`](PITCH-1000-EMPRESAS.md#L54)): `−20%` quarterly commitment (`$31.20 / $71.20 / $143.20` per month).

### `SAAS_PLANS`

| `id` | `name` | `badge` | `monthlyUsd` | `includedRooms` | `pricePerExtraRoomUsd` | `directBookingCommissionPct` | `marketplaceDiscoveryCommissionPct` | `hardwareRequired` | `recommendedFor` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `starter` | `Starter Sin Hardware` | — | `$39` | `15` | `$2.5` | `0%` | `10%` | `false` | Posadas, moteles y hoteles boutique (8–15 habitaciones) |
| `pro` | `Pro Autónoma` | `Más Popular` | `$89` | `35` | `$3.5` | `0%` | `8%` | `false` | Moteles de alta rotación y hoteles con acceso vehicular (16–35 habitaciones) |
| `enterprise` | `Enterprise / Cadena` | — | `$179` | `80` | `$3.0` | `0%` | `6%` | `false` | Cadenas multi-sede y grupos hoteleros |

### `HAAS_ADDONS`

| `id` | `name` | `upfrontUsd` | `monthlyUsd` | `purchasePriceUsd` | `notes` |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `faac-totem-kit` | `Kit Tótem Vehicular StayPass (ESP32 + Lector 2D GM65 + Relé Contacto Seco + Mini-UPS)` | `$95` | `$29` | `$260` | Compatible con centrales FAAC 615, B614, 620 y B680H vía bornera OPEN-A + GND. |

> **Verbatim ROI Formula Baseline (`calculateRoiProjection`, `saas.controller.js:88-151`):**
> Default inputs (`20` rooms, `$18` avg rate, `2.0` turns/day, `6%` cash leakage, `$220/mo` staff salary, `1` lane) → **`$21,600/mo` gross** (`1,200` stays), **`$3,134/mo` benefit** vs **`$118/mo` StayPass cost** (`$89` Pro + `$29` HaaS) → **`+$3,016/mo` net (`26.56x`, payback `2 days`)**.
